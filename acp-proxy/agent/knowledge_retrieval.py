"""SoulMate 知识库检索薄客户端（方案A：检索式接入）——OpenSoul knowledge 面按
问题语义 top-k 进答题上下文。

缺口（用户实测 + SoulMate 自诊确认）：OpenSoul 上传的知识进 knowledge 表（+切片
knowledge_chunks），而 SoulMate 答题自动召回只走 LTM 记忆（/api/hippo/ltm/search）
——两个存储面不通，知识文件答题时扫不到。本模块把知识面接进答题链：

- 检索正主=OpenSoul：POST {base}/api/search/（mode=hybrid：Meilisearch 全文 +
  Qdrant 向量 RRF 融合，响应带知识条目名 title 与来源 file:xxx）——排名归
  opensoul 一家，本地禁养平行排名（agent.memory_hybrid 收敛纪律同款）；
- 正文补全：hybrid 响应 content 截 200 字（事实可能在后半），top-k 逐条
  GET /api/knowledge/{id} 拉全文（title/content/source 真源）；拉不到（他档/删除）
  =检索片段兜底，如实记 detail_fetched=False；
- 相关性地板：检索 top-k 恒返回，无关问题也会出条目=上下文污染。字面覆盖度
  （CJK bigram，memory_hybrid.keyword_relevance 纯词法工具同款）低于 min_relevance
  的条目丢弃，全丢=空包（调用方静默不插，禁假内容）。语义通道命中的低字面重合
  条目可能被误杀——地板可经 SOULMATE_KNOWLEDGE_MIN_RELEVANCE=0 关（修复前
  Qdrant 向量面因入库点 ID 非法恒空集、语义通道无产出，地板无实害；修复后
  语义通道已活，地板取舍详见 e2e 验收记录）；
- 无命中=空包；OpenSoul 不可达=如实空包（degraded+reason 可见），禁编造内容。

渲染 render_knowledge_section：每条带来源标注（知识条目名/文件名）+「引用须标
来源」提示行；token 预算（agent.token_attribution.estimate_tokens 同公式）内截断，
超载逐条截/丢并自报 truncated。无命中渲染为空串（静默不插，禁假内容）。
"""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request
from dataclasses import dataclass, field

from agent.memory_hybrid import keyword_relevance
from agent.token_attribution import estimate_tokens

logger = logging.getLogger("acp-proxy.knowledge-retrieval")

DEFAULT_OPENSOUL_URL = "http://127.0.0.1:8090"
SEARCH_PATH = "/api/search/"
DETAIL_PATH = "/api/knowledge/{kid}"
HTTP_TIMEOUT = float(os.environ.get("SOULMATE_OPENSOUL_SEARCH_TIMEOUT_S", "1.5") or 1.5)

TOP_K = 3
ENTRY_MAX_CHARS = 800          # 单条目正文上限（字节级内容按字符截）
DEFAULT_TOKEN_BUDGET = 600    # 注入段总 token 预算（estimate_tokens 口径）
MIN_RELEVANCE = 0.15          # 相关性地板（字面覆盖度）；0=不过滤


def _base_url() -> str:
    # 与 memory_hybrid 同一 env 轴（SOULMATE_OPENSOUL_URL）：测试经 conftest 统一
    # 指向不可路由端口即全链隔离，禁触生产 :8090。
    return (os.environ.get("SOULMATE_OPENSOUL_URL") or DEFAULT_OPENSOUL_URL).rstrip("/")


def _user_id() -> str:
    return (os.environ.get("SOULMATE_KNOWLEDGE_USER_ID") or "default").strip() or "default"


def _min_relevance() -> float:
    raw = (os.environ.get("SOULMATE_KNOWLEDGE_MIN_RELEVANCE") or "").strip()
    if not raw:
        return MIN_RELEVANCE
    try:
        return max(0.0, float(raw))
    except ValueError:
        return MIN_RELEVANCE


