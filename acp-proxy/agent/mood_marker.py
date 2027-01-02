#!/usr/bin/env python3
"""mood_marker.py — soulmate 情绪结构化输出（2027-01-02 情绪进语音链，今天清单 2/2）。

回复协议：①LLM 同轮输出隐藏情绪标记 [mood:playful s:0.6 em:好呀,太棒 pa:。 tail:rising breath:light]
（尾部整轮标记 / 行内分句标记，标记落在句界=情绪变化在分句边界切）；②生成后无标记时
按语气词/句式/标点轻量规则兜底（rule_mood，与 src/lib/pet-mood.ruleMoodFallback 镜像）。
解析器剥除部分不进显示文本与朗读文本（前端 stripPetDirectives 同口径剥除 [mood:...]）。

元数据结构（随消息 metadata 传递，与 say 队列信封 mood 字段同款）：
  {mood, mood_strength, emphasis_words[], pause_after[], tail, breath}
  mood ∈ happy/playful/serious/thinking/teasing/sad/angry/neutral

tail 两种语义同一字段（ttsd._shape_text 口径）：rising/falling/flat/trailing=句尾语调
（进韵律参数）；其余值=句尾语气词（文本层追加）。强度阈值（用户拍板）在 ttsd._merge_req
裁：<0.3 不调参数（只留 tail/停顿事件）；0.3-0.7 保守幅度；>0.7 只到保守上限（截 0.7）。
"""
from __future__ import annotations

import json
import re

MOODS = ('happy', 'playful', 'serious', 'thinking', 'teasing', 'sad', 'angry', 'neutral')
TAIL_BIAS = ('rising', 'falling', 'flat', 'trailing')

# [mood:playful s:0.6 em:好呀,太棒 pa:。 tail:呀 breath:light]
MOOD_RE = re.compile(r'\[mood:([^\]]*)\]')


def parse_marker(body: str) -> dict | None:
    """标记体 → 元数据 dict；解析失败=None（标记仍剥除，绝不外泄）。"""
    raw = (body or '').strip()
    if not raw:
        return None
    mood_tok = re.split(r'[\s,]+', raw)[0] or ''
    mood = (mood_tok.split(':', 1)[1] if ':' in mood_tok else mood_tok).strip().lower()
    if mood not in MOODS:
        return None

    def num(key: str) -> float | None:
        m = re.search(r'(?:^|\s)' + key + r':([0-9.]+)', raw)
        if not m:
            return None
        try:
            return float(m.group(1))
        except ValueError:
            return None

    def lst(key: str) -> list[str]:
        m = re.search(r'(?:^|\s)' + key + r':([^\s,]*(?:,[^\s,]*)*)', raw)
        if not m or not m.group(1):
            return []
        return [x.strip() for x in m.group(1).split(',') if x.strip()]

    def word(key: str) -> str:
        m = re.search(r'(?:^|\s)' + key + r':([^\s,]+)', raw)
        return m.group(1).strip() if m and m.group(1) else ''

    s = num('s')
    return {
        'mood': mood,
        'mood_strength': min(1.0, max(0.0, s)) if s is not None else 0.5,
        'emphasis_words': lst('em'),
        'pause_after': lst('pa'),
        'tail': word('tail'),
        'breath': word('breath'),
    }


def strip_mood_markers(text: str) -> str:
    """剥除隐藏情绪标记（显示/朗读口径，与前端 stripMoodMarkers 同正则）。"""
    return MOOD_RE.sub('', text or '')


def parse_mood_spans(text: str) -> tuple[str, list[dict]]:
    """标记 → (剥净文本, 分段 [{start, end, params}]（剥净文本坐标）)。
    标记向前生效；尾部标记（其后无正文）=整轮情绪，补齐到全部空段。"""
    s = text or ''
    pieces: list[str] = []
    marks: list[tuple[int, dict | None]] = []
    last = 0
    for m in MOOD_RE.finditer(s):
        pieces.append(s[last:m.start()])
        marks.append((len(pieces) - 1, parse_marker(m.group(1))))
        last = m.end()
    pieces.append(s[last:])
    clean = ''.join(pieces)
    starts: list[int] = []
    off = 0
    for p in pieces:
        starts.append(off)
        off += len(p)
    bounds = [starts[i + 1] if i + 1 < len(starts) else len(clean) for i, _ in marks]

    def has_text_after(i: int) -> bool:
        return bool(clean[bounds[i]:].strip()) if i < len(bounds) else False

    turn: dict | None = None
    fwd: list[tuple[int, dict | None]] = []
    for i, (_idx, params) in enumerate(marks):
        if i == len(marks) - 1 and not has_text_after(i):
            turn = params  # 尾部隐藏标记=整轮情绪
            continue
        fwd.append((bounds[i] if i < len(bounds) else len(clean), params))
    spans: list[dict] = []
    cur = 0
    params: dict | None = None
    for at, p in fwd:
        at = min(max(at, cur), len(clean))
        if at > cur:
            spans.append({'start': cur, 'end': at, 'params': params})
        cur = at
        params = p
    if cur < len(clean) or not spans:
        spans.append({'start': cur, 'end': len(clean), 'params': params})
    if turn is not None:
        for sp in spans:
            if sp['params'] is None:
                sp['params'] = turn
    return clean, spans


