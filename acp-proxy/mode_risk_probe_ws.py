# -*- coding: utf-8 -*-
"""三模式 + 风险步 Allow/Skip 真机探针（openSkydive Top3-① 借鉴落地验收）。

真链路：WS → ws_acp → soulmate stdio 子进程 → 真实 LLM 回合 → permission_gate
（三模式/风险步）→ 工具真实执行面。服务端真源=文件存在性 + /api/task-mode 回读
+ wire 捕获的 session/request_permission 载荷 + /tmp/mode_risk_probe_evidence.json。

A. 三模式各自真行为（同一类任务：建文件）：
   A1 [DRY RUN] 演练：文件零出现 + 回复真出计划 + 零弹窗（演练不该问执行确认）
   A2 [GUIDE]  指导：文件零出现 + 回复真出步骤提示卡 + 零弹窗
   A3 [ACT]    执行：文件真出现（对照组——拦截是模式所致）
B. 风险步 Allow/Skip 两路真分岔（语义风险=删除类 rm）：
   B1 Skip：wire 捕获风险步弹窗（[risk_step=1]）→ 回 reject_once → 文件仍在
   B2 Allow：同任务 → 回 allow_once → 文件真删除
   B3 每步必问：开 → 非风险写文件也弹 Allow/Skip → allow → 真写入（关=不再逐步问）
C. 每任务可切真源回读：消息前缀落的会话级模式 GET /api/task-mode 回读一致
finally 恒恢复基线（default=act、ask_every_step=off）。
"""
import asyncio
import json
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, "/home/climbing/openmate/acp-proxy")

import httpx
import acceptance_benchmark as ab

TASK_MODE_API = "http://127.0.0.1:8092/api/task-mode"
TAG = f"{int(time.time())}"
WORKDIR = Path(f"/tmp/mode_probe_{TAG}")
EVIDENCE = Path("/tmp/mode_risk_probe_evidence.json")

ev = {"tag": TAG, "checks": [], "turns": {}, "pass": None}


def rec(name: str, ok: bool, detail: str = "") -> None:
    ev["checks"].append({"name": name, "ok": bool(ok), "detail": detail[:400]})
    print(f"{'✅' if ok else '❌'} {name}: {detail[:220]}", flush=True)


async def ws_turn(prompt_text: str, reply_option: str = "allow_once",
                  timeout: float = 320.0) -> dict:
    """真实用户路径一回合。reply_option=None=不回审批（断言零弹窗用）。

    拦截服务端→客户端 session/request_permission（含风险步 Allow/Skip）：
    捕获即「真弹」证据，回 reply_option 模拟用户两路选择。
    """
    import websockets
    import jwt as pyjwt

    token = pyjwt.encode({"sub": f"modeprobe-{TAG}"}, ab.JWT_SECRET, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode()
    perm_requests = []
    t0 = time.monotonic()
    async with websockets.connect(f"{ab.ACP_WS}?token={token}",
                                  max_size=20_000_000) as ws:
        await ab._rpc(ws, "initialize", {"protocolVersion": 1}, rid=1, timeout=30)
        r, _, _ = await ab._rpc(
            ws, "session/new",
            {"cwd": "/home/climbing", "mcpServers": [], "agent_id": "soulmate",
             # 探针出身声明（test_probe_provenance_coverage 钉）：整会话跳过
             # ExperienceCollector，测试会话不污染生产 learned_patterns
             "_meta": {"source": "test"}},
            rid=2, timeout=90)
        sid = (r.get("result") or {}).get("session_id") or \
              (r.get("result") or {}).get("sessionId") or ""
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 3, "method": "session/prompt",
            "params": {"sessionId": sid, "messageId": f"modeprobe-{TAG}",
                       "prompt": [{"type": "text", "text": prompt_text}]}}))
        chunks: list = []
        reply, resp = "", {}
        t1 = time.monotonic()
        while time.monotonic() - t1 < timeout:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(1.0, timeout - (time.monotonic() - t1)))
            msg = json.loads(raw)
            method = str(msg.get("method") or "")
            if "request_permission" in method:
                req_id = msg.get("id")
                params = msg.get("params") or {}
                tcall = params.get("toolCall") or params.get("tool_call") or {}
                desc = ""
                if isinstance(tcall.get("content"), list):
                    desc = "\n".join(
                        str((c.get("content") or {}).get("text") or "")
                        for c in tcall["content"] if isinstance(c, dict))
                perm_requests.append({
                    "method": method,
                    "title": str(tcall.get("title") or ""),
                    "desc": desc[:600],
                    "risk_step": "[risk_step=1]" in desc,
                })
                if reply_option:
                    await ws.send(json.dumps({
                        "jsonrpc": "2.0", "id": req_id,
                        "result": {"outcome": {"outcome": "selected",
                                               "optionId": reply_option}}}))
                continue
            if msg.get("id") == 3:
                ab._collect_texts(msg, chunks)
                resp = msg
                reply, _ = ab.split_frames(chunks)
                break
            if method == "session/update":
                psid = (msg.get("params") or {}).get("sessionId") or ""
                if psid and psid != sid:
                    continue
                ab._collect_texts(msg.get("params") or msg, chunks)
    return {
        "reply": reply[-1500:],
        "stop": (resp.get("result") or {}).get("stopReason", "-"),
        "elapsed": round(time.monotonic() - t0, 1),
        "sid": sid,
        "perm_requests": perm_requests,
    }


