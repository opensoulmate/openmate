# -*- coding: utf-8 -*-
"""持久目标环测试（Hermes 借鉴清单第 14 件）。

覆盖四件验收的单测面（E2E 真链路另见 e2e_persistent_goals.py）：
1. 会话内可立持久目标（/goal 命令文法 + 规格字段 + 存档）
2. 跨轮次自驱推进（goal pass：kickoff→判定→续轮，每轮向目标行动）
3. 达成判定真评估非自夸（verify 质量闸门真命令 + 保守判定员 + 证据机械兜底）
4. 中途改/撤目标（add/pause/resume/clear）+ loop-engineering 纪律
   （失败上限 2 次不静默 / 收敛判据停 / 动态迭代预算）

循环方法论内核=ai-engineering 五层栈（prompt/context/harness/loop/graph）。
"""
import asyncio
import json
import os
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agent import goal_loop, goal_store  # noqa: E402


# ── 桩件：真 SQLite 消息账 + 可脚本化 LLM 判定员 ──────────────────


class FakeAgent:
    """最小 SoulMateAgent 双：真 SQLite agent_messages（游标/归因/事件全真）+
    可脚本 prompt 行为与 aux LLM 判定序列。"""

    def __init__(self, db_path: str):
        self._db_path = db_path
        self.prompts = []          # (prompt_text,) 每回合一条
        self.aux_calls = []        # (label, messages)
        self.judge_script = []     # 依次弹出的判定 JSON 文本
        self.on_prompt = None      # 回合钩子（可造文件/写输出模拟真实执行）
        self._turn_origin = {}
        con = sqlite3.connect(db_path)
        con.execute(
            "CREATE TABLE IF NOT EXISTS agent_messages ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT,"
            " content TEXT, timestamp REAL, metadata TEXT)")
        con.commit()
        con.close()

    def _get_db(self):
        con = sqlite3.connect(self._db_path, timeout=10)
        con.row_factory = sqlite3.Row
        return con

    def _save_message(self, session_id, role, content, attachments=None,
                      metadata=None, ts=None):
        con = self._get_db()
        try:
            cur = con.execute(
                "INSERT INTO agent_messages (session_id, role, content, timestamp,"
                " metadata) VALUES (?,?,?,?,?)",
                (session_id, role, content, ts or 0.0, metadata))
            con.commit()
            return cur.lastrowid
        finally:
            con.close()

    def set_turn_origin(self, session_id, origin):
        self._turn_origin[session_id] = origin

    def clear_turn_origin(self, session_id):
        self._turn_origin.pop(session_id, None)

    async def prompt(self, prompt, session_id, message_id=None, **kw):
        text = prompt[0]["text"]
        self.prompts.append(text)
        # 模拟真实回合落库：用户触发行 + assistant 输出行（带回合出身标记）
        origin = self._turn_origin.get(session_id)
        meta = json.dumps({"turn_origin": origin}) if origin else None
        self._save_message(session_id, "user", text, metadata=meta)
        if self.on_prompt:
            self.on_prompt(text)
        self._save_message(session_id, "assistant",
                           f"（回合输出 {len(self.prompts)}）已推进目标一步",
                           metadata=meta)

        class _Resp:
            stop_reason = "end_turn"

        return _Resp()

    async def _aux_llm_chat(self, label, messages, session_id=""):
        self.aux_calls.append((label, messages))
        if self.judge_script:
            return self.judge_script.pop(0)
        return json.dumps({"verdict": "continue", "reason": "脚本用尽", "score": 5,
                           "failure_types": [], "issues": []}, ensure_ascii=False)


@pytest.fixture()
def agent(tmp_path, monkeypatch):
    monkeypatch.setenv("SOULMATE_GOAL_DB", str(tmp_path / "goals.db"))
    return FakeAgent(str(tmp_path / "messages.db"))


def _msg_rows(agent, session_id):
    con = agent._get_db()
    try:
        return [dict(r) for r in con.execute(
            "SELECT * FROM agent_messages WHERE session_id=? ORDER BY id",
            (session_id,))]
    finally:
        con.close()


# ── 1. 命令文法（Prompt 层规格化） ─────────────────────────────────


