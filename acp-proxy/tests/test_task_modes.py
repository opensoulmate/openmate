# -*- coding: utf-8 -*-
"""三模式（Act/Dry run/Guide）+ 风险步 Allow/Skip 门禁测试（openSkydive Top3-①）。

真源断言：①演练=改动步零操作+合成计划指令 / 指导=提示卡指令 / 执行=正常；
②风险步 Allow/Skip 两路真分岔（Allow→执行、Skip→不执行）；
③每步必问开关；④不破硬线语义（Allow 放行不了硬线/deny，且这些判定不弹窗）。
"""

import asyncio

import pytest

from agent import permission_floors as floors
from agent import task_mode
from agent.permission_gate import PermissionGate


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    """floors 清单 + 三模式清单都隔离到临时目录（禁读写真实 data/）"""
    monkeypatch.setenv("SOULMATE_FLOORS_DIR", str(tmp_path / "floors"))
    monkeypatch.setenv("SOULMATE_TASK_MODE_DIR", str(tmp_path / "mode"))


def run(coro):
    return asyncio.run(coro)


class FakeEngine:
    def __init__(self, decision=None, raise_exc=None):
        self.decision = decision or {"behavior": "allow"}
        self.raise_exc = raise_exc
        self.calls = []

    async def _call_engine(self, tool_name, tool_args, session_id, working_dir):
        self.calls.append((tool_name, tool_args, session_id, working_dir))
        if self.raise_exc:
            raise self.raise_exc
        return self.decision

    async def _record_outcome(self, decision_id, outcome, comment=""):
        pass


def make_gate(decision=None, **kw):
    gate = PermissionGate(**kw)
    fake = FakeEngine(decision=decision)
    gate._call_engine = fake._call_engine
    gate._record_outcome = fake._record_outcome
    return gate, fake


class Recorder:
    """request_approval 双的记录器：记录每次弹窗并按队列回裁决。"""

    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []

    async def __call__(self, tool_name, tool_args, decision):
        self.calls.append((tool_name, tool_args, decision))
        return self.answers.pop(0) if self.answers else False


# ── task_mode 存储/前缀/只读判定 ─────────────────────────────────

class TestTaskModeStore:
    def test_default_act_and_session_override(self):
        assert task_mode.get_mode("s1") == "act"
        task_mode.set_default_mode("dryrun")
        assert task_mode.get_mode("s1") == "dryrun"      # 默认态
        task_mode.set_session_mode("s1", "guide")
        assert task_mode.get_mode("s1") == "guide"        # 会话覆盖胜出
        assert task_mode.get_mode("s2") == "dryrun"       # 其他会话跟默认态
        task_mode.clear_session_mode("s1")
        assert task_mode.get_mode("s1") == "dryrun"

    def test_invalid_mode_rejected(self):
        with pytest.raises(ValueError):
            task_mode.set_session_mode("s1", "yolo")
        with pytest.raises(ValueError):
            task_mode.set_default_mode("yolo")

    def test_ask_every_step_toggle(self):
        assert task_mode.is_ask_every_step() is False
        task_mode.set_ask_every_step(True)
        assert task_mode.is_ask_every_step() is True
        task_mode.set_ask_every_step(False)
        assert task_mode.is_ask_every_step() is False

    def test_parse_mode_prefix(self):
        assert task_mode.parse_mode_prefix("[DRY RUN] 建个文件") == ("dryrun", "建个文件")
        assert task_mode.parse_mode_prefix("[GUIDE] 填表") == ("guide", "填表")
        assert task_mode.parse_mode_prefix("[ACT] 干活") == ("act", "干活")
        assert task_mode.parse_mode_prefix("[PLAN MODE] 老前缀") == ("dryrun", "老前缀")
        assert task_mode.parse_mode_prefix("普通消息") == ("", "普通消息")

    def test_readonly_boundary(self):
        assert task_mode.is_readonly("read_file", {"path": "a"}) is True
        assert task_mode.is_readonly("web_search", {"query": "x"}) is True
        assert task_mode.is_readonly("write_file", {"path": "a", "content": "b"}) is False
        assert task_mode.is_readonly("terminal", {"command": "ls"}) is False
        assert task_mode.is_readonly("browser", {"action": "snapshot"}) is True
        assert task_mode.is_readonly("browser", {"action": "screenshot"}) is True
        assert task_mode.is_readonly("browser", {"action": "click", "text": "确定"}) is False
        assert task_mode.is_readonly("browser", {"action": "goto", "url": "https://x"}) is False
        assert task_mode.is_readonly("browser", {"action": "vault", "op": "list"}) is True
        assert task_mode.is_readonly("browser", {"action": "vault", "op": "fill_login"}) is False

    def test_block_texts_carry_instructions(self):
        d = task_mode.dryrun_block("write_file", {"path": "x"})
        g = task_mode.guide_block("browser", {"action": "click", "text": "提交"})
        assert "演练" in d and "计划" in d and "不要尝试任何真实操作" in d
        assert "步骤提示卡" in g and "📌" in g


