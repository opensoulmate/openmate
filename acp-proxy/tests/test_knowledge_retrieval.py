"""知识库检索接进答题链（方案A）测试：top-k 语义检索、来源标注、token 预算截断、
相关性地板防污染、无命中静默、OpenSoul 不可达如实降级、_prompt_inner 真接线。

缺口背景：OpenSoul knowledge 表上传的知识答题扫不到（原自动召回只走 LTM）——
本模块+接线把知识面按问题语义 top-k 拼进答题上下文，与 LTM 召回双路共存。
"""

import inspect
import json
import sys
import urllib.error
from email.message import Message
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agent.knowledge_retrieval import (  # noqa: E402
    DEFAULT_TOKEN_BUDGET,
    KnowledgeHit,
    KnowledgePack,
    render_knowledge_section,
    search_opensoul,
)
from agent.token_attribution import estimate_tokens  # noqa: E402

FACT = "QINGLUAN-7742"
TITLE = "青鸾项目内部说明"
FILENAME = "qingluan-plan.txt"
CONTENT = f"青鸾项目内部说明：本次演练的密钥代号是 {FACT}，仅限项目组内部使用。"


class _FakeResp:
    def __init__(self, body: dict):
        self._data = json.dumps(body).encode("utf-8")

    def read(self):
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _search_body(query: str, rows: list[dict]) -> dict:
    return {"query": query, "mode": "hybrid", "results": rows}


def _row(kid: str, title: str, content: str, score: float = 1.0) -> dict:
    return {"id": kid, "title": title, "content": content, "source": "fulltext",
            "score": score, "channel_score": 0}


def _detail_row(kid: str, title: str, content: str, filename: str = FILENAME) -> dict:
    return {
        "id": kid, "title": title, "content": content, "source": f"file:{filename}",
        "content_type": "text/plain", "metadata": {"original_filename": filename},
        "user_id": "default", "tags": [], "confidence": 1.0, "valid_until": "",
        "created_at": "2026-12-11T00:00:00", "updated_at": "2026-12-11T00:00:00",
    }


class _Router:
    """按 URL 分发的假 urlopen（search POST / detail GET 各自响应）。"""

    def __init__(self, results: list[dict], details: dict | None = None,
                 detail_404: bool = False):
        self.results = results
        self.details = details or {}
        self.detail_404 = detail_404
        self.calls: list[str] = []

    def __call__(self, req, timeout=None):
        url = req.full_url
        self.calls.append(f"{req.get_method()} {url}")
        if "/api/search" in url:
            return _FakeResp(_search_body("q", self.results))
        kid = url.split("/api/knowledge/")[1].split("?")[0]
        if self.detail_404:
            raise urllib.error.HTTPError(url, 404, "not found", Message(), None)
        if kid not in self.details:
            raise urllib.error.HTTPError(url, 404, "not found", Message(), None)
        return _FakeResp(self.details[kid])


@pytest.fixture()
def _clear_env(monkeypatch):
    monkeypatch.setenv("SOULMATE_OPENSOUL_URL", "http://opensoul.test")
    monkeypatch.delenv("SOULMATE_KNOWLEDGE_MIN_RELEVANCE", raising=False)


# ── 渲染：来源标注 / 预算截断 / 无命中静默 ──────────────────────────────


class TestRender:
    def test_no_hits_renders_empty_no_fabrication(self):
        """无命中（含降级空包）=空串——静默不插，禁假内容。"""
        assert render_knowledge_section(KnowledgePack(query="任意问题")) == ""
        degraded = KnowledgePack(query="x", degraded=True, reason="opensoul down")
        assert render_knowledge_section(degraded) == ""

    def test_source_labels_entry_name_and_filename(self):
        """来源标注带知识条目名/文件名（缺哪项写哪项，禁编造）。"""
        pack = KnowledgePack(query="青鸾项目的密钥代号是什么", included=[
            KnowledgeHit(knowledge_id="k1", title=TITLE, filename=FILENAME,
                         content=CONTENT, detail_fetched=True),
        ])
        section = render_knowledge_section(pack)
        assert FACT in section
        assert f"来源: 知识条目名「{TITLE}」，文件名「{FILENAME}」" in section
        assert "禁止编造" in section and "标注来源" in section

    def test_source_label_without_filename_only_entry_name(self):
        hit = KnowledgeHit(knowledge_id="k2", title=TITLE, content=CONTENT)
        section = render_knowledge_section(KnowledgePack(query="q", included=[hit]))
        assert f"来源: 知识条目名「{TITLE}」" in section
        assert "文件名「" not in section  # 无文件名不编造

    def test_titleless_hit_falls_back_to_entry_id(self):
        hit = KnowledgeHit(knowledge_id="abcdef12-3456", content=CONTENT)
        section = render_knowledge_section(KnowledgePack(query="q", included=[hit]))
        assert "条目 abcdef12" in section

    def test_token_budget_truncates_with_marker(self):
        long_content = "青鸾项目密钥代号 QINGLUAN-7742 " + "很长的正文内容" * 200
        pack = KnowledgePack(query="q", included=[
            KnowledgeHit(knowledge_id=f"k{i}", title=f"条目{i}",
                         content=long_content) for i in range(3)
        ])
        budget = 150
        section = render_knowledge_section(pack, token_budget=budget)
        assert "截断" in section  # 超载截断自报
        assert estimate_tokens(section) <= budget

    def test_default_budget_respected(self):
        pack = KnowledgePack(query="q", included=[
            KnowledgeHit(knowledge_id=f"k{i}", title=f"条目{i}",
                         content="正文" * 1000) for i in range(3)
        ])
        section = render_knowledge_section(pack)
        assert estimate_tokens(section) <= DEFAULT_TOKEN_BUDGET

    def test_all_hits_rendered_when_within_budget(self):
        pack = KnowledgePack(query="q", included=[
            KnowledgeHit(knowledge_id="k1", title="甲", content="短内容一"),
            KnowledgeHit(knowledge_id="k2", title="乙", content="短内容二"),
        ])
        section = render_knowledge_section(pack)
        assert "短内容一" in section and "短内容二" in section
        assert "截断" not in section


