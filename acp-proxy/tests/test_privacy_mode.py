# -*- coding: utf-8 -*-
"""隐私模式测试（openSkydive Top3-③）：单应用可见性 + 不入历史 + 串流边界。

真源断言：①关=零行为变化；②开=白名单外应用真碰不到/看不到（browser 工具面
与应用通道同判据，目标不明 fail-closed）；③不入历史（_save_message 单点收口，
内容真值不落库）；④串流边界（screen_capture 先查边界再取帧，白名单外不出帧）。
"""

import json
import sqlite3

import pytest

from agent import privacy_mode as pm


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("SOULMATE_PRIVACY_DIR", str(tmp_path / "privacy"))
    monkeypatch.setenv("SOULMATE_APP_PREFS_PATH", str(tmp_path / "app_prefs.json"))
    monkeypatch.setenv("SOULMATE_MEMORY_PATH", str(tmp_path / "MEMORY.md"))


def _enable(whitelist):
    pm.set_enabled(True)
    pm.set_whitelist(whitelist)


# ── 开关语义 ─────────────────────────────────────────────────────

def test_disabled_zero_behavior_change():
    assert pm.is_enabled() is False
    ok, why = pm.check_app("https://anything.example/secret")
    assert ok and why == ""
    assert pm.redact_history_content("原文") == "原文"
    assert pm.memory_write_allowed()[0] is True


def test_enabled_whitelist_allow_deny():
    _enable(["dingtalk.com"])
    assert pm.check_app("https://www.dingtalk.com/im")[0] is True
    assert pm.check_app("https://im.dingtalk.com/x")[0] is True
    ok, why = pm.check_app("https://mail.corp.example/inbox")
    assert not ok and "隐私模式" in why and "白名单" in why
    # fail-closed：目标不明=不碰
    ok, why = pm.check_app("")
    assert not ok and "不明" in why


def test_whitelist_by_app_name_uses_registry():
    from agent import app_preferences as ap
    ap.add_pref("钉钉", "抄送李工", domains=["dingtalk.com"])
    _enable(["钉钉"])
    assert pm.check_app("https://www.dingtalk.com/x")[0] is True, "白名单项=应用名 → 注册表域名同义"
    assert pm.check_app("https://other.example/x")[0] is False


def test_whitelist_bounded():
    with pytest.raises(ValueError):
        pm.set_whitelist([f"app{i}" for i in range(pm.MAX_WHITELIST + 1)])


# ── browser 工具面：白名单外真碰不到（worker 未派发=根本没碰）──────────

class FakeWorker:
    def __init__(self):
        self.calls = []

    def request(self, payload, timeout):
        self.calls.append(payload)
        return {"ok": True, "result": {"url": payload["params"].get("url", ""), "title": "t"}}


def _tools():
    from agent.browser_tools import BrowserTools
    fw = FakeWorker()
    tools = BrowserTools(worker_factory=lambda *a, **k: fw)
    return tools, fw


def test_browser_tool_denied_before_dispatch():
    _enable(["good.example"])
    tools, fw = _tools()
    out = tools.run("goto", {"url": "https://evil.example/x"}, mode="worker")
    assert "隐私模式" in out and "白名单" in out
    assert fw.calls == [], "白名单外动作根本没派发到浏览器（真碰不到）"
    # 目标不明（无 goto 建立上下文）→ fail-closed 同样不碰
    out = tools.run("snapshot", {}, mode="worker")
    assert "隐私模式" in out and fw.calls == []


def test_browser_tool_whitelisted_dispatches():
    _enable(["good.example"])
    tools, fw = _tools()
    out = tools.run("goto", {"url": "https://www.good.example/x"}, mode="worker")
    assert "✅" in out
    assert len(fw.calls) == 1, "白名单内应用真派发"
    # 后续动作按最近页面 URL 继续放行
    out = tools.run("snapshot", {}, mode="worker")
    assert "📄" in out and len(fw.calls) == 2


def test_browser_tool_non_scoped_actions_not_gated():
    _enable(["good.example"])
    tools, fw = _tools()
    out = tools.run("close", {}, mode="worker")
    assert "已关闭" in out, "close 不看应用内容，不按应用圈"


# ── 应用通道（browser_bridge）：派发即拒 + 「当前应用」真源 ─────────────

def test_bridge_submit_gate_and_last_app():
    import browser_bridge as bb
    _enable(["good.example"])
    out = bb.submit_task("goto", {"url": "https://evil.example/x"})
    res = bb.wait_result(out["task_id"], wait_s=1.0)
    assert not res["ok"] and "隐私模式" in res["error"], "白名单外任务派发即拒"
    # 白名单内真派发（等待 0.2s 仍未完成=任务在队列里等应用，证明没被拒）
    out2 = bb.submit_task("goto", {"url": "https://www.good.example/y"})
    res2 = bb.wait_result(out2["task_id"], wait_s=0.2)
    assert not res2["ok"] and "隐私模式" not in res2["error"], "白名单内动作进了派发队列"
    # 结果回执的 URL 落「当前应用」真源
    bb._note_app_url("https://www.good.example/y")
    assert bb._last_app_url() == "https://www.good.example/y"


