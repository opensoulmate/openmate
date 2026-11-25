# -*- coding: utf-8 -*-
"""OutputFormatter 回归：只分类、永不改写（2026-11-25「历史≠直播」根修契约）。

病灶复现：模型输出"分析正文+```代码块```+结论"，旧格式化器把 content 换成代码块
内文才落库——用户直播看到全文、历史只剩代码块。契约：format().content == 输入原文。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from agent.output_formatter import OutputFormatter  # noqa: E402


def test_format_never_rewrites_prose_with_code_block():
    raw = "我直接给判断：终局是混合架构。\n\n```text\n┌────┐\n│ UI │\n└────┘\n```\n\n不用在两个形态之间二选一。"
    out = OutputFormatter().format(raw)
    assert out.content == raw, "散文+代码块：content 必须=原文（禁抽内文）"
    assert out.content_type == "code"
    assert "我直接给判断" in out.content and "二选一" in out.content


def test_format_never_rewrites_pure_code_block():
    raw = "```python\nprint(1)\n```"
    out = OutputFormatter().format(raw)
    assert out.content == raw, "纯代码块也不许丢围栏（围栏是渲染语义）"
    assert out.content_type == "code" and out.language == "python"


def test_format_never_rewrites_json():
    raw = '{"a": 1, "b": [2, 3]}'
    out = OutputFormatter().format(raw)
    assert out.content == raw, "JSON 不许 pretty-print（历史须与直播逐字一致）"
    assert out.content_type == "json"


def test_format_table_and_mermaid_identity():
    t = "| a | b |\n| - | - |\n| 1 | 2 |"
    m = "graph TD; A-->B;"
    assert OutputFormatter().format(t).content == t
    assert OutputFormatter().format(m).content == m


def test_format_text_passthrough():
    raw = "普通的中文回复，没有任何结构。"
    out = OutputFormatter().format(raw)
    assert out.content == raw
