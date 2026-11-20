#!/usr/bin/env python3
"""e2e_death_gap_replay.py — ws_acp 死亡缝隙防丢帧活体复验钉（2026-11-21 根修）。

病灶（deepseek-harness 路实证移交）：子进程死亡→respawn 约 300ms 窗口内写入的帧
死在旧管道里静默丢失，客户端等响应等到超时挂死（deep-test degrade 240s 实证）。
根修=_InflightLedger 写前记账/纯应答销账/死亡后按原序重放（ws_acp.py）。

本探针复现三个死亡缝隙场景，同一 WS 连接内逐一断言"每条请求帧都拿得到应答"：
  场景1 在途丢帧：发长回复 prompt(id=A) → 回合中途 SIGKILL 子进程
         → A 必须随重放补投续答（修前：静默丢帧挂死）
  场景2 间隙丢帧：SIGKILL 后立刻发 prompt(id=B)（落在死亡→respawn 间隙）
         → B 必须拿得到应答（修前：死在旧管道/丢失）
  场景3 二连死亡：再次 SIGKILL → 发 prompt(id=C) → C 必须拿得到应答
         （重放集二次死亡不掉账）
每个场景独立判定；全 PASS 才算过。证据落 JSON（中断也不丢已得结果）。

用法: python3 e2e_death_gap_replay.py [agent_id]   # 默认 deepseek-ollama（本地快）
退出码: 0=全过  1=存在 fail
"""
from __future__ import annotations

import asyncio
import json
import os
import signal
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import websockets

HOME = Path.home()
SOUL = "http://127.0.0.1:8090"
ACP_WS = "ws://127.0.0.1:8092/ws/acp"
EVID_DIR = HOME / "openmate" / "docs" / "reports" / "evidence" / "death-gap"
LOGIN_USER = os.environ.get("DEEP_USER", "e2e_spot_1120")
LOGIN_PASS = os.environ.get("DEEP_PASS", "SpotVerify2026")

sys.path.insert(0, str(Path(__file__).resolve().parent))
from deep_test_agent import find_proxy_pid, find_agent_procs  # noqa: E402 复用进程探查

REPLY_TIMEOUT = float(os.environ.get("GAP_TURN_TIMEOUT", "180"))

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


def kill_new_procs(agent: str, proxy_pid, known: set[int]) -> list[int]:
    """SIGKILL 本会话 spawn 的 agent 子进程（不杀共享/他人进程）。"""
    alive = set(find_agent_procs(agent, proxy_pid))
    pids = sorted(alive - known)
    killed = []
    for pid in pids:
        try:
            os.kill(pid, signal.SIGKILL)
            killed.append(pid)
        except OSError:
            pass
    return killed


async def wait_final(ws, want_id: int, deadline: float, seen: list[str]) -> dict | None:
    """等到 want_id 的最终应答帧（result 或 error）。"""
    while time.time() < deadline:
        try:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(1.0, deadline - time.time()))
        except asyncio.TimeoutError:
            return None
        try:
            m = json.loads(raw)
        except json.JSONDecodeError:
            continue
        u = (m.get("params") or {}).get("update") or {}
        if u.get("sessionUpdate"):
            seen.append(str(u.get("sessionUpdate")))
        if m.get("id") == want_id and ("result" in m or "error" in m):
            return m
    return None