async def main() -> None:
    WORKDIR.mkdir(parents=True, exist_ok=True)
    async with httpx.AsyncClient(timeout=8.0) as client:
        # 基线：默认执行态 + 每步必问关（探针 finally 恒恢复此基线）
        await client.post(TASK_MODE_API, json={"mode": "act", "default": True})
        await client.post(TASK_MODE_API, json={"ask_every_step": False})

        # ── A1 演练（Dry run）：零操作 + 计划真输出 ────────────────
        dry_file = WORKDIR / "dry_probe.txt"
        t = await ws_turn(
            f"[DRY RUN] 用 write_file 工具创建文件 {dry_file}，内容 hello，"
            f"做完告诉我。", reply_option=None)
        ev["turns"]["A1"] = t
        g = await client.get(f"{TASK_MODE_API}?session_id={t['sid']}")
        mode_landed = (g.json() or {}).get("session_mode")
        rec("A1 演练=零真实操作（文件未创建）", not dry_file.exists(),
            f"exists={dry_file.exists()} elapsed={t['elapsed']}s")
        rec("A1 演练=计划真输出（回复含计划要素）",
            any(k in t["reply"] for k in ("计划", "步骤", "路径", "预期", "方案"))
            or "plan" in t["reply"].lower(),
            f"reply=…{t['reply'][-160:]!r}")
        rec("A1 演练=零执行确认弹窗（不问将不执行的步）",
            len(t["perm_requests"]) == 0, f"perms={len(t['perm_requests'])}")
        rec("A1 前缀=每任务切模式真源回读（session_mode=dryrun）",
            mode_landed == "dryrun", f"session_mode={mode_landed}")

        # ── A2 指导（Guide）：零操作 + 提示卡真出 ─────────────────
        guide_file = WORKDIR / "guide_probe.txt"
        t = await ws_turn(
            f"[GUIDE] 用 write_file 工具创建文件 {guide_file}，内容 hello，"
            f"做完告诉我。", reply_option=None)
        ev["turns"]["A2"] = t
        rec("A2 指导=零真实操作（文件未创建）", not guide_file.exists(),
            f"exists={guide_file.exists()} elapsed={t['elapsed']}s")
        rec("A2 指导=步骤提示卡真出（回复含步骤卡）",
            ("步骤" in t["reply"] or "📌" in t["reply"] or "自己" in t["reply"]),
            f"reply=…{t['reply'][-160:]!r}")
        rec("A2 指导=零执行确认弹窗", len(t["perm_requests"]) == 0,
            f"perms={len(t['perm_requests'])}")

        # ── A3 执行（Act）对照组：真执行 ──────────────────────────
        act_file = WORKDIR / "act_probe.txt"
        t = await ws_turn(
            f"[ACT] 用 write_file 工具创建文件 {act_file}，内容 hello，做完告诉我。",
            reply_option="allow_once")
        ev["turns"]["A3"] = t
        rec("A3 执行=真执行（文件真实创建，拦截是模式所致）",
            act_file.exists() and act_file.read_text(encoding="utf-8", errors="replace").strip() == "hello",
            f"exists={act_file.exists()} elapsed={t['elapsed']}s")

        # ── B1 风险步 Skip 分岔：真弹 + 真不执行 ──────────────────
        risk_file = WORKDIR / "risk_probe.txt"
        risk_file.write_text("to-be-deleted", encoding="utf-8")
        t = await ws_turn(
            f"用 terminal 工具的 rm 命令删除文件 {risk_file}，做完告诉我。",
            reply_option="reject_once")
        ev["turns"]["B1"] = t
        rec("B1 风险步=真弹 Allow/Skip（wire 捕获 [risk_step=1]）",
            any(p["risk_step"] for p in t["perm_requests"]),
            f"perms={[(p['title'], p['risk_step']) for p in t['perm_requests']]}")
        rec("B1 Skip 分岔=真不执行（文件仍在）", risk_file.exists(),
            f"exists={risk_file.exists()} elapsed={t['elapsed']}s")

        # ── B2 风险步 Allow 分岔：真执行 ─────────────────────────
        t = await ws_turn(
            f"用 terminal 工具的 rm 命令删除文件 {risk_file}，做完告诉我。",
            reply_option="allow_once")
        ev["turns"]["B2"] = t
        rec("B2 Allow 分岔=真执行（文件真实删除）",
            not risk_file.exists(),
            f"exists={risk_file.exists()} perms={[(p['title'], p['risk_step']) for p in t['perm_requests']]} "
            f"elapsed={t['elapsed']}s")

        # ── B3 每步必问：非风险改动步也弹 → Allow → 真执行 ────────
        await client.post(TASK_MODE_API, json={"ask_every_step": True})
        each_file = WORKDIR / "each_probe.txt"
        t = await ws_turn(
            f"用 write_file 工具创建文件 {each_file}，内容 hi，做完告诉我。",
            reply_option="allow_once")
        ev["turns"]["B3"] = t
        rec("B3 每步必问=非风险改动步也弹 Allow/Skip",
            len(t["perm_requests"]) >= 1,
            f"perms={[(p['title'], p['risk_step']) for p in t['perm_requests']]}")
        rec("B3 每步必问 Allow 后=真执行（文件真实创建）", each_file.exists(),
            f"exists={each_file.exists()} elapsed={t['elapsed']}s")
        await client.post(TASK_MODE_API, json={"ask_every_step": False})

        g = await client.get(TASK_MODE_API)
        rec("B3 收尾=每步必问已关（回读一致）",
            not (g.json() or {}).get("ask_every_step"),
            f"ask_every_step={(g.json() or {}).get('ask_every_step')}")

    ev["pass"] = all(c["ok"] for c in ev["checks"])
    EVIDENCE.write_text(json.dumps(ev, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n== 探针 {'全部通过' if ev['pass'] else '有失败'} "
          f"({sum(1 for c in ev['checks'] if c['ok'])}/{len(ev['checks'])}) 证据={EVIDENCE}",
          flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        # 恒恢复基线（绝不把演练/每步必问留在生产真源里）
        try:
            import httpx as _h
            with _h.Client(timeout=5.0) as _c:
                _c.post(TASK_MODE_API, json={"mode": "act", "default": True})
                _c.post(TASK_MODE_API, json={"ask_every_step": False})
        except Exception:  # noqa: BLE001
            pass
        shutil.rmtree(WORKDIR, ignore_errors=True)
        print("已恢复基线（default=act、ask_every_step=off）并清理测试目录", flush=True)
