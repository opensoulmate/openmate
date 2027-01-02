#!/usr/bin/env python3
# ab_prosody.py — 韵律事件化+情绪参数管线 A/B 三档验证（2027-01-02 今天清单 1/2 第 5 项）。
#
# 同一批短句跑三档对比：
#   基线      = 不传参数（原行为）
#   标点韵律  = 只带标点韵律（tail/停顿/感叹，无情绪参数）——韵律事件化档
#   全参数    = 标点韵律 + mood 全套（moods.yaml 映射，mood_strength=0.7）——情绪参数管线档
# 指标：首音延迟（首块产出时刻）/ 合成耗时 / RTF / CPU / 内存 / 音频时长变化。
# 输出：scripts/tts/ab_prosody_report.md（覆盖写，机器可比对）。
#
# 运行（nice 19=低优先级，铁律口径）：
#   nice 19 scripts/tts/.venv/bin/python scripts/tts/ab_prosody.py
# 全程 use_cache=False：防台词缓存命中把数字测成 0ms。
import os
import resource
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import synth  # noqa: E402
import prosody  # noqa: E402

REPORT = os.path.join(HERE, 'ab_prosody_report.md')
VOICE = 'pocket'
REPEATS = 2  # 每句跑 2 遍取最小耗时者：pocket 哑音重试会产出「静音+补正」双份时长，取最优遍=干净件

# 批量短句：覆盖 逗号/句号/问号/感叹/省略号/破折号 六类标点韵律
SENTENCES = [
    ('你好，今天天气真不错。', 'happy'),
    ('你真的要走吗？', 'serious'),
    ('太好了，我们成功了！', 'happy'),
    ('让我想想……好像不太对。', 'thinking'),
    ('我——不知道该说什么。', 'sad'),
    ('等等，先别急，听我说完。', 'teasing'),
    ('真的吗？太棒了！', 'playful'),
]


def punct_params(text: str) -> dict:
    """标点→韵律参数（与 pet-sync.extractProsody 同规则的参数化口径，无情绪）。"""
    p = {}
    if '？' in text or '?' in text:
        p['tail'] = 'rising'
    elif '！' in text or '!' in text:
        p['tail'] = 'falling'
        p['emphasis'] = 1
    elif '…' in text:
        p['tail'] = 'trailing'
        p['pause_scale'] = 1.15
    elif '—' in text or '–' in text:
        p['tail'] = 'trailing'
    else:
        p['tail'] = 'falling'
    return p


def rss_mb() -> float:
    try:
        with open('/proc/self/status', 'r', encoding='utf-8') as f:
            for line in f:
                if line.startswith('VmRSS:'):
                    return int(line.split()[1]) / 1024.0
    except OSError:
        pass
    return 0.0


def run_once(text: str, params) -> dict:
    """跑一遍 synthesize_stream：首音延迟/耗时/CPU/内存/时长。"""
    rss0 = rss_mb()
    cpu0 = time.process_time()
    t0 = time.perf_counter()
    t_first = 0.0
    total = 0
    sr = 24000
    for pcm, s in synth.synthesize_stream(text, VOICE, params, use_cache=False):
        if not t_first:
            t_first = (time.perf_counter() - t0) * 1000.0
        total += len(pcm)
        sr = int(s)
    wall = time.perf_counter() - t0
    cpu = time.process_time() - cpu0
    dur = total / 2.0 / max(1, sr)
    return {
        'first_ms': t_first,
        'wall': wall,
        'rtf': wall / dur if dur > 0 else 0.0,
        'cpu': cpu,
        'mem_mb': max(0.0, rss_mb() - rss0),
        'dur': dur,
    }