@dataclass
class KnowledgeHit:
    """一条知识条目（检索命中，正文已按条目上限截断）。"""

    knowledge_id: str
    title: str = ""
    origin: str = ""            # knowledge.source 原样（file:xxx / pipeline / …）
    filename: str = ""          # origin=file:xxx → xxx；无则空（不编造）
    content: str = ""
    score: float = 0.0
    channel: str = ""           # fulltext | semantic | semantic+fulltext
    relevance: float = 0.0      # 字面覆盖度（相关性地板用）
    detail_fetched: bool = False  # True=GET /api/knowledge/{id} 拉到全文

    @property
    def display_name(self) -> str:
        """条目显示名（标题缺=条目 id 前缀，不编造）。"""
        return (self.title or "").strip() or f"条目 {self.knowledge_id[:8]}"

    @property
    def source_label(self) -> str:
        """来源标注（知识条目名/文件名；缺哪项就不写哪项，禁编造）。"""
        label = f"知识条目名「{self.display_name}」"
        fn = (self.filename or "").strip()
        if fn:
            label += f"，文件名「{fn}」"
        return label

    def to_dict(self) -> dict:
        return {
            "knowledge_id": self.knowledge_id,
            "title": self.title,
            "origin": self.origin,
            "filename": self.filename,
            "content": self.content,
            "score": self.score,
            "channel": self.channel,
            "relevance": self.relevance,
            "detail_fetched": self.detail_fetched,
        }


@dataclass
class KnowledgePack:
    """知识召回包（与 memory_hybrid.RecallPack 同形制：失败如实降级，禁假内容）。"""

    query: str = ""
    included: list[KnowledgeHit] = field(default_factory=list)
    candidates: int = 0          # 检索原始命中数（地板过滤前）
    dropped: int = 0             # 相关性地板丢弃数
    degraded: bool = False
    reason: str | None = None

    @property
    def record_count(self) -> int:
        return len(self.included)

    def to_dict(self) -> dict:
        return {
            "query": self.query,
            "included": [h.to_dict() for h in self.included],
            "record_count": self.record_count,
            "candidates": self.candidates,
            "dropped": self.dropped,
            "degraded": self.degraded,
            "reason": self.reason,
        }


def _degraded_pack(query: str, reason: str) -> KnowledgePack:
    return KnowledgePack(query=query, degraded=True, reason=reason)


def _http_json(url: str, *, payload: dict | None, timeout: float) -> dict:
    if payload is None:
        req = urllib.request.Request(url, method="GET")
    else:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _hit_from_result(r: dict) -> KnowledgeHit | None:
    kid = r.get("id")
    if not kid:
        return None
    origin = str(r.get("origin") or "")
    filename = ""
    if origin.startswith("file:"):
        filename = origin[len("file:"):]
    return KnowledgeHit(
        knowledge_id=str(kid),
        title=str(r.get("title") or ""),
        origin=origin,
        filename=filename,
        content=str(r.get("content") or r.get("chunk") or ""),
        score=float(r.get("score") or 0.0),
        channel=str(r.get("sources") or r.get("source") or ""),
    )


def _enrich_detail(hit: KnowledgeHit, *, base: str, uid: str, timeout: float) -> None:
    """top-k 条目正文补全（GET /api/knowledge/{id}）。失败=片段兜底，如实留痕。"""
    try:
        row = _http_json(
            base + DETAIL_PATH.format(kid=hit.knowledge_id) + f"?user_id={uid}",
            payload=None,
            timeout=timeout,
        )
    except (urllib.error.URLError, urllib.error.HTTPError, OSError, ValueError) as exc:
        logger.debug("knowledge detail %s fallback to snippet: %s", hit.knowledge_id, exc)
        return
    if not isinstance(row, dict) or row.get("id") is None:
        return
    hit.content = str(row.get("content") or hit.content)
    hit.title = str(row.get("title") or hit.title)
    hit.origin = str(row.get("source") or hit.origin)
    meta = row.get("metadata") or {}
    fn = ""
    if isinstance(meta, dict):
        fn = str(meta.get("original_filename") or "")
    if hit.origin.startswith("file:"):
        fn = hit.origin[len("file:"):] or fn
    hit.filename = fn
    hit.detail_fetched = True


