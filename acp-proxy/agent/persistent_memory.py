# -*- coding: utf-8 -*-
"""MEMORY.md 型人类可读持久记忆（路线图 1.1）。

与 SQLite 黑盒记忆引擎（memory_retrieval / memory_consolidator / pref_learner）互补：
本模块是**文件型**持久记忆——单一 Markdown 文件，人类可以直接打开阅读和手工编辑，
agent 通过 memory_read / memory_write / memory_append 三个工具维护，并在每次
prompt 时把内容注入系统提示（跨会话加载）。

设计要点：
- 路径默认 ~/.hermes/soulmate/memory/MEMORY.md（与 memory.db 同目录），可被
  SOULMATE_MEMORY_PATH 环境变量覆盖（测试隔离用）。
- 写入用 utils.file_safety.atomic_write（项目铁律：所有文件写入走原子写）。
- append 追加带时间戳的条目（`- [YYYY-MM-DD HH:MM] 内容`），保留既有内容；
  落点=「## 临时便签」段（设计稿 memory-md-auto-distill：三段区=每日蒸馏的
  生成物，手写/追加只进便签区，04:30 蒸馏逐条裁决归位/删除/留置）。
- append 过准入校验（P1 记忆自洁，2026-12-10 用户定案）：只收 事实/教训/偏好/
  决策；过程流水/播报/模板碎片拒收并写 memory_audit（OpenSoul 真实审计表，
  GATE_REJECT 事件）留痕——拒收必可见，绝不静默吞。流水混入但含要点=降级进
  便签区标注待裁决。判定纯规则（写入路径零 LLM），蒸馏脚本共用同一分类器。
- load_prompt_section 供系统提示注入：超长截断并显式标注，绝不静默吞内容。
"""
import hashlib
import json
import logging
import os
import re
import sqlite3
import time
from pathlib import Path

from agent.tool_exec_fencing import FileFenceTimeout, file_fence
from utils.file_safety import atomic_write

logger = logging.getLogger("acp-agent.persistent-memory")

DEFAULT_MEMORY_PATH = str(
    Path.home() / ".hermes" / "soulmate" / "memory" / "MEMORY.md"
)

# 拒收审计真源（真名 memory_audit，禁写假表名/新建表）：OpenSoul hippo LTM 库，
# mem0 history 形制（与 src/hippo/long_term_memory._write_audit 同款 GATE_REJECT）。
DEFAULT_AUDIT_DB_PATH = str(
    Path.home() / ".hermes" / "opensoul" / "hippo" / "long_term_memory.db"
)

# 便签区段标题（append 落点；蒸馏脚本 import 同一常量，禁两处各写一份）
TEMP_SECTION_HEADING = "## 临时便签（transient — 下次蒸馏归位或清除）"

# ── 准入分类器（写入口与蒸馏口共用口径）────────────────────────────────────
# 过程流水/播报/模板碎片 → 拒收；事实/教训/偏好/决策 → 准入；流水混入含要点 → 降级。

_FLOW_RULES = (
    ("template_fragment", re.compile(r"^\s{0,3}(#{1,6}\s|```|\|)|^\s*\*\*[^*]+\*\*\s*$|^\s*[-*#>`]+\s*$")),
    ("broadcast_opener", re.compile(
        r"^(先说结论|结论先行|综上所述?|总之|总结如下|汇报如下|报告如下|以下是|如下[：:]|我来|我先|我这就|现在开始|开始执行|开始生成)")),
    ("status_report", re.compile(
        r"^(正在|已(生成|创建|完成|写入|保存|输出|更新|追加|修复|重启|清理|删除|迁移)|搞定|跑完|执行(完毕|完成)|运行(完成|结束)|测试通过|完成\s*[✅✓!！。]*$)")),
    ("self_eval", re.compile(
        r"^(自省|省思)[：:]|符合(子)?任务(目标|要求)|(生成|输出|扫描|识别|发现|列出|打印)[^\n。]{0,30}\d+\s*(条|台|个|行|张|份|项|字|人|集|篇)|结论末尾.*(截断|不影响)")),
    ("chit_chat", re.compile(r"^(早上好|晚上好|新年好|你好|好的?[，,。！!？?\s]|嗯+[，,。！!？?\s]|收到[，,。！!？?\s]|明白了?[，,。！!？?\s])")),
    ("flow_marker", re.compile(r"如下|✅|🎉")),
)

