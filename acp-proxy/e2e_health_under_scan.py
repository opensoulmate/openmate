#!/usr/bin/env python3
"""e2e_health_under_scan.py — ②"扫描期间 /api/health 持续 200"活体复验钉（2026-11-21 根修）。

病灶（用户实锤）：opensoul project_memory 同步扫描（7436文件/42.7s）卡死事件循环，
扫描期间 /api/health 超时 → 全站"无法连接服务器"冻屏。

复验口径（用户原话）："扫描期间 /api/health 持续 200"：
  ① 后台轮询 GET /api/health（200ms 间隔）记录每次状态码+延迟
  ② 同时 POST /api/brain/refresh?repo_root=<大仓> 触发全量重扫
  ③ 断言：扫描窗口内 /api/health 零失败、最大延迟 < 健康阈值（默认 2s）
用法: python3 e2e_health_under_scan.py [repo_root]   # 默认 /home/climbing/openmate
退出码: 0=扫描期间 health 全程 200 且不超阈  1=有超时/超阈
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
import urllib.request
from pathlib import Path

SOUL = "http://127.0.0.1:8090"
EVID_DIR = Path.home() / "openmate" / "docs" / "reports" / "evidence" / "health-under-scan"
MAX_LATENCY = float(__import__("os").environ.get("HEALTH_MAX_LATENCY", "2.0"))
POLL_INTERVAL = 0.2


async def poll_health(samples: list, stop: asyncio.Event) -> None:
    while not stop.is_set():
        t0 = time.time()
        status, lat = 0, 0.0
        try:
            def _get():
                req = urllib.request.Request(f"{SOUL}/api/health")
                with urllib.request.urlopen(req, timeout=10) as r:
                    return r.status
            status = await asyncio.to_thread(_get)
        except Exception as e:
            status = f"ERR:{type(e).__name__}"
        lat = time.time() - t0
        samples.append({"t": time.time(), "status": status, "latency": round(lat, 3)})
        await asyncio.sleep(POLL_INTERVAL)


async def trigger_refresh(repo_root: str) -> dict:
    def _post():
        req = urllib.request.Request(
            f"{SOUL}/api/brain/refresh?repo_root={urllib.parse.quote(repo_root)}",
            data=b"", method="POST")
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                return {"status": r.status, "elapsed": round(time.time() - t0, 2),
                        "body": r.read().decode(errors="replace")[:300]}
        except Exception as e:
            return {"status": f"ERR:{type(e).__name__}", "elapsed": round(time.time() - t0, 2),
                    "body": str(e)[:300]}
    return await asyncio.to_thread(_post)


import urllib.parse  # noqa: E402

async def main() -> int:
    repo_root = sys.argv[1] if len(sys.argv) > 1 else "/home/climbing/openmate"
    EVID_DIR.mkdir(parents=True, exist_ok=True)
    samples: list = []
    stop = asyncio.Event()
    poller = asyncio.create_task(poll_health(samples, stop))
    await asyncio.sleep(1.0)  # 基线
    refresh = await trigger_refresh(repo_root)
    await asyncio.sleep(2.0)  # 尾窗
    stop.set()
    await poller

    in_window = [s for s in samples if s["t"] >= (time.time() - refresh["elapsed"] - 3.5)]
    fails = [s for s in samples if s["status"] != 200]
    max_lat = max((s["latency"] for s in samples), default=0.0)
    slow = [s for s in samples if s["latency"] >= MAX_LATENCY]
    ok = not fails and not slow
    print(f"refresh: {json.dumps(refresh, ensure_ascii=False)}")
    print(f"health polls: {len(samples)}, fails(非200)={len(fails)}, "
          f"max_latency={max_lat}s, ≥{MAX_LATENCY}s 的={len(slow)}")
    if fails:
        print("failures:", fails[:8])
    if slow:
        print("slowest:", sorted(slow, key=lambda s: -s["latency"])[:5])
    out = EVID_DIR / f"health-scan-{time.strftime('%Y%m%d-%H%M%S')}.json"
    out.write_text(json.dumps({"repo_root": repo_root, "refresh": refresh,
                               "samples": samples, "max_latency": max_lat,
                               "fails": len(fails), "slow": len(slow), "ok": ok},
                              ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"== health-under-scan: {'PASS' if ok else 'FAIL'}，证据 {out} ==")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
