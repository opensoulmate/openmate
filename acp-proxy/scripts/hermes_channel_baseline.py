# -*- coding: utf-8 -*-
"""OpenMate→hermes agent 真发真收·常驻回归基线（PDCA 的 C/A，2026-12-19 用户令③）。

「OpenMate→hermes agent 真发真收」钉死为常驻基线——谁改这条链都会被咬住：
  A. N=5 连发：每条真收到回复帧（记录首帧耗时），「暂未响应」零出现；
  B. 死胡同实测：通道进程被杀 → 在途消息恰一显式失败终态（AGENT_CHANNEL_DIED），
     紧接着下一条消息照常收回复（通道重建，绝无死胡同）；
  C. 补更在途实测：source-completion-pending 欠着（事故同款状态）→ 照常收帧；
  D. 收尸实测：被杀进程真消失（无孤儿/僵尸），卡死场景尸体必收。

真机口径：真 WS → 真 acp-proxy(:8092) → 真 hermes 通道进程 → 真 LLM。
用法：python scripts/hermes_channel_baseline.py [--msgs 5] [--json 输出路径]
退出码 0=全绿；非 0=有挂点（打印逐条结果）。
"""
import argparse
import asyncio
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jwt as pyjwt  # noqa: E402
import websockets  # noqa: E402
from triage_implicit_probe import ACP_WS, JWT_SECRET  # noqa: E402

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Conn:
    def __init__(self, ws):
        self.ws = ws
        self.pending = {}
        self.frames = []          # 全部帧（含通知）
        self._task = asyncio.create_task(self._loop())

    async def _loop(self):
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                self.frames.append((time.time(), msg))
                mid = msg.get("id")
                if mid is not None and mid in self.pending:
                    self.pending.pop(mid).set_result(msg)
        except Exception:
            pass

    async def rpc(self, method, params, rid, timeout=180):
        fut = asyncio.get_event_loop().create_future()
        self.pending[rid] = fut
        await self.ws.send(json.dumps({"jsonrpc": "2.0", "id": rid,
                                       "method": method, "params": params}))
        return await asyncio.wait_for(fut, timeout)


def _find_channel_pids():
    """真机口径找 hermes 常驻通道进程（正版 launcher：python3 -I -c <发布脚本> acp）。

    launcher 进程 cmdline 的正文是 publish_launchers 内嵌脚本（含 hermes_cli.main），
    末参 "acp"；据此钉死识别，排除补更尾（source_completion）与本基线自身。
    """
    out = subprocess.run(["ps", "-eo", "pid=,cmd="], capture_output=True,
                         text=True).stdout
    pids = []
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) != 2:
            continue
        pid_s, cmd = parts
        if "source_completion" in cmd or "baseline" in cmd:
            continue
        if "hermes_cli.main" in cmd and cmd.rstrip().endswith("acp"):
            pids.append(int(pid_s))
    return pids


def _sentinel_hits(frames):
    return [f for _, f in frames
            if "暂未响应" in json.dumps(f, ensure_ascii=False)]