_NUGGET_RULES = (
    ("preference", re.compile(r"偏好|约定|暗号|口令|喜欢|不喜欢|讨厌|习惯|风格|一律|今后|别再|不要再|优先(用|选)|指定记住|记住这个")),
    ("lesson", re.compile(r"教训|踩[过]?[的]?坑|规避|禁止|不得|严禁|千万别|别用|会导致|损坏|失效|必(须|需)注意")),
    ("decision", re.compile(r"决策|决定|拍板|批准|定案|定稿|采用|确认用|架构[:：]|治理")),
    ("fact", re.compile(r"事实[:：]|记住|是[^，。；]{0,16}(地址|端口|路径|密码|账号|口令|版本|服务器|网关|入口)|版本\s*[是为:=]|路径\s*[是为:=]|地址\s*[是为:=]|端口\s*[是为:=]")),
)

_PREFIX_RE = re.compile(r"^(经验|播报|记录)\s*[:：]\s*")


def classify_entry(entry: str) -> tuple:
    """准入分类 → (verdict, category, rule)。

    verdict: "admit"（事实/教训/偏好/决策，准入落便签区）/
             "downgrade"（流水混入含要点，降级落便签区待裁决）/
             "reject"（过程流水/播报/模板碎片，拒收+GATE_REJECT 审计）。
    category: preference / lesson / decision / fact / ""（仅准入有意义）。
    rule: 命中规则名（拒收/降级留痕、测试断言用）。
    """
    text = (entry or "").strip()
    if not text:
        return "reject", "", "empty"
    body = _PREFIX_RE.sub("", text).strip() or text
    flow = next((name for name, pat in _FLOW_RULES if pat.search(body)), "")
    nugget = next((name for name, pat in _NUGGET_RULES if pat.search(body)), "")
    if flow and not nugget:
        return "reject", "", flow
    if flow and nugget:
        return "downgrade", nugget, f"{flow}+{nugget}"
    if nugget:
        return "admit", nugget, f"category:{nugget}"
    return "admit", "fact", "plain_statement"


def write_gate_reject_audit(entry: str, rule: str, detail: str = "") -> str:
    """拒收留痕：写 OpenSoul 真实审计表 memory_audit（GATE_REJECT，mem0 §1.1
    失败必须可见）。真表真 schema（CREATE IF NOT EXISTS 只为测试临时库幂等）；
    记账失败不抛，返回 "" 由调用方如实报「审计未留痕」。"""
    db = os.environ.get("SOULMATE_MEMORY_AUDIT_DB") or DEFAULT_AUDIT_DB_PATH
    digest = hashlib.sha256(f"{entry}:{time.time()}".encode("utf-8")).hexdigest()[:12]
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
                (
                    audit_id,
                    f"gate_{digest}",
                    "GATE_REJECT",
                    "",
                    json.dumps(
                        {
                            "content": (entry or "")[:200],
                            "rule": rule,
                            "reason": detail,
                            "source": "memory_append",
                        },
                        ensure_ascii=False,
                    ),
                    0,
                    f"memory_append:{rule}",
                    time.time(),
                ),
            )
            conn.commit()
        return audit_id
    except Exception:  # noqa: BLE001 — 记账失败不毁拒收，但由调用方如实报
        return ""