# ── 检索客户端：top-k / 正文补全 / 相关性地板 / 降级 ────────────────────


class TestSearch:
    def test_search_topk_and_detail_enrichment(self, monkeypatch, _clear_env):
        """top-k 排序走 OpenSoul hybrid；条目正文 GET /api/knowledge/{id} 补全。"""
        router = _Router(
            results=[
                _row("k1", TITLE, "片段…", score=1.0),
                _row("k2", "旁支条目", "旁支内容 青鸾 项目", score=0.5),
                _row("k3", "第三条目", "青鸾项目补充说明", score=0.4),
                _row("k4", "第四条目", "青鸾项目多余条目", score=0.3),
            ],
            details={
                "k1": _detail_row("k1", TITLE, CONTENT),
                "k2": _detail_row("k2", "旁支条目", "旁支内容 青鸾 项目", "other.md"),
                "k3": _detail_row("k3", "第三条目", "青鸾项目补充说明", "third.md"),
            },
        )
        monkeypatch.setattr(urllib.request, "urlopen", router)
        pack = search_opensoul("青鸾项目的密钥代号是什么", limit=3)
        assert pack.degraded is False
        assert pack.record_count == 3          # top-k 不是整库硬塞
        assert [h.knowledge_id for h in pack.included] == ["k1", "k2", "k3"]
        top = pack.included[0]
        assert top.content == CONTENT          # 全文补全（非200字片段）
        assert top.filename == FILENAME and top.detail_fetched is True
        assert top.source_label == f"知识条目名「{TITLE}」，文件名「{FILENAME}」"
        detail_calls = [c for c in router.calls if c.startswith("GET")]
        assert len(detail_calls) == 3          # 只补 top-k，不逐条扫全库

    def test_relevance_floor_drops_offtopic_hits(self, monkeypatch, _clear_env):
        """无关问题不被知识污染：字面覆盖度低于地板的条目丢弃，全丢=空包。"""
        router = _Router(
            results=[_row("k9", "无关条目", "完全无关的正文内容，与问题毫不相干。")],
            details={"k9": _detail_row("k9", "无关条目", "完全无关的正文内容。", "u.md")},
        )
        monkeypatch.setattr(urllib.request, "urlopen", router)
        pack = search_opensoul("如何给团队周报排版更好看", limit=3)
        assert pack.record_count == 0
        assert pack.dropped >= 1
        assert render_knowledge_section(pack) == ""   # 静默不插

    def test_floor_zero_keeps_all(self, monkeypatch, _clear_env):
        monkeypatch.setenv("SOULMATE_KNOWLEDGE_MIN_RELEVANCE", "0")
        router = _Router(
            results=[_row("k9", "无关条目", "完全无关的正文内容。")],
            details={"k9": _detail_row("k9", "无关条目", "完全无关的正文内容。", "u.md")},
        )
        monkeypatch.setattr(urllib.request, "urlopen", router)
        pack = search_opensoul("如何给团队周报排版更好看", limit=3)
        assert pack.record_count == 1

    def test_detail_404_falls_back_to_snippet(self, monkeypatch, _clear_env):
        """他档条目 GET 详情 404=检索片段兜底，如实记 detail_fetched=False。"""
        router = _Router(
            results=[_row("k1", TITLE, CONTENT)],
            detail_404=True,
        )
        monkeypatch.setattr(urllib.request, "urlopen", router)
        pack = search_opensoul("青鸾项目的密钥代号是什么", limit=3)
        assert pack.record_count == 1
        hit = pack.included[0]
        assert hit.content == CONTENT and hit.detail_fetched is False
        assert hit.source_label == f"知识条目名「{TITLE}」"  # 文件名缺就不写

    def test_degraded_honest_when_opensoul_down(self, monkeypatch, _clear_env):
        """OpenSoul 不可达=如实降级空包（degraded+reason），禁编造条目。"""

        def boom(req, timeout=None):
            raise urllib.error.URLError("connection refused")

        monkeypatch.setattr(urllib.request, "urlopen", boom)
        pack = search_opensoul("青鸾项目的密钥代号是什么")
        assert pack.degraded is True
        assert pack.reason and "URLError" in pack.reason
        assert pack.included == []
        assert render_knowledge_section(pack) == ""

    def test_empty_query_degraded_not_fabricated(self):
        pack = search_opensoul("   ")
        assert pack.degraded is True and pack.included == []

    def test_entry_content_capped(self, monkeypatch, _clear_env):
        router = _Router(
            results=[_row("k1", TITLE, CONTENT)],
            details={"k1": _detail_row("k1", TITLE, "正文" * 2000, FILENAME)},
        )
        monkeypatch.setattr(urllib.request, "urlopen", router)
        pack = search_opensoul("青鸾项目的密钥代号是什么", entry_max_chars=100)
        assert len(pack.included[0].content) <= 100


