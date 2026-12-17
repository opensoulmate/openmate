# -*- coding: utf-8 -*-
"""记忆写入审批门 acp-proxy 写入缝契约测试（Hermes 借鉴清单第 13 件）。

真源=OpenSoul memory_write_gate（规则/队列/审计单一真源），本面只测缝的行为：
1. 画像写入缝（profile_record → record_fact）：auto 自写+归一审计 / review 挂起 /
   block 拒收；偏好·身份级改写=例外人审；门不可达=改写暂缓（fail-closed）、
   新增放行（fail-open 降级）
2. MEMORY.md 写入缝（memory_append/memory_write）：例外类挂起、放行懒落地、
   流水就地拦（既有记忆纪律）、自动模式开关同门
3. 审计归一：处置全落 memory_audit（同表同形），禁平行造

门缝测试用 FakeGate 注入（conftest `_isolate_memory_write_gate` 缺省 off——单测
绝不打 live :8090）。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agent import memory_write_gate_client as gate_client  # noqa: E402
from agent.persistent_memory import PersistentMemory  # noqa: E402
from agent.user_preferences import UserPreferenceLearner  # noqa: E402


def _audit_rows(event=None):
    import os
    import sqlite3

    db = os.environ.get("SOULMATE_MEMORY_AUDIT_DB") or str(Path(__file__).resolve().parent / "fallback_audit.db")
    with sqlite3.connect(db) as conn:
        sql = "SELECT event, old_value, new_value, reason FROM memory_audit"
        params = []
        if event:
            sql += " WHERE event = ?"
            params.append(event)
        return conn.execute(sql, params).fetchall()


class FakeGate:
    """可控审批门桩（返回预设裁决并记录调用）。"""

    def __init__(self, action="auto", approval_id="apr_fake", rule="ok"):
        self.action = action
        self.approval_id = approval_id
        self.rule = rule
        self.calls = []

    def profile_write(self, fact_type, key, value, **kw):
        self.calls.append(("profile_write", fact_type, key, value, kw))
        return {
            "action": self.action,
            "rule": self.rule,
            "reason": "fake",
            "approval_id": self.approval_id if self.action == "review" else "",
        }

    def submit(self, content, **kw):
        self.calls.append(("submit", content, kw))
        return {
            "action": self.action,
            "rule": self.rule,
            "reason": "fake",
            "approval_id": self.approval_id if self.action == "review" else "",
        }


def _install(monkeypatch, fake):
    monkeypatch.setattr(gate_client, "profile_write", fake.profile_write)
    monkeypatch.setattr(gate_client, "submit", fake.submit)
    return fake


# ── 画像写入缝（profile_record）──────────────────────────────────────


class TestProfileSeam:
    def test_auto_write_lands_and_audits(self, tmp_path, monkeypatch):
        fake = _install(monkeypatch, FakeGate(action="auto"))
        l = UserPreferenceLearner(db_path=str(tmp_path / "p.db"))
        ok, msg = l.record_fact("preference", "响应风格", "简洁")
        assert ok and "已记录" in msg
        assert l.get_profile_summary() != "（用户画像为空：还没有记录任何偏好/环境事实/身份）"
        adds = _audit_rows("ADD")
        assert len(adds) == 1 and adds[0][2] == "简洁"

    def test_review_holds_write(self, tmp_path, monkeypatch):
        _install(monkeypatch, FakeGate(action="auto"))
        l = UserPreferenceLearner(db_path=str(tmp_path / "p.db"))
        ok, msg = l.record_fact("identity", "角色", "初级开发")  # 首记=自动
        assert ok, msg
        _install(monkeypatch, FakeGate(action="review", approval_id="apr_2"))
        ok, msg = l.record_fact("identity", "角色", "资深架构师")  # 大幅改写=人审
        assert ok is False
        assert "挂起待用户确认" in msg and "apr_2" in msg
        # 真未落库
        assert "资深架构师" not in l.get_profile_summary()
        assert "初级开发" in l.get_profile_summary()

    def test_block_refuses(self, tmp_path, monkeypatch):
        _install(monkeypatch, FakeGate(action="block", rule="secret"))
        l = UserPreferenceLearner(db_path=str(tmp_path / "p.db"))
        ok, msg = l.record_fact("preference", "密码", "password=xxxxxxxxxxxx")
        assert ok is False and "拦下" in msg

    def test_major_rewrite_consulted_with_old_value(self, tmp_path, monkeypatch):
        fake = _install(monkeypatch, FakeGate(action="auto"))
        l = UserPreferenceLearner(db_path=str(tmp_path / "p.db"))
        l.record_fact("identity", "角色", "初级开发")
        fake.calls.clear()
        l.record_fact("identity", "角色", "资深架构师")
        kind, ft, key, value, kw = fake.calls[0]
        assert kind == "profile_write"
        assert kw["rewrite_existing"] is True
        assert kw["old_value"] == "初级开发"
        # 改写落库 + UPDATE 审计（old→new 归一）
        updates = _audit_rows("UPDATE")
        assert len(updates) == 1
        assert updates[0][1] == "初级开发" and updates[0][2] == "资深架构师"

    def test_gate_unreachable_major_rewrite_fails_closed(self, tmp_path, monkeypatch):
        """偏好/身份级改写必须过门：门不可达=暂缓+审计留痕，绝不静默改写。"""
        monkeypatch.setattr(gate_client, "profile_write", lambda *a, **k: None)
        l = UserPreferenceLearner(db_path=str(tmp_path / "p.db"))
        l.record_fact("identity", "角色", "初级开发")
        ok, msg = l.record_fact("identity", "角色", "资深架构师")
        assert ok is False and "已暂缓" in msg
        assert "初级开发" in l.get_profile_summary()
        pendings = _audit_rows("APPROVAL_PENDING")
        assert len(pendings) == 1 and "gate_unreachable" in pendings[0][3]

    def test_gate_unreachable_increment_fails_open(self, tmp_path, monkeypatch):
        monkeypatch.setattr(gate_client, "profile_write", lambda *a, **k: None)
        l = UserPreferenceLearner(db_path=str(tmp_path / "p.db"))
        ok, msg = l.record_fact("environment", "操作系统", "Arch Linux")
        assert ok is True and "本地准入放行" in msg
        assert "Arch Linux" in l.get_profile_summary()


# ── MEMORY.md 写入缝（memory_append / memory_write）────────────────


class TestMemoryFileSeam:
    def test_append_auto_lands_with_audit(self, tmp_path, monkeypatch):
        _install(monkeypatch, FakeGate(action="auto"))
        pm = PersistentMemory(path=str(tmp_path / "MEMORY.md"))
        ok, msg = pm.append("教训：部署前必须跑冒烟测试")
        assert ok and "已追加" in msg
        assert "部署前必须跑冒烟测试" in pm.read()
        adds = _audit_rows("ADD")
        assert len(adds) == 1 and "部署前必须跑冒烟测试" in adds[0][2]

    def test_append_review_holds(self, tmp_path, monkeypatch):
        _install(monkeypatch, FakeGate(action="review", approval_id="apr_m1"))
        pm = PersistentMemory(path=str(tmp_path / "MEMORY.md"))
        ok, msg = pm.append("偏好：今后报告一律用图表")
        assert ok is False and "挂起待用户审批" in msg and "apr_m1" in msg
        assert pm.read().startswith("(持久记忆文件不存在") or "图表" not in pm.read()

    def test_append_flow_rejected_locally_before_gate(self, tmp_path, monkeypatch):
        """记忆纪律既有面：流水就地拒收（gate 不背这口锅，也不弹窗）。"""
        fake = _install(monkeypatch, FakeGate(action="auto"))
        pm = PersistentMemory(path=str(tmp_path / "MEMORY.md"))
        ok, msg = pm.append("正在生成报告")
        assert ok is False and "准入校验" in msg
        assert fake.calls == []  # 流水=本地直拦，不打审批门

    def test_write_document_surface_skips_flow_but_checks_secrets(self, tmp_path, monkeypatch):
        """整页改写：标题/表格是文档合法结构（document 面）；凭据照拦。"""
        fake = _install(monkeypatch, FakeGate(action="auto"))
        pm = PersistentMemory(path=str(tmp_path / "MEMORY.md"))
        ok, msg = pm.write("# 记忆页\n\n## 决策\n- 用 Python 3.11\n")
        assert ok, msg
        kw = fake.calls[0][2]
        assert kw["document"] is True
        # FakeGate 的 block 裁决=整页拒绝
        _install(monkeypatch, FakeGate(action="block", rule="secret"))
        ok, msg = pm.write("# 页\n含密钥的整页")
        assert ok is False and "记忆纪律拦截" in msg

    def test_approved_item_lands_via_sync(self, tmp_path, monkeypatch):
        """放行后真落库：懒落地（read 一触即收）+ 归一审计。"""
        _install(monkeypatch, FakeGate(action="auto"))
        pm = PersistentMemory(path=str(tmp_path / "MEMORY.md"))
        approved = [{
            "approval_id": "apr_sync",
            "source": "memory_append",
            "content": "教训：发布前核对端口占用",
            "final_content": "教训：发布前核对端口占用（用户改写版）",
            "applied": 0,
        }]
        monkeypatch.setattr(gate_client, "list_approved_unapplied",
                            lambda target="": list(approved))
        marked = []

        def _mark(aid):
            marked.append(aid)
            approved.clear()  # 落地回执后不再返回（模拟服务端 applied=1）
            return True

        monkeypatch.setattr(gate_client, "mark_applied", _mark)
        ok, _ = pm.append("决策：采用蓝绿部署")
        assert ok
        text = pm.read()
        assert "用户改写版" in text and "蓝绿部署" in text
        assert marked == ["apr_sync"]
        appr = [r for r in _audit_rows("ADD") if "write_gate_approved" in r[3]]
        assert len(appr) == 1

    def test_manual_mode_holds_append(self, tmp_path, monkeypatch):
        """自动模式开关双向：关=人工写入全人审（FakeGate review 语义=门的手动模式）。"""
        _install(monkeypatch, FakeGate(action="review", approval_id="apr_manual",
                                       rule="manual_mode"))
        pm = PersistentMemory(path=str(tmp_path / "MEMORY.md"))
        ok, msg = pm.append("偏好：周报每周五出")
        assert ok is False and "挂起" in msg
        _install(monkeypatch, FakeGate(action="auto"))
        ok, msg = pm.append("偏好：周报每周五出")
        assert ok is True
