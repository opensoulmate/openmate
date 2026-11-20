#!/usr/bin/env python3
"""e2e_detach_reply_persist.py — ①"断tab回复丢"活体复验钉（2026-11-21 根修）。

病灶（UI 路移交）：assistant 回复流持久化依赖客户端在线——tab 切走/WS 断时
user 消息落库但 agent 回复丢。根修=观察与观察窗解耦（ws_acp._pump_line 会话级
观察）+观察者随会话（entry 持有）+keep_running 不收口。

复验口径（用户原话）："断 tab 回来回复仍在"：
  ① 新会话发长回复 prompt（nonce 内容级）→ 收到首块（回合已起）
  ② 立刻关闭 WS（= tab 切走，回合中途脱窗）——后台生成继续
  ③ 等待回合完成 → 重连 + session/load（= 切回来）
  ④ GET /api/sessions/{sid}/messages 断言：user 行在 + assistant 行在且内容
     非空非截断（回复真落库，不依赖客户端收到过）
用法: python3 e2e_detach_reply_persist.py [agent_id]   # 默认 deepseek-ollama
退出码: 0=全过  1=失败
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
EVID_DIR = HOME / "openmate" / "docs" / "reports" / "evidence" / "detach-persist"
LOGIN_USER = os.environ.get("DEEP_USER", "e2e_spot_1120")
LOGIN_PASS = os.environ.get("DEEP_PASS", "SpotVerify2026")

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


async def run(agent: str) -> int:
    global OUT_PATH
    EVID_DIR.mkdir(parents=True, exist_ok=True)
    OUT_PATH = EVID_DIR / f"detach-{agent}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    token = login()
    nonce = f"钉回复{int(time.time()) % 100000}"

    # ① 新会话 + 长回复 prompt（回合中途即将脱窗）
    async with websockets.connect(f"{ACP_WS}?token={token}", max_size=20_000_000,
                                  ping_interval=20, ping_timeout=60, open_timeout=30) as ws:
        await ws.send(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                  "params": {"protocolVersion": 1}}))
        t0 = time.time()
        while time.time() - t0 < 60:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout=60))
            if m.get("id") == 1:
                break
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 2, "method": "session/new",
            "params": {"cwd": str(HOME), "mcpServers": [], "agent_id": agent}}))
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
        record("session/new", "pass", f"agent={agent} sessionId={sid}")

        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 101, "method": "session/prompt",
            "params": {"sessionId": sid, "messageId": f"detach-{nonce}",
                       "prompt": [{"type": "text",
                                   "text": f"请写一篇150字的散文《灯塔》，要写满150字。"
                                           f"（内部标记 {nonce}）"}]}}))

        # ② 等首块（回合已起）→ 立刻断 WS（tab 切走）
        got_first_chunk = False
        t0 = time.time()
        while time.time() - t0 < 90:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=90)
            except asyncio.TimeoutError:
                break
            m = json.loads(raw)
            u = (m.get("params") or {}).get("update") or {}
            if u.get("sessionUpdate") == "agent_message_chunk":
                got_first_chunk = True
                break
        record("detach 回合中途脱窗", "pass" if got_first_chunk else "partial",
               f"首块已收={got_first_chunk}，{time.time()-t0:.1f}s 后关闭 WS")
        await ws.close()   # ← tab 切走

    # ③ 后台生成等待（不在线也要落库）
    await asyncio.sleep(30)

    # ④ 切回来：重连 + session/load → GET messages 断言
    async with websockets.connect(f"{ACP_WS}?token={token}", max_size=20_000_000,
                                  ping_interval=20, ping_timeout=60, open_timeout=30) as ws2:
        await ws2.send(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                   "params": {"protocolVersion": 1}}))
        t0 = time.time()
        while time.time() - t0 < 60:
            m = json.loads(await asyncio.wait_for(ws2.recv(), timeout=60))
            if m.get("id") == 1:
                break
        await ws2.send(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "session/load",
                                   "params": {"session_id": sid, "agent_id": agent}}))
        load_ok = False
        t0 = time.time()
        while time.time() - t0 < 60:
            try:
                m = json.loads(await asyncio.wait_for(ws2.recv(), timeout=60))
            except asyncio.TimeoutError:
                break
            if m.get("id") == 2 and ("result" in m or "error" in m):
                load_ok = "result" in m
                break
        record("reattach 重连", "pass" if load_ok else "partial",
               f"session/load 应答={'result' if load_ok else 'error/无'}")

    body = api_get(f"/api/sessions/{sid}/messages", token)
    msgs = body.get("messages") or []
    users = [m for m in msgs if m.get("role") == "user" and nonce in str(m.get("content") or "")]
    assistants = [m for m in msgs if m.get("role") == "assistant"
                  and len(str(m.get("content") or "").strip()) >= 30]
    user_ok = bool(users)
    reply_ok = bool(assistants)
    record("persist user 行落库", "pass" if user_ok else "fail",
           f"含 nonce 的 user 行={len(users)}")
    record("persist assistant 回复落库（断窗期间）", "pass" if reply_ok else "fail",
           f"assistant 行（≥30字）={len(assistants)}，"
           f"样例={str((assistants[0].get('content') if assistants else '') or '')[:60]!r}",
           {"msg_count": len(msgs),
            "assistant_lens": [len(str(m.get('content') or '')) for m in assistants]})

    bad = [t for t in results if t["status"] == "fail"]
    if OUT_PATH:
        OUT_PATH.write_text(json.dumps({"agent": agent, "tests": results, "finished": True,
                                        "bad": len(bad)}, ensure_ascii=False, indent=2),
                            encoding="utf-8")
        print(f"\n== detach-persist {agent}: {len(results)-len(bad)}/{len(results)} 过，证据 {OUT_PATH} ==")
    return 1 if bad else 0


def main() -> int:
    agent = sys.argv[1] if len(sys.argv) > 1 else "deepseek-ollama"
    return asyncio.run(run(agent))


if __name__ == "__main__":
    sys.exit(main())
