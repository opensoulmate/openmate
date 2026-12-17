# -*- coding: utf-8 -*-
"""e2e_persistent_goals — 持久目标（Hermes 借鉴清单第 14 件）真链路实测。

全真件（禁桩）：WS /ws/acp 真 soulmate 会话 → /goal 命令（会话内立目标，规格含
达成条件+verify 质量闸门）→ acp-proxy 主进程目标环（wakeup executor 同轮询循环
goal pass，真 aux LLM 判定员）→ 真 LLM 多轮自驱回合（真工具执行）→ verify 闸门
真命令客观验证 → 达成。

验收四件：
  A 真立目标→agent 多轮自驱→真达成（达成条件客观验证：文件真存在+内容真正确，
    闸门命令真跑，✓ 事件带证据）；环内回合无任何用户输入=真自驱；
  B 可见性：目标事件行带 turn_origin=goal 经 wakeup_relay 补推（正连 WS 实收
    agent_message/user_message 帧）+ 落库行历史可回读；
  C 中途改目标（/goal add 追加闸门）；
  D 中途撤目标（/goal clear → 环即停，回合计数冻结）。
内核=ai-engineering 五层栈（prompt/context/harness/loop/graph）。

用法：python3 e2e_persistent_goals.py [--cleanup]
结果增量落 e2e_persistent_goals_result.json（进程被杀也可见进度）。
"""

import asyncio
import json
import os
import shutil
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import acceptance_benchmark as ab  # noqa: E402
from agent import goal_store  # noqa: E402

TAG = f"goal{int(time.time())}"
WORK = Path(f"/tmp/goal-e2e-{TAG}")
WORK2 = Path(f"/tmp/goal-e2e-{TAG}-b")
RESULT_FILE = Path(__file__).resolve().parent / "e2e_persistent_goals_result.json"
OPENSOUL_DB = os.path.expanduser("~/opensoul/data/opensoul.db")
PASS, FAIL = "✅", "❌"
results: list = []
SOULMATE_SESSIONS: list = []


def rec(name: str, ok: bool, detail: str = ""):
    results.append({"name": name, "ok": bool(ok), "detail": detail[:400]})
    print(f"{PASS if ok else FAIL} {name}: {detail[:300]}", flush=True)
    RESULT_FILE.write_text(json.dumps(
        {"tag": TAG, "done": False, "results": results}, ensure_ascii=False, indent=1))


def dump():
    RESULT_FILE.write_text(json.dumps(
        {"tag": TAG, "done": True,
         "pass": sum(1 for r in results if r["ok"]), "total": len(results),
         "results": results}, ensure_ascii=False, indent=1))


def goal_row(session_id):
    return goal_store.latest(session_id)


def session_rows(session_id):
    con = sqlite3.connect(OPENSOUL_DB)
    con.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in con.execute(
            "SELECT id, role, content, metadata FROM agent_messages "
            "WHERE session_id=? ORDER BY id", (session_id,))]
    finally:
        con.close()


