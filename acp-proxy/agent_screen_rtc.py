"""Agent Screen WebRTC 信令中继（远程真浏览器视频流 + DataChannel 输入回传的配对面）。

架构定案（用户令 2026-12-25）：浏览器同款视频管线（WebRTC），不是传图——
画面源（webviewCapture/capturePage 帧）→canvas→captureStream(30fps)→RTCPeerConnection
视频轨（H.264/VP8 硬编码，10-20Mbps 内网拉满）；输入（点击/真键鼠/滚轮）走 DataChannel
回传（同连接，禁 HTTP 往返）；观看端=<video> 硬解。旧 2fps PNG 拉帧只留作兜底快照模式。

本模块只做**信令中继**（SDP offer/answer + ICE 在 viewer ⇄ app 之间转发），媒体/输入
全程 P2P（NetBird 直连 IP，host candidate 即可达）——纯自研，零 ffmpeg/SFU 外部件
（WebRTC=Chromium 内置 API）。媒体字节不经本进程、不落盘、不记录。

WS 契约（/ws/agent-screen）：
  client→server: {"type":"hello","role":"app"|"viewer"}
                 {"type":"signal","signal":{...}}                    (viewer→app)
                 {"type":"signal","to":"<sid>","signal":{...}}       (app→viewer)
  server→viewer: {"type":"hello-ok","sid":"v-N"} | {"type":"signal","signal":{...}}
                 {"type":"app-ready"} | {"type":"error","error":...}
  server→app:    {"type":"hello-ok"} | {"type":"signal","from":"v-N","signal":{...}}
                 {"type":"viewer-joined","from":"v-N"} | {"type":"viewer-left","from":"v-N"}

串流边界（与 browser_bridge.screen_capture 同判据真源，Top3-③）：隐私模式开启且当前
应用在白名单外 → 拒绝出流（offer 不转发、viewer 收 error），fail-closed。
"""

import asyncio
import json
import logging
import threading
import time

from fastapi import WebSocket

logger = logging.getLogger(__name__)

_LOCK = threading.Lock()
# 画源侧（OpenMate 桌面壳 browser-task-runner 的 WebRTC 生产端）：单活连接（后到为准）
_APP: dict = {"ws": None, "loop": None, "sid": ""}
# 观看端（工作台浏览器 Agent Screen 远程模式 / 屏幕窗）：sid -> {"ws","loop"}
_VIEWERS: dict = {}
_MAX_VIEWERS = 4
_seq = 0


def _state_snapshot() -> dict:
    with _LOCK:
        return {
            "app_connected": bool(_APP.get("ws")),
            "viewers": sorted(_VIEWERS.keys()),
            "viewers_count": len(_VIEWERS),
        }


def _privacy_gate() -> tuple:
    """串流边界：与 /api/agent-screen/frame 同一判据（隐私模式白名单外不出画面）。

    模块级防御：边界模块不可用时视为无隐私模式（同一模块管理开关，开=必然可导入）。
    """
    try:
        from agent import privacy_mode as _pm
        if not _pm.is_enabled():
            return True, ""
        from browser_bridge import screen_state as _screen_state
        target = ""
        try:
            st = _screen_state()
            if isinstance(st, dict):
                target = str(st.get("app", "") or "")
        except Exception:  # 状态真源不可读=当前应用不明 → fail-closed（白名单外/不明不出流）
            target = ""
        return _pm.check_screen(target)
    except Exception as e:  # 边界模块不可导入=隐私模式不在场，不拦正常串流
        logger.debug("agent_screen_rtc privacy gate skipped: %s", e)
        return True, ""


async def _send(ws, obj: dict) -> bool:
    try:
        await ws.send_text(json.dumps(obj, ensure_ascii=False))
        return True
    except Exception:
        return False


async def _relay_to_app(obj: dict) -> bool:
    with _LOCK:
        app = dict(_APP) if _APP.get("ws") else None
    if not app:
        return False
    return await _send(app["ws"], obj)


async def _relay_to_viewer(sid: str, obj: dict) -> bool:
    with _LOCK:
        v = dict(_VIEWERS.get(sid) or {})
    if not v.get("ws"):
        return False
    return await _send(v["ws"], obj)


async def _relay_to_all_viewers(obj: dict) -> int:
    with _LOCK:
        viewers = [dict(v) for v in _VIEWERS.values()]
    sent = 0
    for v in viewers:
        if v.get("ws") and await _send(v["ws"], obj):
            sent += 1
    return sent


async def _on_viewer_signal(sid: str, signal: dict) -> None:
    """viewer→app 信令。SDP offer=开流请求 → 先过串流边界再转发（先查后发：
    先转发后挡=offer 已到画源=可能已出帧，与 screen_capture 同教训）。"""
    if isinstance(signal, dict) and signal.get("kind") == "offer":
        ok, why = _privacy_gate()
        if not ok:
            await _relay_to_viewer(sid, {"type": "error", "error": why})
            return
    if not await _relay_to_app({"type": "signal", "from": sid, "signal": signal}):
        await _relay_to_viewer(sid, {"type": "error", "error": "应用侧未连接（画面源不在）——确认桌面端在跑"})