def test_parse_set_with_spec_fields():
    parsed = goal_loop.parse_goal_command(
        "/goal 在/tmp/g下建3个文件\n"
        "达成条件: 三个文件都存在且内容正确\n"
        "约束: 不许动/tmp/other\n"
        "verify: test -f /tmp/g/a.txt\n"
        "verify: test -f /tmp/g/b.txt\n"
        "预算: 4\n")
    assert parsed["cmd"] == "set"
    assert parsed["objective"] == "在/tmp/g下建3个文件"
    assert parsed["criteria"] == "三个文件都存在且内容正确"
    assert parsed["constraints"] == "不许动/tmp/other"
    assert parsed["verify_cmds"] == ["test -f /tmp/g/a.txt", "test -f /tmp/g/b.txt"]
    assert parsed["budget"] == 4


def test_parse_ignores_incidental_colon():
    parsed = goal_loop.parse_goal_command("/goal 修 bug: parser 丢了逗号")
    assert parsed["cmd"] == "set"
    assert parsed["objective"] == "修 bug: parser 丢了逗号"
    assert parsed["criteria"] == ""


def test_parse_subcommands_and_alias():
    assert goal_loop.parse_goal_command("/goal")["cmd"] == "status"
    assert goal_loop.parse_goal_command("/goal status")["cmd"] == "status"
    assert goal_loop.parse_goal_command("/goal pause")["cmd"] == "pause"
    assert goal_loop.parse_goal_command("/goal resume 3") == {"cmd": "resume", "budget": 3}
    assert goal_loop.parse_goal_command("/goal clear")["cmd"] == "clear"
    assert goal_loop.parse_goal_command("/目标 每天写日报")["cmd"] == "set"
    add = goal_loop.parse_goal_command("/goal add verify: ls /tmp")
    assert add["cmd"] == "add" and add["verify_cmds"] == ["ls /tmp"]
    assert goal_loop.parse_goal_command("帮我修个bug") is None
    # /goalxyz 不误吞（整词匹配）
    assert goal_loop.parse_goal_command("/goalpost 内容") is None


# ── 2. 存档（持久化壳） ───────────────────────────────────────────


def test_store_set_replace_and_status(agent):
    g1 = goal_store.set_goal("s1", "目标一", criteria="c1")
    assert goal_store.get_active("s1")["id"] == g1["id"]
    g2 = goal_store.set_goal("s1", "目标二", criteria="c2")
    old = goal_store.get(g1["id"])
    assert old["status"] == "replaced"          # 同会话替换（Hermes /goal 语义）
    assert goal_store.get_active("s1")["id"] == g2["id"]
    goal_store.close(g2["id"], "achieved", "ok")
    assert goal_store.get_active("s1") is None
    assert goal_store.latest("s1")["status"] == "achieved"


def test_store_claim_cas_at_most_once(agent):
    g = goal_store.set_goal("s2", "CAS")
    assert goal_store.claim_step(g["id"], "owner-a") is True
    assert goal_store.claim_step(g["id"], "owner-b") is False   # 双实例不双跑
    goal_store.release_step(g["id"])
    assert goal_store.claim_step(g["id"], "owner-b") is True    # 释放后可接


# ── 3. 质量闸门（Harness 层：客观验证真命令） ────────────────────


def test_verify_gates_real_commands(tmp_path):
    target = tmp_path / "gate.txt"
    target.write_text("ok")
    gates = goal_loop.run_verify_gates(
        [f"test -f {target}", f"test -f {tmp_path / 'missing'}"],
        cwd=str(tmp_path))
    assert gates[0]["ok"] is True and gates[0]["exit_code"] == 0
    assert gates[1]["ok"] is False
    assert goal_loop.gates_all_pass(gates) is False
    assert goal_loop.gates_all_pass([]) is True        # 无闸门交给证据纪律


def test_verify_gate_timeout_and_missing(tmp_path):
    gates = goal_loop.run_verify_gates(["exit 1"], cwd=str(tmp_path))
    assert gates[0]["ok"] is False and "exit=1" not in gates[0]["tail"]


# ── 4. 判定员（Loop 层质量门控：保守、证据制、禁自夸） ────────────


