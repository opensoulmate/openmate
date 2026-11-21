#!/usr/bin/env python3
"""e2e_reopen_no_regen.py — "查看历史触发重复回复"活体复现/复验钉（2026-11-21 用户报障）。

铁律：查看/打开会话=纯只读历史，绝不触发生成。
复现口径（用户原话）："发消息→不等回复切走→回来打开→看是否重复回复"：
  ① 新会话发 prompt（nonce）→ 不等回复立刻关 WS（切走，回合中途脱窗）
  ② 等回合后台完成（回复应由服务端落库）
  ③ 重新打开（新 WS + session/load）——不发任何 prompt——观察 30s：
     若此连接上冒出 agent_message_chunk / 生成流 = 打开触发生成（bug）
  ④ GET /api/sessions/{sid}/messages：assistant 回复行数必须恰 = 1
  ⑤ 再打开 N-1 次（每轮只 session/load）→ assistant 行数恒 = 1（回归钉）
用法: python3 e2e_reopen_no_regen.py [agent_id] [opens]
退出码: 0=打开零生成且回复恒1  1=复现/回归失败
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import websockets

HOME = Path.home()
SOUL = "http://127.0.0.1:8090"
ACP_WS = "ws://127.0.0.1:8092/ws/acp"
EVID_DIR = HOME / "openmate" / "docs" / "reports" / "evidence" / "reopen-no-regen"
LOGIN_USER = os.environ.get("DEEP_USER", "e2e_spot_1120")
LOGIN_PASS = os.environ.get("DEEP_PASS", "SpotVerify2026")
OBSERVE_S = float(os.environ.get("REOPEN_OBSERVE_S", "30"))
WAIT_TURN_S = float(os.environ.get("REOPEN_WAIT_TURN_S", "60"))

results: list[dict] = []
OUT_PATH: Path | None = None


def record(name: str, status: str, detail: str, evidence: dict | None = None) -> None:
    results.append({"name": name, "status": status, "detail": detail,
                    "evidence": evidence or {}})
    print(f"[{status.upper():7s}] {name}: {detail}", flush=True)
    if OUT_PATH:
        OUT_PATH.write_text(json.dumps({"tests": results, "finished": False},
                                       ensure_ascii=False, indent=2), encoding="utf-8")


def login() -> str:
    body = urllib.parse.urlencode({"username": LOGIN_USER, "password": LOGIN_PASS}).encode()
    req = urllib.request.Request(f"{SOUL}/api/user/login", data=body, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())["access_token"]


def api_get(path: str, token: str):
    req = urllib.request.Request(f"{SOUL}{path}", headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


async def _init_ws(token: str, sid_key: str | None = None):
    uri = f"{ACP_WS}?token={token}"
    if sid_key:
        uri += f"&sessionId={urllib.parse.quote(sid_key)}"  # UI 同款：会话注册键
    ws = await websockets.connect(uri, max_size=20_000_000,
                                  ping_interval=20, ping_timeout=60, open_timeout=30)
    await ws.send(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                              "params": {"protocolVersion": 1}}))
    t0 = time.time()
    while time.time() - t0 < 60:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=60))
        if m.get("id") == 1:
            break
    return ws


async def run(agent: str, opens: int) -> int:
    global OUT_PATH
    EVID_DIR.mkdir(parents=True, exist_ok=True)
    OUT_PATH = EVID_DIR / f"reopen-{agent}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    token = login()
    nonce = f"钉开{int(time.time()) % 100000}"

    # ① 发消息不等回复立刻切走
    key_a = f"reopenA-{int(time.time())}"
    ws = await _init_ws(token, key_a)
    await ws.send(json.dumps({
        "jsonrpc": "2.0", "id": 2, "method": "session/new",
        "params": {"cwd": str(HOME), "mcpServers": [], "agent_id": agent,
                   "_meta": {"session_id": key_a}}}))
    sid = ""
    t0 = time.time()
    while time.time() - t0 < 120:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=120))
        if m.get("id") == 2:
            sid = str(((m.get("result") or {})).get("sessionId") or "")
            break
    if not sid:
        record("session/new", "fail", f"agent={agent} 未取得 sessionId")
        return 1
    await ws.send(json.dumps({
        "jsonrpc": "2.0", "id": 101, "method": "session/prompt",
        "params": {"sessionId": sid, "messageId": f"reopen-{nonce}",
                   "prompt": [{"type": "text",
                               "text": f"请写一篇120字的散文《晚风》，要写满120字。（内部标记 {nonce}）"}]}}))
    await asyncio.sleep(1.0)  # 不等回复——回合已发出即切走
    await ws.close()
    record("① 发消息不等回复切走", "pass", f"sessionId={sid} nonce={nonce}")

    # ② 后台回合完成等待
    await asyncio.sleep(WAIT_TURN_S)

    # ③④⑤ 打开 N 次（只 session/load，不发 prompt），每次观察是否冒出生成流
    regen_frames_total = 0
    for i in range(1, opens + 1):
        wsN = await _init_ws(token, key_a)
        gen_frames: list[str] = []
        await wsN.send(json.dumps({
            "jsonrpc": "2.0", "id": 2, "method": "session/load",
            "params": {"session_id": sid, "agent_id": agent}}))
        t0 = time.time()
        load_ok = None
        while time.time() - t0 < OBSERVE_S:
            try:
                raw = await asyncio.wait_for(wsN.recv(), timeout=max(1.0, OBSERVE_S - (time.time() - t0)))
            except asyncio.TimeoutError:
                break
            try:
                m = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if m.get("id") == 2 and ("result" in m or "error" in m):
                load_ok = "result" in m
            u = (m.get("params") or {}).get("update") or {}
            su = str(u.get("sessionUpdate") or "")
            # 只算内容类帧（chrome 类 available_commands_update 等不算生成）
            if su in ("agent_message_chunk", "agent_message", "agent_thought_chunk",
                      "agent_thought", "user_message_chunk", "tool_call", "tool_call_update"):
                gen_frames.append(su or str(m.get("method")))
        regen_frames_total += len(gen_frames)
        record(f"打开#{i} 观察{OBSERVE_S:.0f}s 零生成",
               "pass" if not gen_frames else "fail",
               f"session/load={'ok' if load_ok else 'err'}，生成类帧={len(gen_frames)} {gen_frames[:5]}")
        await wsN.close()
        await asyncio.sleep(2.0)

    # ④ 回复计数：assistant 行（≥30字=真回复）必须恰 1
    body = api_get(f"/api/sessions/{sid}/messages", token)
    msgs = body.get("messages") or []
    users = [m for m in msgs if m.get("role") == "user" and nonce in str(m.get("content") or "")]
    assistants = [m for m in msgs if m.get("role") == "assistant"
                  and len(str(m.get("content") or "").strip()) >= 30]
    cnt = len(assistants)
    record("④ 回复恰1（历史=历史）", "pass" if cnt == 1 else "fail",
           f"user行={len(users)} assistant真回复行={cnt}（重复回复=2+）",
           {"assistant_lens": [len(str(m.get('content') or '')) for m in assistants],
            "msg_count": len(msgs)})

    # ⑥ 中途回合重开（切走后回合仍在跑时回来）：续流必须照常（铁律只杀历史回放，
    #    不许误杀活流）+ 回复仍恰 1
    key_b = f"reopenB-{int(time.time())}"
    wsB = await _init_ws(token, key_b)
    await wsB.send(json.dumps({
        "jsonrpc": "2.0", "id": 2, "method": "session/new",
        "params": {"cwd": str(HOME), "mcpServers": [], "agent_id": agent,
                   "_meta": {"session_id": key_b}}}))
    sid_b = ""
    t0 = time.time()
    while time.time() - t0 < 120:
        m = json.loads(await asyncio.wait_for(wsB.recv(), timeout=120))
        if m.get("id") == 2:
            sid_b = str(((m.get("result") or {})).get("sessionId") or "")
            break
    nonce_b = f"钉续{int(time.time()) % 100000}"
    await wsB.send(json.dumps({
        "jsonrpc": "2.0", "id": 101, "method": "session/prompt",
        "params": {"sessionId": sid_b, "messageId": f"reopen-{nonce_b}",
                   "prompt": [{"type": "text",
                               "text": f"请写一篇300字的散文《晨雾》，要写满300字。（内部标记 {nonce_b}）"}]}}))
    await asyncio.sleep(2.0)   # 回合进行中
    await wsB.close()          # 切走
    await asyncio.sleep(3.0)   # 回合仍在后台跑
    wsB2 = await _init_ws(token, key_b)   # 回来打开（重连观察窗=续流）
    live_chunks = 0
    await wsB2.send(json.dumps({
        "jsonrpc": "2.0", "id": 2, "method": "session/load",
        "params": {"session_id": sid_b, "agent_id": agent}}))
    t0 = time.time()
    while time.time() - t0 < OBSERVE_S:
        try:
            raw = await asyncio.wait_for(wsB2.recv(), timeout=max(1.0, OBSERVE_S - (time.time() - t0)))
        except asyncio.TimeoutError:
            break
        try:
            m = json.loads(raw)
        except json.JSONDecodeError:
            continue
        u = (m.get("params") or {}).get("update") or {}
        if str(u.get("sessionUpdate") or "") in ("agent_message_chunk", "agent_message"):
            live_chunks += 1
    await wsB2.close()
    await asyncio.sleep(30.0)  # 等回合彻底收口再点数（长文可能超观察窗）
    body_b = api_get(f"/api/sessions/{sid_b}/messages", token)
    msgs_b = body_b.get("messages") or []
    asst_b = [m for m in msgs_b if m.get("role") == "assistant"
              and len(str(m.get("content") or "").strip()) >= 30]
    record("⑥ 中途回合重开续流+恰1",
           "pass" if (live_chunks > 0 and len(asst_b) == 1) else "fail",
           f"重连后续流chunk={live_chunks}（活流被误杀=0），assistant行={len(asst_b)}")

    bad = [t for t in results if t["status"] == "fail"]
    if OUT_PATH:
        OUT_PATH.write_text(json.dumps({"agent": agent, "opens": opens, "tests": results,
                                        "finished": True, "bad": len(bad)},
                                       ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n== reopen-no-regen {agent}: {len(results)-len(bad)}/{len(results)} 过，证据 {OUT_PATH} ==")
    return 1 if bad else 0


def main() -> int:
    agent = sys.argv[1] if len(sys.argv) > 1 else "opencode"
    opens = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    return asyncio.run(run(agent, opens))


if __name__ == "__main__":
    sys.exit(main())
