"""turn_timing — 回合逐段插桩计时（SoulMate 首字延迟治理·单一观测真源）

用法（soulmate_agent 内）：
    from agent import turn_timing as tt
    tt.begin(session_id)                 # prompt() 入口
    tt.mark(session_id, "stage_name")    # 每完成一段打一个点
    tt.mark_once(session_id, "first_x")  # 只记第一次（首帧类事件）
    tt.end(session_id, **extra)          # 回合收口，落 JSONL

落盘：data/turn_timing.jsonl（每回合一行）：
    {"ts": iso, "session": sid, "elapsed_ms": ..., "marks":
      [{"stage": name, "t_ms": since_begin, "dt_ms": since_prev}, ...], ...extra}

设计红线：纯观测——任何异常绝不打断回合（全程 try/never-raise）；
默认开启（写本地 JSONL，微秒级，不进关键路径网络 IO）。
"""
from __future__ import annotations

import json
import os
import threading
import time
from contextlib import contextmanager

_OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
_OUT_PATH = os.path.join(_OUT_DIR, "turn_timing.jsonl")

_lock = threading.Lock()
_turns: dict[str, dict] = {}


def begin(session_id: str) -> None:
    try:
        with _lock:
            _turns[session_id] = {
                "t0": time.monotonic(),
                "marks": [],
                "seen": set(),
            }
    except Exception:  # noqa: BLE001 — 观测绝不打断回合
        pass


def mark(session_id: str, stage: str) -> None:
    try:
        with _lock:
            t = _turns.get(session_id)
            if t is None:
                return
            now = time.monotonic()
            prev = t["marks"][-1]["_t"] if t["marks"] else t["t0"]
            t["marks"].append({
                "stage": stage,
                "t_ms": round((now - t["t0"]) * 1000, 1),
                "dt_ms": round((now - prev) * 1000, 1),
                "_t": now,
            })
            t["seen"].add(stage)
    except Exception:  # noqa: BLE001
        pass


def mark_once(session_id: str, stage: str) -> None:
    try:
        with _lock:
            t = _turns.get(session_id)
            if t is None or stage in t["seen"]:
                return
        mark(session_id, stage)
    except Exception:  # noqa: BLE001
        pass


def set_extra(session_id: str, key: str, value) -> None:
    """附加观测字段（并行段逐项耗时等），随 end() 落 JSONL。"""
    try:
        with _lock:
            t = _turns.get(session_id)
            if t is None:
                return
            t.setdefault("extra", {})[key] = value
    except Exception:  # noqa: BLE001
        pass


@contextmanager
def stage(session_id: str, name: str):
    """with 包一段同步/异步临界区（同步用法；异步代码请在 await 前后各 mark）。"""
    mark(session_id, f"{name}:begin")
    try:
        yield
    finally:
        mark(session_id, name)


def end(session_id: str, **extra) -> dict | None:
    try:
        with _lock:
            t = _turns.pop(session_id, None)
        if t is None:
            return None
        marks = [
            {"stage": m["stage"], "t_ms": m["t_ms"], "dt_ms": m["dt_ms"]}
            for m in t["marks"]
        ]
        row = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()),
            "session": session_id,
            "elapsed_ms": round((time.monotonic() - t["t0"]) * 1000, 1),
            "marks": marks,
        }
        row.update(t.get("extra") or {})
        row.update(extra)
        os.makedirs(_OUT_DIR, exist_ok=True)
        with open(_OUT_PATH, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
        return row
    except Exception:  # noqa: BLE001
        return None