# ── 答题链接线：_prompt_inner 真注入 + skill_offer 同款写法 ────────────


class TestWiring:
    def test_prompt_inner_injects_knowledge_section(self):
        """接线证明：答题链 _prompt_inner 在 LTM 召回旁真插知识段。"""
        from agent.soulmate_agent import SoulMateAgent

        # 15.x：检索/注入并入 _prefetch_context_bundle（真实路径），注入走 sections
        # 统一 insert（布局与修前逐字节一致）
        src = (inspect.getsource(SoulMateAgent._prefetch_context_bundle)
               + inspect.getsource(SoulMateAgent._prompt_inner))
        assert "self._knowledge_section(user_text)" in src
        assert 'messages.insert(0, {"role": "system", "content": _sec_content})' in src
        assert '("kb", kb_sec if isinstance(kb_sec, str) else "")' in src

    def test_coexists_with_ltm_recall_not_squeezed(self):
        """知识+记忆双路共存：记忆召回步骤原样在场（各自来源标注，互不挤掉）。"""
        from agent.soulmate_agent import SoulMateAgent

        src = (inspect.getsource(SoulMateAgent._prefetch_context_bundle)
               + inspect.getsource(SoulMateAgent._prompt_inner))
        assert "retrieve_opensoul" in src          # LTM 召回（记忆路）原样
        assert "## 相关记忆" in src                # 记忆段来源标注
        assert "_knowledge_section" in src         # 知识路新增
        assert "## 知识库参考" not in src           # 段头渲染归 knowledge_retrieval

    def test_knowledge_section_silent_when_opensoul_unreachable(self):
        """写法对齐 skill_offer：失败只回空串绝不阻塞会话流（conftest 隔离端口真发）。"""
        from agent.soulmate_agent import SoulMateAgent

        bare = SoulMateAgent.__new__(SoulMateAgent)
        assert bare._knowledge_section("青鸾项目的密钥代号是什么") == ""

    def test_knowledge_section_short_query_skipped(self):
        from agent.soulmate_agent import SoulMateAgent

        bare = SoulMateAgent.__new__(SoulMateAgent)
        assert bare._knowledge_section("嗯") == ""
        assert bare._knowledge_section("") == ""

    def test_knowledge_section_memo_avoids_repeat_search(
        self, monkeypatch, _clear_env
    ):
        router = _Router(
            results=[_row("k1", TITLE, CONTENT)],
            details={"k1": _detail_row("k1", TITLE, CONTENT)},
        )
        monkeypatch.setattr(urllib.request, "urlopen", router)
        from agent.soulmate_agent import SoulMateAgent

        bare = SoulMateAgent.__new__(SoulMateAgent)
        q = "青鸾项目的密钥代号是什么"
        first = bare._knowledge_section(q)
        calls_after_first = len(router.calls)
        second = bare._knowledge_section(q)
        assert second == first and FACT in first
        assert len(router.calls) == calls_after_first  # memo 命中不重打检索

    def test_knowledge_section_empty_result_not_memoized(
        self, monkeypatch, _clear_env
    ):
        """空结果不钉死：新知识上传后同问题立即可见（无命中≠永久无命中）。"""
        router = _Router(results=[], details={})
        monkeypatch.setattr(urllib.request, "urlopen", router)
        from agent.soulmate_agent import SoulMateAgent

        bare = SoulMateAgent.__new__(SoulMateAgent)
        q = "青鸾项目的密钥代号是什么"
        assert bare._knowledge_section(q) == ""
        router.results = [_row("k1", TITLE, CONTENT)]
        router.details = {"k1": _detail_row("k1", TITLE, CONTENT)}
        assert FACT in bare._knowledge_section(q)
