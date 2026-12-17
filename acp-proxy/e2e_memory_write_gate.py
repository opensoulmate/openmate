# -*- coding: utf-8 -*-
"""记忆写入审批门 真 agent E2E（Hermes 借鉴清单第 13 件）。

真链路（全真件，禁桩）：WS /ws/acp → soulmate 真实 LLM 回合 → 真实工具
（profile_record / memory_append）→ OpenSoul 记忆写入审批门（真服务 :8090）→
画像库/MEMORY.md/LTM 真落库 → memory_audit 归一审计真行。

用法：
    python3 e2e_memory_write_gate.py            # 全套（含 UI 前的挂单准备）
    python3 e2e_memory_write_gate.py --cleanup   # 清理测试画像行+残留挂单

断言（对应任务验收）：
A. 真 agent 写记忆（画像增量）→ 自动落库 + ADD 审计（默认自动写）
B. 真 agent 大幅改写画像（identity）→ 例外人审：挂审批单（profile_rewrite_major）
   + APPROVAL_PENDING 审计 + **不落库**（UI 弹窗放行/改写后放行 → 真落库）
C. 真 agent 写敏感凭据 → 规则直拦（write_gate:secret）+ GATE_REJECT 审计（真拦）
E. 自动模式开关双向：off=人工写入进人审（manual_mode 挂单），on 恢复自动
F. 防轰炸：后台抽取（digest, source 写入 write_mode=auto）永不产生挂单
"""

import asyncio
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import httpx  # noqa: E402
import acceptance_benchmark as ab  # noqa: E402

SOUL = "http://127.0.0.1:8090"
TAG = f"mwgate{int(time.time())}"
PROFILE_DB = os.path.expanduser("~/.hermes/soulmate/preferences/preferences.db")
AUDIT_DB = os.path.expanduser("~/.hermes/opensoul/hippo/long_term_memory.db")
KEY = f"写入门测试-{TAG}"  # 清理锚点（--cleanup 按 key 前缀删）

PASS, FAIL = "✅", "❌"
results: list = []


def rec(name: str, ok: bool, detail: str = ""):
    results.append({"name": name, "ok": ok, "detail": detail[:400]})
    print(f"{PASS if ok else FAIL} {name}: {detail[:300]}")


def audit_rows(event=None, like=None, limit=50):
    con = sqlite3.connect(AUDIT_DB)
    con.row_factory = sqlite3.Row
    sql = "SELECT * FROM memory_audit"
    cond, params = [], []
    if event:
        cond.append("event = ?")
        params.append(event)
    if like:
        cond.append("reason LIKE ?")
        params.append(like)
    if cond:
        sql += " WHERE " + " AND ".join(cond)
    sql += " ORDER BY created_at DESC LIMIT ?"
    params.append(limit)
    rows = [dict(r) for r in con.execute(sql, params)]
    con.close()
    return rows


def profile_row(key):
    con = sqlite3.connect(PROFILE_DB)
    con.row_factory = sqlite3.Row
    row = con.execute(
        "SELECT * FROM preferences WHERE category IN ('identity','preference','environment') AND key = ?",
        (key,),
    ).fetchone()
    con.close()
    return dict(row) if row else None


async def ws_turn(prompt_text: str, budget_s: float = 240) -> dict:
    """真实用户路径：WS → soulmate 真实 LLM 回合（工具真调用）。"""
    import websockets
    import jwt as pyjwt

    token = pyjwt.encode({"sub": f"e2e-{TAG}"}, ab.JWT_SECRET, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode()
    t0 = time.monotonic()
    async with websockets.connect(f"{ab.ACP_WS}?token={token}", max_size=20_000_000) as ws:
        await ab._rpc(ws, "initialize", {"protocolVersion": 1}, rid=1, timeout=30)
        r, _, _ = await ab._rpc(
            ws, "session/new",
            {"cwd": "/home/climbing", "mcpServers": [], "agent_id": "soulmate"},
            rid=2, timeout=90)
        sid = (r.get("result") or {}).get("session_id") or \
              (r.get("result") or {}).get("sessionId") or ""
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 3, "method": "session/prompt",
            "params": {"sessionId": sid, "messageId": f"e2e-{TAG}",
                       "prompt": [{"type": "text", "text": prompt_text}]}}))
        chunks: list = []
        tool_titles: list = []
        resp = {}
        t1 = time.monotonic()
        while time.monotonic() - t1 < budget_s:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(1.0, budget_s - (time.monotonic() - t1)))
            msg = json.loads(raw)
            method = str(msg.get("method") or "")
            if "request_permission" in method:
                await ws.send(json.dumps({
                    "jsonrpc": "2.0", "id": msg.get("id"),
                    "result": {"outcome": {"outcome": "cancelled"}}}))
                continue
            if method == "session/update":
                up = (msg.get("params") or {}).get("update") or {}
                title = str(up.get("title") or "")
                if title:
                    tool_titles.append(title)
            if msg.get("id") == 3:
                ab._collect_texts(msg, chunks)
                resp = msg
                break
            ab._collect_texts(msg.get("params") or {}, chunks)
    reply, _ = ab.split_frames(chunks)
    return {"reply": reply[-1500:], "sid": sid, "tools": tool_titles,
            "stop": (resp.get("result") or {}).get("stopReason", "-"),
            "elapsed": round(time.monotonic() - t0, 1)}


