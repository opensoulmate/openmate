"""持久目标存储（Persistent Goals，Hermes 借鉴清单第 14 件）—— 目标存档单一真源。

功能归属判定（开工先考古，禁平行造）：
- 与 /tasks 任务收发台不同：那是人派工单（claim/heartbeat/deliver/verify，flow_engine
  开单）；目标=**会话内常驻意图**，无需派单、不进工单账。
- 与 /api/schedule 日程不同：日程=时间到点一次性 remind/delegate；目标=意图驱动，
  每轮回合后判定续轮，直到客观达成。
- 与 /will 流程不同：那是编排引擎；目标不建流程。
- 与长任务自治（long_task_autonomy）不同：那是有界计划任务（plan→steps→检查点）；
  目标=常驻意图（Ralph loop 式自驱），达成判定复用其「自报≠完成」精神。

本层只做**持久化壳**（目标存档/状态机/进度事件/CAS 认领）：跨轮次调度与达成判定
在 agent/goal_loop.py（循环方法论内核=ai-engineering 五层栈，不造新循环引擎）。

存储：acp-proxy/data/session_goals.db（SQLite，跨进程：命令在 soulmate 子进程、
目标环在 acp-proxy 主进程）。DDL 全 ADDITIVE（CREATE IF NOT EXISTS），坏库只报错
不静默。测试隔离：SOULMATE_GOAL_DB 环境变量指向临时库。
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
import uuid
from pathlib import Path

logger = logging.getLogger("acp-proxy.goal_store")

# 运行时数据目录（long_task_autonomy 同款）
DATA_DIR = Path(os.environ.get(
    "ACP_PROXY_DATA_DIR",
    str(Path(__file__).resolve().parent.parent / "data"),
))

# 目标状态机：active 常驻推进 / paused 暂停 / achieved 客观达成 / cleared 用户撤销 /
# blocked 受阻升级人工 / exhausted 预算用尽升级人工 / replaced 被新目标替换
STATUSES = ("active", "paused", "achieved", "cleared", "blocked", "exhausted",
            "stopped", "replaced")
CLOSED_STATUSES = ("achieved", "cleared", "blocked", "exhausted", "stopped", "replaced")

# 默认迭代预算（loop-engineering 动态迭代预算：复杂度先验，绝对上限 5）；
# 用户 /goal 预算：N 显式覆盖（用户拍板胜过先验），安全硬顶 25 防失控配置。
DEFAULT_TURN_BUDGET = 5
MAX_TURN_BUDGET = 25


def db_path() -> str:
    """存储路径（每次现读 env——测试隔离零缓存）。"""
    return os.environ.get("SOULMATE_GOAL_DB") or str(DATA_DIR / "session_goals.db")


def _conn() -> sqlite3.Connection:
    con = sqlite3.connect(db_path(), timeout=30)
    con.row_factory = sqlite3.Row
    return con


def _ensure_schema(con: sqlite3.Connection) -> None:
    """DDL 幂等（ADDITIVE：只建新表/新索引，不动存量列语义）。"""
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS session_goals (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            user_id TEXT,
            description TEXT NOT NULL,
            criteria TEXT DEFAULT '',
            constraints TEXT DEFAULT '',
            verify_cmds TEXT DEFAULT '[]',
            milestones TEXT DEFAULT '[]',
            collab TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            turns_used INTEGER NOT NULL DEFAULT 0,
            turn_budget INTEGER NOT NULL DEFAULT 5,
            hard_cap INTEGER NOT NULL DEFAULT 5,
            kickoff_pending INTEGER NOT NULL DEFAULT 1,
            cursor_id INTEGER NOT NULL DEFAULT 0,
            judge_reason TEXT DEFAULT '',
            judge_score REAL,
            last_score REAL,
            fail_streak INTEGER NOT NULL DEFAULT 0,
            fail_mode TEXT DEFAULT '',
            conv_streak INTEGER NOT NULL DEFAULT 0,
            step_owner TEXT,
            step_started_at REAL,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL,
            closed_at REAL
        );
        CREATE INDEX IF NOT EXISTS idx_session_goals_session
            ON session_goals(session_id);
        CREATE TABLE IF NOT EXISTS goal_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            goal_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            ts REAL NOT NULL,
            kind TEXT NOT NULL,
            detail TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_goal_events_goal
            ON goal_events(goal_id);
        """
    )
    # ADDITIVE 幂等补列（老库缺列才 ALTER，重复添加=duplicate column 炸表）
    cols = {r[1] for r in con.execute("PRAGMA table_info(session_goals)")}
    if "milestones" not in cols:
        con.execute("ALTER TABLE session_goals ADD COLUMN milestones TEXT DEFAULT '[]'")
        con.commit()


