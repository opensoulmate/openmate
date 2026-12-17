"""持久目标环（Persistent Goals，Hermes 借鉴清单第 14 件）—— 持久化+调度+达成判定的壳。

**循环方法论内核 = ai-engineering 五层栈**（prompt/context/harness/loop/graph 五层
总调度，`~/hermes/skills/productivity/ai-engineering/SKILL.md`）——本模块**不造新循环
引擎**，自驱循环的纪律直接采用该栈：
- Prompt 层：立目标时把目标+达成条件写成高质量规格（TaskCard：目标/达成条件/约束/验证）；
- Context 层：跨轮迭代只带过滤交接（goal+关键文件+已完成步骤+约束），判定面/提示词
  双向截断防爆窗；
- Harness 层：用工具真实执行、外部验证优先（verify 质量闸门=真命令真输出），禁纯 LLM
  自夸（Huang et al. 2310.01798：纯自我反思无法纠错，必须外部验证）；
- Loop 层（loop-engineering）：执行→外部验证→质量门控；同一失败最多 2 次重试（第 3 轮
  必须成功或升级人工）；收敛判据（连续两轮质量分差 <0.5）即停；从不静默失败；
- Graph 层：多 agent 协作按四角色纪律（executor 唯一写入者/verifier 只读/human 升级），
  交接只传 goal+files+steps+constraints。

本层职责三件（用户归一令②）：①目标存档（agent/goal_store.py）②每轮后自动续轮调度
（goal pass：轮询游标判定 → 续轮）③达成条件客观验证（verify 质量闸门=真命令 +
保守判定员，done 必须带具体证据）。

显示链归一 wakeup/schedule：环内回合与事件行带 turn_origin=goal → wakeup_relay
补推给正连前端（角色保真 user_message/agent_message）；命令回执走 _notify_client
即时推送（不带 relay 标记，防重复）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import subprocess
import time

from agent import goal_store

logger = logging.getLogger("acp-proxy.goal_loop")

# 回合出身标记（wakeup_relay 补推识别单一真源；RELAYED_TURN_ORIGINS 已收编）
GOAL_TURN_ORIGIN = "goal"
# 目标环 prompt 固定开头（识别/展示面复用，不自创第二份字面量）
GOAL_PROMPT_MARKER = "🎯 [目标"

# 判定员/回合上下文截断（Context 层防爆窗）
_JUDGE_TAIL_ROWS = 6
_JUDGE_ROW_CHARS = 1200
_GATE_TAIL_CHARS = 400
_GATE_TIMEOUT_S = 60.0
_MAX_GATES = 5
_JUDGE_TIMEOUT_S = 120.0
# loop-engineering 失败循环上限：同一失败模式第 2 次重试后必须升级人工（不静默）
_FAIL_STREAK_LIMIT = 2
# loop-engineering 收敛判据：连续 2 轮 |Δscore| < 0.5 且无新失败模式 → 停
_CONV_DELTA = 0.5
_CONV_STREAK_LIMIT = 2
# 动态迭代预算：delta>1.0 的改善轮 +1（上限 hard_cap）
_EXTEND_DELTA = 1.0

# ── 五层栈纪律块（进入每个目标回合 prompt——skill 加载之外的确定性注入）──
LOOP_DISCIPLINE = (
    "【ai-engineering 五层栈纪律（自驱循环内核，勿偏离）】\n"
    "- Prompt 层：上方规格（目标/达成条件/约束/验证）是唯一验收标准，照规格执行不跑偏。\n"
    "- Context 层：交接只带 goal+关键文件+已完成步骤+约束，不复述全部历史；本轮产出精炼防上下文膨胀。\n"
    "- Harness 层：用工具真实执行（写文件/跑命令/跑测试），外部验证优先——自己跑验证命令取证，"
    "禁止只靠自述宣称完成（纯 LLM 自夸不算证据）。\n"
    "- Loop 层：执行→外部验证→质量门控；同一失败最多 2 次重试（第 3 轮必须成功或升级人工）；"
    "从不静默失败；连续两轮质量分差<0.5 即收敛停止。\n"
    "- Graph 层：需要多 agent 协作时按四角色纪律（executor 唯一写入者、verifier 只读验证、human 升级），"
    "交接只传 goal+files+steps+constraints。\n"
)

_JUDGE_SYSTEM = (
    "你是持久目标的质量门控判定员（verifier 角色：只读验证，不修复、不执行）。"
    "内核=ai-engineering 五层栈（loop 层质量门控 + graph 层 verifier 纪律）。\n"
    "判定纪律：\n"
    "1. 外部验证优先：质量闸门（verify 命令）的执行结果是第一证据；闸门未全过绝不判 done。\n"
    "2. 禁纯 LLM 自夸：agent 自称「已完成/已实现」但没有具体证据（命令输出、文件内容摘录、"
    "测试结果）= 绝不判 done。\n"
    "3. 保守判 done：证据必须能逐条对上达成条件；缺一条就 continue 并列出缺口。\n"
    "4. 失败归因（loop-engineering F1-F7）：F1理解错误/F2信息不足/F3工具失败/F4逻辑错误/"
    "F5格式错误/F6范围越界/F7质量不达标；无失败给空数组。\n"
    "5. budget=按任务复杂度给本轮迭代预算先验（trivial=1/simple=2/moderate=3/complex=4/"
    "open_ended=5，动态预算可随改善延长）。\n"
    "只返回纯 JSON（无代码块）："
    '{"verdict":"done|continue|blocked|needs_user","reason":"一句话依据",'
    '"score":0-10,"failure_types":["F7"],"issues":["缺口1"],"budget":3}'
)

# 命令文法（Hermes /goal 契约 + 中文字段；字段行只认已知前缀，防误吞带冒号正文）
_CMD_RE = re.compile(r"^/(goal|目标)(?:\s+(.*))?$", re.S)
_FIELD_RE = re.compile(
    r"^(达成条件|done when|verified by|verify|验证|约束|constraints|preserve|boundaries|"
    r"范围|步骤|里程碑|steps|milestones|协作|collab|预算|budget)\s*[:：]\s*(.*)$"
)
_SUBCMDS = {"status", "show", "pause", "resume", "continue", "clear", "stop", "done",
            "add", "draft"}


def extract_text(prompt) -> str:
    """ACP prompt parts → 纯文本（dict/对象两形态）。"""
    out = []
    for b in prompt or []:
        if isinstance(b, dict) and b.get("type") == "text":
            out.append(str(b.get("text") or ""))
        elif hasattr(b, "text"):
            out.append(str(b.text or ""))
    return "".join(out)


def parse_goal_command(text: str) -> dict | None:
    """/goal 或 /目标 命令 → 结构化指令；非目标命令返回 None。

    文法：
      /goal <目标描述>            立/替换目标（字段行：达成条件:/verify:/约束:/协作:/预算:）
      /goal draft <目标>          强制起草规格后立目标
      /goal add <条件或 verify:>  中途追加达成条件/闸门（改目标）
      /goal status|show           状态可见
      /goal pause / resume [N]    暂停 / 恢复（可给新预算）
      /goal clear                 撤销目标
    """
    m = _CMD_RE.match((text or "").strip())
    if not m:
        return None
    rest = (m.group(2) or "").strip()
    if not rest:
        return {"cmd": "status"}
    head, _, tail = rest.partition(" ")
    head_l = head.lower()
    if head_l in _SUBCMDS and (head_l != "draft" or tail.strip()):
        if head_l in ("status", "show"):
            return {"cmd": "status"}
        if head_l == "pause":
            return {"cmd": "pause"}
        if head_l in ("resume", "continue"):
            budget = None
            t = tail.strip()
            if t.isdigit():
                budget = int(t)
            return {"cmd": "resume", "budget": budget}
        if head_l in ("clear", "stop", "done"):
            return {"cmd": "clear"}
        if head_l == "add":
            fields = _parse_fields(tail)
            return {"cmd": "add", **fields}
        if head_l == "draft":
            fields = _parse_fields(tail)
            fields["force_draft"] = True
            return {"cmd": "set", **fields}
    fields = _parse_fields(rest)
    return {"cmd": "set", **fields}


def _parse_fields(body: str) -> dict:
    """目标正文 → TaskCard 字段（首段非字段行=目标；已知前缀行=字段）。"""
    objective_lines: list[str] = []
    criteria: list[str] = []
    constraints: list[str] = []
    gates: list[str] = []
    milestones: list[str] = []
    collab = ""
    budget = None
    for raw in (body or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        fm = _FIELD_RE.match(line)
        if not fm:
            objective_lines.append(line)
            continue
        key, val = fm.group(1).lower(), fm.group(2).strip()
        if key in ("verify", "验证"):
            if val and len(gates) < _MAX_GATES:
                gates.append(val)
        elif key in ("达成条件", "done when", "verified by"):
            if val:
                criteria.append(val)
        elif key in ("约束", "constraints", "preserve", "boundaries", "范围"):
            if val:
                constraints.append(val)
        elif key in ("步骤", "里程碑", "steps", "milestones"):
            if val and len(milestones) < 10:
                milestones.append(val)
        elif key in ("协作", "collab"):
            collab = val
        elif key in ("预算", "budget"):
            if val.isdigit():
                budget = int(val)
    return {
        "objective": " ".join(objective_lines).strip(),
        "criteria": "；".join(criteria),
        "constraints": "；".join(constraints),
        "verify_cmds": gates,
        "milestones": milestones,
        "collab": collab,
        "budget": budget,
    }


# ── 质量闸门（Harness 层：客观验证=真命令真输出，达成判定第一证据） ──


def run_verify_gates(verify_cmds: list[str], cwd: str | None = None) -> list[dict]:
    """逐条跑 verify 命令（bash -c，超时/异常如实留痕，禁假装通过）。"""
    results: list[dict] = []
    for cmd in list(verify_cmds or [])[:_MAX_GATES]:
        entry: dict = {"cmd": cmd, "ok": False, "exit_code": None, "tail": ""}
        try:
            proc = subprocess.run(
                ["bash", "-c", cmd],
                cwd=cwd or os.environ.get("USER_HOME", "/home/climbing"),
                capture_output=True, text=True, timeout=_GATE_TIMEOUT_S,
            )
            entry["exit_code"] = proc.returncode
            entry["ok"] = proc.returncode == 0
            out = (proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr else "")
            entry["tail"] = out.strip()[-_GATE_TAIL_CHARS:]
        except subprocess.TimeoutExpired:
            entry["tail"] = f"闸门超时（>{_GATE_TIMEOUT_S:.0f}s）"
        except Exception as e:  # noqa: BLE001
            entry["tail"] = f"闸门执行失败：{type(e).__name__}: {e}"
        results.append(entry)
    return results


def gates_all_pass(gates: list[dict]) -> bool:
    """无闸门=无客观判据（交给判定员证据纪律）；有闸门必须全过。"""
    if not gates:
        return True
    return all(g.get("ok") for g in gates)


# ── prompt 构造（Prompt/Context 层：TaskCard 规格 + 过滤交接 + OPRO 历史） ──


def _spec_block(goal: dict) -> str:
    lines = [f"常驻目标：{goal.get('description') or ''}"]
    if goal.get("criteria"):
        lines.append(f"达成条件：{goal['criteria']}")
    if goal.get("constraints"):
        lines.append(f"约束（不可破坏）：{goal['constraints']}")
    gates = goal.get("verify_cmds") or []
    if gates:
        lines.append("验证闸门（达成前必须真实跑过并通过）：" + " && ".join(gates))
    ms = goal.get("milestones") or []
    if ms:
        lines.append("分步里程碑（每轮恰做一个，禁一轮全做）：")
        for i, m in enumerate(ms, 1):
            lines.append(f"  {i}. {m}")
    if goal.get("collab"):
        lines.append(f"协作 agent（Graph 层四角色纪律）：{goal['collab']}")
    return "\n".join(lines)


def _milestone_scope(goal: dict, turn_no: int) -> str:
    """本轮里程碑范围（每轮恰做一个——多轮自驱的确定性节奏，规格级约束）。"""
    ms = goal.get("milestones") or []
    if not ms or turn_no < 1 or turn_no > len(ms):
        return ""
    rest = len(ms) - turn_no
    return (
        f"本轮（第 {turn_no} 轮）只做这一个里程碑：{ms[turn_no - 1]}\n"
        f"（其余 {rest} 个里程碑留待后续轮次；本轮做多了=违反目标约束）\n"
    )


def _history_block(records: list[dict]) -> str:
    """OPRO 式历史块（loop-engineering：历史 (尝试, 评分) 对，分数升序靠后）。"""
    if not records:
        return ""
    parts = []
    for i, r in enumerate(records, 1):
        parts.append(
            f"  第{r.get('turn', i)}轮：质量分 {r.get('score')}｜问题 {r.get('issues')}｜"
            f"失败模式 {r.get('failure_types')}｜判定 {r.get('reason', '')[:80]}"
        )
    return "历史轮次（避免重复同样的错误，每次迭代必须有改进）：\n" + "\n".join(parts)


def build_kickoff_prompt(goal: dict) -> str:
    return (
        f"{GOAL_PROMPT_MARKER}启动｜系统自动回合，非用户消息]\n"
        "请开始推进以下常驻目标（这是第 1 轮迭代，用工具真实执行）：\n"
        f"{_milestone_scope(goal, 1)}"
        f"{_spec_block(goal)}\n"
        f"{LOOP_DISCIPLINE}"
        "本轮结束前自查：有外部证据（命令输出/文件内容）在手吗？没有就先跑验证再收尾。"
    )


def build_continue_prompt(goal: dict, judge: dict, records: list[dict], turn_no: int = 0) -> str:
    reason = str(judge.get("reason") or "")[:200]
    issues = judge.get("issues") or []
    tail = []
    if issues:
        tail.append("上轮缺口（必须处理）：" + "；".join(str(x) for x in issues[:5]))
    hist = _history_block(records)
    return (
        f"{GOAL_PROMPT_MARKER}推进｜系统自动回合，非用户消息]\n"
        f"{_milestone_scope(goal, turn_no)}"
        f"{_spec_block(goal)}\n"
        f"上轮质量门控判定：{reason}（质量分 {judge.get('score')}）\n"
        + (("\n".join(tail) + "\n") if tail else "")
        + (hist + "\n" if hist else "")
        + LOOP_DISCIPLINE
        + "请朝目标真实推进一步（本轮=1 轮迭代）；不要重复已完工作，"
        "结束前自查：外部证据在手吗？"
    )


# ── 判定员（Loop 层质量门控：保守、证据制、禁自夸） ──────────────────


def _transcript_tail(agent, session_id: str) -> str:
    try:
        db = agent._get_db()
        try:
            rows = db.execute(
                "SELECT role, content FROM agent_messages WHERE session_id=? "
                "ORDER BY id DESC LIMIT ?", (session_id, _JUDGE_TAIL_ROWS)).fetchall()
        finally:
            db.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[goal] transcript tail failed: %s", e)
        return ""
    lines = []
    for r in reversed(rows):
        content = (r[0] and r[1]) or ""
        content = (r["content"] or "")[:_JUDGE_ROW_CHARS]
        lines.append(f"[{r['role']}] {content}")
    return "\n".join(lines)


def _parse_judge_json(raw: str) -> dict:
    """判定 JSON 解析（坏输出=保守 continue，绝不误判 done）。"""
    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1].rsplit("```", 1)[0].strip()
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            return {"verdict": "continue", "reason": "判定输出不可解析（保守继续）",
                    "score": None, "failure_types": ["F5"], "issues": ["judge 输出坏 JSON"]}
        try:
            data = json.loads(m.group(0))
        except (ValueError, TypeError):
            return {"verdict": "continue", "reason": "判定输出不可解析（保守继续）",
                    "score": None, "failure_types": ["F5"], "issues": ["judge 输出坏 JSON"]}
    verdict = str(data.get("verdict") or "").strip().lower()
    if verdict not in ("done", "continue", "blocked", "needs_user"):
        verdict = "continue"
    score = data.get("score")
    try:
        score = float(score) if score is not None else None
    except (TypeError, ValueError):
        score = None
    fts = data.get("failure_types") or []
    if not isinstance(fts, list):
        fts = [str(fts)]
    issues = data.get("issues") or []
    if not isinstance(issues, list):
        issues = [str(issues)]
    budget = data.get("budget")
    try:
        budget = int(budget) if budget is not None else None
    except (TypeError, ValueError):
        budget = None
    return {
        "verdict": verdict,
        "reason": str(data.get("reason") or "")[:300],
        "score": score,
        "failure_types": [str(x) for x in fts][:5],
        "issues": [str(x) for x in issues][:5],
        "budget": budget,
    }


async def judge_goal(agent, goal: dict, gates: list[dict], session_id: str) -> dict:
    """质量门控判定：闸门客观结果 + 保守判定员（证据制）。"""
    gate_lines = "\n".join(
        f"  [{'PASS' if g.get('ok') else 'FAIL'}] {g.get('cmd')} → exit={g.get('exit_code')} "
        f"输出尾: {g.get('tail', '')[:200]}"
        for g in gates
    ) or "  （无 verify 闸门——判定必须以具体证据（命令输出/文件内容/测试结果）为准）"
    records = goal_store.loop_records(goal["id"])
    ms = goal.get("milestones") or []
    ms_line = ""
    if ms:
        ms_line = f"分步里程碑进度：{min(len(ms), int(goal.get('turns_used') or 0))}/{len(ms)}（每轮恰做一个）\n"
    user = (
        f"目标：{goal.get('description')}\n"
        f"达成条件：{goal.get('criteria') or '（未显式给出，按目标描述的可验证完成态判）'}\n"
        f"约束：{goal.get('constraints') or '（无）'}\n"
        f"{ms_line}"
        f"质量闸门结果：\n{gate_lines}\n"
        f"{_history_block(records)}\n"
        f"最近会话记录（截断）：\n{_transcript_tail(agent, session_id)}"
    )
    messages = [
        {"role": "system", "content": _JUDGE_SYSTEM},
        {"role": "user", "content": user},
    ]
    try:
        raw = await asyncio.wait_for(
            agent._aux_llm_chat("goal_judge", messages, session_id),
            timeout=_JUDGE_TIMEOUT_S,
        )
    except Exception as e:  # noqa: BLE001 — 判定失败=保守继续（绝不误判 done），留痕
        logger.warning("[goal] judge LLM failed (%s) — 保守 continue", e)
        return {"verdict": "continue", "reason": f"判定员不可用（{type(e).__name__}），保守继续",
                "score": None, "failure_types": ["F3"], "issues": ["judge LLM 调用失败"]}
    verdict = _parse_judge_json(raw)
    # 客观压倒自评：有闸门未全过 → 强制 continue（禁纯 LLM 自夸翻案）
    if not gates_all_pass(gates):
        verdict["verdict"] = "continue"
        failed = [g["cmd"] for g in gates if not g.get("ok")]
        verdict["reason"] = (
            f"质量闸门未全过（{len(failed)} 条失败）：" + "；".join(failed[:3])
        )
        verdict["issues"] = list(dict.fromkeys(
            list(verdict.get("issues") or []) + [f"闸门未过: {c}" for c in failed[:3]]
        ))
    elif verdict["verdict"] == "done" and not gates:
        # 无闸门的 done 必须带证据词（判定员纪律 2 的机械兜底）
        reason = verdict.get("reason") or ""
        if not re.search(r"exit=|输出|文件|测试|PASS|通过|存在|内容", reason):
            verdict["verdict"] = "continue"
            verdict["reason"] = "done 缺具体证据（机械兜底保守继续）：" + reason[:120]
    return verdict


# ── 回合执行（复用 wakeup 判定链：归因锚点/LLM 级失败/零输出，禁假装成功） ──


async def run_goal_turn(agent, session_id: str, prompt_text: str) -> dict:
    """跑一个目标回合（无客户端真身回合）。失败如实抛，不静默。"""
    from agent.wakeup_executor import (
        _has_turn_output, _llm_failure_reply, _max_assistant_id,
    )
    pre_id = _max_assistant_id(agent, session_id)
    agent.set_turn_origin(session_id, GOAL_TURN_ORIGIN)
    try:
        resp = await agent.prompt(
            [{"type": "text", "text": prompt_text}], session_id)
    finally:
        agent.clear_turn_origin(session_id)
    stop_reason = str(getattr(resp, "stop_reason", "") or "")
    if stop_reason == "refusal":
        raise RuntimeError("目标回合被拒：会话在服务端不存在，拒绝给消失的会话造回合")
    bad = _llm_failure_reply(agent, session_id, pre_id)
    if bad:
        raise RuntimeError("目标回合LLM级失败（按失败可见不假装成功）: " + bad)
    if _has_turn_output(agent, session_id, pre_id) is False:
        raise RuntimeError("目标回合零输出（未落库任何非空assistant输出）——不假装成功")
    return {"stop_reason": stop_reason}


def post_event(agent, session_id: str, text: str, goal_id: str = "",
               kind: str = "event") -> None:
    """环事件行落库（assistant 行 + turn_origin=goal → relay 补推实时可见）。

    本函数不走 _notify_client：环跑在主进程（client=None），显示链=wakeup_relay
    （与 wakeup/schedule 同一补推面，角色保真）。
    """
    try:
        agent._save_message(
            session_id, "assistant", text,
            metadata=json.dumps({"kind": "goal_event", "event_kind": kind,
                                 "turn_origin": GOAL_TURN_ORIGIN,
                                 "goal_id": goal_id}, ensure_ascii=False),
        )
    except Exception as e:  # noqa: BLE001
        logger.warning("[goal] event persist failed: %s", e)


# ── 命令口（会话内 /goal；Prompt 层规格化 + 历史保真 + 游标豁免） ──────


async def handle_goal_command(agent, session_id: str, text: str) -> str | None:
    """处理 /goal 命令。返回回执文本（调用方 _notify_client 推送）；非命令=None。

    历史保真：命令原文（用户行）与回执（assistant 行）都落库；游标越过命令行
    （命令行不是回合输出，不触发判定）。
    """
    parsed = parse_goal_command(text)
    if parsed is None:
        return None
    # 游标豁免锚点：命令行不是回合输出，不许触发/吞掉判定（改目标中途插入时
    # 之前未判定的回合输出仍要判——只有此前已判到命令行起点才允许整段越过）
    before_id = goal_store.session_max_msg_id(agent, session_id)
    try:
        agent._save_message(session_id, "user", text)
    except Exception:  # noqa: BLE001
        pass
    try:
        resp = await _dispatch_command(agent, session_id, parsed)
    except Exception as e:  # noqa: BLE001 — 失败必须可见
        logger.warning("[goal] command failed: %s", e, exc_info=True)
        resp = f"⚠️ 目标命令执行失败：{type(e).__name__}: {e}"
    try:
        agent._save_message(
            session_id, "assistant", resp,
            metadata=json.dumps({"kind": "goal_event", "event_kind": "command",
                                 "turn_origin": "goal_cmd"}, ensure_ascii=False),
        )
        goal = goal_store.latest(session_id)
        if goal:
            after_id = goal_store.session_max_msg_id(agent, session_id)
            cur = int(goal.get("cursor_id") or 0)
            if parsed["cmd"] == "set" or cur >= before_id:
                goal_store.mark_cursor(goal["id"], after_id)
    except Exception:  # noqa: BLE001
        pass
    return resp


def _fmt_gates(cmds: list[str]) -> str:
    return "；".join(cmds) if cmds else "无（判定按证据纪律）"


async def _dispatch_command(agent, session_id: str, parsed: dict) -> str:
    cmd = parsed["cmd"]
    if cmd == "status":
        return _status_text(session_id)
    if cmd == "pause":
        goal = goal_store.get_active(session_id)
        if not goal:
            return "⏸ 无活跃目标可暂停。" + _status_text(session_id)
        goal_store.update(goal["id"], status="paused")
        goal_store.add_event(goal["id"], session_id, "paused", "用户暂停")
        return (
            f"⏸ 持久目标已暂停：{goal['description'][:80]}\n"
            f"（已用 {goal['turns_used']}/{goal['turn_budget']} 轮；/goal resume 可恢复，"
            f"/goal clear 可撤销）"
        )
    if cmd == "resume":
        goal = goal_store.latest(session_id)
        if not goal:
            return "▶ 无目标可恢复。用 /goal <目标> 立一个常驻目标。"
        if goal["status"] == "active":
            return "▶ 目标本就处于活跃状态。" + _status_text(session_id)
        if goal["status"] in ("achieved", "cleared"):
            return (
                f"▶ 该目标已终态（{goal['status']}），恢复请重新立目标："
                f"/goal {goal['description'][:60]}"
            )
        budget = parsed.get("budget") or goal["turn_budget"]
        budget = max(1, min(int(budget), goal_store.MAX_TURN_BUDGET))
        goal_store.update(
            goal["id"], status="active", turns_used=0, turn_budget=budget,
            fail_streak=0, fail_mode="", conv_streak=0, kickoff_pending=0,
            judge_reason="用户恢复（新回合预算）",
            cursor_id=goal_store.session_max_msg_id(agent, session_id),
        )
        goal_store.add_event(goal["id"], session_id, "resumed",
                             json.dumps({"turn_budget": budget}, ensure_ascii=False))
        return f"▶ 持久目标已恢复（新预算 {budget} 轮）：{goal['description'][:80]}"
    if cmd == "clear":
        goal = goal_store.get_active(session_id) or goal_store.latest(session_id)
        if not goal or goal["status"] in ("cleared", "replaced"):
            return "✕ 无活跃目标可撤销。"
        goal_store.close(goal["id"], "cleared", "用户撤销")
        goal_store.add_event(goal["id"], session_id, "cleared", "用户撤销（/goal clear）")
        return (
            f"✕ 持久目标已撤销：{goal['description'][:80]}\n"
            f"（共推进 {goal['turns_used']} 轮；自驱循环已停）"
        )
    if cmd == "add":
        goal = goal_store.get_active(session_id)
        if not goal:
            return "＋ 无活跃目标——先 /goal <目标> 立目标再追加条件。"
        added: list[str] = []
        if parsed.get("criteria"):
            goal_store.update(
                goal["id"],
                criteria="；".join(x for x in [goal.get("criteria"), parsed["criteria"]] if x))
            added.append(f"达成条件：{parsed['criteria']}")
        if parsed.get("constraints"):
            goal_store.update(
                goal["id"],
                constraints="；".join(x for x in [goal.get("constraints"), parsed["constraints"]] if x))
            added.append(f"约束：{parsed['constraints']}")
        if parsed.get("verify_cmds"):
            gates = list(goal.get("verify_cmds") or []) + list(parsed["verify_cmds"])
            goal_store.update(goal["id"], verify_cmds=gates[:_MAX_GATES])
            added.append("验证闸门：" + "；".join(parsed["verify_cmds"]))
        if parsed.get("milestones"):
            ms = list(goal.get("milestones") or []) + list(parsed["milestones"])
            goal_store.update(goal["id"], milestones=ms[:10])
            added.append("里程碑：" + "；".join(parsed["milestones"]))
        if parsed.get("objective"):
            goal_store.update(
                goal["id"],
                criteria="；".join(x for x in [goal.get("criteria"), parsed["objective"]] if x))
            added.append(f"追加条件：{parsed['objective']}")
        if not added:
            return "＋ 未识别到可追加的内容（可用：/goal add 达成条件: … / verify: … / 约束: …）"
        goal_store.add_event(goal["id"], session_id, "criteria_added",
                             json.dumps(added, ensure_ascii=False))
        return "＋ 已追加（中途改目标，循环继续）：\n" + "\n".join(f"  - {a}" for a in added)
    # cmd == "set"
    objective = parsed.get("objective") or ""
    if not objective:
        return "⚠️ 缺目标描述。用法：/goal <目标描述>（可带 达成条件:/verify:/约束:/预算: 字段行）"
    criteria = parsed.get("criteria") or ""
    constraints = parsed.get("constraints") or ""
    gates = list(parsed.get("verify_cmds") or [])
    # Prompt 层：裸目标起草高质量规格（aux LLM；失败/超时绝不阻塞立目标）
    want_draft = parsed.get("force_draft") or not criteria
    if want_draft:
        drafted = await _draft_spec(agent, session_id, objective)
        if drafted:
            criteria = criteria or drafted.get("criteria") or ""
            constraints = constraints or drafted.get("constraints") or ""
            if not gates and drafted.get("verify_cmds"):
                gates = list(drafted["verify_cmds"])[:_MAX_GATES]
    goal = goal_store.set_goal(
        session_id, description=objective, criteria=criteria,
        constraints=constraints, verify_cmds=gates,
        milestones=list(parsed.get("milestones") or []),
        collab=parsed.get("collab") or "", turn_budget=parsed.get("budget"),
    )
    ms_note = f"  里程碑：{len(goal['milestones'])} 步（每轮恰做一个）\n" \
        if goal.get("milestones") else ""
    return (
        f"⊙ 持久目标已设定（预算 {goal['turn_budget']} 轮）：{objective[:120]}\n"
        f"  达成条件：{criteria or '（按目标可验证完成态判）'}\n"
        f"  约束：{constraints or '（无）'}\n"
        f"  验证闸门：{_fmt_gates(gates)}\n"
        f"{ms_note}"
        "  自驱推进已启动：每轮回合后自动判定→续轮，客观达成才停（内核=ai-engineering 五层栈）。"
        "控制：/goal status / pause / resume / clear / add"
    )


async def _draft_spec(agent, session_id: str, objective: str) -> dict | None:
    """Prompt 层规格起草（Hermes /goal draft 同语义）：一行目标 → 结构化完成契约。

    失败绝不阻塞（回落裸目标），LLM 挂了也能立目标。
    """
    messages = [
        {"role": "system", "content": (
            "你是目标规格起草员（prompt-engineering 层）。把一行目标扩写成高质量完成契约。"
            "只返回纯 JSON："
            '{"criteria":"客观可验证的达成条件（逐条可验证）",'
            '"constraints":"不可破坏的约束","verify_cmds":["能证明达成的shell命令"]}'
            "verify_cmds 最多 3 条（bash -c 可跑，幂等，如 test -f /path/xx）；没有可靠命令给 []。"
        )},
        {"role": "user", "content": f"目标：{objective}"},
    ]
    try:
        raw = await asyncio.wait_for(
            agent._aux_llm_chat("goal_draft", messages, session_id), timeout=25.0)
        text = (raw or "").strip()
        if text.startswith("```"):
            text = text.split("\n", 1)[1].rsplit("```", 1)[0].strip()
        m = re.search(r"\{.*\}", text, re.S)
        data = json.loads(m.group(0) if m else text)
        cmds = data.get("verify_cmds") or []
        if not isinstance(cmds, list):
            cmds = []
        return {
            "criteria": str(data.get("criteria") or "")[:500],
            "constraints": str(data.get("constraints") or "")[:300],
            "verify_cmds": [str(c) for c in cmds if str(c).strip()][:3],
        }
    except Exception as e:  # noqa: BLE001 — 起草失败不阻塞立目标
        logger.info("[goal] spec draft skipped (%s) — 裸目标照立", type(e).__name__)
        return None


def _status_text(session_id: str) -> str:
    goal = goal_store.latest(session_id)
    if not goal:
        return "⊙ 本会话暂无持久目标。用 /goal <目标描述> 立一个（可带 达成条件:/verify: 字段）。"
    status_cn = {
        "active": "推进中", "paused": "已暂停", "achieved": "已达成",
        "cleared": "已撤销", "blocked": "受阻（已升级人工）",
        "exhausted": "预算用尽（已升级人工）", "stopped": "收敛停止（已升级人工）",
        "replaced": "已被新目标替换",
    }.get(goal["status"], goal["status"])
    lines = [
        f"⊙ 持久目标[{status_cn}]：{goal['description'][:120]}",
        f"  达成条件：{goal.get('criteria') or '（按目标可验证完成态判）'}",
        f"  验证闸门：{_fmt_gates(goal.get('verify_cmds') or [])}",
        f"  进度：已用 {goal['turns_used']}/{goal['turn_budget']} 轮"
        f"｜最近判定分 {goal.get('judge_score')}｜{goal.get('judge_reason') or '（未判定）'}",
    ]
    return "\n".join(lines)


# ── 目标环轮询（调度壳：每轮每目标最多推进一步） ────────────────────


_STATS: dict = {
    "passes": 0, "goals_seen": 0, "steps": 0, "kickoffs": 0,
    "turns": 0, "judge_done": 0, "judge_continue": 0,
    "blocked": 0, "exhausted": 0, "converged": 0, "turn_failures": 0,
    "last_pass_at": None,
}


def pass_stats() -> dict:
    return dict(_STATS)


def _fkey(judge: dict) -> str:
    return ",".join(sorted(judge.get("failure_types") or []))


async def goal_pass_once(agent=None) -> dict:
    """目标环一轮：每个待推进的活跃目标走一步（判定或续轮），a/b 双实例 CAS 防双跑。

    触发判据=会话有新回合输出（agent_messages max id > cursor_id）或 kickoff 待跑。
    每 pass 每目标至多 1 个回合（轮询节奏推进，禁单 pass 内无限连跑）。
    """
    _STATS["passes"] += 1
    _STATS["last_pass_at"] = time.time()
    result = {"seen": 0, "steps": 0, "turns": 0, "done": 0}
    goals = goal_store.active_goals()
    if not goals:
        return result
    if agent is None:
        from agent.wakeup_executor import _get_headless_agent
        agent = _get_headless_agent()
    owner = f"goalpass-{os.getpid()}"
    for goal in goals:
        sid = goal["session_id"]
        result["seen"] += 1
        _STATS["goals_seen"] += 1
        max_id = goal_store.session_max_msg_id(agent, sid)
        if not goal.get("kickoff_pending") and max_id <= int(goal.get("cursor_id") or 0):
            continue  # 无新回合输出：不打扰（用户闲聊回合会推进游标判定）
        if not goal_store.claim_step(goal["id"], owner):
            continue
        try:
            result["steps"] += 1
            _STATS["steps"] += 1
            goal = goal_store.get(goal["id"]) or goal
            if goal.get("kickoff_pending"):
                await _run_kickoff(agent, goal, result)
                continue
            await _judge_and_continue(agent, goal, result)
        except Exception as e:  # noqa: BLE001 — 单目标失败不拖垮整 pass
            logger.warning("[goal] step failed for %s: %s", goal.get("id"), e, exc_info=True)
            _STATS["turn_failures"] += 1
            try:
                post_event(agent, sid,
                           f"⚠️ 目标推进步异常（不静默）：{type(e).__name__}: {str(e)[:200]}",
                           goal.get("id", ""), kind="error")
            except Exception:  # noqa: BLE001
                pass
        finally:
            goal_store.release_step(goal["id"])
    return result


async def _run_kickoff(agent, goal: dict, result: dict) -> None:
    """第 1 轮=把目标当正常消息开跑（Hermes：kicks off the first turn immediately）。"""
    sid = goal["session_id"]
    goal_store.update(goal["id"], kickoff_pending=0, turns_used=1)
    _STATS["kickoffs"] += 1
    try:
        await run_goal_turn(agent, sid, build_kickoff_prompt(goal))
        result["turns"] += 1
        _STATS["turns"] += 1
    except Exception as e:  # noqa: BLE001 — 开跑失败必须可见，计入失败上限
        _STATS["turn_failures"] += 1
        streak = int(goal.get("fail_streak") or 0) + 1
        goal_store.update(goal["id"], fail_streak=streak, fail_mode="turn",
                          judge_reason=f"启动回合失败：{str(e)[:150]}")
        if streak >= _FAIL_STREAK_LIMIT:
            post_event(agent, sid,
                       f"⛔ 目标启动连续失败 {streak} 次（loop-engineering 失败上限，"
                       f"不静默）：{str(e)[:150]}——已升级人工",
                       goal["id"], kind="blocked")
            goal_store.close(goal["id"], "blocked", f"连续 {streak} 次回合失败（失败上限）")
            _STATS["blocked"] += 1
        else:
            post_event(agent, sid,
                       f"⚠️ 目标启动回合失败（第 {streak}/{_FAIL_STREAK_LIMIT} 次）："
                       f"{str(e)[:150]}——下轮重试", goal["id"], kind="turn_failed")
    # kickoff 输出不越过游标：下一轮判定员评它（每轮后判定）


async def _judge_and_continue(agent, goal: dict, result: dict) -> None:
    """一步：质量门控判定 → 事件 → （continue 时）续轮。"""
    sid = goal["session_id"]
    gates = await asyncio.to_thread(run_verify_gates, goal.get("verify_cmds") or [])
    judge = await judge_goal(agent, goal, gates, sid)
    records = goal_store.loop_records(goal["id"])
    turn_no = int(goal.get("turns_used") or 0)
    milestones = goal.get("milestones") or []
    judge_rec = {
        "turn": turn_no, "verdict": judge["verdict"], "reason": judge.get("reason"),
        "score": judge.get("score"), "failure_types": judge.get("failure_types"),
        "issues": judge.get("issues"), "gates": [
            {"cmd": g["cmd"], "ok": g["ok"]} for g in gates],
    }
    goal_store.add_event(goal["id"], sid, "judge", json.dumps(judge_rec, ensure_ascii=False))

    if judge["verdict"] == "done" and milestones and turn_no < len(milestones):
        # 里程碑节奏门（每轮恰做一个——多轮自驱确定性）：分步未走完不许提前收尾
        judge = dict(judge)
        judge["verdict"] = "continue"
        judge["reason"] = (
            f"里程碑 {turn_no}/{len(milestones)} 未走完（每轮恰做一个），"
            f"不许提前收尾；原判定：{judge.get('reason')}"
        )
        judge.setdefault("issues", []).append(
            f"还有 {len(milestones) - turn_no} 个里程碑待后续轮次")

    if judge["verdict"] == "done":
        gate_note = ("验证闸门全过：" + "；".join(g["cmd"] for g in gates)) if gates \
            else "（无闸门，判定员已按证据纪律核验）"
        goal_store.update(goal["id"], judge_score=judge.get("score"),
                          judge_reason=judge.get("reason") or "")
        # 事件先行落库（可见性在状态翻转前到线），随后收口终态
        post_event(
            agent, sid,
            f"✓ 目标达成（客观验证通过，第 {turn_no} 轮）：{judge.get('reason')}\n"
            f"  {gate_note}\n  质量分 {judge.get('score')}｜共用 {turn_no} 轮",
            goal["id"], kind="achieved")
        goal_store.close(goal["id"], "achieved", judge.get("reason") or "")
        goal_store.add_event(goal["id"], sid, "achieved", judge.get("reason") or "")
        result["done"] += 1
        _STATS["judge_done"] += 1
        return

    if judge["verdict"] in ("blocked", "needs_user"):
        status = "blocked"
        goal_store.close(goal["id"], status, judge.get("reason") or "")
        post_event(
            agent, sid,
            f"⛔ 目标{'受阻' if judge['verdict'] == 'blocked' else '需要你提供信息'}"
            f"（第 {turn_no} 轮）：{judge.get('reason')}——已升级人工（不静默）",
            goal["id"], kind="blocked")
        goal_store.add_event(goal["id"], sid, "blocked", judge.get("reason") or "")
        _STATS["blocked"] += 1
        return

    # verdict == continue：loop-engineering 三停一延纪律
    _STATS["judge_continue"] += 1
    score = judge.get("score")
    fkey = _fkey(judge)
    prev_fkey = goal.get("fail_mode") or ""
    fail_streak = int(goal.get("fail_streak") or 0)
    if fkey and fkey == prev_fkey:
        fail_streak += 1
    elif fkey:
        fail_streak = 1
    else:
        fail_streak = 0
    last_score = goal.get("last_score")
    delta = None
    conv_streak = int(goal.get("conv_streak") or 0)
    if score is not None and last_score is not None:
        delta = abs(float(score) - float(last_score))
        new_fail = bool(fkey) and fkey != prev_fkey
        if delta < _CONV_DELTA and not new_fail:
            conv_streak += 1
        else:
            conv_streak = 0
    else:
        conv_streak = 0

    budget = int(goal.get("turn_budget") or 0)
    hard_cap = int(goal.get("hard_cap") or goal_store.DEFAULT_TURN_BUDGET)
    # 动态迭代预算（只升不降——判定员复杂度先验不得缩水把进行中的环判死）：
    # 改善轮（delta>1.0）+1；复杂度先验高于现值才上调；里程碑节奏要求预算≥里程碑数
    ms_floor = len(milestones)
    if turn_no == 1 and judge.get("budget") and int(judge["budget"]) > budget:
        budget = min(max(turn_no, int(judge["budget"])), hard_cap)
    elif delta is not None and score is not None and last_score is not None \
            and score > float(last_score) and delta > _EXTEND_DELTA and budget < hard_cap:
        budget += 1
    if ms_floor:
        budget = max(budget, min(ms_floor, hard_cap))

    updates = dict(
        judge_reason=(judge.get("reason") or "")[:300], judge_score=score,
        last_score=score,
        fail_streak=fail_streak, fail_mode=fkey, conv_streak=conv_streak,
        turn_budget=budget,
    )

    def _stop(kind: str, text: str, status: str) -> None:
        goal_store.update(goal["id"], **updates)
        post_event(agent, sid, text, goal["id"], kind=kind)
        goal_store.close(goal["id"], status, (judge.get("reason") or "")[:300])
        goal_store.add_event(goal["id"], sid, kind, text[:400])
        _STATS[kind] += 1

    # ① 失败上限（同一失败模式第 2 次重试后升级人工，不静默）
    if fkey and fail_streak >= _FAIL_STREAK_LIMIT and fkey == prev_fkey:
        _stop("blocked",
              f"⛔ 目标连续 {fail_streak} 轮同一失败（{fkey}，loop-engineering 失败上限）："
              f"{judge.get('reason')}——已升级人工（issues：{judge.get('issues')}）",
              "blocked")
        return
    # ② 预算用尽
    if turn_no >= budget:
        _stop("exhausted",
              f"⏸ 目标迭代预算用尽（{turn_no}/{budget} 轮）：{judge.get('reason')}\n"
              f"  当前状态+未解决：{judge.get('issues')}——升级人工"
              f"（/goal resume [N] 可续）", "exhausted")
        return
    # ③ 收敛判据（连续两轮 Δ<0.5 未达标 → 停，输出最佳状态+问题）
    if conv_streak >= _CONV_STREAK_LIMIT:
        _stop("converged",
              f"⏸ 目标收敛停止（连续 {_CONV_STREAK_LIMIT} 轮质量分差 <{_CONV_DELTA}"
              f" 未达标，loop-engineering 收敛判据）：{judge.get('reason')}\n"
              f"  未解决问题：{judge.get('issues')}——升级人工决策", "stopped")
        return

    # 续轮（每轮向目标行动）：事件行（relayed）+ 续轮回合（turn_origin=goal）
    goal_store.update(goal["id"], **updates)
    next_turn = turn_no + 1
    fail_note = (f"｜⚠️ 同一失败第 {fail_streak}/{_FAIL_STREAK_LIMIT} 次：{fkey}"
                 if fkey else "")
    post_event(
        agent, sid,
        f"↻ 继续推进目标（第 {next_turn}/{budget} 轮）：{judge.get('reason')}"
        f"（质量分 {score}{'｜Δ' + format(delta, '.2f') if delta is not None else ''}"
        f"{fail_note}｜issues: {judge.get('issues')}）",
        goal["id"], kind="continue")
    # 事件行先行落库再越过游标：事件行不重复触发判定，续轮输出留给下一轮判
    goal_store.mark_cursor(goal["id"], goal_store.session_max_msg_id(agent, sid))
    try:
        await run_goal_turn(
            agent, sid, build_continue_prompt(goal, judge, records, turn_no=next_turn))
        goal_store.update(goal["id"], turns_used=next_turn)
        result["turns"] += 1
        _STATS["turns"] += 1
    except Exception as e:  # noqa: BLE001 — 续轮失败必须可见，计入失败上限
        _STATS["turn_failures"] += 1
        streak = fail_streak + 1
        goal_store.update(goal["id"], turns_used=next_turn, fail_streak=streak,
                          fail_mode="turn")
        if streak >= _FAIL_STREAK_LIMIT:
            post_event(agent, sid,
                       f"⛔ 目标连续失败 {streak} 次（失败上限，不静默）：{str(e)[:150]}"
                       f"——已升级人工", goal["id"], kind="blocked")
            goal_store.close(goal["id"], "blocked", f"连续 {streak} 次回合失败")
            _STATS["blocked"] += 1
        else:
            post_event(agent, sid,
                       f"⚠️ 目标续轮失败（第 {streak}/{_FAIL_STREAK_LIMIT} 次）："
                       f"{str(e)[:150]}——下轮重试", goal["id"], kind="turn_failed")
    # 不在此处 mark_cursor：续轮输出（含 interleaved 用户行）留给下一轮判定