class Ws:
    """一个常驻 WS 会话（initialize + session/new + 逐条 prompt）。"""

    def __init__(self):
        self.ws = None
        self.sid = ""
        self.frames = []          # (sessionUpdate, text) relay/流式帧收集
        self._rid = 10

    async def open(self, session_id: str = ""):
        import websockets
        import jwt as pyjwt
        token = pyjwt.encode({"sub": f"e2e-{TAG}"}, ab.JWT_SECRET, algorithm="HS256")
        if isinstance(token, bytes):
            token = token.decode()
        # keepalive/握手宽容：目标环无头回合跑在 acp-proxy 主进程，回合机器段可顶住
        # 事件环数十秒（存量特性）——客户端 ping 宽容 + 握手重试，防假断连吞 relay 帧
        last_err = None
        for attempt in range(6):
            try:
                self.ws = await websockets.connect(
                    f"{ab.ACP_WS}?token={token}", max_size=20_000_000,
                    ping_interval=30, ping_timeout=180, open_timeout=25)
                break
            except Exception as e:  # noqa: BLE001
                last_err = e
                await asyncio.sleep(10)
        else:
            raise RuntimeError(f"WS 握手重试用尽: {last_err}")
        await ab._rpc(self.ws, "initialize", {"protocolVersion": 1}, rid=1, timeout=30)
        if session_id:
            # 续用既有会话（ACP session/load 语义：load=续用，new=新建）
            r, _, _ = await ab._rpc(
                self.ws, "session/load",
                {"sessionId": session_id, "session_id": session_id,
                 "agent_id": "soulmate", "cwd": "/home/climbing", "mcpServers": []},
                rid=2, timeout=90)
            self.sid = session_id
        else:
            r, _, _ = await ab._rpc(
                self.ws, "session/new",
                {"cwd": "/home/climbing", "mcpServers": [], "agent_id": "soulmate"},
                rid=2, timeout=90)
            self.sid = ((r.get("result") or {}).get("session_id")
                        or (r.get("result") or {}).get("sessionId") or "")
            SOULMATE_SESSIONS.append(self.sid)
        return self.sid

    async def load(self, session_id: str):
        """断开重连同一会话（session/load）。"""
        return await self.open(session_id)

    async def prompt(self, text: str, budget_s: float = 120) -> str:
        """发一条 prompt，收流式/补推帧直到 RPC 应答；返回收集文本。"""
        self._rid += 1
        rid = self._rid
        await self.ws.send(json.dumps({
            "jsonrpc": "2.0", "id": rid, "method": "session/prompt",
            "params": {"sessionId": self.sid, "messageId": f"{TAG}-{rid}",
                       "prompt": [{"type": "text", "text": text}]}}, ensure_ascii=False))
        chunks: list = []
        t0 = time.monotonic()
        while time.monotonic() - t0 < budget_s:
            raw = await asyncio.wait_for(
                self.ws.recv(), timeout=max(1.0, budget_s - (time.monotonic() - t0)))
            msg = json.loads(raw)
            method = str(msg.get("method") or "")
            if "request_permission" in method:      # 工具审批：逐次放行（不落持久允许清单）
                await self.ws.send(json.dumps({
                    "jsonrpc": "2.0", "id": msg.get("id"),
                    "result": {"outcome": {"outcome": "selected", "optionId": "allow_once"}}}))
                continue
            if method == "session/update":
                up = (msg.get("params") or {}).get("update") or {}
                su = str(up.get("sessionUpdate") or "")
                t = str((up.get("content") or {}).get("text") or "")
                if t:
                    self.frames.append((su, t))
                    if su == "agent_message_chunk":
                        chunks.append(t)
            if msg.get("id") == rid:
                break
        return "".join(chunks)

    async def drain(self, seconds: float):
        """静默收集 relay 补推帧（不发 prompt）；连接死了只停收集不炸（环在主进程照跑）。"""
        t0 = time.monotonic()
        while time.monotonic() - t0 < seconds:
            try:
                raw = await asyncio.wait_for(
                    self.ws.recv(), timeout=min(5.0, seconds - (time.monotonic() - t0)))
            except asyncio.TimeoutError:
                continue
            except Exception:  # noqa: BLE001 — keepalive/断连：收集终止，环不依赖 WS
                return
            msg = json.loads(raw)
            if str(msg.get("method") or "") == "session/update":
                up = (msg.get("params") or {}).get("update") or {}
                t = str((up.get("content") or {}).get("text") or "")
                if t:
                    self.frames.append((str(up.get("sessionUpdate") or ""), t))

    async def close(self):
        try:
            await self.ws.close()
        except Exception:
            pass


async def wait_goal(session_id: str, want: set, timeout_s: float, ws: "Ws | None" = None):
    """轮询目标状态直到终态/条件满足；顺带静默收帧。返回 (goal, elapsed)。"""
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        g = goal_row(session_id)
        if g and g["status"] in want:
            return g, time.time() - t0
        if ws is not None:
            await ws.drain(5.0)
        else:
            await asyncio.sleep(5.0)
    return goal_row(session_id), time.time() - t0