async def run(agent: str) -> int:
    global OUT_PATH
    EVID_DIR.mkdir(parents=True, exist_ok=True)
    OUT_PATH = EVID_DIR / f"death-gap-{agent}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    proxy_pid = find_proxy_pid()
    token = login()

    async with websockets.connect(f"{ACP_WS}?token={token}", max_size=20_000_000,
                                  ping_interval=20, ping_timeout=60, open_timeout=30) as ws:
        await ws.send(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                  "params": {"protocolVersion": 1}}))
        t0 = time.time()
        sid = ""
        while time.time() - t0 < 120:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout=120))
            if m.get("id") == 1:
                break
        before = set(find_agent_procs(agent, proxy_pid))
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 2, "method": "session/new",
            "params": {"cwd": str(HOME), "mcpServers": [], "agent_id": agent}}))
        t0 = time.time()
        while time.time() - t0 < 120:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout=120))
            if m.get("id") == 2:
                sid = str(((m.get("result") or {})).get("sessionId") or "")
                break
        if not sid:
            record("session/new", "fail", f"agent={agent} 未取得 sessionId（agent 起不来）")
            return 1
        session_pids = set(find_agent_procs(agent, proxy_pid)) - before
        record("session/new", "pass", f"agent={agent} sessionId={sid} 子进程={sorted(session_pids)}")

        async def send_prompt(rid: int, text: str) -> None:
            await ws.send(json.dumps({
                "jsonrpc": "2.0", "id": rid, "method": "session/prompt",
                "params": {"sessionId": sid, "messageId": f"gap-{rid}",
                           "prompt": [{"type": "text", "text": text}]}}))

        # ── 场景1：在途丢帧（回合中途杀子进程，prompt A 必须随重放续答）──
        await send_prompt(101, "请写一篇150字的散文《夏夜》，要写满150字")
        await asyncio.sleep(2.0)  # 回合已起、应答未回=在途
        killed1 = kill_new_procs(agent, proxy_pid, set())
        seen1: list[str] = []
        resp_a = await wait_final(ws, 101, time.time() + REPLY_TIMEOUT, seen1)
        ok_a = resp_a is not None
        record("gap1 在途帧死亡缝隙补投", "pass" if ok_a else "fail",
               f"kill={killed1} → prompt(101) {'拿到应答 stop=' + str(((resp_a or {}).get('result') or {}).get('stopReason')) if ok_a else f'{REPLY_TIMEOUT}s 无应答=静默丢帧'}",
               {"killed": killed1, "updates": seen1[-8:],
                "resp_head": json.dumps(resp_a, ensure_ascii=False)[:200] if resp_a else None})

        # ── 场景2：间隙丢帧（SIGKILL 后立刻发=落在死亡→respawn 窗口）──
        killed2 = kill_new_procs(agent, proxy_pid, set())
        await send_prompt(102, "请只回答数字：20+22等于多少？")
        seen2: list[str] = []
        resp_b = await wait_final(ws, 102, time.time() + REPLY_TIMEOUT, seen2)
        ok_b = resp_b is not None
        record("gap2 间隙帧死亡缝隙补投", "pass" if ok_b else "fail",
               f"kill={killed2} → prompt(102) {'拿到应答' if ok_b else f'{REPLY_TIMEOUT}s 无应答=静默丢帧'}",
               {"killed": killed2, "updates": seen2[-8:],
                "resp_head": json.dumps(resp_b, ensure_ascii=False)[:200] if resp_b else None})

        # ── 场景3：二连死亡（重放集二次死亡不掉账）──
        await asyncio.sleep(1.0)
        killed3 = kill_new_procs(agent, proxy_pid, set())
        await send_prompt(103, "请只回复四个字：重放续答")
        seen3: list[str] = []
        resp_c = await wait_final(ws, 103, time.time() + REPLY_TIMEOUT, seen3)
        ok_c = resp_c is not None
        record("gap3 二连死亡重放集不掉账", "pass" if ok_c else "fail",
               f"kill={killed3} → prompt(103) {'拿到应答' if ok_c else f'{REPLY_TIMEOUT}s 无应答=静默丢帧'}",
               {"killed": killed3, "updates": seen3[-8:],
                "resp_head": json.dumps(resp_c, ensure_ascii=False)[:200] if resp_c else None})

    bad = [t for t in results if t["status"] != "pass"]
    if OUT_PATH:
        OUT_PATH.write_text(json.dumps({"agent": agent, "tests": results, "finished": True,
                                        "bad": len(bad)}, ensure_ascii=False, indent=2),
                            encoding="utf-8")
        print(f"\n== death-gap {agent}: {len(results)-len(bad)}/{len(results)} 过，证据 {OUT_PATH} ==")
    return 1 if bad else 0


def main() -> int:
    agent = sys.argv[1] if len(sys.argv) > 1 else "deepseek-ollama"
    return asyncio.run(run(agent))


if __name__ == "__main__":
    sys.exit(main())