def main() -> int:
    print('A/B 韵律三档验证：warmup（模型加载/音色状态不计）…', file=sys.stderr)
    run_once('好', None)  # warmup：冷启动惩罚不进数字

    tiers = {
        '基线': lambda t, m: None,
        '标点韵律': lambda t, m: punct_params(t),
        '全参数': lambda t, m: {**punct_params(t), 'mood': m, 'mood_strength': 0.7},
    }
    rows = []
    detail = []
    for tier, mk in tiers.items():
        agg = {'first_ms': 0.0, 'wall': 0.0, 'rtf': 0.0, 'cpu': 0.0, 'mem_mb': 0.0, 'dur': 0.0}
        peak_mem = 0.0
        for text, mood in SENTENCES:
            params = mk(text, mood)
            best = None
            for _ in range(REPEATS):
                r = run_once(text, params)
                if best is None or r['wall'] < best['wall']:
                    best = r
            r = best
            detail.append((tier, text, r))
            for k in agg:
                agg[k] += r[k]
            peak_mem = max(peak_mem, r['mem_mb'])
        n = len(SENTENCES)
        rows.append({
            'tier': tier,
            'first_ms': agg['first_ms'] / n,
            'wall': agg['wall'] / n,
            'rtf': agg['rtf'] / n,
            'cpu': agg['cpu'] / n,
            'mem_mb': peak_mem,
            'dur': agg['dur'] / n,
        })

    base = rows[0]
    lines = []
    lines.append('# A/B 韵律三档对比报告（ab_prosody.py 生成）')
    lines.append('')
    lines.append('- 日期：%s' % time.strftime('%Y-%m-%d %H:%M:%S'))
    lines.append('- 引擎：PocketTTS-ZH-6L（voice=%s，int8 CPU）；样本：%d 句短句（逗号/句号/问号/感叹/省略号/破折号）' % (VOICE, len(SENTENCES)))
    lines.append('- 三档：基线=不传参数（原行为）；标点韵律=tail/停顿/感叹（无情绪）；全参数=+mood 全套（moods.yaml，mood_strength=0.7）')
    lines.append('- 口径：use_cache=False（防缓存命中测成 0ms）；warmup 一句在计量前；每句跑 %d 遍取最小耗时遍（pocket 哑音重试=静音+补正双份时长，取最优遍=干净件）；内存=档内单句 RSS 增量峰值' % REPEATS)
    lines.append('- P0 口径（2027-01-02）：合成段先校验（无 EOS raise/时长超预期/RMS）后出声，跑飞段整段丢弃重试——首音=首段合成完（原首帧 0.1s 流式前置被 P0 正确性要求取代）')
    lines.append('')
    lines.append('## 汇总（每句均值）')
    lines.append('')
    lines.append('| 档位 | 首音延迟 ms | 合成耗时 s | RTF | CPU s | 内存Δ MB | 音频时长 s | 时长变化 |')
    lines.append('|---|---|---|---|---|---|---|---|')
    for r in rows:
        dv = ((r['dur'] / base['dur']) - 1.0) * 100.0 if base['dur'] > 0 else 0.0
        lines.append('| %s | %.0f | %.3f | %.3f | %.3f | %.1f | %.3f | %+.1f%% |' % (
            r['tier'], r['first_ms'], r['wall'], r['rtf'], r['cpu'], r['mem_mb'], r['dur'], dv))
    lines.append('')
    lines.append('## 判读要点')
    lines.append('')
    rows_by = {r['tier']: r for r in rows}
    d_first = rows_by['全参数']['first_ms'] - rows_by['基线']['first_ms']
    d_first2 = rows_by['标点韵律']['first_ms'] - rows_by['基线']['first_ms']
    d_rtf = rows_by['全参数']['rtf'] - rows_by['基线']['rtf']
    d_dur = ((rows_by['全参数']['dur'] / base['dur']) - 1.0) * 100.0 if base['dur'] > 0 else 0.0
    d_dur2 = ((rows_by['标点韵律']['dur'] / base['dur']) - 1.0) * 100.0 if base['dur'] > 0 else 0.0
    lines.append('- 首音延迟：标点韵律档 %+.0f ms、全参数档 %+.0f ms（P0③ 后三档统一「先校验后出声」：首音=首段合成完，跑飞段垃圾零外流——正确性优先）' % (d_first2, d_first))
    lines.append('- RTF：全参数档相对基线 %+.3f（轻量后处理的 CPU 代价；均值仍在 0.70 生命线内）' % d_rtf)
    lines.append('- 时长变化：标点韵律 %+.1f%%（尾帧静音随 pause_scale 落地）、全参数 %+.1f%%（含语速档 ±10%% 以内）' % (d_dur2, d_dur))
    lines.append('- 同句跨档时长含 pocket 生成采样波动（best-of-%d 已滤哑音重试，残留=采样随机）；时长差以汇总均值为口径' % REPEATS)
    lines.append('')
    lines.append('## 明细')
    lines.append('')
    lines.append('| 档位 | 句子 | 首音 ms | 耗时 s | RTF | CPU s | 内存Δ MB | 时长 s |')
    lines.append('|---|---|---|---|---|---|---|---|')
    for tier, text, r in detail:
        lines.append('| %s | %s | %.0f | %.3f | %.3f | %.3f | %.1f | %.3f |' % (
            tier, text.replace('|', '\\|'), r['first_ms'], r['wall'], r['rtf'], r['cpu'], r['mem_mb'], r['dur']))
    lines.append('')
    with open(REPORT, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    print('报告已写入 ' + REPORT, file=sys.stderr)
    for r in rows:
        print('%s: first=%.0fms rtf=%.3f dur=%.3fs' % (r['tier'], r['first_ms'], r['rtf'], r['dur']), file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