async def scenario_adaptive():
    print(f"\n== A 真立目标→多轮自驱→客观达成（tag={TAG}）==", flush=True)
    WORK.mkdir(parents=True, exist_ok=True)
    ws = Ws()
    sid = await ws.open()
    print(f"[A] session={sid}", flush=True)

    goal_text = (
        f"/goal 在 {WORK} 目录创建 4 个文件：note_1.txt/note_2.txt/note_3.txt/note_4.txt，"
        f"内容分别是 1、2、3、4\n"
        f"达成条件: 四个文件都存在且每个文件内容与编号一致\n"
        f"步骤: 创建 {WORK}/note_1.txt，内容为 1\n"
        f"步骤: 创建 {WORK}/note_2.txt，内容为 2\n"
        f"步骤: 创建 {WORK}/note_3.txt，内容为 3\n"
        f"步骤: 创建 {WORK}/note_4.txt，内容为 4\n"
        f"verify: test -f {WORK}/note_1.txt && grep -qx 1 {WORK}/note_1.txt\n"
        f"verify: test -f {WORK}/note_2.txt && grep -qx 2 {WORK}/note_2.txt\n"
        f"verify: test -f {WORK}/note_3.txt && grep -qx 3 {WORK}/note_3.txt\n"
        f"verify: test -f {WORK}/note_4.txt && grep -qx 4 {WORK}/note_4.txt\n"
        f"预算: 5\n")
    reply = await ws.prompt(goal_text, budget_s=90)
    rec("A1 /goal 立目标回执（规格+闸门+里程碑+自驱启动）", "⊙ 持久目标已设定" in reply,
        f"reply={reply[:180]}")
    g = goal_row(sid)
    rec("A2 目标存档（描述+达成条件+4闸门+4里程碑+预算）",
        bool(g) and g["status"] == "active" and len(g["verify_cmds"]) == 4
        and len(g["milestones"]) == 4 and g["turn_budget"] == 5
        and "四个文件" in (g["criteria"] or ""),
        f"status={g and g['status']} gates={g and len(g['verify_cmds'])} "
        f"milestones={g and len(g['milestones'])} budget={g and g['turn_budget']}")

    # 真自驱：此后零用户输入，环自己跑；正连 WS 收 relay 补推帧（可见性）
    g, elapsed = await wait_goal(sid, {"achieved", "blocked", "exhausted", "stopped"},
                                 timeout_s=780, ws=ws)
    await ws.drain(15.0)         # 终态事件行（relay ≤2s 延迟+回合机器段偶发顶环）落袋再断言
    rows = session_rows(sid)
    goal_turn_rows = [r for r in rows if (r["metadata"] or "").find('"turn_origin": "goal"') >= 0
                      and r["role"] == "user"]
    turns = (g or {}).get("turns_used") or 0
    rec("A3 多轮自驱（里程碑节奏门：4 步=4 自动回合，全程零用户输入）",
        bool(g) and g["status"] == "achieved" and turns >= 3 and len(goal_turn_rows) >= 3,
        f"status={g and g['status']} turns_used={turns} 自驱prompt行={len(goal_turn_rows)} elapsed={elapsed:.0f}s")
    files_ok = all((WORK / f"note_{i}.txt").read_text().strip() == str(i)
                   for i in range(1, 5)) if WORK.exists() else False
    rec("A4 达成条件客观验证（4 文件真存在+内容真正确）", files_ok,
        f"files={[ (p.name, p.read_text().strip()) for p in sorted(WORK.glob('*.txt')) ]}")
    evs = [json.loads(e["detail"]) for e in goal_store.events(g["id"])
           if e["kind"] == "judge" and e.get("detail")]
    gates_seen = any(any(x.get("ok") for x in (e.get("gates") or [])) for e in evs)
    rec("A5 判定员真评（loop记录含闸门结果+质量分）",
        bool(evs) and gates_seen and any(e.get("score") is not None for e in evs),
        f"judge_records={len(evs)} 最后={evs[-1] if evs else None}")
    done_rows = [r for r in rows if "✓ 目标达成" in (r["content"] or "")]
    rec("A6 达成事件落库（✓ 行带证据+turn_origin=goal）",
        bool(done_rows) and "验证闸门全过" in done_rows[-1]["content"]
        and '"turn_origin": "goal"' in (done_rows[-1]["metadata"] or ""),
        done_rows[-1]["content"][:150] if done_rows else "无")
    # 可见性：正连 WS 实收 relay 补推帧（含↻/✓ 事件与 🎯 自驱回合）
    relayed = [t for _, t in ws.frames if ("目标" in t and any(
        m in t for m in ("↻", "✓", "⏸", "⛔", "🎯")))]
    rec("A7 可见性（正连前端实收目标事件/回合帧，wakeup_relay 补推）",
        any("✓ 目标达成" in t for t in relayed) and any("🎯" in t for t in relayed),
        f"目标相关帧={len(relayed)} 样例={[t[:40] for t in relayed[:3]]}")
    await ws.close()
    return sid


