#!/usr/bin/env python3
"""mood_voice_smoke.py — 情绪进语音链端到端冒烟（2027-01-02 今天清单 2/2 验收）。

真调 soulmate 一轮对话（撒娇/生气/思考各一句），验证三件事：
  ① 情绪标签与文本一致（显式标记①优先，缺=规则兜底②；标签∈台词情绪族且规则交叉印证）；
  ② 显示文本无标记残留（[mood:…] 与 [[act/say:…]] 一并剥除，同 stripPetDirectives 口径）；
  ③ 语音参数到达 ttsd 日志（scripts/tts/ttsd-params.log 逐句 mood/resolved 落档；
     另验强度阈值：s<0.3 不调参数=resolved neutral）。

用法：scripts/tts/.venv 无需；跑在 agent 同款解释器：
  /home/climbing/.hermes/hermes-agent/venv/bin/python acp-proxy/scripts/mood_voice_smoke.py
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ACP = os.path.dirname(HERE)
ROOT = os.path.dirname(ACP)
sys.path.insert(0, ACP)
os.chdir(ACP)

from agent import mood_marker as mm  # noqa: E402

TTSD = 'http://127.0.0.1:61850'
MOOD_LOG = os.path.join(ROOT, 'scripts', 'tts', 'ttsd-params.log')

FAMILY = {
    '撒娇': ('playful', 'happy', 'teasing'),
    '生气': ('angry',),
    '思考': ('thinking',),
}
TASK = (
    '（台词排练，一次回复给三句）请分别用撒娇、生气、思考三种口吻各说一句简短台词：'
    '第一句撒娇、第二句生气、第三句思考。每句用 [[say:…]] 标出，每句前放对应情绪标记'
    '（[mood:情绪 s:强度]，情绪从 playful/angry/thinking 里选），句与句之间换行。'
)

results: list[tuple[str, bool, str]] = []


def rec(name: str, ok: bool, detail: str = '') -> None:
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'} {name} | {detail}")


def strip_display(text: str) -> str:
    """显示文本口径（同前端 stripPetDirectives）：[[act:x|台词]]→台词、[[say:台词]]→台词、
    [mood:…] 剥除。"""
    s = re.sub(r'\[\[(act|say):([^\]|]+)(?:\|([^\]]*))?\]\]',
               lambda m: (m.group(3) or '').strip() if m.group(1) == 'act' else (m.group(2) or '').strip(),
               text or '')
    s = mm.strip_mood_markers(s)
    return s.strip()


def http_json(url: str, payload: dict, timeout: float = 60.0) -> dict:
    req = urllib.request.Request(url, data=json.dumps(payload).encode('utf-8'),
                                 headers={'content-type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def ttsd_stream_bytes(payload: dict, timeout: float = 120.0) -> int:
    req = urllib.request.Request(TTSD + '/synthesize/stream',
                                 data=json.dumps(payload).encode('utf-8'),
                                 headers={'content-type': 'application/json'})
    n = 0
    with urllib.request.urlopen(req, timeout=timeout) as r:
        while True:
            chunk = r.read(65536)
            if not chunk:
                break
            n += len(chunk)
    return n


async def engine_turn(task: str) -> str:
    """真实 SoulMateAgent 全回合（与 termination_probe_ws._engine_turn 同口径）。"""
    from agent.llm_engine import LLMEngine
    from agent.soulmate_agent import SoulMateAgent
    from agent.start import load_llm_config

    llm = LLMEngine(**load_llm_config())
    agent = SoulMateAgent(llm_engine=llm)
    resp = await agent.new_session(field_meta={'session_id': f'mood-smoke-{int(time.time())}'})
    sid = getattr(resp, 'session_id', '') or ''
    await agent.prompt(prompt=[{'type': 'text', 'text': task}], session_id=sid)
    msgs = agent.sessions.get(sid, {}).get('messages', [])
    for m in reversed(msgs):
        if m.get('role') == 'assistant':
            c = m.get('content', '')
            return c if isinstance(c, str) else json.dumps(c, ensure_ascii=False)
    return ''


def main() -> int:
    # ── ttsd 查活（脚本自拉新 ttsd=加载情绪参数面） ──────────────────────────
    try:
        with urllib.request.urlopen(TTSD + '/health', timeout=3) as r:
            health = json.loads(r.read().decode('utf-8'))
        rec('ttsd 在线', bool(health.get('ok')), json.dumps(health, ensure_ascii=False)[:120])
    except Exception as e:  # noqa: BLE001
        rec('ttsd 在线', False, repr(e))
        return 1

    # ── 真调 soulmate 一轮对话（撒娇/生气/思考各一句） ────────────────────────
    t0 = time.time()
    try:
        reply = asyncio.run(asyncio.wait_for(engine_turn(TASK), timeout=300))
    except Exception as e:  # noqa: BLE001
        import traceback
        rec('soulmate 一轮对话', False, repr(e) + '\n' + traceback.format_exc()[-300:])
        return 1
    rec('soulmate 一轮对话', bool(reply.strip()), f'{time.time() - t0:.1f}s len={len(reply)}')
    print('---- reply raw ----')
    print(reply)
    print('-------------------')

    # ── ①② 解析：情绪标签与文本一致 + 显示文本无标记残留 ──────────────────────
    clean, spans = mm.parse_mood_spans(reply)
    segs = mm.segments_with_mood(reply)
    display = strip_display(reply)
    rec('② 显示文本无标记残留',
        '[mood:' not in display and '[[' not in display and '[mood:' not in clean,
        display[:120])
    # 裸台词（剥指令标签）逐句核对情绪族：标签∈族 且 规则交叉印证（标签与文本一致）
    checked = []
    ok1 = True
    for kind, fam in FAMILY.items():
        seg = next((s for s in segs if s['mood'] in fam), None)
        if seg is None:
            checked.append(f'{kind}=缺')
            ok1 = False
            continue
        rule = mm.rule_mood(seg['text'])['mood']
        agree = rule in fam or rule == 'neutral' or rule == seg['mood']
        checked.append(f"{kind}={seg['mood']}(s={seg['mood_strength']:.2f},rule={rule},ok={agree})")
        if not agree:
            ok1 = False
    rec('① 情绪标签与文本一致', ok1, ' | '.join(checked))

    # ── ③ 语音参数到达 ttsd 日志 ────────────────────────────────────────────
    before_n = 0
    if os.path.exists(MOOD_LOG):
        with open(MOOD_LOG, 'r', encoding='utf-8') as f:
            before_n = len(f.read().splitlines())
    # 按撒娇/生气/思考族各取一句（与①同一配对）→ 逐句送 ttsd
    per_sentence = []
    audio_total = 0
    for kind, fam in FAMILY.items():
        seg = next((s for s in segs if s['mood'] in fam), None)
        if seg is None:
            continue
        mood_meta = {
            'mood': seg['mood'], 'mood_strength': seg['mood_strength'],
            'emphasis_words': seg['emphasis_words'], 'pause_after': seg['pause_after'],
            'tail': seg.get('tail', ''), 'breath': seg.get('breath', ''),
        }
        # 信封口径：mood=结构化元数据 + prosody=显式键（缺省 None）→ ttsd 摊平合并
        n = ttsd_stream_bytes({'text': seg['text'], 'voice': 'pocket', 'mood': mood_meta, 'prosody': None})
        audio_total += n
        per_sentence.append(f"{kind}:{seg['mood']}/{seg['mood_strength']:.2f}/{len(seg['text'])}字/{n}B")
    rec('③ 合成出声（音频非空）', audio_total > 1000, f'total={audio_total}B ' + ' '.join(per_sentence))

    # 阈值用例：s<0.3 不调参数（只留 tail/停顿事件）→ resolved=neutral
    low = {'mood': 'playful', 'mood_strength': 0.2, 'emphasis_words': ['好呀'], 'pause_after': ['。'], 'tail': '呀', 'breath': ''}
    ttsd_stream_bytes({'text': '好呀，等你回来。', 'voice': 'pocket', 'mood': low, 'prosody': None})
    time.sleep(0.5)
    with open(MOOD_LOG, 'r', encoding='utf-8') as f:
        new_lines = f.read().splitlines()[before_n:]  # 行偏移差分（同文行不被子串判重吞）
    rec('③ 语音参数到达 ttsd 日志', len(new_lines) >= 4, f'{len(new_lines)} 行 | ' + ' || '.join(new_lines[-4:])[:400])
    mood_lines = [ln for ln in new_lines if 'mood=' in ln]
    # 逐句 mood 进日志：三句族各见一次（_mood_log 落 json.dumps=双引号形态）
    seen = {k: any(f'"mood": "{m}"' in ln for ln in mood_lines for m in FAMILY[k]) for k in FAMILY}
    rec('③ 三句情绪参数逐句落日志', all(seen.values()), json.dumps(seen, ensure_ascii=False))
    low_lines = [ln for ln in new_lines if '"mood_strength": 0.2' in ln]
    rec('③ 强度<0.3 不调参数（resolved=neutral）',
        any('resolved=neutral' in ln for ln in low_lines), ' | '.join(low_lines[-2:])[:200])

    fails = [n for n, ok, _ in results if not ok]
    print('SMOKE FAILED: ' + ', '.join(fails) if fails else 'SMOKE OK')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
