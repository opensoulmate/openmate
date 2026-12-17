"""记忆写入审批门客户端（Hermes 借鉴清单第 13 件）——acp-proxy 侧写入缝统一走
OpenSoul 记忆写入审批门（src/hippo/memory_write_gate.py 为规则/队列/审计单一真源）。

治理总纲（用户定案）：默认自动写+规则自审直拦（流水/凭据/编造），仅例外人审
（涉敏 PII/画像改写/判不确定）；高频弹窗=审批轰炸，严禁。

单入口纪律（禁各处散装 urllib）：
- `submit(...)`        → POST /api/hippo/write-gate/submit（判定+挂单+归一审计）
- `profile_write(...)` → POST /api/hippo/write-gate/profile-write（画像面裁决）
- `review(...)`        → POST /api/hippo/write-gate/review（弹窗放行/拒绝回传）
- `list_approved_unapplied(...)` → 已放行待落地（MEMORY.md 面懒落地用）
- `mark_applied(...)`  → 落地回执
- `write_memory_audit(...)` → 本地直写审计真表 memory_audit（与
  persistent_memory.write_gate_reject_audit 同库同形：OpenSoul hippo LTM 库，
  归一不平行造；记账失败不毁主流程，返回 "" 由调用方如实报）

门不可达：HTTP 面返回 None，调用方按各自降级策略处置（画像改写=暂缓待审，
条目追加=按本地准入走并告警）——禁静默假装"自动放行"。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import sqlite3
import time
import urllib.error
import urllib.request

logger = logging.getLogger("acp-agent.memory-write-gate")

# 审计真源（与 persistent_memory.DEFAULT_AUDIT_DB_PATH 同一真表；env 可换测试库）
DEFAULT_AUDIT_DB_PATH = str(
    os.path.expanduser("~/.hermes/opensoul/hippo/long_term_memory.db")
)

SUBMIT_PATH = "/api/hippo/write-gate/submit"
PROFILE_WRITE_PATH = "/api/hippo/write-gate/profile-write"
REVIEW_PATH = "/api/hippo/write-gate/review"
PENDING_PATH = "/api/hippo/write-gate/pending"
MARK_APPLIED_PATH = "/api/hippo/write-gate/mark-applied"

GATE_TIMEOUT = 2.5


def gate_enabled() -> bool:
    """SOULMATE_WRITE_GATE=off = 测试面/应急旁路（判定=auto 不打 HTTP）。

    仅限单测隔离与应急；生产保持 on（off 时画像改写不再走人审，属显式降级）。
    """
    return (os.environ.get("SOULMATE_WRITE_GATE") or "on").strip().lower() != "off"


def _bypass_verdict() -> dict:
    return {
        "action": "auto",
        "rule": "gate_bypassed_by_env",
        "reason": "SOULMATE_WRITE_GATE=off (explicit bypass)",
        "target": "",
        "approval_id": "",
        "category": "",
    }


def _base_url() -> str:
    try:
        from agent.memory_hybrid import _base_url as hybrid_base

        return hybrid_base()
    except Exception:
        return os.environ.get("OPENSOUL_BASE") or "http://127.0.0.1:8090"


def _post(path: str, payload: dict, timeout: float = GATE_TIMEOUT) -> dict | None:
    try:
        req = urllib.request.Request(
            _base_url() + path,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError) as exc:
        logger.warning("[write-gate] %s unreachable: %s", path, exc)
        return None


def submit(
    content: str,
    *,
    target: str = "memory_file",
    source: str = "",
    item_key: str = "",
    fact_type: str = "",
    memory_type: str = "",
    rewrite_existing: bool = False,
    old_value: str = "",
    write_mode: str = "explicit",
    human_meditated: bool = True,
    has_provenance: bool = False,
    document: bool = False,
) -> dict | None:
    """提交一次记忆写入给审批门裁决。None=门不可达（调用方降级处置）。"""
    if not gate_enabled():
        v = _bypass_verdict()
        v["target"] = target
        return v
    return _post(
        SUBMIT_PATH,
        {
            "content": content,
            "target": target,
            "source": source,
            "item_key": item_key,
            "fact_type": fact_type,
            "memory_type": memory_type,
            "rewrite_existing": bool(rewrite_existing),
            "old_value": old_value or "",
            "write_mode": write_mode,
            "human_meditated": bool(human_meditated),
            "has_provenance": bool(has_provenance),
            "document": bool(document),
        },
    )


def profile_write(
    fact_type: str,
    key: str,
    value: str,
    *,
    old_value: str = "",
    rewrite_existing: bool = False,
    source: str = "profile_record",
) -> dict | None:
    """画像/偏好写入裁决（profile_record 缝专用口）。None=门不可达。"""
    if not gate_enabled():
        v = _bypass_verdict()
        v["target"] = "profile"
        return v
    return _post(
        PROFILE_WRITE_PATH,
        {
            "fact_type": fact_type,
            "key": key,
            "value": value,
            "old_value": old_value or "",
            "rewrite_existing": bool(rewrite_existing),
            "write_mode": "explicit",
            "source": source,
        },
    )


def review(approval_id: str, verdict: str, content: str | None = None, note: str = "") -> dict | None:
    """复核回传（人审结果落地面）。verdict: approve | reject。"""
    return _post(
        REVIEW_PATH,
        {
            "approval_id": approval_id,
            "verdict": verdict,
            "content": content,
            "note": note,
        },
        timeout=5.0,
    )


def list_approved_unapplied(target: str = "memory_file") -> list[dict] | None:
    """已放行待落地的审批单（懒落地用）。None=门不可达（调用方冷却，不误报）。"""
    try:
        url = f"{_base_url()}{PENDING_PATH}?status=approved&target={target}&limit=100"
        with urllib.request.urlopen(url, timeout=GATE_TIMEOUT) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        rows = data.get("approvals") or []
        return [r for r in rows if not r.get("applied")]
    except (urllib.error.URLError, OSError, ValueError) as exc:
        logger.debug("[write-gate] approved-unapplied fetch failed: %s", exc)
        return None


def mark_applied(approval_id: str) -> bool:
    body = _post(MARK_APPLIED_PATH, {"approval_id": approval_id, "applied": True})
    return bool(body and body.get("ok"))


def write_memory_audit(
    memory_id: str,
    event: str,
    old_value: str = "",
    new_value: str = "",
    reason: str = "",
) -> str:
    """写审计真表 memory_audit（归一：与 OpenSoul hippo 写审计同表同形）。

    记账失败不毁主流程（mem0 §1.1 的反面是"失败可见"，不是"失败砸流程"）——
    返回 audit_id；失败返回 "" 由调用方如实报「审计未留痕」。
    """
    db = os.environ.get("SOULMATE_MEMORY_AUDIT_DB") or DEFAULT_AUDIT_DB_PATH
    digest = hashlib.sha256(f"{memory_id}:{event}:{time.time()}".encode("utf-8")).hexdigest()[:12]
    audit_id = f"aud_{digest}"
    try:
        with sqlite3.connect(db) as conn:
            conn.execute(
                """CREATE TABLE IF NOT EXISTS memory_audit (
                    audit_id TEXT PRIMARY KEY,
                    memory_id TEXT NOT NULL,
                    event TEXT NOT NULL,
                    old_value TEXT DEFAULT '',
                    new_value TEXT DEFAULT '',
                    is_deleted INTEGER DEFAULT 0,
                    reason TEXT DEFAULT '',
                    created_at REAL NOT NULL
                )"""
            )
            conn.execute(
                """INSERT INTO memory_audit
                   (audit_id, memory_id, event, old_value, new_value, is_deleted, reason, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (audit_id, memory_id, event, old_value[:500], new_value[:500], 0, reason, time.time()),
            )
            conn.commit()
        return audit_id
    except Exception:
        return ""