async def scenario_midgoal():
    print(f"\n== C/D 中途改目标 + 撤目标（tag={TAG}）==", flush=True)
    WORK2.mkdir(parents=True, exist_ok=True)
    ws = Ws()
    sid = await ws.open()
    goal_text = (
        f"/goal 在 {WORK2} 产出一份永不可能通过终检的报告\n"
        f"达成条件: 终检通过（终检命令在数学上恒假，谁也过不了）\n"
        f"verify: test 1 -eq 2\n"
        f"步骤: 写草稿\n步骤: 自查\n预算: 5\n")
    reply = await ws.prompt(goal_text, budget_s=90)
    g = goal_row(sid)
    rec("C1 立目标（闸门恒假：客观上永不可达成）", "⊙ 持久目标已设定" in reply and bool(g),
        f"reply={reply[:80]}")
    # 长回合会顶住 WS keepalive（存量轮次机器特性）——断开也无妨：环在主进程
    # 真自驱，DB 是判定真源；改/撤命令另开连接（session/load 续用同会话）
    await ws.close()

    # 中途改目标紧随立目标（不与环的推进节奏赛跑）
    ws2 = Ws()
    await ws2.load(sid)
    reply = await ws2.prompt("/goal add 里程碑: 补一轮外部复核", budget_s=60)
    g2 = goal_row(sid)
    rec("C3 中途改目标（追加里程碑即时生效）",
        "已追加" in reply and len(g2["milestones"]) == 3,
        f"reply={reply[:100]} milestones={g2['milestones']}")
    await ws2.close()

    t0 = time.time()
    while time.time() - t0 < 240:
        evs = goal_store.events(g["id"])
        if any(e["kind"] == "judge" for e in evs):
            break
        await asyncio.sleep(5.0)
    rec("C2 环已自驱（零连接也推进：判定轮出现）",
        any(e["kind"] == "judge" for e in goal_store.events(g["id"])),
        f"events={[e['kind'] for e in goal_store.events(g['id'])][:6]}")

    ws3 = Ws()
    await ws3.load(sid)
    turns_before = (goal_row(sid) or {}).get("turns_used") or 0
    reply = await ws3.prompt("/goal clear", budget_s=60)
    rec("D1 撤目标回执", "已撤销" in reply, f"reply={reply[:100]}")
    await ws3.close()
    # 撤后冻结判定：两次采样回合计数不增（环即停）
    await asyncio.sleep(30.0)
    t1 = (goal_row(sid) or {}).get("turns_used") or 0
    await asyncio.sleep(30.0)
    g3 = goal_row(sid)
    t2 = (g3 or {}).get("turns_used") or 0
    active = goal_store.get_active(sid)
    rec("D2 撤后环即停（无活跃目标，回合计数冻结）",
        active is None and g3["status"] == "cleared" and t2 == t1,
        f"status={g3['status']} turns {turns_before}->{t1}->{t2}")
    # 命令历史保真：/goal 原文与回执都在消息账
    rows = session_rows(sid)
    rec("D3 命令历史保真（/goal 原文+回执均落库）",
        any("/goal clear" in (r["content"] or "") for r in rows)
        and any("已撤销" in (r["content"] or "") for r in rows),
        f"rows={len(rows)}")
    return sid


def cleanup():
    for sid in SOULMATE_SESSIONS:
        try:
            goal_store._ensure_schema(goal_store._conn())  # noqa: SLF001
        except Exception:
            pass
        con = sqlite3.connect(goal_store.db_path())
        try:
            con.execute("DELETE FROM goal_events WHERE session_id=?", (sid,))
            con.execute("DELETE FROM session_goals WHERE session_id=?", (sid,))
            con.commit()
        finally:
            con.close()
        con = sqlite3.connect(OPENSOUL_DB)
        try:
            con.execute("DELETE FROM agent_messages WHERE session_id=?", (sid,))
            con.execute("DELETE FROM agent_sessions WHERE id=?", (sid,))
            con.commit()
        finally:
            con.close()
    for d in (WORK, WORK2):
        shutil.rmtree(d, ignore_errors=True)
    print(f"[cleanup] sessions={SOULMATE_SESSIONS} dirs=[{WORK},{WORK2}]", flush=True)


async def main():
    print(f"== 持久目标 E2E（内核=ai-engineering 五层栈，tag={TAG}）==", flush=True)
    await scenario_adaptive()
    await scenario_midgoal()
    dump()
    ok = sum(1 for r in results if r["ok"])
    print(f"\n== 结果 {ok}/{len(results)} ==", flush=True)
    for r in results:
        print(f" {PASS if r['ok'] else FAIL} {r['name']}", flush=True)


if __name__ == "__main__":
    if "--cleanup" in sys.argv:
        # 手动清理模式：清最近结果文件里的测试会话
        try:
            data = json.loads(RESULT_FILE.read_text())
            print("cleanup for tag:", data.get("tag"))
        except Exception:
            pass
        cleanup()
        sys.exit(0)
    try:
        asyncio.run(main())
    finally:
        cleanup()
