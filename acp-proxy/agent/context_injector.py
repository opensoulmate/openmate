"""
Agent上下文注入器 — 借鉴LangChain ContextInjection + Claude Code system prompt assembly
核心思想：将各种上下文（环境/记忆/偏好/经验）智能注入到LLM prompt中

任务简报固定位重述（State & Context Mgmt，借鉴 openSkydive P0-4）：
长任务每 N 步在上下文**末位固定位**重述任务简报（目标+约束+预算信号：步数/
未保存/重复失败提醒），防长任务跑偏。固定位=build_context 末位，预算截断不砍它。
"""

import logging
import time
from dataclasses import dataclass, field
from typing import Optional

logger = logging.getLogger("acp-proxy.context-injector")

# 任务简报固定位标记（单一真源：生产者/采集侧同用，测试即锁）
BRIEFING_MARKER = "【任务简报】"
BRIEFING_SOURCE_ID = "task_briefing"   # 固定位 source id（build_context 末位渲染）


@dataclass
class TaskBriefing:
    """任务简报（长任务防跑偏的固定位重述载体）。

    预算信号如实取自执行现场（禁编造）：
    - 步数：steps_done / steps_budget（预算未知=0，显示「?」不装懂）；
    - 未保存：已做未落定的动作（如表单已填未提交），由 note_unsaved/note_step 记账；
    - 重复失败：同标签失败 ≥2 次才叫「重复」（1 次不提醒，不制造噪音）。
    """
    goal: str = ""
    constraints: list[str] = field(default_factory=list)
    steps_done: int = 0
    steps_budget: int = 0
    unsaved: list[str] = field(default_factory=list)
    repeat_failures: list[str] = field(default_factory=list)
    every_n: int = 8
    _fail_counts: dict = field(default_factory=dict, repr=False)

    def recite_due(self, step: int) -> bool:
        """重述节奏：每 N 步（step % N == 0）+ 预算末步（末段简报必须还在）。
        任务不足 N 步=零重述零打扰（短任务行为不变）。"""
        step = int(step or 0)
        if step <= 0 or self.every_n <= 0:
            return False
        return (step % self.every_n == 0
                or (self.steps_budget > 0 and step == self.steps_budget))

    def note_step(self, step_no: int, action: str = "", selector: str = "",
                  submit: bool = False) -> None:
        """流水线步骤记账（真实信号源）：fill/type 未 submit=表单已填未提交（未保存）；
        submit 步成功=清掉对应未保存项。"""
        action = str(action or "")
        sel = str(selector or "")
        if action in ("fill", "type"):
            if not submit and sel:
                item = f"{sel} 已填未提交"
                if item not in self.unsaved:
                    self.unsaved.append(item)
            elif submit:
                self.unsaved.clear()
        self.steps_done = max(self.steps_done, int(step_no or 0))

    def note_unsaved(self, item: str) -> None:
        item = str(item or "").strip()
        if item and item not in self.unsaved:
            self.unsaved.append(item)

    def clear_unsaved(self) -> None:
        self.unsaved = []

    def note_failure(self, tag: str) -> int:
        """失败记账：同标签第 2 次起进「重复失败」提醒（如实：重复=见过≥2 次）。"""
        tag = str(tag or "").strip() or "未知步骤"
        n = int(self._fail_counts.get(tag, 0)) + 1
        self._fail_counts[tag] = n
        if n >= 2 and tag not in self.repeat_failures:
            self.repeat_failures.append(tag)
        return n

    def block(self) -> str:
        """任务简报固定位文本（重述给模型的口径锚）。"""
        lines = [
            f"{BRIEFING_MARKER}（固定位重述·长任务防跑偏——以下口径不变，继续以此为准）",
            f"目标：{self.goal or '（未提供）'}",
            "约束：" + ("；".join(str(c) for c in self.constraints) if self.constraints
                       else "（无附加约束）"),
            f"预算信号：已执行 {self.steps_done} 步 / 预算 {self.steps_budget or '?'} 步",
        ]
        if self.unsaved:
            lines.append("未保存提醒：" + "；".join(self.unsaved[:5]))
        if self.repeat_failures:
            lines.append("重复失败提醒：" + "；".join(self.repeat_failures[:5])
                         + "（已重复失败，换个做法，别原样再试）")
        return "\n".join(lines)


@dataclass
class ContextSource:
    source_id: str
    name: str
    content: str = ""
    priority: int = 50
    max_tokens: int = 500
    enabled: bool = True
    last_updated: float = 0.0


class ContextInjector:
    """上下文注入器"""

    def __init__(self, max_total_tokens: int = 3000):
        self.max_total_tokens = max_total_tokens
        self._sources: dict[str, ContextSource] = {}
        self._briefing: Optional[TaskBriefing] = None

    def set_briefing(self, briefing: Optional[TaskBriefing]) -> None:
        """挂任务简报（固定位=末位：build_context 永远渲染在最后，预算截断不砍它）。"""
        self._briefing = briefing

    def briefing(self) -> Optional[TaskBriefing]:
        return self._briefing

    def briefing_block(self) -> str:
        """固定位简报文本（无简报=空串）。runner 每 N 步取此块做重述。"""
        return self._briefing.block() if self._briefing is not None else ""

    def register_source(
        self,
        source_id: str,
        name: str,
        priority: int = 50,
        max_tokens: int = 500,
    ):
        """注册上下文源"""
        self._sources[source_id] = ContextSource(
            source_id=source_id,
            name=name,
            priority=priority,
            max_tokens=max_tokens,
        )

    def update_source(self, source_id: str, content: str):
        """更新上下文源内容"""
        if source_id in self._sources:
            self._sources[source_id].content = content
            self._sources[source_id].last_updated = time.time()

    def build_context(
        self,
        base_prompt: str,
        additional_contexts: Optional[dict[str, str]] = None,
    ) -> str:
        """构建完整上下文"""
        # 收集所有启用的上下文源
        sources = []
        for source in self._sources.values():
            if not source.enabled or not source.content:
                continue
            sources.append(source)

        # 更新临时上下文
        if additional_contexts:
            for sid, content in additional_contexts.items():
                if sid in self._sources:
                    self._sources[sid].content = content
                else:
                    sources.append(ContextSource(
                        source_id=sid, name=sid, content=content,
                    ))

        # 按优先级排序
        sources.sort(key=lambda s: s.priority, reverse=True)

        # Token预算分配
        parts = [base_prompt]
        total_tokens = len(base_prompt) // 3

        for source in sources:
            source_tokens = min(
                len(source.content) // 3,
                source.max_tokens,
            )
            if total_tokens + source_tokens <= self.max_total_tokens:
                parts.append(source.content)
                total_tokens += source_tokens
            else:
                remaining = self.max_total_tokens - total_tokens
                if remaining > 50:
                    truncated = source.content[:remaining * 3]
                    parts.append(truncated)
                    total_tokens += remaining
                break

        # 任务简报固定位=末位（State&Context）：预算截断不砍它，长任务口径锚永远在最后
        if self._briefing is not None:
            parts.append(self._briefing.block())

        return "\n\n".join(parts)

    def get_stats(self) -> dict:
        active = sum(1 for s in self._sources.values() if s.enabled and s.content)
        total_chars = sum(len(s.content) for s in self._sources.values() if s.enabled)
        return {
            "total_sources": len(self._sources),
            "active_sources": active,
            "total_chars": total_chars,
            "max_total_tokens": self.max_total_tokens,
        }