async def _ws_agent_screen(websocket) -> None:
    """viewer/app 双角色信令中继（纯转发，媒体字节不过本进程）。"""
    global _seq
    await websocket.accept()
    role = ""
    sid = ""
    recv_task = asyncio.create_task(websocket.receive_text())
    try:
        while True:
            done, _ = await asyncio.wait({recv_task}, timeout=20.0,
                                         return_when=asyncio.FIRST_COMPLETED)
            if recv_task not in done:
                continue  # 20s 无消息=下一拍（连接保持；不设 ping，Chromium WS 自带保活）
            raw = recv_task.result()  # 断线在这里抛 WebSocketDisconnect
            recv_task = asyncio.create_task(websocket.receive_text())
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            try:
                mtype = str(msg.get("type", "") or "")
                if mtype == "hello":
                    role = str(msg.get("role", "") or "")
                    if role == "app":
                        with _LOCK:
                            prev = _APP.get("ws")
                            _APP.update({"ws": websocket, "loop": asyncio.get_running_loop(), "sid": "app"})
                        print(f"[agent-screen] app hello id={id(websocket)} peer={getattr(websocket, 'client', None)} prev={id(prev) if prev else None}", flush=True)
                        if prev is not None and prev is not websocket:
                            await _send(prev, {"type": "error", "error": "已被新的画源连接顶替"})
                        await _send(websocket, {"type": "hello-ok"})
                        await _relay_to_all_viewers({"type": "app-ready"})
                    elif role == "viewer":
                        with _LOCK:
                            if len(_VIEWERS) >= _MAX_VIEWERS:
                                await _send(websocket, {"type": "error", "error": "观看端已满（有界 4 路）"})
                                role = ""
                                continue
                            _seq += 1
                            sid = f"v-{_seq}"
                            _VIEWERS[sid] = {"ws": websocket, "loop": asyncio.get_running_loop()}
                        await _send(websocket, {"type": "hello-ok", "sid": sid})
                        await _relay_to_app({"type": "viewer-joined", "from": sid})
                    else:
                        await _send(websocket, {"type": "error", "error": "hello 需 role=app|viewer"})
                elif mtype == "signal":
                    sig = msg.get("signal") or {}
                    if role == "viewer" and sid:
                        await _on_viewer_signal(sid, sig)
                    elif role == "app":
                        to = str(msg.get("to", "") or "")
                        if to:
                            await _relay_to_viewer(to, {"type": "signal", "signal": sig})
                        else:
                            await _relay_to_all_viewers({"type": "signal", "signal": sig})
                elif mtype == "session":
                    # 会话控制面（多标签=多远程画源）：viewer→app 按 sid 盖章，app→viewer 按 to 定向
                    if role == "viewer" and sid:
                        payload = {k: v for k, v in msg.items() if k not in ("type", "to")}
                        print(f"[agent-screen] session from={sid} action={payload.get('action')} key={payload.get('sessionKey')} app={'yes' if _APP.get('ws') else 'NO'}", flush=True)
                        # 画源不在=如实回错（2026-12-26 移动端实测：静默吞掉=观看端永远等 ready
                        # 只能干转圈；有错才有人知道该看哪）
                        if not await _relay_to_app({"type": "session", "from": sid, **payload}):
                            await _relay_to_viewer(sid, {"type": "error", "error": "应用侧未连接（画面源不在）——确认桌面端在跑"})
                    elif role == "app":
                        to = str(msg.get("to", "") or "")
                        payload = {k: v for k, v in msg.items() if k not in ("type", "to", "from")}
                        if to:
                            await _relay_to_viewer(to, {"type": "session", **payload})
            except Exception as e:  # noqa: BLE001 —— 单条消息异常禁拖垮整条中继连接
                print(f"[agent-screen] msg err {e}", flush=True)
    except asyncio.CancelledError:
        raise
    except Exception:
        pass
    finally:
        recv_task.cancel()
        cleared = False
        with _LOCK:
            if role == "app" and _APP.get("ws") is websocket:
                _APP.update({"ws": None, "loop": None, "sid": ""})
                cleared = True
            if sid and _VIEWERS.get(sid, {}).get("ws") is websocket:
                _VIEWERS.pop(sid, None)
        if role == "app":
            print(f"[agent-screen] app closed id={id(websocket)} peer={getattr(websocket, 'client', None)} cleared={cleared}", flush=True)
            await _relay_to_all_viewers({"type": "error", "error": "画源连接断开"})
        elif sid:
            await _relay_to_app({"type": "viewer-left", "from": sid})


def install(app) -> None:
    """挂进 acp-proxy 的 FastAPI app（app.py 调一次）。"""

    @app.websocket("/ws/agent-screen")
    async def _ws_agent_screen_route(websocket: WebSocket):
        # 注解必须带 WebSocket：无注解参数会被 FastAPI 当必填 query 校验→握手即拒（403，实测）
        await _ws_agent_screen(websocket)

    @app.get("/api/agent-screen/rtc/state")
    async def _rtc_state():
        # 观测面（harness/诊断）：信令配对状态 + 串流边界态。媒体字节不经此进程。
        st = _state_snapshot()
        ok, why = _privacy_gate()
        return {"ok": True, "stream_allowed": bool(ok), "stream_blocked_reason": (why if not ok else ""),
                "ts": time.time(), **st}