# ── 语义风险分类（发送/删除/支付/提交） ──────────────────────────

class TestRiskClassifier:
    def test_four_categories(self):
        assert floors.risk_step("terminal", {"command": "rm -rf /tmp/x"}) == "delete"
        assert floors.risk_step("send_file", {"path": "/tmp/a.pdf"}) == "send"
        assert floors.risk_step("terminal", {"command": "curl -X POST https://pay"}) in ("send", "submit")
        assert floors.risk_step("browser", {"action": "click", "text": "提交订单"}) == "submit"
        assert floors.risk_step("browser", {"action": "click", "text": "支付"}) == "pay"
        assert floors.risk_step("terminal", {"command": "删除旧日志"}) == "delete"

    def test_non_risk_negative(self):
        assert floors.risk_step("read_file", {"path": "a.py"}) is None
        assert floors.risk_step("terminal", {"command": "ls -la"}) is None
        assert floors.risk_step("write_file", {"path": "/tmp/a.py", "content": "删除这个词只是正文"}) is None
        # browser type/fill 是数据录入——键入值不进风险面（风险在随后的 click）
        assert floors.risk_step("browser", {"action": "type", "text": "我要提交报告", "selector": "#x"}) is None


# ── 三模式门禁（真门禁×假引擎） ─────────────────────────────────

class TestThreeModes:
    def test_dryrun_blocks_mutation_zero_ops(self):
        gate, fake = make_gate()
        task_mode.set_session_mode("s1", "dryrun")
        r = run(gate.check("s1", "write_file", {"path": "/tmp/x", "content": "hi"}))
        assert r.allowed is False and r.behavior == "dryrun-plan"
        assert "计划" in r.blocked_reason and r.mode == "dryrun"
        assert fake.calls == []          # 引擎没被叫 = 零操作路径

    def test_dryrun_allows_readonly(self):
        gate, fake = make_gate()
        task_mode.set_session_mode("s1", "dryrun")
        r = run(gate.check("s1", "read_file", {"path": "/tmp/x"}))
        assert r.allowed is True and fake.calls != []

    def test_guide_emits_hint_card_instruction(self):
        gate, fake = make_gate()
        task_mode.set_session_mode("s1", "guide")
        r = run(gate.check("s1", "browser", {"action": "click", "text": "提交"}))
        assert r.allowed is False and r.behavior == "guide-hint"
        assert "步骤提示卡" in r.blocked_reason and fake.calls == []

    def test_act_executes_normally(self):
        gate, fake = make_gate()
        task_mode.set_session_mode("s1", "act")
        r = run(gate.check("s1", "write_file", {"path": "/tmp/x", "content": "hi"}))
        assert r.allowed is True and fake.calls != []

    def test_default_mode_applies_to_fresh_session(self):
        gate, fake = make_gate()
        task_mode.set_default_mode("guide")
        r = run(gate.check("never-seen", "terminal", {"command": "touch /tmp/x"}))
        assert r.allowed is False and r.behavior == "guide-hint"


# ── 风险步 Allow/Skip 两路真分岔 + 每步必问 ──────────────────────

