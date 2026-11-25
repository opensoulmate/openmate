# -*- coding: utf-8 -*-
"""消息时间戳同源回归（2026-11-25「历史时间差一点」根修契约）。

病灶：历史显示的时间=写库时刻（进度行节流落盘，比直播晚1s+），直播=本地收包时刻，
两面两个钟。契约：消息时间=开始显示时刻，直播气泡与历史落库同显一值——
① _msg_stamp 一次定格复用；② 文本推送随帧带 _meta.ts=定格值；
③ assistant 行落库 timestamp=同一值；④ 用户消息收 _meta.client_ts（合法窗口），
坏时钟回落服务端时刻。"""
import os
import sqlite3
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from agent.soulmate_agent import SoulMateAgent  # noqa: E402


def _mk(tmp_path):
    inst = object.__new__(SoulMateAgent)
    inst.sessions = {}
    inst._msg_ts = {}
    inst._turn_origin = {}
    inst._session_sources = {}
    inst._db_path = str(tmp_path / "t.db")
    db = sqlite3.connect(inst._db_path)
    db.execute("CREATE TABLE agent_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, "
               "session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    db.execute("CREATE TABLE agent_sessions (id TEXT PRIMARY KEY, user_id TEXT, "
               "message_count INTEGER DEFAULT 0, last_activity_at REAL)")
    db.commit()
    db.close()
    inst._ensure_session_row = lambda sid: None
    inst._merge_session_meta = lambda sid, m: m
    return inst


def test_msg_stamp_freezes_and_update_carries_meta_ts(tmp_path):
    inst = _mk(tmp_path)
    ts1 = inst._msg_stamp("s1")
    time.sleep(0.01)
    assert inst._msg_stamp("s1") == ts1, "同一消息时间戳一次定格"
    upd = inst._text_update("s1", "你好")
    dumped = upd.model_dump(by_alias=True, exclude_none=True)
    assert dumped["_meta"]["ts"] == ts1, "推送随帧带 _meta.ts=定格值"


def test_assistant_row_timestamp_is_message_start_not_write_time(tmp_path):
    inst = _mk(tmp_path)
    inst._msg_ts["s1"] = 1234.5  # 消息起始时刻（人为定格）
    time.sleep(0.01)
    inst._save_message("s1", "assistant", "回复内容")
    db = sqlite3.connect(inst._db_path)
    ts = db.execute("SELECT timestamp FROM agent_messages WHERE role='assistant'").fetchone()[0]
    assert ts == 1234.5, f"assistant 行时间=消息起始时刻，不是写库时刻: {ts}"


def test_user_row_uses_client_ts(tmp_path):
    inst = _mk(tmp_path)
    inst._save_message("s1", "user", "问题", ts=2000.25)
    inst._save_message("s1", "user", "问题2")  # 无 client_ts=服务端时刻
    db = sqlite3.connect(inst._db_path)
    rows = [r[0] for r in db.execute("SELECT timestamp FROM agent_messages WHERE role='user' ORDER BY id")]
    assert rows[0] == 2000.25
    assert abs(rows[1] - time.time()) < 5


def test_valid_client_ts_window():
    now = 1_700_000_000.0
    assert SoulMateAgent._valid_client_ts(now - 10, now=now) == now - 10
    assert SoulMateAgent._valid_client_ts(str(now - 10), now=now) == now - 10
    assert SoulMateAgent._valid_client_ts(now + 1000, now=now) is None  # 未来钟
    assert SoulMateAgent._valid_client_ts(now - 30 * 86400, now=now) is None  # 太旧
    assert SoulMateAgent._valid_client_ts("abc", now=now) is None
    assert SoulMateAgent._valid_client_ts(None, now=now) is None
    assert SoulMateAgent._valid_client_ts(-1, now=now) is None