def _row_to_goal(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    g = dict(row)
    try:
        g["verify_cmds"] = json.loads(g.get("verify_cmds") or "[]")
    except (ValueError, TypeError):
        g["verify_cmds"] = []
    try:
        g["milestones"] = json.loads(g.get("milestones") or "[]")
    except (ValueError, TypeError):
        g["milestones"] = []
    return g


# ── 写入 ──────────────────────────────────────────────────────────


def set_goal(
    session_id: str,
    description: str,
    criteria: str = "",
    constraints: str = "",
    verify_cmds: list[str] | None = None,
    milestones: list[str] | None = None,
    collab: str = "",
    turn_budget: int | None = None,
    user_id: str = "",
) -> dict:
    """立（或替换）持久目标——同会话旧活跃目标置 replaced（Hermes /goal 语义）。

    返回新目标行。turn_budget：用户显式预算优先，缺省=动态预算先验 DEFAULT。
    """
    description = (description or "").strip()
    if not description:
        raise ValueError("goal description required")
    try:
        budget = int(turn_budget) if turn_budget else DEFAULT_TURN_BUDGET
    except (TypeError, ValueError):
        budget = DEFAULT_TURN_BUDGET
    budget = max(1, min(budget, MAX_TURN_BUDGET))
    # 规格自洽：里程碑节奏门每轮恰做一个 → 预算必须 ≥ 里程碑数（否则必半途预算用尽）
    ms_list = list(milestones or [])
    if ms_list:
        budget = max(budget, min(len(ms_list), MAX_TURN_BUDGET))
    now = time.time()
    gid = f"goal_{uuid.uuid4().hex[:12]}"
    con = _conn()
    try:
        _ensure_schema(con)
        con.execute(
            "UPDATE session_goals SET status='replaced', closed_at=?, updated_at=? "
            "WHERE session_id=? AND status='active'",
            (now, now, session_id),
        )
        con.execute(
            "INSERT INTO session_goals (id, session_id, user_id, description, criteria,"
            " constraints, verify_cmds, milestones, collab, status, turn_budget, hard_cap,"
            " kickoff_pending, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?, 'active', ?, ?, 1, ?, ?)",
            (
                gid, session_id, str(user_id or ""), description,
                (criteria or "").strip(), (constraints or "").strip(),
                json.dumps(list(verify_cmds or []), ensure_ascii=False),
                json.dumps(ms_list, ensure_ascii=False),
                (collab or "").strip(), budget, budget, now, now,
            ),
        )
        con.commit()
    finally:
        con.close()
    # 事件另开连接写（禁嵌套连接：写事务未关时第二连接必锁死 30s）
    add_event(gid, session_id, "set",
              json.dumps({"description": description[:200],
                          "criteria": criteria[:200],
                          "verify_cmds": verify_cmds or [],
                          "turn_budget": budget}, ensure_ascii=False))
    return get(gid) or {}


def get(goal_id: str) -> dict | None:
    con = _conn()
    try:
        _ensure_schema(con)
        return _row_to_goal(con.execute(
            "SELECT * FROM session_goals WHERE id=?", (goal_id,)).fetchone())
    finally:
        con.close()


def get_active(session_id: str) -> dict | None:
    """会话当前活跃目标（无=None）。"""
    con = _conn()
    try:
        _ensure_schema(con)
        return _row_to_goal(con.execute(
            "SELECT * FROM session_goals WHERE session_id=? AND status='active' "
            "ORDER BY created_at DESC LIMIT 1", (session_id,)).fetchone())
    finally:
        con.close()


def latest(session_id: str) -> dict | None:
    """会话最近一个目标（含已完结——状态可见性用）。"""
    con = _conn()
    try:
        _ensure_schema(con)
        return _row_to_goal(con.execute(
            "SELECT * FROM session_goals WHERE session_id=? "
            "ORDER BY created_at DESC LIMIT 1", (session_id,)).fetchone())
    finally:
        con.close()


def list_for_session(session_id: str, limit: int = 20) -> list[dict]:
    con = _conn()
    try:
        _ensure_schema(con)
        rows = con.execute(
            "SELECT * FROM session_goals WHERE session_id=? "
            "ORDER BY created_at DESC LIMIT ?", (session_id, int(limit))).fetchall()
        return [g for g in (_row_to_goal(r) for r in rows) if g is not None]
    finally:
        con.close()


def update(goal_id: str, **fields) -> dict | None:
    """按白名单更新目标列（禁任意列写入）。"""
    allowed = {
        "description", "criteria", "constraints", "verify_cmds", "milestones", "collab",
        "status", "turn_budget", "hard_cap", "kickoff_pending", "cursor_id",
        "judge_reason", "judge_score", "last_score", "fail_streak", "fail_mode",
        "conv_streak", "user_id", "turns_used",
    }
    sets, params = [], []
    for k, v in fields.items():
        if k not in allowed:
            raise ValueError(f"goal_store.update: column {k} not allowed")
        if k in ("verify_cmds", "milestones") and not isinstance(v, str):
            v = json.dumps(list(v or []), ensure_ascii=False)
        sets.append(f"{k}=?")
        params.append(v)
    if not sets:
        return get(goal_id)
    sets.append("updated_at=?")
    params.append(time.time())
    params.append(goal_id)
    con = _conn()
    try:
        _ensure_schema(con)
        con.execute(f"UPDATE session_goals SET {', '.join(sets)} WHERE id=?", params)
        con.commit()
    finally:
        con.close()
    return get(goal_id)


def close(goal_id: str, status: str, reason: str = "") -> dict | None:
    """终态收口（achieved/cleared/blocked/exhausted/replaced）。"""
    if status not in CLOSED_STATUSES:
        raise ValueError(f"close: bad status {status}")
    now = time.time()
    con = _conn()
    try:
        _ensure_schema(con)
        con.execute(
            "UPDATE session_goals SET status=?, judge_reason=?, closed_at=?,"
            " updated_at=?, step_owner=NULL, step_started_at=NULL WHERE id=?",
            (status, (reason or "")[:500], now, now, goal_id),
        )
        con.commit()
    finally:
        con.close()
    return get(goal_id)


# ── CAS 认领（a/b 双实例 at-most-once：每轮每目标只许一个执行者） ──


def claim_step(goal_id: str, owner: str, stale_s: float = 1200.0) -> bool:
    """认领一个推进步。UPDATE rowcount==1=唯一赢家；陈旧认领（进程死于半途）可被接管。"""
    now = time.time()
    con = _conn()
    try:
        _ensure_schema(con)
        cur = con.execute(
            "UPDATE session_goals SET step_owner=?, step_started_at=? "
            "WHERE id=? AND status='active' AND"
            " (step_started_at IS NULL OR step_started_at < ?)",
            (str(owner), now, goal_id, now - float(stale_s)),
        )
        con.commit()
        return cur.rowcount == 1
    finally:
        con.close()


def release_step(goal_id: str) -> None:
    con = _conn()
    try:
        _ensure_schema(con)
        con.execute(
            "UPDATE session_goals SET step_owner=NULL, step_started_at=NULL WHERE id=?",
            (goal_id,),
        )
        con.commit()
    finally:
        con.close()


# ── 触发游标（哪些回合输出待判定） ──────────────────────────────────


def session_max_msg_id(agent, session_id: str) -> int:
    """会话当前最大 agent_messages id（触发判据：> cursor_id = 有新回合输出待判定）。"""
    try:
        db = agent._get_db()
        try:
            row = db.execute(
                "SELECT MAX(id) FROM agent_messages WHERE session_id=?",
                (session_id,)).fetchone()
        finally:
            db.close()
        return int(row[0]) if row and row[0] is not None else 0
    except Exception as e:  # noqa: BLE001
        logger.warning("[goal-store] max msg id failed: %s", e)
        return 0


def mark_cursor(goal_id: str, up_to_id: int) -> None:
    con = _conn()
    try:
        _ensure_schema(con)
        con.execute(
            "UPDATE session_goals SET cursor_id=?, updated_at=? WHERE id=?",
            (int(up_to_id), time.time(), goal_id),
        )
        con.commit()
    finally:
        con.close()


# ── 进度事件账（可见性真源之一：聊天消息行之外的结构化留痕） ────────


def add_event(goal_id: str, session_id: str, kind: str, detail: str = "") -> int:
    con = _conn()
    try:
        _ensure_schema(con)
        cur = con.execute(
            "INSERT INTO goal_events (goal_id, session_id, ts, kind, detail)"
            " VALUES (?,?,?,?,?)",
            (goal_id, session_id, time.time(), str(kind), (detail or "")[:2000]),
        )
        con.commit()
        return int(cur.lastrowid or 0)
    finally:
        con.close()


def events(goal_id: str, limit: int = 50) -> list[dict]:
    con = _conn()
    try:
        _ensure_schema(con)
        rows = con.execute(
            "SELECT * FROM goal_events WHERE goal_id=? ORDER BY id DESC LIMIT ?",
            (goal_id, int(limit))).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def loop_records(goal_id: str, limit: int = 3) -> list[dict]:
    """最近 loop 记录（loop-engineering Loop记录模板字段）——续轮 prompt 的 OPRO 历史块。"""
    con = _conn()
    try:
        _ensure_schema(con)
        rows = con.execute(
            "SELECT * FROM goal_events WHERE goal_id=? AND kind='judge' "
            "ORDER BY id DESC LIMIT ?", (goal_id, int(limit))).fetchall()
        out = []
        for r in rows:
            try:
                out.append(json.loads(r["detail"] or "{}"))
            except (ValueError, TypeError):
                continue
        return list(reversed(out))
    finally:
        con.close()


def active_goals() -> list[dict]:
    """全部活跃目标（目标环轮询面）。"""
    con = _conn()
    try:
        _ensure_schema(con)
        rows = con.execute(
            "SELECT * FROM session_goals WHERE status='active' "
            "ORDER BY created_at ASC").fetchall()
        return [g for g in (_row_to_goal(r) for r in rows) if g is not None]
    finally:
        con.close()
