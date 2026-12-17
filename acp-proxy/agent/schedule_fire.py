"""日程到点触发执行体（schedule pass）—— 归一 WakeupExecutor 执行链，不造平行调度器。

链路（2026-12-17 右面板常驻日程 + agent 关联）：
  opensoul /api/schedule 族（schedule_items 存储，due/claim/fire-result 与
  /api/will/wakeup 同契约 CAS）→ WakeupExecutor 同一轮询循环的 schedule pass
  → 领取后按绑定 agent 点火一个回合：
    - soulmate（缺省）：无客户端 SoulMateAgent 回合（wakeup 同款机械：turn 归因
      锚点 / LLM 级失败判定 / 零输出判定 / turn_origin=schedule 经 wakeup_relay
      实时补推给正连该会话的前端）；
    - 其他注册 agent：无头 ACP WS 回合（ws_acp 通用桥 session/load+session/prompt，
      同 chat-client 语义；输出由 ws_acp 落 agent_messages 单一真源）。
  → POST /api/schedule/fire-result 回执（失败释放重试 / 上限 EXHAUSTED 留痕）。

动作类型（用户令）：提醒 remind=到点 agent 主动往会话发提醒；代办 delegate=到点
agent 直接代用户处理并汇报结果——prompt 语义不同，执行链同一套。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import uuid

logger = logging.getLogger("acp-proxy.schedule_fire")

# 日程回合出身标记（wakeup_relay 实时推送面 + 展示面识别单一真源）
SCHEDULE_TURN_ORIGIN = "schedule"
SCHEDULE_PROMPT_MARKER = "⏰ [日程"

_ACP_WS_URL = os.environ.get("ACP_WS_URL", "ws://127.0.0.1:8092/ws/acp")
_TURN_COLLECT_TIMEOUT_S = float(os.environ.get("SCHEDULE_TURN_TIMEOUT_S", "600"))


def build_schedule_prompt(event: dict) -> str:
    """日程回合 prompt——显式声明自动回合（非用户消息），按动作类型给语义。

    remind=只发提醒（不执行无关大动作）；delegate=真的代用户处理并汇报结果。
    """
    title = str((event or {}).get("title") or "（无标题）")
    note = str((event or {}).get("note") or "").strip()
    start_at = str((event or {}).get("start_at") or "")
    action = str((event or {}).get("action_type") or "remind")
    note_line = f"备注：{note}\n" if note else ""
    head = (
        f"{SCHEDULE_PROMPT_MARKER}｜系统自动回合，非用户消息]\n"
        f"日程事项：{title}\n{note_line}"
        f"计划时间：{start_at}\n"
    )
    if action == "delegate":
        return (
            head
            + "这是「代办」日程：请直接代用户处理该事项（用你的工具真的去执行处理动作，"
            "不要只说不做），完成后向用户汇报处理结果；若确实无法处理，如实说明原因。"
        )
    return (
        head
        + "这是「提醒」日程：请以日程提醒的口吻向用户发出这条提醒（时间+事项，简洁一条），"
        "不要执行与提醒无关的大动作。"
    )


def _mint_ws_token(user_id: str) -> str:
    """给无头 ACP WS 回合铸 10 分钟 JWT（与 soulmate_agent._mint 同一密钥链）。"""
    import datetime as _dt

    import jwt as _jwt

    secret = (
        os.getenv("JWT_SECRET") or _opensoul_env_secret() or "openmate-jwt-secret"
    )
    now = _dt.datetime.now(_dt.timezone.utc)
    payload = {
        "sub": str(user_id),
        "role": "user",
        "iat": now,
        "exp": now + _dt.timedelta(minutes=10),
    }
    return _jwt.encode(payload, secret, algorithm="HS256")


def _opensoul_env_secret() -> str:
    """opensoul/.env 的 JWT_SECRET（与 soulmate_agent._opensoul_env 同源读法）。"""
    root = os.environ.get("OPENSOUL_ROOT", "/home/climbing/opensoul")
    try:
        for line in open(os.path.join(root, ".env"), encoding="utf-8"):
            line = line.strip()
            if line.startswith("JWT_SECRET="):
                return line.split("=", 1)[1].strip().strip("'\"")
    except Exception:
        pass
    return ""


async def _schedule_soulmate_fire(event: dict) -> dict:
    """soulmate 绑定：无客户端 SoulMateAgent 跑一个日程回合（wakeup 同款判定链）。"""
    from agent.wakeup_executor import (
        _get_headless_agent,
        _has_turn_output,
        _llm_failure_reply,
        _max_assistant_id,
    )

    agent = _get_headless_agent()
    sid = str(event.get("session_id") or "")
    pre_id = _max_assistant_id(agent, sid)
    agent.set_turn_origin(sid, SCHEDULE_TURN_ORIGIN)
    try:
        resp = await agent.prompt(
            [{"type": "text", "text": build_schedule_prompt(event)}],
            sid,
        )
    finally:
        agent.clear_turn_origin(sid)
    stop_reason = str(getattr(resp, "stop_reason", "") or "")
    if stop_reason == "refusal":
        raise RuntimeError(
            "日程回合被拒：会话在服务端不存在（memory+DB均未找到），拒绝给消失的会话造回合"
        )
    bad = _llm_failure_reply(agent, sid, pre_id)
    if bad:
        raise RuntimeError("日程回合LLM级失败（按失败重试不假装成功）: " + bad)
    if _has_turn_output(agent, sid, pre_id) is False:
        raise RuntimeError("日程回合零输出（未落库任何非空assistant输出）——按失败重试不假装成功")
    return {"channel": "soulmate-headless", "stop_reason": stop_reason}


async def _schedule_acp_ws_fire(event: dict) -> dict:
    """非 soulmate 绑定：无头 ACP WS 回合（ws_acp 通用桥，session/load 续用语义）。

    与 chat-client 同线协议：initialize → session/load{session_id, agent_id} →
    session/prompt；逐块收 agent_message_chunk，回合无输出=失败可见（禁假装成功）。
    """
    import websockets

    sid = str(event.get("session_id") or "")
    agent_id = str(event.get("agent_id") or "").strip()
    if not sid or not agent_id:
        raise RuntimeError("日程未绑定会话/agent——不执行（禁凭空造会话）")
    token = _mint_ws_token(str(event.get("user_id") or "system"))
    url = f"{_ACP_WS_URL}?token={token}"
    chunks: list[str] = []
    prompt_text = build_schedule_prompt(event)

    async with websockets.connect(url, max_size=8 * 1024 * 1024, open_timeout=15) as ws:

        async def _send(obj: dict) -> None:
            await ws.send(json.dumps(obj, ensure_ascii=False))

        async def _wait_result(req_id: int) -> dict:
            deadline = asyncio.get_event_loop().time() + _TURN_COLLECT_TIMEOUT_S
            while True:
                remaining = deadline - asyncio.get_event_loop().time()
                if remaining <= 0:
                    raise RuntimeError(f"ACP WS 回合超时（id={req_id} 无应答）")
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=remaining))
                if msg.get("id") == req_id and "error" in msg:
                    raise RuntimeError(
                        f"ACP WS 应答错误（id={req_id}）: {msg['error']}"
                    )
                if msg.get("id") == req_id:
                    return msg.get("result") or {}
                _collect_chunk(msg, chunks)

        await _send(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": 1}}
        )
        await _wait_result(1)
        await _send(
            {"jsonrpc": "2.0", "id": 2, "method": "session/load",
             "params": {"session_id": sid, "agent_id": agent_id}}
        )
        await _wait_result(2)
        await _send(
            {"jsonrpc": "2.0", "id": 3, "method": "session/prompt",
             "params": {"sessionId": sid, "messageId": str(uuid.uuid4()),
                        "prompt": [{"type": "text", "text": prompt_text}]}}
        )
        result = await _wait_result(3)
        # 3 号应答到来后仍可能有尾块，短暂再排空一轮（不阻塞过久）
        try:
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
                _collect_chunk(msg, chunks)
        except Exception:
            pass

    text = "".join(chunks).strip()
    if not text:
        raise RuntimeError("日程回合零输出（ACP WS 回合无任何 agent 输出）——按失败重试不假装成功")
    return {
        "channel": "acp-ws",
        "stop_reason": str(result.get("stopReason") or ""),
    }


def _collect_chunk(msg: dict, chunks: list[str]) -> None:
    """session/update 帧 → agent_message_chunk 文本收集（ai_groups 同款线协议）。"""
    if msg.get("method") != "session/update":
        return
    update = (msg.get("params") or {}).get("update") or {}
    if update.get("sessionUpdate") != "agent_message_chunk":
        return
    content = update.get("content") or {}
    text = content.get("text")
    if isinstance(text, str):
        chunks.append(text)


async def default_schedule_fire(event: dict) -> dict:
    """按绑定 agent 分发日程回合（soulmate=进程内无客户端；其余=无头 ACP WS）。"""
    agent_id = str((event or {}).get("agent_id") or "").strip()
    if agent_id in ("", "soulmate"):
        return await _schedule_soulmate_fire(event)
    return await _schedule_acp_ws_fire(event)