def test_judge_parse_conservative():
    bad = goal_loop._parse_judge_json("我觉得完成了")
    assert bad["verdict"] == "continue" and "F5" in bad["failure_types"]
    fenced = goal_loop._parse_judge_json(
        '```json\n{"verdict":"done","reason":"r","score":9}\n```')
    assert fenced["verdict"] == "done"
    unknown = goal_loop._parse_judge_json('{"verdict":"maybe"}')
    assert unknown["verdict"] == "continue"


def test_judge_gate_failure_overrides_self_claim(agent):
    """闸门未过=强制 continue（客观压倒自评，禁纯 LLM 自夸翻案）。"""
    goal = goal_store.set_goal("s3", "建文件", criteria="文件存在",
                               verify_cmds=["false"])
    agent.judge_script.append(json.dumps(
        {"verdict": "done", "reason": "agent 自称完成", "score": 9}))
    verdict = asyncio.run(goal_loop.judge_goal(
        agent, goal, goal_loop.run_verify_gates(goal["verify_cmds"]), "s3"))
    assert verdict["verdict"] == "continue"
    assert "闸门" in verdict["reason"]


def test_judge_done_without_evidence_blocked(agent):
    """无闸门的 done 无证据词=机械兜底保守继续（达成判定真评估非自夸）。"""
    goal = goal_store.set_goal("s4", "写报告")
    agent.judge_script.append(json.dumps(
        {"verdict": "done", "reason": "做好了", "score": 8}))
    verdict = asyncio.run(goal_loop.judge_goal(agent, goal, [], "s4"))
    assert verdict["verdict"] == "continue"
    agent.judge_script.append(json.dumps(
        {"verdict": "done", "reason": "ruff check 输出 All checks passed", "score": 8}))
    verdict = asyncio.run(goal_loop.judge_goal(agent, goal, [], "s4"))
    assert verdict["verdict"] == "done"


# ── 5. 目标环跨轮自驱（调度壳：每轮向目标行动） ────────────────────


def test_loop_kickoff_then_objective_done(agent, tmp_path):
    """真立目标→多轮自驱→客观达成（verify 闸门真命令真输出）。"""
    work = tmp_path / "work.txt"

    def do_work(text):
        if "目标启动" in text:
            work.write_text("done")     # 模拟第 1 轮真实执行产出

    agent.on_prompt = do_work
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-A",
        f"/goal 创建 {work}\nverify: test -f {work}\n预算: 5"))
    goal = goal_store.get_active("sess-A")
    assert goal and goal["verify_cmds"] == [f"test -f {work}"]
    # 第 1 pass：kickoff 回合（产出落盘）
    asyncio.run(goal_loop.goal_pass_once(agent))
    assert len(agent.prompts) == 1 and "目标启动" in agent.prompts[0]
    assert goal_store.get(goal["id"])["turns_used"] == 1
    # 第 2 pass：闸门真跑通过 + 判定员核验 → 客观达成
    agent.judge_script.append(json.dumps({
        "verdict": "done",
        "reason": f"闸门 test -f {work} exit=0 通过，文件内容 done 已核验",
        "score": 9, "failure_types": [], "issues": []}))
    asyncio.run(goal_loop.goal_pass_once(agent))
    final = goal_store.get(goal["id"])
    assert final["status"] == "achieved"
    assert len(agent.prompts) == 1                        # 达成即停，不再空转
    rows = _msg_rows(agent, "sess-A")
    goal_rows = [r for r in rows if r["metadata"] and "goal_event" in (r["metadata"] or "")]
    assert any("✓ 目标达成" in r["content"] for r in goal_rows)
    # 事件行带 turn_origin=goal（wakeup_relay 补推面识别依据）
    assert all('"turn_origin": "goal"' in (r["metadata"] or "")
               for r in goal_rows if "✓ 目标达成" in r["content"])