def search_opensoul(
    query: str,
    *,
    limit: int = TOP_K,
    entry_max_chars: int = ENTRY_MAX_CHARS,
    min_relevance: float | None = None,
    base_url: str = "",
    user_id: str = "",
    timeout: float = HTTP_TIMEOUT,
) -> KnowledgePack:
    """按问题语义取 top-k 知识条目（排名归 OpenSoul /api/search/ hybrid）。

    失败=如实空包（degraded+reason），禁本地平行排名、禁编造条目。
    """
    q = (query or "").strip()
    if not q:
        return _degraded_pack(query, "empty query")
    base = (base_url or _base_url()).rstrip("/")
    uid = (user_id or _user_id()).strip() or "default"
    floor = _min_relevance() if min_relevance is None else max(0.0, float(min_relevance))
    try:
        body = _http_json(
            base + SEARCH_PATH + f"?user_id={uid}",
            payload={"query": q, "mode": "hybrid", "limit": max(limit, 1)},
            timeout=timeout,
        )
    except (urllib.error.URLError, urllib.error.HTTPError, OSError, ValueError) as exc:
        logger.warning("opensoul knowledge search degraded: %s", exc)
        return _degraded_pack(
            query, f"opensoul unavailable: {type(exc).__name__}: {exc}"
        )
    results = body.get("results") if isinstance(body, dict) else None
    if not isinstance(results, list):
        return _degraded_pack(query, "opensoul response missing results")

    pack = KnowledgePack(query=q, candidates=len(results))
    ranked: list[KnowledgeHit] = []
    for r in results:
        hit = _hit_from_result(r if isinstance(r, dict) else {})
        if hit is None:
            continue
        hit.relevance = keyword_relevance(q, f"{hit.title}\n{hit.content}")
        if hit.relevance < floor:
            pack.dropped += 1
            continue
        ranked.append(hit)
    ranked.sort(key=lambda h: h.score, reverse=True)
    pack.included = ranked[: max(limit, 1)]
    for hit in pack.included:
        _enrich_detail(hit, base=base, uid=uid, timeout=timeout)
        if len(hit.content) > entry_max_chars:
            hit.content = hit.content[:entry_max_chars]
    return pack


def render_knowledge_section(
    pack: KnowledgePack,
    *,
    token_budget: int = DEFAULT_TOKEN_BUDGET,
) -> str:
    """拼注入段：带来源标注（知识条目名/文件名），token 预算内截断自报。

    无命中（含降级空包）=空串——调用方静默不插，禁假内容。
    """
    if not pack.included:
        return ""
    budget_total = max(0, int(token_budget))
    budget = budget_total
    marker = "…（共 N 条命中，超 token 预算 M 已截断）"
    budget = max(0, budget - estimate_tokens(marker) - 2)  # 截断标记也计入预算（总量守住）
    lines = [
        "## 知识库参考（OpenSoul knowledge 检索 top-k 命中，与记忆召回并行、各标来源）",
        "用法：下方=本问题的检索命中（非空，禁止声称『检索为空/没有资料』）；相关则直接",
        "引用其中事实作答并随答案标注来源（见「来源:」）；无关则忽略；材料不足如实说明，禁止编造。",
    ]
    used = estimate_tokens("\n".join(lines))
    truncated = False
    for i, hit in enumerate(pack.included, start=1):
        head = f"{i}. 【知识条目】{hit.display_name}\n来源: {hit.source_label}"
        body = (hit.content or "").strip()
        block = f"{head}\n{body}" if body else head
        cost = estimate_tokens(block)
        if used + cost > budget:
            # 超预算：剩余预算内截正文（CJK≈1token/字符=保守上界），截不动就丢弃
            remain = budget - used
            clip_suffix = "…（token 预算截断）"
            slack = estimate_tokens(head) + estimate_tokens(clip_suffix) + 2
            if remain <= slack:
                truncated = True
                break
            allow = max(0, remain - slack)
            body = body[:allow] + clip_suffix
            block = f"{head}\n{body}"
            truncated = True
        lines.append(block)
        used += estimate_tokens(block)
        if truncated:
            break
    if truncated:
        lines.append(
            f"…（共 {pack.record_count} 条命中，超 token 预算 {budget_total} 已截断）"
        )
    return "\n".join(lines) + "\n"
