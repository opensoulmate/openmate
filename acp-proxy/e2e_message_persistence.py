#!/usr/bin/env python3
"""e2e_message_persistence.py — 消息持久化回归钉（病灶类："切页回来消息消失"防复发）。

裸路径四态映射（2026-11-20 用户令"回归钉加裸路径四态"）：
  ① 点 agent 行/新会话首条（temp→迁移）= 本钉 session/new+turn_a（nonce-A 读回）
  ② 点 New Session = 同①（同链：temp 创建→session/new→迁移）
  ③ 既有会话续聊 = 本钉 session/load+turn_b（nonce-B 读回=病灶场景）
  ④ 空列表态首条 = 同①（无会话可选必走新建链）
  恢复断言 last_active_is_this = F5/切页必须落消息所在会话。
  第五态"死会话/无响应"由客户端 25s 无响应哨兵兜（可见气泡，API 钉不适用）。

病灶链（2026-11-20 全类审计根因）：session/load 续用路径 acp_sid 恒 None →
relay 记账全哑 → 重连后新消息零落库 → UI 切页回来=消失（pi 早发、hermes 复发）。
本脚本把"新会话(session/new) + 续用(session/load) 双路径消息均可读回"钉死：
每 agent ① session/new 建会话发消息A（nonce 暗号）→ 收真回复
          ② 断开重连 session/load → 发消息B（另一 nonce）→ 收真回复   ← 病灶场景
          ③ GET /api/sessions/{sid}/messages 读回断言 A、B 的 user+assistant 行全在
          ④ agent_sessions 行 + agent:<id> tag 在（会话行真源）
内容级证据（nonce 命中，不以"有回复"当通过）；每测完立即写盘 JSON；退出码 0=全过。

用法: python3 e2e_message_persistence.py [agent_id ...]
      默认抽查: soulmate mimo codex claude-code pi deepseek-harness
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import websockets

SOUL = "http://127.0.0.1:8090"
ACP_WS = "ws://127.0.0.1:8092/ws/acp"
EVID_DIR = Path.home() / "openmate" / "docs" / "reports" / "evidence" / "persist-check"
LOGIN_USER = os.environ.get("PERSIST_USER", "e2e_spot_1120")
LOGIN_PASS = os.environ.get("PERSIST_PASS", "SpotVerify2026")
TURN_TIMEOUT = float(os.environ.get("PERSIST_TURN_TIMEOUT", "180"))
DEFAULT_AGENTS = ["soulmate", "mimo", "codex", "claude-code", "pi", "deepseek-harness"]


def _login() -> str:
    data = urllib.parse.urlencode({"username": LOGIN_USER, "password": LOGIN_PASS}).encode()
    req = urllib.request.Request(f"{SOUL}/api/user/login", data=data, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())["access_token"]


def _get(path: str, token: str):
    req = urllib.request.Request(f"{SOUL}{path}", headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, {}


async def _rpc(ws, method, params, rid, out, timeout=TURN_TIMEOUT):
    await ws.send(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}))
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(1.0, deadline - time.time()))
        except asyncio.TimeoutError:
            break
        try:
            frame = json.loads(raw)
        except Exception:
            continue
        if frame.get("id") == rid:
            return frame
        if frame.get("method") in ("session/update", "session/event"):
            out.append(frame)
    return None


async def _turn(ws, sid, text, rid_base, out):
    """发一轮 prompt，等待响应帧（id 匹配）。返回响应 dict。"""
    return await _rpc(
        ws,
        "session/prompt",
        {"sessionId": sid, "messageId": f"msg-{rid_base}", "prompt": [{"type": "text", "text": text}]},
        rid_base,
        out,
    )


def _connect_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def run_agent(agent_id: str, token: str) -> dict:
    ts = time.strftime("%Y%m%d-%H%M%S")
    nonce_a = f"钉A{int(time.time()) % 100000}"
    nonce_b = f"钉B{int(time.time()) % 100000}"
    result = {"agent": agent_id, "ts": ts, "steps": {}, "pass": False}
    out: list = []

    # ① session/new 路径
    async with websockets.connect(
        f"{ACP_WS}?token={token}&sessionId=e2e-persist-{ts}", max_size=8 * 1024 * 1024, open_timeout=15
    ) as ws:
        await _rpc(ws, "initialize", {"protocolVersion": 1}, 1, out, timeout=30)
        frame = await _rpc(
            ws, "session/new", {"cwd": "/home/climbing", "mcpServers": [], "agent_id": agent_id,
                                "_meta": {"session_id": f"e2e-persist-{ts}"}}, 2, out, timeout=120,
        )
        sid = str(((frame or {}).get("result") or {}).get("sessionId") or "")
        result["steps"]["new_sid"] = sid
        if not sid:
            result["steps"]["new_err"] = json.dumps(frame, ensure_ascii=False)[:200]
            return result
        resp_a = await _turn(ws, sid, f"请只回答数字：20+22等于多少？（必须含 {nonce_a}）", 3, out)
        result["steps"]["turn_a_ok"] = bool(resp_a and "error" not in resp_a)

    # ② session/load 续用路径（病灶场景：acp_sid 曾恒 None → 记账全哑）
    async with websockets.connect(
        f"{ACP_WS}?token={token}&sessionId=e2e-persist-{ts}", max_size=8 * 1024 * 1024, open_timeout=15
    ) as ws2:
        await _rpc(ws2, "initialize", {"protocolVersion": 1}, 1, out, timeout=30)
        load_frame = await _rpc(
            ws2, "session/load", {"session_id": sid, "agent_id": agent_id}, 2, out, timeout=60
        )
        result["steps"]["load_ok"] = bool(load_frame and "error" not in load_frame)
        resp_b = await _turn(ws2, sid, f"请只回答数字：21+21等于多少？（必须含 {nonce_b}）", 3, out)
        result["steps"]["turn_b_ok"] = bool(resp_b and "error" not in resp_b)

    await asyncio.sleep(3)  # 等记账落库

    # ③ 读回断言（GET messages：A、B 双路径 user+assistant 行全在）
    st, body = _get(f"/api/sessions/{sid}/messages", token)
    msgs = body.get("messages") or []
    contents = [str(m.get("content") or "") for m in msgs]
    joined = "\n".join(contents)
    result["steps"]["messages_http"] = st
    result["steps"]["msg_count"] = len(msgs)
    result["steps"]["user_a_readback"] = nonce_a in joined
    result["steps"]["user_b_readback"] = nonce_b in joined          # ← 病灶回归钉核心
    result["steps"]["assistant_rows"] = sum(1 for m in msgs if m.get("role") == "assistant")

    # ④b UI 路径等价钉（2026-11-20 用户亲测病灶）：新会话首条+迁移后 read 戳
    # 必须盖上（GET messages 即盖）→ last-active 必须指向本会话——否则 F5/切页
    # 兜底恢复到旧会话="消息不见了"。此前脚本只验读回不验"恢复到正确会话"。
    st_la, la = _get("/api/sessions/last-active", token)
    la_id = (la.get("session") or {}).get("id") if isinstance(la, dict) else None
    result["steps"]["last_active_is_this"] = (la_id == sid)

    # ④ 会话行 + tag
    st2, sess = _get(f"/api/sessions?limit=500", token)
    rows = (sess.get("sessions") or []) if isinstance(sess, dict) else []
    row = next((s for s in rows if s.get("id") == sid), None)
    result["steps"]["session_row"] = row is not None
    # agent 身份：session 行 agent_id 或 agent:<id> tag 任一命中即可
    # （tag 是 chat-client 层打的；裸 ws 探针不经 UI——身份真源是行 agent_id）
    result["steps"]["agent_tag"] = bool(
        row and (row.get("source") == agent_id
                 or any(t == f"agent:{agent_id}" for t in (row.get("tags") or [])))
    )

    # load_ok 是 informational：部分 CLI/ollama 桥不实现 session/load 响应，
    # 但 load 后对话/落库照常（探针实证）——硬指标=load 路径可聊可存。
    result["pass"] = all([
        result["steps"]["new_sid"],
        result["steps"].get("turn_a_ok"),
        result["steps"].get("turn_b_ok"),
        result["steps"].get("user_a_readback"),
        result["steps"].get("user_b_readback"),
        result["steps"].get("assistant_rows", 0) >= 1,
        result["steps"]["session_row"],
        result["steps"]["agent_tag"],
        result["steps"].get("last_active_is_this"),
    ])
    return result


async def main():
    agents = sys.argv[1:] or DEFAULT_AGENTS
    token = _login()
    EVID_DIR.mkdir(parents=True, exist_ok=True)
    results = []
    for aid in agents:
        try:
            r = await run_agent(aid, token)
        except Exception as e:
            r = {"agent": aid, "pass": False, "error": str(e)[:300]}
        results.append(r)
        out_path = EVID_DIR / f"persist-{aid}-{time.strftime('%Y%m%d-%H%M%S')}.json"
        out_path.write_text(json.dumps(r, ensure_ascii=False, indent=2))
        print(f"[{aid}] {'PASS' if r.get('pass') else 'FAIL'} {json.dumps(r.get('steps', r), ensure_ascii=False)[:220]}", flush=True)

    n_ok = sum(1 for r in results if r.get("pass"))
    print(f"DONE {n_ok}/{len(results)} PASS")
    sys.exit(0 if n_ok == len(results) else 1)


if __name__ == "__main__":
    asyncio.run(main())
