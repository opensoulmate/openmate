#!/usr/bin/env python3
"""turn_latency_e2e.py — 纯问答「用户发出→UI 首字」真机实测（可复测脚本·留存）

真实链路（与 probe_first_token_153 同口径）：
  WS /ws/acp?token=JWT&sessionId=<unique> → ws_acp AGENT_ROUTES["soulmate"]
  → spawn `python -m agent.start --stdio` → SoulMateAgent → LLM 流式 → session/update 帧
UI 首字口径 = 客户端发出 session/prompt 到收到第一帧携带正文文本的 session/update。

用法：
  python scripts/turn_latency_e2e.py                 # 纯问答 10 轮
  python scripts/turn_latency_e2e.py --turns 5       # 5 轮
  python scripts/turn_latency_e2e.py --mode tool     # 带工具回归 1 轮
  python scripts/turn_latency_e2e.py --json /tmp/out.json

逐段归因来自 agent/turn_timing.py 落盘的 data/turn_timing.jsonl（插桩真源）。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import statistics
import time
import uuid

import jwt as pyjwt
import websockets

ACP_WS = os.environ.get("ACP_WS", "ws://127.0.0.1:8092/ws/acp")
JWT_SECRET = os.environ.get("ACP_JWT_SECRET", "change-me-in-production")
TIMING_JSONL = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "turn_timing.jsonl"
)
PROMPT_TIMEOUT_S = 180

QA_QUESTIONS = [
    "请用一句话解释什么是快速排序。",
    "请用一句话解释什么是二分查找。",
    "请用一句话解释什么是哈希表。",
    "请用一句话解释什么是动态规划。",
    "请用一句话解释什么是贪心算法。",
    "请用一句话解释什么是图的广度优先搜索。",
    "请用一句话解释什么是堆排序。",
    "请用一句话解释什么是红黑树。",
    "请用一句话解释什么是布隆过滤器。",
    "请用一句话解释什么是一致性哈希。",
    "请用一句话解释什么是读写锁。",
    "请用一句话解释什么是协程。",
    "请用一句话解释什么是零拷贝。",
    "请用一句话解释什么是写时复制。",
    "请用一句话解释什么是乐观锁。",
]


def _collect_texts(obj, out: list) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in ("text", "content") and isinstance(v, str) and v.strip():
                out.append(v)
            else:
                _collect_texts(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _collect_texts(v, out)


def stage_table(session_id: str, since_ts: str, last_n: int) -> dict:
    """从 turn_timing.jsonl 取本会话最近 n 回合，按段聚合 dt_ms。"""
    rows = []
    if not os.path.exists(TIMING_JSONL):
        return {}
    with open(TIMING_JSONL, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except Exception:
                continue
            if row.get("session") == session_id and row.get("ts", "") >= since_ts:
                rows.append(row)
    rows = rows[-last_n:]
    agg: dict[str, list[float]] = {}
    for row in rows:
        for m in row.get("marks", []):
            agg.setdefault(m["stage"], []).append(float(m.get("dt_ms") or 0))
    return {
        stage: {
            "n": len(vals),
            "median_ms": round(statistics.median(vals), 1),
            "mean_ms": round(statistics.mean(vals), 1),
            "max_ms": round(max(vals), 1),
        }
        for stage, vals in agg.items()
    }


async def run_turn(ws, rid: int, sid: str, text: str) -> dict:
    t0 = time.monotonic()
    await ws.send(json.dumps({
        "jsonrpc": "2.0", "id": rid, "method": "session/prompt",
        "params": {"sessionId": sid, "messageId": f"lt-{uuid.uuid4().hex[:8]}",
                   "prompt": [{"type": "text", "text": text}]},
    }))
    ttft = None
    total = None
    chunks: list = []
    first_frame = ""
    t_end = t0 + PROMPT_TIMEOUT_S
    while time.monotonic() < t_end:
        raw = await asyncio.wait_for(ws.recv(), timeout=max(1.0, t_end - time.monotonic()))
        msg = json.loads(raw)
        if msg.get("method") == "session/update":
            params = msg.get("params") or {}
            if (params.get("sessionId") or "") not in ("", sid):
                continue
            before = len(chunks)
            _collect_texts(params, chunks)
            if len(chunks) > before and ttft is None:
                ttft = time.monotonic() - t0
                first_frame = json.dumps(params.get("update") or params, ensure_ascii=False)[:160]
        if msg.get("id") == rid:
            total = time.monotonic() - t0
            break
    return {
        "ttft_s": round(ttft, 3) if ttft is not None else None,
        "total_s": round(total, 3) if total is not None else None,
        "reply_len": len("".join(chunks)),
        "reply_excerpt": re.sub(r"\s+", " ", "".join(chunks))[:120],
        "first_frame": first_frame,
    }


async def main() -> dict:
    ap = argparse.ArgumentParser()
    ap.add_argument("--turns", type=int, default=10)
    ap.add_argument("--mode", choices=["qa", "tool"], default="qa")
    ap.add_argument("--json", dest="out", default="")
    args = ap.parse_args()

    since_ts = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime())
    token = pyjwt.encode({"sub": f"lat-{uuid.uuid4().hex[:8]}"}, JWT_SECRET, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode()
    probe_key = f"latprobe-{uuid.uuid4().hex[:10]}"
    url = f"{ACP_WS}?token={token}&sessionId={probe_key}"

    out: dict = {"mode": args.mode, "turns": [], "probe_key": probe_key}
    async with websockets.connect(url, max_size=20_000_000) as ws:
        await ws.send(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                  "params": {"protocolVersion": 1}}))
        t_end = time.monotonic() + 60
        while time.monotonic() < t_end:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
            if msg.get("id") == 1:
                break
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 2, "method": "session/new",
            "params": {"cwd": "/home/climbing", "mcpServers": [], "agent_id": "soulmate"},
        }))
        sid = ""
        t_end = time.monotonic() + 120
        while time.monotonic() < t_end:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
            if msg.get("id") == 2:
                sid = (msg.get("result") or {}).get("session_id") or \
                      (msg.get("result") or {}).get("sessionId") or ""
                break
        if not sid:
            raise RuntimeError("session/new 无 session_id")
        out["session_id"] = sid
        print(f"[probe] session={sid} key={probe_key}", flush=True)

        await asyncio.sleep(3.0)  # 子进程预热窗口（打字时间同口径）

        rid = 100
        for i in range(args.turns):
            if args.mode == "tool":
                text = (f"请使用 terminal 工具执行命令 echo LATPROBE_OK_{i} "
                        f"并把输出原样告诉我。（防缓存标记 {uuid.uuid4().hex[:8]}）")
            else:
                text = QA_QUESTIONS[i % len(QA_QUESTIONS)] + \
                    f"（防缓存标记 {uuid.uuid4().hex[:8]}）"
            res = await run_turn(ws, rid, sid, text)
            res["turn"] = i + 1
            out["turns"].append(res)
            print(f"[probe] turn {i+1}: ttft={res['ttft_s']}s total={res['total_s']}s "
                  f"reply_len={res['reply_len']}", flush=True)
            rid += 1
            await asyncio.sleep(1.0)

    ttfts = [t["ttft_s"] for t in out["turns"] if t["ttft_s"] is not None]
    totals = [t["total_s"] for t in out["turns"] if t["total_s"] is not None]
    out["ttft_stats"] = {
        "n": len(ttfts),
        "median_s": round(statistics.median(ttfts), 3) if ttfts else None,
        "mean_s": round(statistics.mean(ttfts), 3) if ttfts else None,
        "max_s": round(max(ttfts), 3) if ttfts else None,
        "min_s": round(min(ttfts), 3) if ttfts else None,
    }
    out["total_stats"] = {
        "median_s": round(statistics.median(totals), 3) if totals else None,
        "max_s": round(max(totals), 3) if totals else None,
    }
    out["stage_table"] = stage_table(out["session_id"], since_ts, args.turns)
    print(json.dumps({"ttft_stats": out["ttft_stats"], "total_stats": out["total_stats"]},
                     ensure_ascii=False))
    print("── 逐段耗时（dt_ms，median/mean/max）──")
    for stage, s in sorted(out["stage_table"].items(),
                           key=lambda kv: -kv[1]["median_ms"]):
        print(f"  {stage:22s} {s['median_ms']:8.1f} {s['mean_ms']:8.1f} {s['max_ms']:8.1f}  (n={s['n']})")
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
    return out


if __name__ == "__main__":
    asyncio.run(main())