class PersistentMemory:
    """单一 Markdown 文件的持久记忆。"""

    def __init__(self, path: str = ""):
        if not path:
            path = os.environ.get("SOULMATE_MEMORY_PATH") or DEFAULT_MEMORY_PATH
        self.path = path
        self._syncing = False

    # ── 记忆写入审批门（借鉴清单第 13 件）─────────────────────────────
    # MEMORY.md 面的例外人审（涉敏 PII/编造/判不确定）与自动模式开关统一走
    # OpenSoul 审批门（memory_write_gate 单一真源）；流水拒收仍由本模块
    # classify_entry 就地直拦（记忆纪律既有面）。放行后的落地=懒同步
    # （sync_approved：read/append/write/load_prompt_section 时收）。
    def _gate_submit(self, content: str, source: str, document: bool = False) -> dict | None:
        try:
            from agent import memory_write_gate_client as gate_client

            return gate_client.submit(
                content,
                target="memory_file",
                source=source,
                item_key="MEMORY.md",
                write_mode="explicit",
                human_meditated=True,
                has_provenance=True,  # MEMORY.md 条目=用户/agent 既有记忆整理
                document=document,
            )
        except Exception as e:
            logger.warning(f"[memory-gate] 审批门调用失败: {e}")
            return None

    def sync_approved(self) -> int:
        """懒落地：已放行未落地的 MEMORY.md 面审批单 → 写进文件 → 回执。

        门不可达 30s 冷却（防每轮 prompt 2.5s 空等）；返回落地条数。
        """
        if self._syncing:
            return 0
        self._syncing = True
        try:
            from agent import memory_write_gate_client as gate_client

            now = time.time()
            if now - getattr(self, "_sync_last_fail", 0) < 30:
                return 0
            rows = gate_client.list_approved_unapplied(target="memory_file")
            if rows is None:  # 门不可达：30s 冷却，不每轮空等
                self._sync_last_fail = now
                return 0
            landed = 0
            for row in rows:
                final = (row.get("final_content") or row.get("content") or "").strip()
                if not final:
                    gate_client.mark_applied(row.get("approval_id", ""))
                    continue
                try:
                    Path(self.path).parent.mkdir(parents=True, exist_ok=True)
                    with file_fence(self.path):
                        p = Path(self.path)
                        existing = p.read_text(encoding="utf-8") if p.exists() else ""
                        if row.get("source") == "memory_write":
                            new_content = final + ("\n" if not final.endswith("\n") else "")
                        else:
                            stamp = time.strftime("%Y-%m-%d %H:%M", time.localtime())
                            line = f"- [{stamp}] {final}（审批单放行 {row.get('approval_id', '')}）"
                            new_content = self._insert_into_temp_section(existing, line)
                        ok, err = atomic_write(self.path, new_content)
                    if ok:
                        gate_client.mark_applied(row.get("approval_id", ""))
                        gate_client.write_memory_audit(
                            f"memmd_{row.get('approval_id', '')}", "ADD", "", final[:500],
                            f"write_gate_approved:{row.get('approval_id', '')}",
                        )
                        landed += 1
                    else:
                        logger.warning(f"[memory-gate] 审批单落地失败: {err}")
                except FileFenceTimeout as e:
                    logger.warning(f"[memory-gate] 审批单落地栅栏超时: {e}")
            return landed
        finally:
            self._syncing = False

    # ── 读 ────────────────────────────────────────────────────────
    def read(self, offset: int = 1, limit: int = 200) -> str:
        """按行读取（带行号，与 read_file 同款格式）。文件不存在返回提示。"""
        try:
            self.sync_approved()  # 审批放行条目懒落地（读面先收）
        except Exception as e:
            logger.debug(f"[memory-gate] sync skipped: {e}")
        p = Path(self.path)
        if not p.exists():
            return f"(持久记忆文件不存在: {self.path}，可用 memory_append 创建)"
        try:
            lines = p.read_text(encoding="utf-8").split("\n")
        except Exception as e:
            return f"错误: 读取持久记忆失败: {e}"
        offset = max(1, int(offset or 1))
        limit = max(1, int(limit or 200))
        seg = lines[offset - 1: offset - 1 + limit]
        total = len(lines)
        out = "\n".join(f"{offset + i}|{line}" for i, line in enumerate(seg))
        if offset - 1 + limit < total:
            out += f"\n[还有 {total - (offset - 1 + limit)} 行，继续用 offset={offset + limit} 读取]"
        return out if out else "(空文件)"

    # ── 写（整体改写）──────────────────────────────────────────────
    def write(self, content: str) -> tuple:
        """整体覆盖写入。返回 (ok, message)。content为空拒绝（防误清空）。

        记忆写入审批门（借鉴清单第 13 件）：整页改写过门（document 面——标题/
        表格是文档合法结构不按流水拒；凭据/编造/涉敏照查；自动模式开关同门）。
        例外类=挂审批单，放行后 sync_approved 懒落地。
        """
        if not content or not content.strip():
            return False, "错误: content 不能为空（防误清空；要清空请写入占位说明）"
        try:
            self.sync_approved()
        except Exception as e:
            logger.debug(f"[memory-gate] sync skipped: {e}")
        gate = self._gate_submit(content, source="memory_write", document=True)
        if gate is not None:
            if gate.get("action") == "block":
                return False, (
                    f"❌ 记忆纪律拦截（{gate.get('rule', '')}）：{gate.get('reason', '')}"
                    f"（审计已留痕，可查 memory_audit GATE_REJECT）"
                )
            if gate.get("action") == "review":
                return False, (
                    f"⏸ 整页记忆改写已挂起待用户审批（审批单 {gate.get('approval_id', '')}，"
                    f"原因: {gate.get('rule', '')}）——用户放行后自动落地，无需重试。"
                )
        else:
            logger.warning("[memory-gate] 审批门不可达，整页写入按本地准入放行")
        try:
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
            # 5.2 并发隔离：覆盖写与追加互斥（多会话/子代理并发下防 lost update）
            with file_fence(self.path):
                ok, err = atomic_write(self.path, content)
            if not ok:
                return False, f"错误: 写入失败: {err}"
            from agent import memory_write_gate_client as gate_client

            audit_id = gate_client.write_memory_audit(
                f"memmd_{hashlib.sha256(content[:200].encode()).hexdigest()[:12]}",
                "ADD", "", content[:500], "memory_write:full_page",
            )
            note = f"，审计 {audit_id}" if audit_id else ""
            return True, f"已写入持久记忆 {self.path} ({len(content)} 字符){note}"
        except FileFenceTimeout as e:
            return False, f"错误: {e}"
        except Exception as e:
            return False, f"错误: 写入持久记忆失败: {e}"

    # ── 追加 ──────────────────────────────────────────────────────
    def append(self, entry: str) -> tuple:
        """准入校验后追加（`- [时间] 内容`），落点=「## 临时便签」段。返回 (ok, message)。

        P1 准入校验（2026-12-10 用户定案）：
        - 事实/教训/偏好/决策 → 准入，落便签区（每日 04:30 蒸馏归位三段）；
        - 过程流水/播报/模板碎片 → 拒收，写 memory_audit GATE_REJECT 留痕（拒收必可见）；
        - 流水混入但含要点 → 降级，落便签区并标注「降级」待蒸馏裁决。
        """
        if not entry or not entry.strip():
            return False, "错误: entry 不能为空"
        entry = entry.strip()
        verdict, category, rule = classify_entry(entry)
        if verdict == "reject":
            audit_id = write_gate_reject_audit(entry, rule, "过程流水/播报/模板碎片，非事实/教训/偏好/决策")
            audit_note = (
                f"审计留痕 memory_audit/{audit_id}" if audit_id
                else "⚠ 审计未留痕（memory_audit 写入失败）"
            )
            return False, (
                f"拒绝写入持久记忆（准入校验命中 {rule}）：过程流水/播报/模板碎片不收——"
                f"只收事实/教训/偏好/决策。{audit_note}。"
                f"要点请改写成一条事实/教训/偏好再存。"
            )
        # ── 记忆写入审批门（借鉴清单第 13 件）：例外类（涉敏/编造/判不确定）
        # 与自动模式开关统一走 OpenSoul 审批门；流水已由上面 classify_entry 就地拦。
        try:
            self.sync_approved()
        except Exception as e:
            logger.debug(f"[memory-gate] sync skipped: {e}")
        gate = self._gate_submit(entry, source="memory_append")
        if gate is not None:
            if gate.get("action") == "block":
                return False, (
                    f"❌ 记忆纪律拦截（{gate.get('rule', '')}）：{gate.get('reason', '')}"
                    f"（审计已留痕，可查 memory_audit GATE_REJECT）"
                )
            if gate.get("action") == "review":
                return False, (
                    f"⏸ 记忆条目已挂起待用户审批（审批单 {gate.get('approval_id', '')}，"
                    f"原因: {gate.get('rule', '')}）——用户放行/改写后自动落地，无需重试。"
                )
        else:
            logger.warning("[memory-gate] 审批门不可达，条目按本地准入放行")
        stamp = time.strftime("%Y-%m-%d %H:%M", time.localtime())
        if verdict == "downgrade":
            line = f"- [{stamp}] {entry} （降级: 疑似流水混入[{rule}]，待蒸馏裁决要点）"
        else:
            line = f"- [{stamp}] {entry}"
        try:
            # 5.2 并发隔离：读-改-写全程持栅栏（多会话/子代理并发追加不丢行）
            with file_fence(self.path):
                p = Path(self.path)
                existing = p.read_text(encoding="utf-8") if p.exists() else ""
                new_content = self._insert_into_temp_section(existing, line)
                p.parent.mkdir(parents=True, exist_ok=True)
                ok, err = atomic_write(self.path, new_content)
            if not ok:
                return False, f"错误: 追加失败: {err}"
            from agent import memory_write_gate_client as gate_client

            audit_id = gate_client.write_memory_audit(
                f"memmd_{hashlib.sha256(line.encode()).hexdigest()[:12]}",
                "ADD", "", line, f"memory_append:{category}",
            )
            dest = "降级落临时便签区" if verdict == "downgrade" else f"准入: {category}，落临时便签区"
            audit_note = f"，审计 {audit_id}" if audit_id else ""
            return True, f"已追加记忆条目（{dest}，每日 04:30 蒸馏归位）: {line}{audit_note}"
        except FileFenceTimeout as e:
            return False, f"错误: {e}"
        except Exception as e:
            return False, f"错误: 追加持久记忆失败: {e}"

    @staticmethod
    def _insert_into_temp_section(existing: str, line: str) -> str:
        """把条目插到「## 临时便签」段尾（无该段则在文末创建该段）。

        便签区恒为文末段（文件 schema 约定）；若便签段后还有他段，插到便签段末、
        他段之前。绝不动既有行。
        """
        if not existing.strip():
            return f"# SoulMate 持久记忆\n\n{TEMP_SECTION_HEADING}\n{line}\n"
        lines = existing.split("\n")
        if existing.endswith("\n"):
            lines = lines[:-1]
        start = next(
            (i for i, l in enumerate(lines) if re.match(r"^##\s*临时便签", l)), None
        )
        if start is None:
            base = existing.rstrip("\n")
            return f"{base}\n\n{TEMP_SECTION_HEADING}\n{line}\n"
        end = len(lines)
        for j in range(start + 1, len(lines)):
            if re.match(r"^##\s", lines[j]):
                end = j
                break
        while end > start + 1 and not lines[end - 1].strip():
            end -= 1
        lines.insert(end, line)
        return "\n".join(lines) + "\n"

    # ── 系统提示注入 ──────────────────────────────────────────────
    def load_prompt_section(self, max_chars: int = 4000) -> str:
        """返回供系统提示注入的内容；文件不存在/为空返回 ""。

        超长时截断并显式标注截断（不静默），提示可用 memory_read 读全量。
        """
        p = Path(self.path)
        if not p.exists():
            return ""
        try:
            content = p.read_text(encoding="utf-8").strip()
        except Exception:
            return ""
        if not content:
            return ""
        if len(content) > max_chars:
            content = (
                content[:max_chars]
                + f"\n[记忆过长已截断，共{len(content)}字符——完整内容用 memory_read 读取]"
            )
        return content