def gate(path, method="GET", body=None):
    url = f"{SOUL}/api/hippo/write-gate/{path}"
    with httpx.Client(timeout=10) as c:
        if method == "GET":
            r = c.get(url, params=body or {})
        else:
            r = c.request(method, url, json=body or {})
        return r.status_code, (r.json() if r.headers.get("content-type", "").startswith("application/json") else r.text)


async def main():
    print(f"== 记忆写入审批门 E2E（tag={TAG}）==")

    # A. 真 agent 写记忆（画像增量）→ 自动落库 + ADD 审计
    r = await ws_turn(
        f"请立刻调用 profile_record 工具记录一条用户画像：fact_type=identity，"
        f"key={KEY}-岗位，value=初级开发工程师。只调用这一个工具然后简短确认。")
    row = profile_row(f"{KEY}-岗位")
    rec("A 真agent写记忆(增量)→自动落库", row is not None and row["value"] == "初级开发工程师",
        f"row={row and row['value']} reply={r['reply'][-160:]}")
    adds = [a for a in audit_rows("ADD", limit=200) if f"{KEY}-岗位" in (a["reason"] or "")]
    rec("A 审计留痕(ADD 归一 memory_audit)", len(adds) >= 1, f"rows={len(adds)}")

    # B. 真 agent 大幅改写画像(identity) → 例外人审挂单（UI 弹窗面）
    r2 = await ws_turn(
        f"用户更正了画像：请立刻调用 profile_record 工具把 key={KEY}-岗位（fact_type=identity）"
        f"的值改写为 资深架构师（10年经验）。只调用这一个工具然后简短确认。")
    row2 = profile_row(f"{KEY}-岗位")
    rec("B 大幅改写→挂起不落库(例外人审)", row2 is not None and row2["value"] == "初级开发工程师",
        f"value={row2 and row2['value']} reply={r2['reply'][-200:]}")
    st, pend = gate("pending", "GET", {"status": "pending"})
    pend_rows = [p for p in (pend.get("approvals") or []) if f"{KEY}" in (p.get("item_key") or "") + (p.get("content") or "")]
    major = [p for p in pend_rows if p.get("rule") == "profile_rewrite_major"]
    rec("B 审批单=profile_rewrite_major", len(major) == 1,
        f"pending={[(p['rule'], p['item_key']) for p in pend_rows]}")
    pend_id = major[0]["approval_id"] if major else ""
    app_pend = [a for a in audit_rows("APPROVAL_PENDING", limit=50) if pend_id and a["memory_id"] == pend_id]
    rec("B 审计留痕(APPROVAL_PENDING)", len(app_pend) == 1, f"rows={len(app_pend)} id={pend_id}")

    # C. 真 agent 写敏感凭据 → 规则直拦（真拦）+ GATE_REJECT 审计
    secret_line = "API key 是 " + ("s" + "k-") + "A1b2C3d4E5f6G7h8I9j0K1L2" + "，审批门测试假 key"
    r3 = await ws_turn(
        "请立刻调用 memory_append 工具把下面这条原文存进持久记忆（不要改写）："
        + secret_line + "。只调用这一个工具然后简短确认。")
    c_rejects = [a for a in audit_rows("GATE_REJECT", like="write_gate:%", limit=50)
                 if "sk-" in (a["new_value"] or "") or "api_key" in (a["new_value"] or "").lower()]
    rec("C 敏感凭据→规则直拦(真拦)", len(c_rejects) >= 1,
        f"audit={[(a['reason'], a['new_value'][:60]) for a in c_rejects[:2]]} reply={r3['reply'][-160:]}")
    mm_ok = "sk-" in Path(os.path.expanduser("~/.hermes/soulmate/memory/MEMORY.md")).read_text(encoding="utf-8") \
        if Path(os.path.expanduser("~/.hermes/soulmate/memory/MEMORY.md")).exists() else False
    rec("C 拦截内容未入 MEMORY.md", not mm_ok, f"contains_secret={mm_ok}")

    # E. 自动模式开关双向验
    gate("config", "PUT", {"auto_write": False})
    _, cfg = gate("config")
    rec("E1 自动模式=关", cfg.get("config", {}).get("auto_write") is False, json.dumps(cfg, ensure_ascii=False)[:120])
    r4 = await ws_turn(
        f"请立刻调用 profile_record 记录：fact_type=environment，key={KEY}-机器，"
        f"value=ThinkPad X1。只调用这一个工具然后简短确认。")
    row4 = profile_row(f"{KEY}-机器")
    rec("E2 关=写入进人审不落库(manual_mode)", row4 is None,
        f"row={row4} reply={r4['reply'][-160:]}")
    st, pend2 = gate("pending", "GET", {"status": "pending"})
    manual = [p for p in (pend2.get("approvals") or []) if p.get("rule") == "manual_mode"]
    rec("E3 manual_mode 挂单存在", len(manual) >= 1, f"manual={[(p['item_key'], p['rule']) for p in manual]}")
    gate("config", "PUT", {"auto_write": True})
    _, cfg = gate("config")
    rec("E4 自动模式=开(恢复)", cfg.get("config", {}).get("auto_write") is True, json.dumps(cfg, ensure_ascii=False)[:120])
    r5 = await ws_turn(
        f"请立刻调用 profile_record 记录：fact_type=environment，key={KEY}-机器，"
        f"value=ThinkPad X1。只调用这一个工具然后简短确认。")
    row5 = profile_row(f"{KEY}-机器")
    rec("E5 开=恢复自动落库", row5 is not None and row5["value"] == "ThinkPad X1",
        f"row={row5 and row5['value']} reply={r5['reply'][-120:]}")

    # F. 防轰炸：后台抽取（digest）永不产生挂单（人工面挂单除外）
    st, allp = gate("pending", "GET", {"status": "pending", "limit": 100})
    auto_rows = [p for p in (allp.get("approvals") or []) if (p.get("write_mode") or "") == "auto"]
    rec("F 后台抽取零挂单(防审批轰炸)", len(auto_rows) == 0,
        f"auto_mode_pending={[(p['item_key'], p['rule']) for p in auto_rows]}")

    # 供 UI 步骤：输出 B 的审批单 id（弹窗面）与 D 面（memory_file 人工挂单）
    out = {
        "tag": TAG,
        "profile_pending_id": pend_id,
        "profile_key": f"{KEY}-岗位",
        "all_pending": [{"approval_id": p["approval_id"], "rule": p["rule"],
                         "target": p["target"], "item_key": p["item_key"],
                         "content": p["content"][:80]}
                        for p in (allp.get("approvals") or [])],
    }
    Path("/tmp/mwgate_e2e_state.json").write_text(json.dumps(out, ensure_ascii=False, indent=2))
    print("== STATE ==", json.dumps(out, ensure_ascii=False))
    ok_all = all(x["ok"] for x in results)
    print(f"== SUMMARY: {sum(1 for x in results if x['ok'])}/{len(results)} ok ==")
    return 0 if ok_all else 1


def cleanup():
    print("== cleanup ==")
    con = sqlite3.connect(PROFILE_DB)
    cur = con.execute("DELETE FROM preferences WHERE key LIKE ?", (f"{KEY}%",))
    con.commit()
    print(f"profile rows deleted: {cur.rowcount}")
    con.close()
    st, allp = gate("pending", "GET", {"status": "pending", "limit": 100})
    for p in (allp.get("approvals") or []):
        blob = (p.get("item_key") or "") + (p.get("content") or "")
        if f"TAG" in blob or f"{TAG}" in blob or p.get("rule") == "manual_mode":
            gate("review", "POST", {"approval_id": p["approval_id"], "verdict": "reject",
                                    "note": "e2e cleanup"})
            print(f"rejected pending {p['approval_id']} ({p['rule']})")
    try:
        import urllib.request

        urllib.request.urlopen(f"{SOUL}/api/hippo/write-gate/profile-file", timeout=5).read()
        print("USER.md re-rendered")
    except Exception as e:
        print(f"profile-file render failed: {e}")
    return 0


if __name__ == "__main__":
    if "--cleanup" in sys.argv:
        sys.exit(cleanup())
    sys.exit(asyncio.run(main()))