def test_loop_continues_each_round_until_done(agent):
    """每轮回合后自动续轮：判定 continue → 续轮 → 再判定 → 达成。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-B", "/goal 多轮任务\n达成条件: 完成全部\n预算: 5"))
    goal = goal_store.get_active("sess-B")
    asyncio.run(goal_loop.goal_pass_once(agent))          # kickoff
    agent.judge_script.append(json.dumps(
        {"verdict": "continue", "reason": "还差第二步", "score": 5,
         "failure_types": [], "issues": ["缺第二步"]}))
    asyncio.run(goal_loop.goal_pass_once(agent))          # 判定→续轮
    assert len(agent.prompts) == 2
    assert "目标推进" in agent.prompts[1] and "ai-engineering 五层栈" in agent.prompts[1]
    assert "缺第二步" in agent.prompts[1]                  # 缺口交接进续轮 prompt
    agent.judge_script.append(json.dumps(
        {"verdict": "done", "reason": "两步都有文件输出为证", "score": 9,
         "failure_types": [], "issues": []}))
    asyncio.run(goal_loop.goal_pass_once(agent))
    assert goal_store.get(goal["id"])["status"] == "achieved"
    assert len(agent.prompts) == 2


def test_loop_failure_streak_escalates_not_silent(agent):
    """loop-engineering 失败上限：同一失败第 2 次 → 升级人工，从不静默。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-C", "/goal 卡住的任务\n预算: 9"))
    goal = goal_store.get_active("sess-C")
    asyncio.run(goal_loop.goal_pass_once(agent))          # kickoff
    for _ in range(2):
        agent.judge_script.append(json.dumps(
            {"verdict": "continue", "reason": "工具一直报错", "score": 3,
             "failure_types": ["F3"], "issues": ["工具失败"]}))
        asyncio.run(goal_loop.goal_pass_once(agent))
    final = goal_store.get(goal["id"])
    assert final["status"] == "blocked"
    rows = _msg_rows(agent, "sess-C")
    assert any("⛔" in r["content"] and "失败上限" in r["content"] for r in rows)
    assert any("⚠️" in r["content"] and "第 1/2 次" in r["content"] for r in rows)  # 不静默


def test_loop_convergence_stop(agent):
    """收敛判据：连续两轮 Δscore<0.5 未达标 → 停（不无限空转）。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-D", "/goal 停滞任务\n预算: 9"))
    goal = goal_store.get_active("sess-D")
    asyncio.run(goal_loop.goal_pass_once(agent))          # kickoff
    for score in (7.0, 7.2, 7.3):
        agent.judge_script.append(json.dumps(
            {"verdict": "continue", "reason": f"评分 {score}", "score": score,
             "failure_types": [], "issues": ["质量差一点"]}))
        asyncio.run(goal_loop.goal_pass_once(agent))
        if goal_store.get(goal["id"])["status"] != "active":
            break
    final = goal_store.get(goal["id"])
    assert final["status"] == "stopped"
    rows = _msg_rows(agent, "sess-D")
    assert any("收敛停止" in r["content"] for r in rows)


def test_loop_budget_exhausted_escalates(agent):
    """动态迭代预算上限：预算用尽→升级人工（/goal resume 可续）。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-E", "/goal 一直做不完\n预算: 2"))
    goal = goal_store.get_active("sess-E")
    asyncio.run(goal_loop.goal_pass_once(agent))          # kickoff(1)
    for _ in range(3):
        agent.judge_script.append(json.dumps(
            {"verdict": "continue", "reason": "还有活", "score": 6,
             "failure_types": [], "issues": ["未完"]}))
        asyncio.run(goal_loop.goal_pass_once(agent))
        if goal_store.get(goal["id"])["status"] != "active":
            break
    final = goal_store.get(goal["id"])
    assert final["status"] == "exhausted"
    assert any("预算用尽" in r["content"] for r in _msg_rows(agent, "sess-E"))
    # resume 给新预算（中途改目标语义之一）
    resp = asyncio.run(goal_loop.handle_goal_command(agent, "sess-E", "/goal resume 3"))
    assert "已恢复" in resp and goal_store.get_active("sess-E") is not None


# ── 6. 中途改/撤目标 ─────────────────────────────────────────────


def test_midgoal_add_and_clear(agent):
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-F", "/goal 原目标\n达成条件: A\n预算: 5"))
    goal = goal_store.get_active("sess-F")
    resp = asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-F", "/goal add verify: true"))
    assert "已追加" in resp
    g = goal_store.get(goal["id"])
    assert g["verify_cmds"] == ["true"] and "A" in g["criteria"]
    # 撤目标=环即停（清完不再有活跃目标可推进）
    resp = asyncio.run(goal_loop.handle_goal_command(agent, "sess-F", "/goal clear"))
    assert "已撤销" in resp
    assert goal_store.get_active("sess-F") is None
    asyncio.run(goal_loop.goal_pass_once(agent))
    assert len(agent.prompts) == 0                        # 撤销后零自驱回合