class TestRiskStep:
    def test_skip_branch_blocks(self):
        gate, fake = make_gate()
        rec = Recorder([False])
        r = run(gate.check("s1", "terminal", {"command": "rm /tmp/a.txt"},
                           request_approval=rec))
        assert r.allowed is False and r.behavior == "risk-skipped"
        assert "Skip" in r.blocked_reason
        assert len(rec.calls) == 1 and fake.calls == []   # 真弹过 + 未进执行链

    def test_allow_branch_executes(self):
        gate, fake = make_gate()
        rec = Recorder([True])
        r = run(gate.check("s1", "terminal", {"command": "rm /tmp/a.txt"},
                           request_approval=rec))
        assert r.allowed is True and fake.calls != []
        assert len(rec.calls) == 1
        # 弹窗载荷=Allow/Skip 语义（决策进弹窗文案）
        dec = rec.calls[0][2]
        assert dec.get("kind") == "risk_step" and "[risk_step=1]" in dec.get("decision_reason", "")

    def test_same_call_not_reasked_within_cache(self):
        gate, fake = make_gate()
        rec = Recorder([True])
        args = {"command": "rm /tmp/a.txt"}
        run(gate.check("s1", "terminal", args, request_approval=rec))
        run(gate.check("s1", "terminal", args, request_approval=rec))
        assert len(rec.calls) == 1          # 同参二次不弹（防弹窗疲劳）

    def test_ask_every_step_asks_all_mutating(self):
        task_mode.set_ask_every_step(True)
        gate, fake = make_gate()
        rec = Recorder([True, True])
        run(gate.check("s1", "write_file", {"path": "/tmp/a", "content": "x"}, request_approval=rec))
        run(gate.check("s1", "write_file", {"path": "/tmp/b", "content": "y"}, request_approval=rec))
        assert len(rec.calls) == 2          # 非风险改动步也逐步问
        r = run(gate.check("s1", "read_file", {"path": "/tmp/a"}, request_approval=rec))
        assert r.allowed is True and len(rec.calls) == 2   # 只读步不问

    def test_unattended_risky_step_fails_closed(self):
        gate, fake = make_gate()
        r = run(gate.check("s1", "terminal", {"command": "rm /tmp/a.txt"}))
        assert r.allowed is False and r.behavior == "risk-skipped"
        assert fake.calls == []

    def test_non_risk_mutation_no_prompt(self):
        gate, fake = make_gate()
        rec = Recorder([])
        r = run(gate.check("s1", "write_file", {"path": "/tmp/a", "content": "x"}, request_approval=rec))
        assert r.allowed is True and rec.calls == []

    def test_risk_allow_satisfies_engine_ask_without_second_popup(self):
        gate, fake = make_gate({"behavior": "ask", "decision_id": "d1",
                                "decision_reason": "引擎高危"})
        rec = Recorder([True])
        r = run(gate.check("s1", "terminal", {"command": "rm /tmp/a.txt"},
                           request_approval=rec))
        assert r.allowed is True and r.behavior == "risk-approved" and r.human_approved
        assert len(rec.calls) == 1          # 引擎 ask 不再二次弹窗


# ── 不破硬线语义（Allow 放行不了硬线/deny；且这些判定不弹窗） ─────

class TestHardlineUnbroken:
    def test_hardline_never_prompts_and_stays_blocked(self):
        gate, fake = make_gate()
        rec = Recorder([True])              # 即便来了个会说 Allow 的裁决器
        r = run(gate.check("s1", "terminal", {"command": "rm -rf /"},
                           request_approval=rec))
        assert r.allowed is False and r.behavior == "floors-deny"
        assert "hardline" in r.rule_source
        assert rec.calls == [] and fake.calls == []   # 决策永不进提示

    def test_deny_list_never_prompts(self):
        floors.record_never_allow("u1", "terminal", {"command": "rm /tmp/a.txt"})
        gate, fake = make_gate()
        rec = Recorder([True])
        r = run(gate.check("s1", "terminal", {"command": "rm /tmp/a.txt"},
                           request_approval=rec, user_id="u1"))
        assert r.allowed is False and r.behavior == "floors-deny"
        assert rec.calls == []
