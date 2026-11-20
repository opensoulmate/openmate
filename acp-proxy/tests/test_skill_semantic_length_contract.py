# -*- coding: utf-8 -*-
"""skill_semantic.embed 长度契约回归钉（2026-11-21 根修连环 -32603 打死用户回合）。

病灶（soulmate deep-test 实证：tool/file/file-read/interrupt 全灭）：
1. embed() 缓存写回用 got[i]（i=全局序号）而不是 got[j]（j=batch 内序号）——
   缓存部分命中（missing_idx 非前缀）时 i>j 必 IndexError（暖缓存必炸）。
2. _chain_embed 对供应商部分响应（向量数<输入数）不校验长度，缺斤短两的 batch
   一路流到索引处。
契约：embed() "永不 raise"（类 docstring）——任何上游缺斤短两都不得把异常
抛进用户回合；降级用 hash 兜底且不混向量空间。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from agent.skill_semantic import EmbedResult, SkillEmbedder


def _mk(tmp_path, chain=None) -> SkillEmbedder:
    emb = SkillEmbedder(cache_path=str(tmp_path / "embed-cache.json"))
    if chain is not None:
        emb._online_chain = lambda: chain  # noqa: SLF001 — 测试注入供应商链
    return emb


def _vec(text: str, dim: int = 4) -> list[float]:
    return [float(len(text)), 1.0, 2.0, 3.0][:dim]


def test_empty_input_no_raise(tmp_path):
    r = _mk(tmp_path).embed([])
    assert r.vectors == []


def test_warm_cache_partial_hit_no_index_error(tmp_path):
    """复刻生产病灶：首跑全量嵌入建立 sticky 口径+缓存；第二跑部分命中——
    missing_idx=[1,2] 非前缀，修前 got[i] 对 i=2 越界（暖缓存必炸）。"""
    calls = []

    def ok(batch):
        calls.append(list(batch))
        return [_vec(t) for t in batch]

    emb = _mk(tmp_path, chain=[("mock", ok)])
    emb.embed(["a"])                      # 建缓存（sticky=mock）
    r = emb.embed(["a", "bb", "ccc"])     # "a" 命中缓存 → missing=[1,2]
    assert len(r.vectors) == 3
    assert r.vectors[1] == _vec("bb")
    assert r.vectors[2] == _vec("ccc")
    assert calls[-1] == ["bb", "ccc"]     # 只嵌缺失两项


def test_provider_partial_response_falls_back(tmp_path):
    """供应商返回向量数<输入数=部分响应：判失败走兜底，绝不带着缺斤短两的
    batch 索引。"""
    def short(batch):
        return [_vec(batch[0])]           # 只回 1 条，输入 3 条

    emb = _mk(tmp_path, chain=[("mock", short)])
    r = emb.embed(["x", "yy", "zzz"])
    assert len(r.vectors) == 3
    assert r.provider_used == "hash"      # 全链长度不合格 → hash 兜底
    assert r.degraded_reason is not None


def test_provider_none_falls_back(tmp_path):
    emb = _mk(tmp_path, chain=[("mock", lambda b: None)])
    r = emb.embed(["x", "y"])
    assert len(r.vectors) == 2
    assert r.provider_used == "hash"


def test_chain_length_mismatch_between_chunks(tmp_path):
    """多 chunk 链路：单 chunk 长度对、累计长度缺——整链判失败（不回半截向量）。"""
    MAX = 32
    texts = [f"t{i}" for i in range(MAX + 2)]   # 2 个 chunk：32 + 2

    def sneaky(batch):
        if len(batch) < MAX:              # 第二个 chunk 只回 1 条
            return [_vec(b) for b in batch[:1]]
        return [_vec(b) for b in batch]

    emb = _mk(tmp_path, chain=[("mock", sneaky)])
    r = emb.embed(texts)
    assert len(r.vectors) == len(texts)
    assert r.provider_used == "hash"


def test_length_mismatch_guard_direct(tmp_path):
    """终极守卫：即使 _chain_embed 被打穿返回短向量，embed() 也绝不 raise。"""
    emb = _mk(tmp_path)
    emb._chain_embed = lambda missing_texts: ([_vec("only-one")], "mock", [])  # noqa: SLF001
    r = emb.embed(["a", "b", "c"])
    assert len(r.vectors) == 3
    assert r.provider_used == "hash"
    assert r.degraded_reason == "length_mismatch_fallback"


def test_all_cached_returns_without_provider_call(tmp_path):
    calls = []

    def ok(batch):
        calls.append(list(batch))
        return [_vec(t) for t in batch]

    emb = _mk(tmp_path, chain=[("mock", ok)])
    emb.embed(["a", "b"])
    r = emb.embed(["a", "b"])
    assert len(calls) == 1                 # 第二轮全命中零调用
    assert r.from_cache == 2


def test_vectors_order_matches_input_on_partial_cache(tmp_path):
    """顺序契约：返回向量与输入文本一一对位（部分缓存命中不许错位）。"""
    emb = _mk(tmp_path, chain=[("mock", lambda b: [_vec(t) for t in b])])
    emb.embed(["alpha"])
    r = emb.embed(["alpha", "beta", "gamma"])
    for text, vec in zip(["alpha", "beta", "gamma"], r.vectors):
        assert vec == _vec(text)


def test_never_raises_on_empty_batch_fn(tmp_path):
    """供应商回空列表（0 条≠输入数）：同样判失败兜底，不 raise。"""
    emb = _mk(tmp_path, chain=[("mock", lambda b: [])])
    r = emb.embed(["a", "b"])
    assert len(r.vectors) == 2
    assert r.provider_used == "hash"
