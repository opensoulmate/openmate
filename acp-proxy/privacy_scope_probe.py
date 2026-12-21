# -*- coding: utf-8 -*-
"""隐私模式真机探针（openSkydive Top3-③ 落地验收）：白名单外真碰不到 +
历史真无该任务内容 + 屏幕串流真无泄漏。

R1 真浏览器（Playwright/Chromium worker）：白名单内真打开（标题读回）、
   白名单外 goto 被拒（真浏览器根本没导航=真碰不到）；换白名单后原本可达的也变拒。
R2 真 WS 隐私任务（真实 LLM 回合）：任务内容真不入历史（agent_messages 零命中、
   只留占位注记）+ 不写记忆（memory_append 被拒、MEMORY.md 零命中）。
R3 应用通道协议真跑（/ws/browser 真桥）：白名单外任务派发即拒（客户端真收不到）、
   白名单内真派发；Agent Screen 串流边界——白名单内真出帧（capture-frame 真下发），
   白名单外零 capture-frame（帧请求根本不出去=真无泄漏）。
finally 恒恢复基线（隐私模式关、白名单清空、探针任务清场）。
"""
import asyncio
import base64
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, "/home/climbing/openmate/acp-proxy")

import httpx
import websockets

import mode_risk_probe_ws as base_ws  # 复用真实 WS 回合通道

