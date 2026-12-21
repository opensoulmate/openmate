"""操作回执 ✓/× + 操作后新帧核验（Verifying After Acting）+ 任务简报固定位重述。

借鉴 openSkydive Top3-②（wiki/research/opensoulmate-openskydive-borrow.md P0-3/P0-4），
原生实现，复用 flow_receipts 执行凭证 + webviewCapture/执行通道（禁平行造串流）：
- 每步操作后 ✓/× 显式回执；关键步（fill/type/goto/click）动作✓后拉新帧/落盘读回核验；
- 核验不过=如实报并停在该步（不自夸完成）；核验通道不可用=如实「未核验」不装过；
- 长任务每 N 步在上下文固定位（context_injector 末位）重述任务简报（目标+约束+
  预算信号：步数/未保存/重复失败提醒）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import flow_receipts as fr  # noqa: E402
from agent.context_injector import (  # noqa: E402
    BRIEFING_MARKER,
    ContextInjector,
    TaskBriefing,
)


@pytest.fixture(autouse=True)
def _fresh_receipts(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOW_RECEIPTS_FILE", str(tmp_path / "receipts.json"))
    yield


# ─────────────────── 忠实假通道（模拟真实 DOM 读回/新帧落盘）───────────────────

class FakeDom:
    """确定性假 DOM：fill 写值、eval 读回（真 extract_* 格式），可注入「填错格子」。"""

    def __init__(self, tamper_selector: str = "", tamper_to: str = ""):
        self.values: dict[str, str] = {}
        self.url = "https://demo.example.com/form"
        self.tamper_selector = tamper_selector   # 填错一步：这个 selector 的 fill 落到别处
        self.tamper_to = tamper_to
        self.calls: list[tuple[str, dict]] = []

    def run_action(self, action: str, params: dict, secret: bool = False):
        self.calls.append((action, dict(params or {})))
        action = str(action or "")
        if action in ("fill", "type"):
            sel = str(params.get("selector", "") or "")
            text = str(params.get("text", "") or "")
            if self.tamper_selector and sel == self.tamper_selector:
                self.values[self.tamper_to] = text   # 填错格子：值落到别的字段
                self.values.setdefault(sel, "")      # 目标格留着旧值（读回当场抓不符）
            else:
                self.values[sel] = text
            return True, f"✅ 已输入 {len(text)} 字符到 {sel}"
        if action == "goto":
            self.url = str(params.get("url", "") or self.url)
            return True, f"✅ 已打开 {self.url}\n标题: T"
        if action == "click":
            return True, f"✅ 已点击 {params.get('selector', '')}"
        if action == "eval":
            js = str(params.get("js", "") or "")
            m = re.search(r'document\.querySelector\((".*?")\)', js)
            if m:
                sel = json.loads(m.group(1))
                if sel not in self.values:
                    body = "__NO_SUCH_ELEMENT__"
                else:
                    body = str(self.values.get(sel, ""))
            else:
                body = self.url                      # location.href 读回
            return True, f"JS 执行结果:\n{body}"
        if action == "screenshot":
            p = Path(params.get("path", "") or "")
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"\x89PNG-fake-frame")      # 新帧落盘（>0 字节）
            return True, f"📸 截图已保存: {p}（{p.stat().st_size} 字节）\n页面: T ({self.url})"
        return True, f"{action} ok"


def _form_steps():
    return [
        {"action": "goto", "url": "https://demo.example.com/form"},
        {"action": "fill", "selector": "#name", "value": "张三"},
        {"action": "fill", "selector": "#amount", "value": "300"},
        {"action": "click", "selector": "#submit", "text": "提交"},
    ]


# ─────────────────── ① 显式回执 ✓/×（每步）───────────────────────────

def test_explicit_receipt_mark_per_step(tmp_path):
    dom = FakeDom()
    out = fr.execute_flow_steps(
        _form_steps(), {}, dom.run_action, engine="headless", flow_name="报销",
        verify=fr.make_run_action_verifier(dom.run_action, shot_dir=str(tmp_path)))
    assert out["ok"] and out["executed"] == 4
    step_lines = [r for r in out["results"] if re.match(r"^\d+\. ", r)]
    assert len(step_lines) == 4
    assert all("✓回执" in r for r in step_lines), out["results"]
    # 回执表同步落 ✓/× 判定（ok 字段）+ 步序
    rc = fr.get_receipts(0)
    assert [r["step_index"] for r in rc] == [1, 2, 3, 4]
    assert all(r["ok"] for r in rc)


def test_failed_step_shows_x_receipt(tmp_path):
    def run(a, p, s=False):
        return (False, "选择器没找到: #next") if a == "click" else (True, "ok")

    out = fr.execute_flow_steps(
        [{"action": "click", "selector": "#next"}], {}, run,
        engine="headless", flow_name="败步")
    assert not out["ok"]
    assert any("×回执" in r for r in out["results"]), out["results"]


# ─────────────────── ② 操作后核验：填错真拦（停步不自夸）───────────────────

def test_wrong_fill_captured_by_readback_and_stops(tmp_path):
    """真多步任务填错一步 → 读回核验真的抓住并停在该步（后续步不执行、不自夸完成）。"""
    dom = FakeDom(tamper_selector="#amount", tamper_to="#name")  # 第3步填错格子
    out = fr.execute_flow_steps(
        _form_steps(), {}, dom.run_action, engine="headless", flow_name="报销",
        verify=fr.make_run_action_verifier(dom.run_action, shot_dir=str(tmp_path)))
    # 核验抓住：整体失败，停在第 3 步（第 4 步未派发）
    assert not out["ok"]
    assert "第3步" in out["error"] and "核验未通过" in out["error"], out["error"]
    assert "停在该步" in out["error"] and "不自夸完成" in out["error"], out["error"]
    assert out["executed"] == 3 and out["planned"] == 4
    actions = [a for a, _ in dom.calls if a in ("fill", "click", "goto")]
    assert "click" not in actions, f"第4步不应派发：{dom.calls}"
    # 回执/凭证如实：第 3 步 verify=failed，凭证点名核验未通过
    rc = fr.get_receipts(0)
    rec3 = [r for r in rc if r["step_index"] == 3][0]
    assert rec3["verify"] == fr.VERIFY_FAILED
    assert "读回不一致" in rec3["verify_detail"]
    assert "操作核验未通过" in out["report"] and "不自夸完成" in out["report"]
    assert "未执行步骤" in out["report"] and "第4步" in out["report"]


def test_fill_wrong_element_detected():
    """目标元素消失（操作未生效）同样核验×停步，不装过。"""
    dom = FakeDom()
    verify = fr.make_run_action_verifier(dom.run_action)
    # 手动把 DOM 值写到别处（模拟 selector 落空）
    dom.values["#other"] = "x"
    v = verify(1, {"action": "fill", "selector": "#gone", "secret": False},
               {"selector": "#gone", "text": "1"})
    assert v["status"] == fr.VERIFY_FAILED and "目标元素不存在" in v["detail"]


def test_correct_fill_passes_and_frame_saved(tmp_path):
    dom = FakeDom()
    out = fr.execute_flow_steps(
        _form_steps(), {}, dom.run_action, engine="headless", flow_name="报销",
        verify=fr.make_run_action_verifier(dom.run_action, shot_dir=str(tmp_path)))
    assert out["ok"] and out["executed"] == 4
    rc = fr.get_receipts(0)
    assert [r["verify"] for r in rc] == [
        fr.VERIFY_PASSED, fr.VERIFY_PASSED, fr.VERIFY_PASSED, fr.VERIFY_PASSED]
    # 操作后新帧：帧路径落回执 + 落盘读回（文件存在 >0 字节）
    for r in rc:
        assert r["frame"] and Path(r["frame"]).exists() and Path(r["frame"]).stat().st_size > 0
    assert all("核验✓" in r for r in out["results"] if re.match(r"^\d+\. ", r))
    assert "（核验✓）" in out["report"]


def test_unverified_channel_reported_honestly():
    """核验通道不可用=如实「未核验」继续跑，但凭证/报告不得称已核验。"""
    def run(a, p, s=False):
        return True, "ok"

    def broken_verify(i, step, params):
        raise RuntimeError("读回通道挂了")

    out = fr.execute_flow_steps(
        [{"action": "fill", "selector": "#a", "value": "1"}], {}, run,
        engine="headless", flow_name="坏核验", verify=broken_verify)
    assert out["ok"]                      # 通道挂≠效果错：不停步
    rc = fr.get_receipts(0)
    assert rc[0]["verify"] == fr.VERIFY_UNVERIFIED
    assert "未核验" in rc[0]["verify_detail"] or "核验通道异常" in rc[0]["verify_detail"]
    assert "⚠未核验" in out["report"]
    assert "核验✓" not in out["report"]   # 不自夸已核验


def test_secret_value_never_in_verify_detail():
    """密码铁律：核验 detail 也脱敏（读回不一致只报不符，不泄值）。"""
    def run(a, p, s=False):
        return True, "ok"

    def verify(i, step, params):
        return {"status": fr.VERIFY_FAILED,
                "detail": f"读回不一致：预期「hunter2」实际「{params.get('text', '')}」",
                "frame": ""}

    out = fr.execute_flow_steps(
        [{"action": "fill", "selector": "#pwd", "value": "hunter2", "secret": True}],
        {}, run, engine="headless", flow_name="密", verify=verify)
    flat = json.dumps(out["receipts"], ensure_ascii=False) + out["report"] + out["error"]
    assert "hunter2" not in flat, flat
    assert "***" in flat


def test_fill_with_submit_verifies_by_frame_not_readback(tmp_path):
    """fill+submit 提交后页面跳转：DOM 值读回不可比 → 新帧留证核验，不误判停步。"""
    dom = FakeDom()
    # 模拟提交跳转：submit 后原格值清掉（页面换了）
    orig = dom.run_action

    def run(a, p, s=False):
        if a in ("fill", "type") and p.get("submit"):
            out = orig(a, p, s)
            dom.values.clear()
            return out
        return orig(a, p, s)

    out = fr.execute_flow_steps(
        [{"action": "fill", "selector": "#c", "value": "1", "submit": True}],
        {}, run, engine="headless", flow_name="提交",
        verify=fr.make_run_action_verifier(run, shot_dir=str(tmp_path)))
    assert out["ok"], out["error"]
    assert fr.get_receipts(0)[0]["verify"] == fr.VERIFY_PASSED
    assert "新帧留证" in out["results"][0]


def test_no_verify_channel_zero_behavior_change():
    """verify 缺省=不核验（旧调用方零行为变化），但 ✓/× 显式回执仍在。"""
    def run(a, p, s=False):
        return True, "ok"

    out = fr.execute_flow_steps(_form_steps(), {}, run, engine="headless", flow_name="旧")
    assert out["ok"] and out["executed"] == 4
    rc = fr.get_receipts(0)
    assert all(r["verify"] == "" for r in rc)      # 未接核验通道=空串，不装核验
    assert any("✓回执" in r for r in out["results"])
    assert "核验" not in out["report"]


# ─────────────────── ③ 任务简报固定位重述（30 步长任务实测）───────────────────

def test_briefing_recitation_survives_30_step_task():
    """30 步长任务：每 8 步重述，末段（第 30 步）简报真的还在，含目标+约束+预算信号。"""
    brief = TaskBriefing(
        goal="把 10 张发票填进报销单，金额口径=含税总额",
        constraints=["金额不得超过 5000", "填完必须核对再提交"],
        steps_budget=30, every_n=8)
    recites: list[tuple[int, str]] = []
    for i in range(1, 31):
        submit = (i == 30)
        brief.note_step(i, action="fill", selector=f"#row{i}", submit=submit)
        if i in (15, 17):
            brief.note_failure("browser.click")   # 真实失败记账：≥2 次=重复失败
        if brief.recite_due(i):
            recites.append((i, brief.block()))
    # 重述节奏：8/16/24/30（每 N 步 + 预算末步）
    assert [i for i, _ in recites] == [8, 16, 24, 30], [i for i, _ in recites]
    last_no, last = recites[-1]
    assert last_no == 30, "30 步长任务末段简报必须还在（重述生效）"
    assert BRIEFING_MARKER in last
    assert "把 10 张发票填进报销单" in last          # 目标：最初口径还在
    assert "金额不得超过 5000" in last              # 约束
    assert "已执行 30 步 / 预算 30 步" in last       # 预算信号（步数）
    assert "重复失败提醒" in last and "browser.click" in last   # 重复失败提醒
    # 未保存提醒：中途（第 24 步）有未提交表单；第 30 步 submit 后清账
    mid = dict(recites)[24]
    assert "未保存提醒" in mid and "已填未提交" in mid
    assert "未保存提醒" not in last


def test_context_injector_briefing_fixed_slot_last():
    """简报挂 context_injector 末位：无论优先级/预算截断，简报永远在最后。"""
    inj = ContextInjector(max_total_tokens=200)
    inj.register_source("mem", "记忆", priority=90, max_tokens=500)
    inj.update_source("mem", "记忆内容" * 200)        # 大内容触发预算截断
    brief = TaskBriefing(goal="核对上月账目", constraints=["只读不改"])
    inj.set_briefing(brief)
    out = inj.build_context("基础提示")
    assert out.rstrip().endswith(brief.block()), "简报必须固定在末位"
    assert out.index(BRIEFING_MARKER) == out.rfind(BRIEFING_MARKER)
    assert inj.briefing_block() == brief.block()
    # 无简报=行为不变
    inj.set_briefing(None)
    assert BRIEFING_MARKER not in inj.build_context("基础提示")


def test_runner_briefing_block_30_rounds_bare_agent():
    """runner 核验区接线实测（裸实例真方法）：30 轮长任务末段简报还在+预算信号如实。"""
    from agent.soulmate_agent import SoulMateAgent
    agent = SoulMateAgent.__new__(SoulMateAgent)   # 测试工厂惯例：绕过 __init__
    goal = "批量给 30 个用户发开通通知"
    recites: list[tuple[int, str]] = []
    for r in range(1, 31):
        calls = [{
            "id": f"call-{r}", "function": {
                "name": "browser",
                "arguments": {"action": "fill", "selector": f"#u{r}", "text": f"通知{r}"},
            }}]
        results = [{
            "tool_call_id": f"call-{r}", "role": "tool",
            "content": ("❌ 浏览器操作失败（click）：选择器没找到"
                        if r in (15, 16, 22) else "✅ 已输入"),
        }]
        block = agent._task_briefing_block(
            "s-1", round_no=r, max_rounds=30, goal=goal,
            tool_results=results, tool_calls=calls)
        if block:
            recites.append((r, block))
    assert [i for i, _ in recites] == [8, 16, 24, 30], [i for i, _ in recites]
    _, last = recites[-1]
    assert BRIEFING_MARKER in last
    assert goal in last                            # 第 30 步还锚着最初目标
    assert "已执行 30 步 / 预算 30 步" in last
    assert "重复失败提醒" in last and "browser" in last   # 15/16 连败如实进提醒
    assert "未保存提醒" in last and "已填未提交" in last  # fill 未 submit 如实提醒
    # 短任务零打扰：未到重述点=空串
    agent2 = SoulMateAgent.__new__(SoulMateAgent)
    assert agent2._task_briefing_block("s-2", round_no=3, max_rounds=30,
                                       goal="小任务") == ""


def test_runner_briefing_state_isolated_per_instance():
    """裸实例懒建纪律：两个实例状态互不串（__new__ 无 __init__ 也不炸）。"""
    from agent.soulmate_agent import SoulMateAgent
    a1 = SoulMateAgent.__new__(SoulMateAgent)
    a2 = SoulMateAgent.__new__(SoulMateAgent)
    b1 = a1._task_briefing_block("s", 8, goal="目标A")
    b2 = a2._task_briefing_block("s", 8, goal="目标B")
    assert "目标A" in b1 and "目标B" not in b1
    assert "目标B" in b2 and "目标A" not in b2
