#!/usr/bin/env python3
# probe_voices.py — 声线档甄选探针（评审真值：不拍脑袋挑声线）。
# 对 theresa 804 声线抽样合成同一句，测基频(F0)+亮度，按声学特征自动归档：
#   luoli(最高) < shaonv < yujie(女中低) < zhengtai(童声男孩) < qingnian(男中) < dashu(男低)
# 结果写 models/voice_map.json（synth.py 的声线档热读此文件）。
import json
import os
import sys
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, 'models')
THERESA_DIR = os.path.join(MODELS, 'vits-zh-hf-theresa')
OUT = os.path.join(MODELS, 'voice_map.json')
TEXT = '今天天气真不错，我们一起出去玩吧。'
STEP = 24  # 804 声线每隔 24 抽一个候选（34 个），够覆盖音域


def f0_stats(samples, sr):
    """自相关基频估计：返回 (中位数 Hz, 亮度=高频能量占比)。"""
    x = np.asarray(samples, dtype=np.float32)
    if x.size < sr // 2:
        return 0.0, 0.0
    frame = int(0.04 * sr)
    hop = int(0.02 * sr)
    f0s = []
    for i in range(0, x.size - frame, hop):
        seg = x[i:i + frame] * np.hanning(frame)
        if np.abs(seg).max() < 0.01:
            continue
        ac = np.correlate(seg, seg, 'full')[frame - 1:]
        lo, hi = int(sr / 400), int(sr / 70)  # 基频搜索 70–400Hz
        if hi >= ac.size:
            continue
        peak = lo + int(np.argmax(ac[lo:hi]))
        if peak > 0 and ac[peak] > 0.2 * ac[0]:
            f0s.append(sr / peak)
    spec = np.abs(np.fft.rfft(x))
    total = float(spec.sum()) + 1e-9
    bright = float(spec[len(spec) // 3:].sum()) / total
    return (float(np.median(f0s)) if f0s else 0.0), bright


def main():
    sys.path.insert(0, os.path.join(HERE, '.venv', 'lib', 'python3.14', 'site-packages'))
    import sherpa_onnx

    vits = sherpa_onnx.OfflineTtsVitsConfig(
        model=os.path.join(THERESA_DIR, 'model.onnx'),
        lexicon=os.path.join(THERESA_DIR, 'lexicon.txt'),
        tokens=os.path.join(THERESA_DIR, 'tokens.txt'),
        dict_dir=os.path.join(THERESA_DIR, 'dict'),
    )
    cfg = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(vits=vits, num_threads=2), max_num_sentences=1)
    tts = sherpa_onnx.OfflineTts(cfg)

    rows = []
    for sid in range(0, 804, STEP):
        try:
            a = tts.generate(TEXT, sid=sid, speed=1.0)
            f0, bright = f0_stats(a.samples, a.sample_rate)
            if f0 > 0:
                rows.append({'sid': sid, 'f0': round(f0, 1), 'bright': round(bright, 3)})
                print(f'sid={sid:3d} f0={f0:6.1f}Hz bright={bright:.3f}', file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            print(f'sid={sid} fail {e}', file=sys.stderr)

    # 归档：女声段（f0>=170）按音高低→高 = 御姐/少女/萝莉；男声段（f0<170）按高→低 = 正太/青年/大叔
    female = sorted([r for r in rows if r['f0'] >= 170], key=lambda r: r['f0'])
    male = sorted([r for r in rows if r['f0'] < 170], key=lambda r: -r['f0'])
    out = {}
    if female:
        out['yujie'] = female[0]['sid']
        out['shaonv'] = female[len(female) // 2]['sid']
        out['luoli'] = female[-1]['sid']
    if male:
        out['zhengtai'] = male[0]['sid']
        out['qingnian'] = male[min(1, len(male) - 1)]['sid']
        out['dashu'] = male[-1]['sid']
    with open(OUT, 'w') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(json.dumps({'map': out, 'sampled': rows}, ensure_ascii=False))


if __name__ == '__main__':
    main()
