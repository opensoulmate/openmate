#!/usr/bin/env python3
# gen_voice_presets.py — Pocket 音色库预制档生成器（2027-01-02 音色体系）。
#
# 预制参考音来源=自家 kokoro 引擎合成（零版权风险），8-12 秒中文样音，声线各不同，
# 落盘 models/pocket-zh/voices/<name>.wav；pocket 引擎首次使用时 get_state_for_audio_prompt
# 编码成音色状态（synth.pocket_state 负责，含内存+磁盘双缓存）。
#
# 用法：.venv/bin/python gen_voice_presets.py   （幂等：已存在且时长达标的档跳过）
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import synth  # noqa: E402 —— 复用 _wav_from_samples 统一响度口径

# 档名带标签：warm_female 温柔女 / energetic_female 活力女 / young_male 青年男 /
# uncle 大叔 / broadcaster 播音腔。kokoro 中文声线（zf_*=女 zm_*=男）各取一支做音色源。
PRESETS = [
    ('warm_female', 'zf_xiaoni', 0.88,
     '嗨，我是温柔女声。今天想和你聊聊心里话，不管遇到什么事情，都可以慢慢说给我听，我会一直陪着你。'),
    ('energetic_female', 'zf_xiaoyi', 0.95,
     '早上好呀！新的一天开始啦，让我们一起加油，把每一件事都做得漂漂亮亮，活力满满地出发吧！'),
    ('young_male', 'zm_yunxi', 0.9,
     '你好，我是青年男声。平时喜欢运动和听音乐，也爱认识新朋友，希望我的声音能给你带来好心情。'),
    ('uncle', 'zm_yunjian', 0.82,
     '年轻人别着急，慢慢来。大叔我走过的桥比你走过的路还多，遇到难处就跟我唠唠，没什么过不去的坎。'),
    ('broadcaster', 'zm_yunyang', 0.9,
     '各位听众大家好，欢迎收听今天的节目。下面我们来关注几条重要消息，内容精彩，敬请期待。'),
]


def main() -> int:
    from kokoro_onnx import Kokoro

    voices_dir = os.path.join(HERE, 'models', 'pocket-zh', 'voices')
    os.makedirs(voices_dir, exist_ok=True)
    k = Kokoro(os.path.join(HERE, 'models', 'kokoro-v1.0.onnx'),
               os.path.join(HERE, 'models', 'voices-v1.0.bin'))
    for name, kv, speed, text in PRESETS:
        out = os.path.join(voices_dir, name + '.wav')
        if os.path.exists(out):
            import soundfile as sf
            info = sf.info(out)
            dur = info.frames / float(info.samplerate or 1)
            if 8.0 <= dur <= 12.0:
                print(f'跳过 {name}（已有 {dur:.1f}s）', file=sys.stderr)
                continue
        samples, sr = k.create(text, voice=kv, speed=speed, lang='cmn')
        wav = synth._wav_from_samples(samples, sr)
        with open(out, 'wb') as f:
            f.write(wav)
        import soundfile as sf
        info = sf.info(out)
        dur = info.frames / float(info.samplerate or 1)
        flag = '✓' if 8.0 <= dur <= 12.0 else '✗ 时长出界'
        print(f'{name} <- kokoro {kv} speed={speed}: {dur:.2f}s {flag}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