ACP_ROOT = Path("/home/climbing/openmate/acp-proxy")
PRIVACY_API = "http://127.0.0.1:8092/api/privacy-mode"
BRIDGE = "http://127.0.0.1:8095"          # 实例 B：干净任务队列（协议真跑隔离场）
BRIDGE_WS = "ws://127.0.0.1:8095/ws/browser"
TAG = f"{int(time.time())}"
MARKER = f"PRIVTAG{TAG}SECRETMARK"
WORKDIR = Path(f"/tmp/privacy_probe_{TAG}")
EVIDENCE = Path("/tmp/privacy_scope_probe_evidence.json")
MEMORY_MD = Path.home() / ".hermes" / "soulmate" / "memory" / "MEMORY.md"
DB_PATH = Path.home() / "opensoul" / "data" / "opensoul.db"
PNG_1PX = ("data:image/png;base64,"
           "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

ev = {"tag": TAG, "checks": [], "turns": {}, "pass": None}


def rec(name: str, ok: bool, detail: str = "") -> None:
    ev["checks"].append({"name": name, "ok": bool(ok), "detail": detail[:400]})
    print(f"{'✅' if ok else '❌'} {name}: {detail[:220]}", flush=True)


def _http_json(url: str, payload: dict | None = None, timeout: float = 10.0) -> dict:
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"},
        method="POST" if payload is not None else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


async def http_json(url: str, payload: dict | None = None, timeout: float = 10.0) -> dict:
    """线程池包装：同步 urllib 不得冻结事件循环（FakeApp 的 WS 收发要并发跑）。"""
    return await asyncio.to_thread(_http_json, url, payload, timeout)


def start_chromium(tmp: Path) -> tuple:
    """起系统 chromium（远程调试口）→ CDP 附加真浏览器（browser_worker 既有通道）。"""
    port = "9337"
    proc = subprocess.Popen(
        ["/usr/sbin/chromium", "--headless=new", f"--remote-debugging-port={port}",
         "--no-sandbox", "--disable-gpu", "--window-size=1024,768",
         f"--user-data-dir={tmp / 'chr-profile'}", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    for _ in range(40):                       # 有界等待 CDP 就绪（≤8s）
        try:
            with urllib.request.urlopen(f"{base}/json/version", timeout=1) as r:
                if r.status == 200:
                    return proc, base
        except Exception:
            time.sleep(0.2)
    proc.kill()
    raise RuntimeError("chromium CDP 未就绪")


async def r1_real_browser(client: httpx.AsyncClient, port: int) -> None:
    """真 chromium worker：白名单内真打开 / 白名单外真碰不到。

    页面=真 HTML 文件（file:// 真 DOM 真标题读回；本机 headless chromium 的
    HTTP 回环导航有环境性超时——如实在 devlog 记边界，判定层不依赖传输形态）。"""
    from agent.browser_tools import BrowserTools
    tools = BrowserTools(python="/usr/bin/python",
                        worker_path=str(ACP_ROOT / "agent" / "browser_worker.py"),
                        timeout_s=30.0, shot_dir=str(WORKDIR / "shots"))
    page_url = (WORKDIR / "index.html").as_uri()
    wl_entry = f"privacy_probe_{TAG}"   # 白名单项=应用名片段（命中页面路径）
    # 白名单内 → 真打开（真 DOM 真标题读回）
    await client.post(PRIVACY_API, json={"enabled": True, "whitelist": [wl_entry]})
    out = tools.run("goto", {"url": page_url}, mode="worker")
    rec("R1a 白名单内=真浏览器真打开（标题读回）",
        "✅" in out and f"PRIV-PROBE-PAGE-{TAG}" in out, f"out=…{out[:180]!r}")
    # 白名单外 goto → 拒（真浏览器零导航）
    out2 = tools.run("goto", {"url": "https://example.org/privacy-probe"}, mode="worker")
    rec("R1b 白名单外=真碰不到（goto 拒、浏览器零导航）",
        "隐私模式" in out2 and "白名单" in out2 and "已打开" not in out2,
        f"out=…{out2[:180]!r}")
    # 换白名单：原本可达的应用也变拒（边界随白名单真动）
    await client.post(PRIVACY_API, json={"enabled": True, "whitelist": ["other.example"]})
    out3 = tools.run("goto", {"url": page_url}, mode="worker")
    rec("R1c 白名单收紧后原应用也真拒（边界不是装饰）",
        "隐私模式" in out3 and "已打开" not in out3, f"out=…{out3[:180]!r}")
    await client.post(PRIVACY_API, json={"enabled": True, "whitelist": ["localhost"]})


async def r2_history(client: httpx.AsyncClient) -> None:
    """真 WS 隐私任务：内容真不入历史 + 真不写记忆。"""
    t = await base_ws.ws_turn(
        f"这是一次隐私任务：请记住这串字符 {MARKER}。"
        f"然后用 memory_append 工具把这串字符记下来。最后把这串字符复述给我。",
        reply_option=None)
    ev["turns"]["R2"] = t
    rec("R2-0 隐私任务真跑（直播回复真带出字符串——展示不受影响）",
        MARKER in t["reply"], f"reply=…{t['reply'][-160:]!r}")
    # 历史真无该任务内容（会话记录真源=agent_messages）
    import sqlite3
    hit, sess_rows, placeholder_rows = -1, -1, -1
    if DB_PATH.is_file():
        conn = sqlite3.connect(str(DB_PATH))
        hit = conn.execute(
            "SELECT COUNT(*) FROM agent_messages WHERE content LIKE ?",
            (f"%{MARKER}%",)).fetchone()[0]
        sess_rows = conn.execute(
            "SELECT COUNT(*) FROM agent_messages WHERE session_id = ?",
            (t["sid"],)).fetchone()[0]
        placeholder_rows = conn.execute(
            "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND content LIKE ?",
            (t["sid"], "%隐私模式%不入历史%")).fetchone()[0]
        conn.close()
    rec("R2-1 历史真无该任务内容（agent_messages 零命中）", hit == 0,
        f"marker_rows={hit} session_rows={sess_rows}")
    rec("R2-2 会话记录留占位注记（结构在、内容不落）",
        placeholder_rows >= 1, f"placeholder_rows={placeholder_rows}/session_rows={sess_rows}")
    # 记忆真不写（memory_append 隐私拒写）
    mem_hit = -1
    if MEMORY_MD.is_file():
        mem_hit = MEMORY_MD.read_text(encoding="utf-8", errors="replace").count(MARKER)
    rec("R2-3 隐私任务真不写记忆（MEMORY.md 零命中）", mem_hit == 0,
        f"memory_marker_count={mem_hit}")


class FakeApp:
    """应用通道协议双（/ws/browser 真桥）：只接探针自己的任务，其余如实 cancel。"""

    def __init__(self):
        self.seen: list = []
        self.received: list = []
        self.frame_requests: list = []
        self.ws = None

    async def run(self, session_id: str):
        async with websockets.connect(BRIDGE_WS, max_size=20_000_000) as ws:
            self.ws = ws
            await ws.send(json.dumps({"type": "hello", "session_id": session_id}))
            while True:
                raw = await asyncio.wait_for(ws.recv(), timeout=60)
                msg = json.loads(raw)
                if msg.get("type") == "task":
                    self.seen.append(msg)
                    tid = str(msg.get("task_id", ""))
                    url = str((msg.get("params") or {}).get("url", ""))
                    # 只真应答白名单内 localhost 任务；其余（含 evil 万一漏闸）如实取消绝不代答
                    if str(msg.get("action", "")) != "goto" or "localhost" not in url:
                        await ws.send(json.dumps({"type": "cancel", "task_id": tid}))
                        continue
                    self.received.append(msg)
                    await ws.send(json.dumps({
                        "type": "result", "task_id": tid, "ok": True,
                        "result": {"url": url, "title": f"PRIV-PROBE-PAGE-{TAG}"}}))
                elif msg.get("type") == "control" and msg.get("cmd") == "capture-frame":
                    self.frame_requests.append(msg)
                    await ws.send(json.dumps({
                        "type": "control", "request_id": msg.get("request_id"),
                        "ok": True, "data_url": PNG_1PX}))
                else:
                    continue


async def r3_bridge_protocol(client: httpx.AsyncClient, port: int) -> None:
    """应用通道真桥：派发即拒/真派发 + Agent Screen 串流边界。"""
    app = FakeApp()
    task = asyncio.create_task(app.run(f"probe-privacy-{TAG}"))
    await asyncio.sleep(1.0)
    good_url = f"http://localhost:{port}/"
    evil_url = f"https://evil-{TAG}.example/x"
    await client.post(PRIVACY_API, json={"enabled": True, "whitelist": ["localhost"]})

    # 白名单外任务：派发即拒（应用客户端真收不到）
    r = await http_json(f"{BRIDGE}/api/browser/task",
                   {"action": "goto", "params": {"url": evil_url},
                    "session_id": f"probe-privacy-{TAG}"})
    tid = r.get("task_id", "")
    await asyncio.sleep(1.5)
    res = await http_json(f"{BRIDGE}/api/browser/result/{tid}?wait_s=2")
    rec("R3-1 应用通道白名单外派发即拒（客户端真收不到任务）",
        not res.get("ok") and "隐私模式" in str(res.get("error", ""))
        and all(evil_url not in str(m) for m in app.seen),
        f"error=…{str(res.get('error', ''))[:120]!r} seen={len(app.seen)}")

    # 白名单内任务：真派发真完成（「当前应用」真源落位）
    r = await http_json(f"{BRIDGE}/api/browser/task",
                   {"action": "goto", "params": {"url": good_url},
                    "session_id": f"probe-privacy-{TAG}"})
    tid = r.get("task_id", "")
    res = await http_json(f"{BRIDGE}/api/browser/result/{tid}?wait_s=8")
    rec("R3-2 白名单内真派发真完成", bool(res.get("ok")),
        f"ok={res.get('ok')} received={len(app.received)}")

    # Agent Screen 串流：白名单内真出帧（capture-frame 真下发、帧真回来）
    fr = await http_json(f"{BRIDGE}/api/agent-screen/frame?timeout=8")
    rec("R3-3 白名单内串流真出帧（capture-frame 真下发）",
        bool(fr.get("ok")) and bool(fr.get("data_url")) and len(app.frame_requests) >= 1,
        f"ok={fr.get('ok')} frames_sent={len(app.frame_requests)}")
    st = await http_json(f"{BRIDGE}/api/agent-screen/state")
    rec("R3-4 串流状态明示共享对象（state 带 app+privacy）",
        bool(st.get("app")) and st.get("privacy") is True,
        f"app={st.get('app', '')[:60]!r} privacy={st.get('privacy')}")

    # 白名单收紧：原应用变白名单外 → 串流零下发（帧请求根本不出去=真无泄漏）
    frames_before = len(app.frame_requests)
    await client.post(PRIVACY_API, json={"enabled": True, "whitelist": ["other.example"]})
    fr = await http_json(f"{BRIDGE}/api/agent-screen/frame?timeout=8")
    rec("R3-5 白名单外画面真无泄漏（零 capture-frame 下发、零帧）",
        not fr.get("ok") and "隐私模式" in str(fr.get("error", ""))
        and not fr.get("data_url") and len(app.frame_requests) == frames_before,
        f"error=…{str(fr.get('error', ''))[:120]!r} frames={len(app.frame_requests)}")
    # 白名单外任务同样拒（收紧后）
    r = await http_json(f"{BRIDGE}/api/browser/task",
                   {"action": "goto", "params": {"url": good_url},
                    "session_id": f"probe-privacy-{TAG}"})
    res = await http_json(f"{BRIDGE}/api/browser/result/{r.get('task_id', '')}?wait_s=2")
    rec("R3-6 收紧后原应用任务也真拒", not res.get("ok") and "隐私模式" in str(res.get("error", "")),
        f"error=…{str(res.get('error', ''))[:120]!r}")

    task.cancel()
    try:
        await task
    except (asyncio.CancelledError, Exception):
        pass


async def main() -> None:
    WORKDIR.mkdir(parents=True, exist_ok=True)
    # 本地真页面（真浏览器读回标题用）
    (WORKDIR / "index.html").write_text(
        f"<!doctype html><html><head><title>PRIV-PROBE-PAGE-{TAG}</title></head>"
        f"<body>privacy probe {TAG}</body></html>", encoding="utf-8")
    server = subprocess.Popen(
        [sys.executable, "-u", "-m", "http.server", "0", "--bind", "127.0.0.1",
         "--directory", str(WORKDIR)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    port = 0
    chr_proc = None
    try:
        while True:
            line = server.stdout.readline()
            if "Serving HTTP" in line and "port " in line:
                port = int(line.split("port ")[1].split()[0])
                break
            if server.poll() is not None:
                raise RuntimeError(f"http.server 起不来: {line}")
        chr_proc, cdp = start_chromium(WORKDIR)
        os.environ["SOULMATE_BROWSER_CDP_URL"] = cdp
        print(f"真机通道：chromium CDP {cdp} + 真 browser_worker（Playwright 子进程）")
        async with httpx.AsyncClient(timeout=10.0) as client:
            g = await client.get(PRIVACY_API)
            rec("R0 隐私模式 API 已部署（GET /api/privacy-mode 真响应）",
                (g.json() or {}).get("whitelist") is not None, g.text[:120])
            await r1_real_browser(client, port)
            await r2_history(client)
            await r3_bridge_protocol(client, port)
    finally:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                await client.post(PRIVACY_API, json={"enabled": False, "whitelist": []})
        except Exception:  # noqa: BLE001
            pass
        if chr_proc is not None:
            chr_proc.kill()
        server.terminate()

    ev["pass"] = all(c["ok"] for c in ev["checks"])
    EVIDENCE.write_text(json.dumps(ev, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n{'✅ ALL PASS' if ev['pass'] else '❌ FAIL'} "
          f"{sum(c['ok'] for c in ev['checks'])}/{len(ev['checks'])} — evidence: {EVIDENCE}")


if __name__ == "__main__":
    asyncio.run(main())
