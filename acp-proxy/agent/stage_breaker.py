"""stage_breaker — 阶段级断路器（15.x 首字延迟治理）。

预LLM并行组里每个拉取项（记忆/知识检索、OpenSoul 9模块、认知层、决策回读）
都是本地 HTTP；服务坏了/被自己的嵌入队列拖死时每回合都等满超时（实测组预算
1.5s 每回合打满）。断路器语义：

- 连续失败（超时/异常/耗时≥预算 80%）→ 该项跳过 N 秒（跳过=该项缺席，即
  既有降级路径「空段如实」——服务坏时本来就是空结果，等待纯属白等）；
- 每 REPROBE 秒放行一次探测请求：失败继续断路，成功立即恢复；
- 状态进程内（soulmate 每 WS 会话独立子进程；单回合内自适应即可）。

不牺牲正确性：恢复探测常开，服务一好注入即回；断路期间丢弃的项与「调用
超时返回空」可观测行为一致。env：SOULMATE_STAGE_BREAKER_BACKOFF_S（默认60）、
SOULMATE_STAGE_BREAKER_REPROBE_S（默认60）、SOULMATE_STAGE_BREAKER=off 关闭。
"""
from __future__ import annotations

import os
import threading
import time

BACKOFF_S = float(os.environ.get("SOULMATE_STAGE_BREAKER_BACKOFF_S", "60") or 60)
REPROBE_S = float(os.environ.get("SOULMATE_STAGE_BREAKER_REPROBE_S", "60") or 60)
ENABLED = (os.environ.get("SOULMATE_STAGE_BREAKER", "1") or "1") != "off"
# 一次真超时即断路（失败判据=超时/异常，慢而成功不算——本地快项永不误触）
FAIL_THRESHOLD = int(os.environ.get("SOULMATE_STAGE_BREAKER_FAILS", "1") or 1)


class StageBreaker:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._fails: dict[str, int] = {}
        self._open_until: dict[str, float] = {}
        self._probe_at: dict[str, float] = {}
        self.stats = {"skipped": 0, "probes": 0, "recovered": 0}

    def allow(self, name: str) -> bool:
        if not ENABLED:
            return True
        now = time.monotonic()
        with self._lock:
            until = self._open_until.get(name, 0.0)
            if until <= now:
                return True  # 未断路 / 到复探窗口：放行（探测）
            if now - self._probe_at.get(name, 0.0) >= REPROBE_S:
                self._probe_at[name] = now
                self.stats["probes"] += 1
                return True  # 复探放行
            self.stats["skipped"] += 1
            return False

    def record(self, name: str, ok: bool) -> None:
        if not ENABLED:
            return
        now = time.monotonic()
        with self._lock:
            if ok:
                if self._open_until.get(name, 0.0) > now:
                    self.stats["recovered"] += 1
                self._fails[name] = 0
                self._open_until.pop(name, None)
                return
            self._fails[name] = self._fails.get(name, 0) + 1
            if self._fails[name] >= FAIL_THRESHOLD:
                self._open_until[name] = now + BACKOFF_S
                self._probe_at[name] = now

    def snapshot(self) -> dict:
        with self._lock:
            return {
                "stats": dict(self.stats),
                "open": {k: round(v - time.monotonic(), 1)
                         for k, v in self._open_until.items() if v > time.monotonic()},
            }


_BREAKER: StageBreaker | None = None


def get_breaker() -> StageBreaker:
    global _BREAKER
    if _BREAKER is None:
        _BREAKER = StageBreaker()
    return _BREAKER
