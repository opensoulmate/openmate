#!/usr/bin/env python3
# synth.py — 桌宠说话数字人 TTS（2026-12-26）。本地开源 kokoro-onnx 合成，纯本机
# 离线，零外发。用法：echo 文本 | python3 synth.py → stdout 打 data:audio/wav;base64,…
# 中文文本用中文声线（zf_*），其他默认英文女声 af_heart；失败显式报错（非零退出）。
import base64
import io
import os
import sys
import wave

MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models', 'kokoro-v1.0.onnx')
VOICES = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models', 'voices-v1.0.bin')


def _espeak(text: str) -> tuple[bytes, int]:
    """兜底声源：系统 espeak-ng（本地开源）——kokoro 模型未就绪时先出声，不装哑巴。"""
    import subprocess

    voice = 'cmn' if any('\u4e00' <= ch <= '\u9fff' for ch in text) else 'en'
    r = subprocess.run(
        ['espeak-ng', '-v', voice, '-s', '165', '-p', '55', '--stdout', text],
        capture_output=True, timeout=20)
    if r.returncode != 0 or not r.stdout:
        raise RuntimeError('espeak-ng 失败: ' + r.stderr.decode('utf-8', 'replace')[:200])
    return r.stdout, 0  # wav 字节整段（含头）


def main() -> int:
    text = (sys.stdin.read() if not sys.argv[1:] else ' '.join(sys.argv[1:])).strip()
    if not text:
        print('空文本', file=sys.stderr)
        return 2

    wav = None
    # 首选 kokoro（高质量，数字人声线）；模型未就绪/加载失败=espeak-ng 兜底出声
    if os.path.exists(MODEL) and os.path.exists(VOICES):
        try:
            import numpy as np

            from kokoro_onnx import Kokoro

            k = Kokoro(MODEL, VOICES)
            has_cjk = any('\u4e00' <= ch <= '\u9fff' for ch in text)
            # 声线语言码真值（2026-12-27 用户报「一直在说 chinese ledder」根因）：
            # kokoro-onnx 的 espeak 后端不吃 'zh'/'zh-cn'，只认 'cmn'；之前用 'zh' 必抛
            # RuntimeError → 落到英文声 af_heart 读中文 = 叽里咕噜听不懂的怪音。
            voice, lang = ('zf_xiaobei', 'cmn') if has_cjk else ('af_heart', 'en-us')
            try:
                samples, sr = k.create(text, voice=voice, speed=1.06, lang=lang)
            except Exception:
                if has_cjk:
                    raise  # 中文宁可转 espeak-ng 中文兜底，也绝不拿英文声读中文
                samples, sr = k.create(text, voice='af_heart', speed=1.06, lang='en-us')
            samples = np.asarray(samples, dtype=np.float32)
            peak = float(np.max(np.abs(samples))) if samples.size else 0.0
            if peak > 0:
                samples = samples * (0.82 / peak)  # 统一响度，防忽大忽小
            pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype('<i2').tobytes()
            buf = io.BytesIO()
            with wave.open(buf, 'wb') as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(int(sr))
                w.writeframes(pcm)
            wav = buf.getvalue()
        except Exception as e:  # noqa: BLE001 —— 模型半截/损坏=转兜底，报一行原因
            print('kokoro 不可用，转 espeak-ng: ' + str(e)[:120], file=sys.stderr)
    if wav is None:
        wav, _ = _espeak(text)

    print('data:audio/wav;base64,' + base64.b64encode(wav).decode('ascii'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