def test_command_rows_swallowed_by_cursor(agent):
    """命令行不是回合输出：已判到位时游标越过（不误触发判定）。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-G", "/goal 目标G\n预算: 5"))
    goal = goal_store.get_active("sess-G")
    before = goal_store.session_max_msg_id(agent, "sess-G")
    asyncio.run(goal_loop.handle_goal_command(agent, "sess-G", "/goal status"))
    after = goal_store.session_max_msg_id(agent, "sess-G")
    assert after > before
    assert goal_store.get(goal["id"])["cursor_id"] == after


def test_command_does_not_swallow_pending_turn_rows(agent):
    """中途改目标时，未判定的回合输出不许被命令行吞掉。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-H", "/goal 目标H\n预算: 5"))
    goal = goal_store.get_active("sess-H")
    goal_store.mark_cursor(goal["id"], 0)                 # 模拟未判定
    agent._save_message("sess-H", "assistant", "回合输出（未判定）")
    pending = goal_store.session_max_msg_id(agent, "sess-H")
    asyncio.run(goal_loop.handle_goal_command(agent, "sess-H", "/goal add 达成条件: Z"))
    assert goal_store.get(goal["id"])["cursor_id"] < pending  # 待判输出仍在游标外


def test_loop_milestone_pacing_forces_multiturn(agent):
    """里程碑节奏门（每轮恰做一个）：判定 done 早于分步走完=强制续轮（多轮自驱确定性）。"""
    asyncio.run(goal_loop.handle_goal_command(
        agent, "sess-M",
        "/goal 分步任务\n"
        "步骤: 建 a\n步骤: 建 b\n步骤: 建 c\n"
        "verify: true\n预算: 5"))
    goal = goal_store.get_active("sess-M")
    assert goal["milestones"] == ["建 a", "建 b", "建 c"]
    asyncio.run(goal_loop.goal_pass_once(agent))          # kickoff=里程碑1
    assert "只做这一个里程碑：建 a" in agent.prompts[0]
    # 判定员第 1 轮就自夸 done → 里程碑门强制续轮
    for i in (2, 3):
        agent.judge_script.append(json.dumps(
            {"verdict": "done", "reason": "做好了", "score": 9,
             "failure_types": [], "issues": []}))
        asyncio.run(goal_loop.goal_pass_once(agent))
        if i == 2:
            g = goal_store.get(goal["id"])
            assert g["status"] == "active" and g["turns_used"] == 2
            assert "只做这一个里程碑：建 b" in agent.prompts[1]
    # 第 3 轮后 milestones 走完（turns_used=3）→ done 放行
    agent.judge_script.append(json.dumps(
        {"verdict": "done", "reason": "三步均有输出为证", "score": 9,
         "failure_types": [], "issues": []}))
    asyncio.run(goal_loop.goal_pass_once(agent))
    final = goal_store.get(goal["id"])
    assert final["status"] == "achieved"
    assert final["turns_used"] == 3 and len(agent.prompts) == 3


def test_prompt_extraction_and_kickoff_prompt_shape(agent):
    text = goal_loop.extract_text([{"type": "text", "text": "/goal x"}])
    assert text == "/goal x"
    goal = goal_store.set_goal("s9", "描述", criteria="条件", verify_cmds=["true"],
                               collab="hermes", turn_budget=3)
    p = goal_loop.build_kickoff_prompt(goal)
    assert p.startswith(goal_loop.GOAL_PROMPT_MARKER)
    assert "ai-engineering 五层栈" in p and "验证闸门" in p
    assert "hermes" in p
    # 五层栈在场：prompt/context/harness/loop/graph 逐层可查
    for layer in ("Prompt 层", "Context 层", "Harness 层", "Loop 层", "Graph 层"):
        assert layer in p


def test_goal_turn_origin_is_relayed():
    from agent.wakeup_relay import RELAYED_TURN_ORIGINS
    assert goal_loop.GOAL_TURN_ORIGIN in RELAYED_TURN_ORIGINS