def test_screen_stream_boundary():
    import browser_bridge as bb
    _enable(["good.example"])
    bb._note_app_url("https://evil.example/now")
    out = bb.screen_capture()
    assert not out["ok"]
    assert "隐私模式" in out["error"], "串流边界先查再取帧"
    assert not out.get("data_url"), "白名单外画面绝不出现 data_url（真无泄漏）"
    assert "无源" not in out["error"], "边界先于取帧判定（先截后挡=已泄漏）"
    st = bb.screen_state()
    assert st["privacy"] is True and st["app"] == "https://evil.example/now"
    # 白名单内应用：边界放行（无应用连接时报「无源」——如实报因，非隐私拒绝）
    bb._note_app_url("https://www.good.example/z")
    out = bb.screen_capture()
    assert "隐私模式" not in out.get("error", "")


# ── 不入历史 ─────────────────────────────────────────────────────

def test_history_redaction_helper():
    _enable(["good.example"])
    assert pm.redact_history_content("秘密任务内容") == pm.HISTORY_PLACEHOLDER


def test_save_message_redacts_content(tmp_path, monkeypatch):
    """_save_message 单点收口：隐私模式开启期历史行只留占位，内容真值不落库。"""
    from agent.soulmate_agent import SoulMateAgent
    _enable(["good.example"])
    db_path = tmp_path / "hist.db"
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE agent_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,"
                 " session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    conn.execute("CREATE TABLE agent_sessions (id TEXT PRIMARY KEY,"
                 " message_count INTEGER DEFAULT 0, last_activity_at REAL)")
    conn.commit()
    ag = SoulMateAgent.__new__(SoulMateAgent)

    def _get_db():
        c = sqlite3.connect(str(db_path), timeout=30)
        c.row_factory = sqlite3.Row
        return c

    ag._get_db = _get_db
    ag._ensure_session_row = lambda sid: None
    ag._merge_session_meta = lambda sid, meta: meta
    ag._msg_ts = {}
    marker = "PRIVACY-UNIT-MARKER-8899"
    ag._save_message("s1", "user", f"帮我处理 {marker} 这个敏感任务", ts=1.0)
    ag._save_message("s1", "assistant", f"已完成 {marker}", ts=2.0)
    rows = conn.execute("SELECT role, content, metadata FROM agent_messages").fetchall()
    conn.close()
    assert len(rows) == 2, "行还在（会话结构完整）"
    for r in rows:
        assert marker not in r["content"], "任务内容真值绝不落历史"
        assert r["content"] == pm.HISTORY_PLACEHOLDER
    assert all("privacy_redacted" in (r["metadata"] or "") for r in rows)


def test_progress_update_and_final_takeover_redacted(tmp_path, monkeypatch):
    """增量落库 UPDATE 与最终接管 UPDATE 两个漏口的回归钉（真机探针实测漏过）。"""
    from agent.soulmate_agent import SoulMateAgent
    _enable(["good.example"])
    db_path = tmp_path / "hist2.db"
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE agent_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,"
                 " session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
    conn.execute("CREATE TABLE agent_sessions (id TEXT PRIMARY KEY,"
                 " message_count INTEGER DEFAULT 0, last_activity_at REAL)")
    conn.commit()
    conn.close()

    def _get_db():
        c = sqlite3.connect(str(db_path), timeout=30)
        c.row_factory = sqlite3.Row
        return c

    ag = SoulMateAgent.__new__(SoulMateAgent)
    ag._get_db = _get_db
    ag._ensure_session_row = lambda sid: None
    ag._merge_session_meta = lambda sid, meta: meta
    ag._msg_ts = {}
    ag.sessions = {}
    marker = "PRIV-UNIT-MARKER-7788"
    # 增量落库：首插（走 _save_message）+ 后续 UPDATE（原生 UPDATE 漏口①）
    ag._save_progress("s2", f"半截 {marker}", turn_key="t1")
    ag._save_progress("s2", f"流式全文 {marker} 继续长", turn_key="t1")
    # 最终接管：原生 UPDATE 把完整回复写回增量行（漏口②）
    ag._save_message_final("s2", f"最终回复 {marker} 全文", turn_key="t1")
    conn = _get_db()
    rows = conn.execute("SELECT content, metadata FROM agent_messages WHERE session_id='s2'").fetchall()
    conn.close()
    assert len(rows) == 1, "进度行被最终回复原地接管（一行）"
    assert marker not in rows[0]["content"], "两个 UPDATE 漏口都堵住（真值不落历史）"
    assert rows[0]["content"] == pm.HISTORY_PLACEHOLDER
    assert "privacy_redacted" in (rows[0]["metadata"] or "")


def test_memory_write_blocked_in_privacy():
    from agent.persistent_memory import PersistentMemory
    _enable(["good.example"])
    mem = PersistentMemory()
    ok, msg = mem.append("记住：这是隐私任务里的东西")
    assert not ok and "隐私模式" in msg
    ok, msg = mem.write("# 覆盖写隐私内容")
    assert not ok and "隐私模式" in msg
    assert pm.memory_write_allowed()[0] is False


# ── 状态回读（设置面板数据源）──────────────────────────────────────

def test_snapshot_and_set():
    assert pm.set_enabled(True) is True
    out = pm.set_whitelist(["a.example", "b.example", "a.example"])
    assert out == ["a.example", "b.example"]
    snap = pm.snapshot()
    assert snap["enabled"] is True and snap["whitelist"] == ["a.example", "b.example"]