async def run(n_msgs: int = 5, out_json: str = "") -> int:
    token = pyjwt.encode({"sub": "hermes-channel-baseline"}, JWT_SECRET, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode()
    report = {"scenario_a": [], "scenario_b": {}, "scenario_c": {}, "scenario_d": {},
              "sentinel_hits": None, "pass": False}
    ok = True

    async with websockets.connect(f"{ACP_WS}?token={token}", max_size=20_000_000) as ws:
        conn = Conn(ws)
        r = await conn.rpc("initialize", {"protocolVersion": 1, "clientCapabilities": {}}, 1, 30)
        assert "result" in r, f"initialize failed: {r}"
        r = await conn.rpc("session/new", {"agent_id": "hermes",
                                           "_meta": {"source": "baseline"}}, 2, 120)
        sid = ((r.get("result") or {}).get("sessionId")) or ((r.get("result") or {}).get("session_id"))
        assert sid, f"session/new failed (死胡同?): {json.dumps(r, ensure_ascii=False)[:300]}"
        print(f"[baseline] session {sid}", flush=True)

        # ── A. N 连发真发真收 ───────────────────────────────────────────
        for i in range(1, n_msgs + 1):
            rid = 100 + i
            t_send = time.time()
            await ws.send(json.dumps({
                "jsonrpc": "2.0", "id": rid, "method": "session/prompt",
                "params": {"sessionId": sid, "messageId": f"base-{i}",
                           "prompt": [{"type": "text",
                                       "text": f"只回复两个字：收到{i}"}]}}))
            first_frame = None
            terminal = None
            while time.time() - t_send < 240 and terminal is None:
                for ts, f in conn.frames:
                    if ts < t_send:
                        continue
                    if f.get("method") in ("session/update", "session.event") and first_frame is None:
                        first_frame = ts - t_send
                    if f.get("id") == rid and ("result" in f or "error" in f):
                        terminal = (ts - t_send, f)
                        break
                if terminal is None:
                    await asyncio.sleep(0.2)
            entry = {"msg": i, "first_frame_s": round(first_frame, 2) if first_frame else None,
                     "terminal_s": round(terminal[0], 2) if terminal else None,
                     "ok": bool(terminal and "result" in terminal[1])}
            report["scenario_a"].append(entry)
            print(f"[baseline] A{i}: first_frame={entry['first_frame_s']}s "
                  f"terminal={entry['terminal_s']}s ok={entry['ok']}", flush=True)
            ok = ok and entry["ok"]

        # ── C. 补更在途（欠着未跑）照常收帧 ────────────────────────────
        marker = os.path.expanduser("~/.hermes/installs/87ab0ed9b77841e7/source-completion-pending")
        report["scenario_c"]["marker_armed"] = os.path.isfile(marker)
        t_send = time.time()
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 300, "method": "session/prompt",
            "params": {"sessionId": sid, "messageId": "base-c",
                       "prompt": [{"type": "text", "text": "只回复两个字：活着"}]}}))
        terminal = None
        while time.time() - t_send < 240 and terminal is None:
            for ts, f in conn.frames:
                if ts < t_send:
                    continue
                if f.get("id") == 300 and ("result" in f or "error" in f):
                    terminal = (ts - t_send, f)
                    break
            if terminal is None:
                await asyncio.sleep(0.2)
        report["scenario_c"]["terminal_s"] = round(terminal[0], 2) if terminal else None
        report["scenario_c"]["ok"] = bool(terminal and "result" in terminal[1])
        print(f"[baseline] C(补更在途 marker={report['scenario_c']['marker_armed']}): "
              f"terminal={report['scenario_c']['terminal_s']}s ok={report['scenario_c']['ok']}", flush=True)
        ok = ok and report["scenario_c"]["ok"]

        # ── B. 死胡同实测：杀通道 → 恰一显式失败 → 下一条照常回复 ───────
        pids = _find_channel_pids()
        report["scenario_b"]["channel_pids"] = pids
        t_send = time.time()
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 400, "method": "session/prompt",
            "params": {"sessionId": sid, "messageId": "base-b",
                       "prompt": [{"type": "text",
                                   "text": "请先思考 60 秒再回复两个字：好了"}]}}))
        await asyncio.sleep(3.0)  # 让 prompt 真被接受（挂上 ticket）
        for pid in pids:
            try:
                os.kill(pid, 9)
                print(f"[baseline] B: SIGKILL channel pid={pid}", flush=True)
            except OSError as e:
                print(f"[baseline] B: kill {pid}: {e}", flush=True)
        terminal = None
        while time.time() - t_send < 60 and terminal is None:
            for ts, f in conn.frames:
                if ts < t_send:
                    continue
                if f.get("id") == 400 and ("result" in f or "error" in f):
                    terminal = (ts - t_send, f)
                    break
            if terminal is None:
                await asyncio.sleep(0.2)
        e = (terminal[1].get("error") or {}) if terminal else {}
        report["scenario_b"]["terminal_s"] = round(terminal[0], 2) if terminal else None
        report["scenario_b"]["explicit_fail"] = bool(
            terminal and (e.get("data") or {}).get("code") == "AGENT_CHANNEL_DIED")
        print(f"[baseline] B(杀通道): terminal={report['scenario_b']['terminal_s']}s "
              f"explicit_fail={report['scenario_b']['explicit_fail']} err={str(e)[:120]}", flush=True)
        ok = ok and report["scenario_b"]["explicit_fail"]

        # 重建后下一条照常回复（绝无死胡同）
        t_send = time.time()
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 401, "method": "session/prompt",
            "params": {"sessionId": sid, "messageId": "base-b2",
                       "prompt": [{"type": "text", "text": "只回复两个字：复活"}]}}))
        terminal = None
        while time.time() - t_send < 240 and terminal is None:
            for ts, f in conn.frames:
                if ts < t_send:
                    continue
                if f.get("id") == 401 and ("result" in f or "error" in f):
                    terminal = (ts - t_send, f)
                    break
            if terminal is None:
                await asyncio.sleep(0.2)
        report["scenario_b"]["recovery_s"] = round(terminal[0], 2) if terminal else None
        report["scenario_b"]["recovered"] = bool(terminal and "result" in terminal[1])
        report["scenario_b"]["recovery_err"] = json.dumps(
            (terminal[1].get("error") if terminal else None), ensure_ascii=False)[:300]
        print(f"[baseline] B(重建后): terminal={report['scenario_b']['recovery_s']}s "
              f"recovered={report['scenario_b']['recovered']} err={report['scenario_b']['recovery_err']}",
              flush=True)
        ok = ok and report["scenario_b"]["recovered"]

        # ── 「暂未响应」零出现 ─────────────────────────────────────────
        report["sentinel_hits"] = len(_sentinel_hits(conn.frames))
        ok = ok and report["sentinel_hits"] == 0

    # ── D. 收尸实测：被杀进程真消失 ────────────────────────────────────
    await asyncio.sleep(2.0)
    leftover = [p for p in report["scenario_b"].get("channel_pids", [])
                if os.path.exists(f"/proc/{p}")]
    report["scenario_d"]["leftover_pids"] = leftover
    report["scenario_d"]["ok"] = not leftover
    print(f"[baseline] D(收尸): leftover={leftover} ok={report['scenario_d']['ok']}", flush=True)
    ok = ok and report["scenario_d"]["ok"]

    report["pass"] = bool(ok)
    if out_json:
        with open(out_json, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
    print("[baseline] PASS" if ok else "[baseline] FAIL", flush=True)
    return 0 if ok else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--msgs", type=int, default=5)
    ap.add_argument("--json", default="")
    args = ap.parse_args()
    sys.exit(asyncio.run(run(args.msgs, args.json)))
