"""
Agent输出格式化器 — 借鉴LangChain OutputParser + Anthropic XML tags
核心思想：将Agent输出格式化为前端友好的结构化格式
"""

import logging
import re
import json
from dataclasses import dataclass, field
from typing import Optional, Any

logger = logging.getLogger("acp-proxy.output-formatter")


@dataclass
class FormattedOutput:
    content_type: str  # "text", "markdown", "code", "json", "table", "mermaid"
    content: str
    language: str = ""  # 代码语言
    metadata: dict = field(default_factory=dict)


class OutputFormatter:
    """输出格式化器"""

    def __init__(self):
        self._stats = {"total_formatted": 0, "by_type": {}}

    def format(self, raw_output: str) -> FormattedOutput:
        """自动检测输出类型——**只分类，永不改写内容**（content 恒等于原文）。

        2026-11-25 根修「历史≠直播」：旧版 code 分支把整段回复替换成第一个代码块
        的内文（用户直播里看到"分析正文+架构图+结论"，落库被砍成只剩图），且一切
        落库前改写都违反「所想即所见、所见即所得」——流式已推给用户的原文必须一字
        不动进库。美化（JSON缩进/抽代码内文）同样禁做：类型标签只供展示层/统计用。
        """
        self._stats["total_formatted"] += 1

        if not raw_output or not raw_output.strip():
            return FormattedOutput(content_type="text", content="")

        def _typed(kind: str, language: str = "") -> FormattedOutput:
            self._stats["by_type"][kind] = self._stats["by_type"].get(kind, 0) + 1
            return FormattedOutput(content_type=kind, content=raw_output, language=language)

        # 检测JSON（只分类；不 pretty-print——历史必须与直播逐字一致）
        if self._looks_like_json(raw_output):
            return _typed("json", "json")

        # 检测代码块（只分类；绝不抽内文、绝不丢围栏——围栏是渲染语义）
        code_match = re.search(r'```(\w*)\n(.*?)```', raw_output, re.DOTALL)
        if code_match:
            return _typed("code", code_match.group(1) or "text")

        # 检测Mermaid
        if "graph " in raw_output or "sequenceDiagram" in raw_output or "flowchart" in raw_output:
            return _typed("mermaid")

        # 检测表格
        if self._looks_like_table(raw_output):
            return _typed("table")

        # 默认markdown
        return _typed("markdown")

    def _looks_like_json(self, text: str) -> bool:
        text = text.strip()
        if text.startswith(("{", "[")):
            try:
                json.loads(text)
                return True
            except json.JSONDecodeError:
                return False
        return False

    # （2026-11-25 删除 _format_json：pretty-print=落库前改写=历史≠直播）

    def _looks_like_table(self, text: str) -> bool:
        lines = text.strip().split("\n")
        if len(lines) < 2:
            return False
        # 检查是否有Markdown表格格式
        return any("|" in line for line in lines[:3])

    def extract_tool_calls(self, text: str) -> list[dict]:
        """从输出中提取工具调用"""
        # 匹配function_call格式
        calls = []
        pattern = r'<function_call>\s*(\{.*?\})\s*</function_call>'
        for match in re.finditer(pattern, text, re.DOTALL):
            try:
                calls.append(json.loads(match.group(1)))
            except json.JSONDecodeError:
                pass
        return calls

    def split_by_tags(self, text: str, tag: str) -> list[str]:
        """按XML标签分割内容"""
        pattern = f'<{tag}>(.*?)</{tag}>'
        return [m.strip() for m in re.findall(pattern, text, re.DOTALL)]

    def get_stats(self) -> dict:
        return self._stats