def rule_mood(text: str) -> dict:
    """②规则兜底（语气词/句式/标点；与 src/lib/pet-mood.ruleMoodFallback 镜像）。"""
    t = text or ''
    score: dict[str, int] = {}

    def bump(k: str, w: int = 1) -> None:
        score[k] = score.get(k, 0) + w

    if re.search(r'[～~]{1,}|嘻嘻|嘿嘿|哈哈|呀[！。？!?]*$|啦[！。？!?]*$|嘛[！。？!?]*$|哼哼|啦啦|耶[！。]?$', t):
        bump('playful', 2)
    if re.search(r'略略|才不|你猜|诶嘿|嘿[，,]|哼[，,]', t):
        bump('teasing', 2)
    if re.search(r'呜|唉[，。]|难过|伤心|哭|舍不得|失落|委屈|心疼', t):
        bump('sad', 2)
    if re.search(r'生气|气死|讨厌|烦(死|人|！)?|太过分|愤怒|恼火|[！!]{2,}', t):
        bump('angry', 2)
    if re.search(r'嗯…|让我想想|想想看|或许|可能|大概|应该|莫非|…{1,}', t):
        bump('thinking', 2)
    if re.search(r'必须|务必|千万|注意|警告|严重|正式|切勿', t):
        bump('serious', 2)
    if re.search(r'太好了|好耶|开心|真棒|恭喜|哈哈|赞|万岁', t):
        bump('happy', 2)
    if re.search(r'乖|哄|抱抱|亲[亲亲]|人家|嘛～|好不好嘛', t):
        bump('playful', 1)
    best, best_v = 'neutral', 0
    for k, v in score.items():
        if v > best_v:
            best, best_v = k, v
    strength = min(0.85, 0.35 + 0.15 * best_v)
    return {
        'mood': best,
        'mood_strength': 0.2 if best == 'neutral' else strength,
        'emphasis_words': [],
        'pause_after': [],
    }


def sentence_split(text: str) -> list[str]:
    """按句切（。！？…!? 收尾；尾巴余段保留）。"""
    parts = re.findall(r'[^。！？…!?]+[。！？…!?]*|[。！？…!?]+', text or '')
    return [p for p in parts if p.strip()] or ([text] if text else [])


def segments_with_mood(text: str) -> list[dict]:
    """每句独立参数（句间情绪变化在分句边界切）：[{text, ...mood 元数据}]。
    先按情绪分段切（标记只落句界=情绪变化恰在分句边界），段内再按句细分；
    显式标记段内参数一致，无标记句走规则兜底②（per 句）。"""
    clean, spans = parse_mood_spans(text)
    out: list[dict] = []
    for sp in spans:
        seg_text = clean[sp['start']:sp['end']]
        for sent in sentence_split(seg_text):
            params = sp['params'] if sp['params'] is not None else rule_mood(sent)
            out.append({'text': sent, **params})
    return out


def ensure_mood_block(text: str) -> tuple[str, dict]:
    """同轮情绪元数据收口（生成后调用）：
    ①有显式标记=原样保留（同轮输出=文本与标签不矛盾）；②无标记=规则兜底补尾部隐藏标记，
    下游（前端剥除/语音参数）单一口径。返回 (回复文本, 消息级 mood 元数据)。"""
    raw = text or ''
    meta = {
        'segments': [{'text': s['text'], 'mood': s['mood'], 'mood_strength': s['mood_strength'],
                      'emphasis_words': s['emphasis_words'], 'pause_after': s['pause_after'],
                      'tail': s.get('tail', ''), 'breath': s.get('breath', '')}
                     for s in segments_with_mood(raw)],
    }
    if MOOD_RE.search(raw):
        clean, spans = parse_mood_spans(raw)
        turn = next((sp['params'] for sp in reversed(spans) if sp['params']), None) or rule_mood(clean)
        meta['turn'] = turn
        meta['source'] = 'marker'
        return raw, meta
    turn = rule_mood(strip_mood_markers(raw))
    meta['turn'] = turn
    meta['source'] = 'rule'
    marker = '[mood:%s s:%.2f]' % (turn['mood'], turn['mood_strength'])
    return raw.rstrip() + marker, meta


def metadata_merge(existing: str | None, mood_meta: dict | None) -> str | None:
    """并入消息 metadata JSON（kilocode marker 同袋）；坏 JSON 保全原文在 raw_metadata。"""
    if not mood_meta:
        return existing
    base: dict = {}
    if existing:
        try:
            parsed = json.loads(existing)
            if isinstance(parsed, dict):
                base = parsed
            else:
                base = {'raw_marker': parsed}
        except (ValueError, TypeError):
            base = {'raw_metadata': existing}
    base['mood'] = mood_meta
    return json.dumps(base, ensure_ascii=False)
