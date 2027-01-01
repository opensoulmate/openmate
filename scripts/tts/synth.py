#!/usr/bin/env python3
# synth.py — 数字人统一 TTS（桌宠说话 + 对话朗读 同一条链，2026-12-27 用户令：
# 「语音要和对话中朗读的是一个」「提供多种声线模式」）。
#
# 声线档（--voice NAME / env OPENPET_VOICE / API body.voice）：
#   melo    少女音（默认，MeloTTS 中英混合，音质最自然）
#   shaonv  甜少女   luoli 小萝莉   yujie 御姐   zhengtai 正太
#   qingnian 青年男  dashu 大叔      （theresa 804 声线档，speaker id 见 models/voice_map.json）
# 英文文本自动走 kokoro af_heart（数字人英文声）。
#
# 合成优先级（中文）：melo/theresa（声调准，听感自然）→ kokoro zf_xiaobei/cmn
#   → espeak-ng cmn（兜底出声不装哑巴）。全线本地离线零外发。
# 用法：echo 文本 | python3 synth.py [--voice 名] → stdout 打 data:audio/wav;base64,…
import base64
import io
import json
import os
import sys
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, 'models')
MELO_DIR = os.path.join(MODELS, 'vits-melo-tts-zh_en')
THERESA_DIR = os.path.join(MODELS, 'vits-zh-hf-theresa')
KOKORO_MODEL = os.path.join(MODELS, 'kokoro-v1.0.onnx')
KOKORO_VOICES = os.path.join(MODELS, 'voices-v1.0.bin')
VOICE_MAP = os.path.join(MODELS, 'voice_map.json')

# 声线档定义：theresa 的 speaker id 由 probe_voices.py 按基频/亮度甄选后写进
# models/voice_map.json（探针选声=真值，不拍脑袋）；缺映射时统一落 melo。
PROFILES = {
    'melo': {'engine': 'melo', 'label': '少女音'},
    # PocketTTS-ZH-6L（Apache-2.0 可商用）：int8 CPU 实测合成 RTF 0.70（1.4 倍实时），
    # 音色状态编码一次缓存（~1.1s）；melo 实测 ~1s/字=延迟主源（2026-12-28 跑分后切主）
    'pocket': {'engine': 'pocket', 'label': 'Pocket中文（低延迟）'},
    # 快声档（2026-12-27 方案1「快引擎先行」）：kokoro 直通=首句先行低延迟，后续句走音质档
    'fast': {'engine': 'kokoro', 'label': '快声（首句先行）'},
    'shaonv': {'engine': 'theresa', 'label': '甜少女'},
    'luoli': {'engine': 'theresa', 'label': '小萝莉'},
    'yujie': {'engine': 'theresa', 'label': '御姐'},
    'zhengtai': {'engine': 'theresa', 'label': '正太'},
    'qingnian': {'engine': 'theresa', 'label': '青年男'},
    'dashu': {'engine': 'theresa', 'label': '大叔'},
}


# ── PocketTTS-ZH-6L 引擎（hustfyb/PocketTTS-ZH-6L，Apache-2.0）────────────────
# 跑分（2026-12-28 本机）：合成 3.09s 音频=2.17s（RTF 0.70）；音色状态编码 1.13s
# 一次缓存复用；模型加载 4.5s（daemon 生命周期内摊销）。
_POCKET = {'demo': None, 'model': None, 'state': None}
_POCKET_LOCK = __import__('threading').Lock()


def _pocket_synth(text: str) -> bytes:
    global _POCKET
    import io
    import importlib.util
    import numpy as np
    import soundfile as sf
    with _POCKET_LOCK:
        if _POCKET['demo'] is None:
            demo_path = os.path.join(MODELS, 'pocket-zh', 'demo.py')
            spec = importlib.util.spec_from_file_location('pocket_demo', demo_path)
            demo = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(demo)
            _POCKET['demo'] = demo
            _POCKET['model'] = demo.load()
            prompt = os.path.join(MODELS, 'pocket-zh', 'pocket_prompt.wav')
            trimmed = demo._trim_prompt(prompt)
            _POCKET['state'] = _POCKET['model'].get_state_for_audio_prompt(trimmed)
        demo = _POCKET['demo']
        model = _POCKET['model']
        t = text
        if demo.normalize_tn is not None:
            t = demo.normalize_tn(t)
            t = t.replace('\n', '').replace('\r', '').replace('\t', '')
        if demo.normalize_punct_width is not None:
            t = demo.normalize_punct_width(t)
        outs = []
        for piece in demo._split_for_generation(model, t):
            for attempt in range(2):
                audio = model.generate_audio(_POCKET['state'], piece)
                a = audio.detach().cpu().numpy() if hasattr(audio, 'detach') else np.asarray(audio)
                if a.size and float(np.sqrt(np.mean(np.square(a)))) > 0.01:
                    outs.append(a.astype('float32'))
                    break
        if not outs:
            raise RuntimeError('pocket: 空合成')
        full = np.concatenate(outs)
        buf = io.BytesIO()
        sf.write(buf, full, model.sample_rate, format='WAV')
        return buf.getvalue()


def _has_cjk(text: str) -> bool:
    return any('\u4e00' <= ch <= '\u9fff' for ch in text)


def _wav_from_samples(samples, sr) -> bytes:
    import numpy as np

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
    return buf.getvalue()


_TTS_INSTANCES: dict = {}
_TTS_FAILED: set = set()


def _sherpa_tts(text: str, model_dir: str, sid: int, speed: float) -> tuple[bytes, int]:
    """sherpa-onnx 离线合成（lexicon+Jieba 词典出字，声调完整不走 espeak）。"""
    import sherpa_onnx

    if model_dir in _TTS_FAILED:
        raise RuntimeError(f'{model_dir} 构造失败过，跳过重试')
    if model_dir in _TTS_INSTANCES:
        tts = _TTS_INSTANCES[model_dir]
    else:
        try:
            tts = _build_sherpa(model_dir, sherpa_onnx)
        except Exception as e:  # noqa: BLE001 —— 坏/半截模型：记账一次，不再每句重试
            _TTS_FAILED.add(model_dir)
            raise RuntimeError(f'模型构造失败: {e!r}')
        _TTS_INSTANCES[model_dir] = tts
    audio = tts.generate(text, sid=sid, speed=speed)
    return _wav_from_samples(audio.samples, audio.sample_rate), int(audio.sample_rate)


def _build_sherpa(model_dir: str, sherpa_onnx):

    vits = sherpa_onnx.OfflineTtsVitsModelConfig(  # sherpa-onnx 2.x 真实类名（1.x 旧名会 AttributeError）
        model=os.path.join(model_dir, 'model.onnx'),
        lexicon=os.path.join(model_dir, 'lexicon.txt'),
        tokens=os.path.join(model_dir, 'tokens.txt'),
        dict_dir=os.path.join(model_dir, 'dict'),
    )
    rule_fsts = [os.path.join(model_dir, f) for f in ('date.fst', 'number.fst')
                 if os.path.exists(os.path.join(model_dir, f))]
    cfg = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(vits=vits, num_threads=max(4, min(8, (os.cpu_count() or 4) // 2))),
        rule_fsts=','.join(rule_fsts) if rule_fsts else '',
        max_num_sentences=1,
    )
    return sherpa_onnx.OfflineTts(cfg)


_KOKORO = None


def _kokoro(text: str) -> tuple[bytes, int]:
    from kokoro_onnx import Kokoro

    global _KOKORO
    if _KOKORO is None:
        _KOKORO = Kokoro(KOKORO_MODEL, KOKORO_VOICES)
    k = _KOKORO
    has_cjk = _has_cjk(text)
    # 语言码真值：kokoro-onnx espeak 后端只认 'cmn'，不吃 'zh'（2026-12-27「chinese ledder」根因）
    voice, lang = ('zf_xiaobei', 'cmn') if has_cjk else ('af_heart', 'en-us')
    try:
        samples, sr = k.create(text, voice=voice, speed=1.06, lang=lang)
    except Exception:
        if has_cjk:
            raise  # 中文宁可转下一兜底，也绝不拿英文声读中文
        samples, sr = k.create(text, voice='af_heart', speed=1.06, lang='en-us')
    return _wav_from_samples(samples, sr), int(sr)


def _espeak(text: str) -> tuple[bytes, int]:
    """最后兜底：系统 espeak-ng（本地开源）——先出声，不装哑巴。"""
    import subprocess

    voice = 'cmn' if _has_cjk(text) else 'en'
    r = subprocess.run(
        ['espeak-ng', '-v', voice, '-s', '165', '-p', '55', '--stdout', text],
        capture_output=True, timeout=20)
    if r.returncode != 0 or not r.stdout:
        raise RuntimeError('espeak-ng 失败: ' + r.stderr.decode('utf-8', 'replace')[:200])
    return r.stdout, 0  # wav 字节整段（含头）


def _pcm16(samples) -> bytes:
    """张量/数组 → 16bit PCM（float 归一化；int16 直通）。"""
    import numpy as np
    if hasattr(samples, 'detach'):
        samples = samples.detach().cpu().numpy()
    a = np.asarray(samples)
    if a.dtype.kind == 'f':
        a = np.clip(a, -1.0, 1.0)
        a = (a * 32767.0).astype('<i2')
    elif a.dtype != np.dtype('<i2'):
        a = a.astype('<i2')
    return a.tobytes()


def _cache_read(cache_file: str):
    """读缓存：先验 RIFF 魔数（2027-01-01 审查 P1-12：坏/半截缓存毒化=直接回放坏音频），
    不合格=当未命中并删坏件；合格返回 wav 字节。"""
    try:
        if not os.path.exists(cache_file) or os.path.getsize(cache_file) <= 44:
            return None
        with open(cache_file, 'rb') as f:
            raw = f.read()
        if raw[:4] != b'RIFF' or raw[8:12] != b'WAVE':
            try:
                os.remove(cache_file)
            except OSError:
                pass
            return None
        return raw
    except OSError:
        return None


def _cache_write(cache_file: str, wav: bytes) -> None:
    """原子落盘（2027-01-01 审查 P1-12）：tmp+os.replace——原地 open('wb') 直写，写一半
    被打断（进程被杀/断电/并发读）=坏缓存毒化后续所有同句请求。"""
    try:
        os.makedirs(os.path.dirname(cache_file), exist_ok=True)
        tmp = cache_file + '.tmp.%d' % os.getpid()
        with open(tmp, 'wb') as f:
            f.write(wav)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, cache_file)
    except OSError:
        pass


def synthesize_stream(text: str, voice_name: str):
    """流式合成（2026-12-29 首声提速主刀）：yield (pcm_bytes, sample_rate)。
    pocket=generate_audio_stream 真逐块（首帧实测 0.105s，整段 0.53s）；其余引擎
    整段合成后切块 yield（行为兼容，路由/客户端无需感知引擎差异）。"""
    # 缓存先查（命中=零延迟整段回放；未命中=流式合成并回填）
    import hashlib
    cache_dir = os.path.join(MODELS, 'cache')
    cache_key = hashlib.sha1((voice_name + '\u0000' + text).encode('utf-8')).hexdigest()[:24]
    cache_file = os.path.join(cache_dir, cache_key + '.wav')
    raw = _cache_read(cache_file)  # 读侧验 RIFF 魔数（P1-12）：坏缓存=当未命中重算
    if raw:
        # 2027-01-01 审查 P0 根修：回放采样率读缓存文件真值（原硬编码 24000——非 24k
        # 声线命中即变速变调 ~9%）。RIFF 头偏移 24=采样率（uint32 LE）。
        try:
            sr = int.from_bytes(raw[24:28], 'little') or 24000
        except Exception:  # noqa: BLE001
            sr = 24000
        body = raw[44:]
        for i in range(0, max(1, len(body)), 32768):
            yield body[i:i + 32768], sr
        return
    prof = PROFILES.get(voice_name, PROFILES['pocket'])
    if prof.get('engine') == 'pocket':
        import io
        import numpy as np
        import soundfile as sf
        parts = []
        sr0 = 24000
        done = False
        try:
            for pcm, sr in _pocket_stream(text):
                parts.append(pcm)
                sr0 = sr
                yield pcm, sr
            done = True
        finally:
            # 回填缓存放 try/finally（2027-01-01 审查 P1-12）：原写在 yield 循环之后=
            # 消费方中途弃单（GeneratorExit，如客户端断开）时同句永不回填、每次重算。
            # 仅合成完整才落缓存（半截音频落盘=坏缓存毒化），落盘走 tmp+os.replace 原子写。
            if done and parts:
                try:
                    amp = np.frombuffer(b''.join(parts), dtype='<i2').astype(np.float32) / 32768.0
                    buf = io.BytesIO()
                    sf.write(buf, amp, sr0, format='WAV', subtype='PCM_16')
                    _cache_write(cache_file, buf.getvalue())
                except Exception:  # noqa: BLE001 —— 缓存写失败不影响出声
                    pass
        return
    wav = synthesize(text, voice_name)
    body = wav[44:] if len(wav) > 44 else wav
    sr = 22050
    try:
        import io
        import soundfile as sf
        info = sf.info(io.BytesIO(wav))
        sr = int(info.samplerate)
    except Exception:  # noqa: BLE001 —— 头解析失败=按常见率继续
        pass
    for i in range(0, max(1, len(body)), 32768):
        yield body[i:i + 32768], sr


def _pocket_stream(text: str):
    """pocket 真流式：首帧即 yield（~0.105s）。与 _pocket_synth 共享常驻状态+锁。"""
    global _POCKET
    import importlib.util
    with _POCKET_LOCK:
        if _POCKET['demo'] is None:
            demo_path = os.path.join(MODELS, 'pocket-zh', 'demo.py')
            spec = importlib.util.spec_from_file_location('pocket_demo', demo_path)
            demo = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(demo)
            _POCKET['demo'] = demo
            _POCKET['model'] = demo.load()
            prompt = os.path.join(MODELS, 'pocket-zh', 'pocket_prompt.wav')
            trimmed = demo._trim_prompt(prompt)
            _POCKET['state'] = _POCKET['model'].get_state_for_audio_prompt(trimmed)
        demo = _POCKET['demo']
        model = _POCKET['model']
        t = text
        if demo.normalize_tn is not None:
            t = demo.normalize_tn(t)
            t = t.replace('\n', '').replace('\r', '').replace('\t', '')
        if demo.normalize_punct_width is not None:
            t = demo.normalize_punct_width(t)
        sr = model.sample_rate
        sr = int(sr() if callable(sr) else sr)
        for chunk in model.generate_audio_stream(_POCKET['state'], t):
            pcm = _pcm16(chunk)
            if pcm:
                yield pcm, sr


def synthesize(text: str, voice_name: str) -> bytes:
    """唯一合成入口：声线档(theresa) → melo → kokoro → espeak-ng 四级。返回 wav 字节。"""
    # 台词缓存进合成入口（2026-12-27）：此前缓存只在 CLI main()，ttsd 直调本函数=缓存
    # 白建、重复台词每次 5-10s 重算。常见台词（问候/应答/固定句）命中即 0ms。
    import hashlib
    cache_dir = os.path.join(MODELS, 'cache')
    cache_key = hashlib.sha1((voice_name + '\u0000' + text).encode('utf-8')).hexdigest()[:24]
    cache_file = os.path.join(cache_dir, cache_key + '.wav')
    raw = _cache_read(cache_file)  # 读侧验 RIFF（P1-12）：坏缓存=当未命中重算
    if raw:
        return raw
    prof = PROFILES.get(voice_name, PROFILES['pocket'])  # 默认=Pocket 低延迟（2026-12-28）
    wav = None
    if _has_cjk(text):
        try:
            if prof.get('engine') == 'pocket':
                wav = _pocket_synth(text)  # 低延迟主引擎（RTF 0.70，音色状态常驻缓存）
            elif prof.get('engine') == 'kokoro' and os.path.exists(KOKORO_MODEL) and os.path.exists(KOKORO_VOICES):
                wav, _ = _kokoro(text)  # 快档直通（首句先行）：跳过 sherpa 慢档
            elif prof.get('engine') == 'theresa' and os.path.exists(os.path.join(THERESA_DIR, 'model.onnx')):
                sid = 0
                try:
                    with open(VOICE_MAP) as f:
                        sid = int(json.load(f).get(voice_name, 0))
                except Exception:  # noqa: BLE001 —— 映射缺失=默认 0 号声
                    pass
                wav, _ = _sherpa_tts(text, THERESA_DIR, sid, 1.0)
            elif os.path.exists(os.path.join(MELO_DIR, 'model.onnx')):
                wav, _ = _sherpa_tts(text, MELO_DIR, 0, 1.0)
        except Exception as e:  # noqa: BLE001 —— 一级失败逐级降，报一行原因
            print('sherpa 合成失败降级: ' + str(e)[:120], file=sys.stderr)
        if wav is None and os.path.exists(KOKORO_MODEL) and os.path.exists(KOKORO_VOICES):
            try:
                wav, _ = _kokoro(text)
            except Exception as e:  # noqa: BLE001
                print('kokoro 失败降级: ' + str(e)[:120], file=sys.stderr)
    else:
        if os.path.exists(KOKORO_MODEL) and os.path.exists(KOKORO_VOICES):
            try:
                wav, _ = _kokoro(text)
            except Exception as e:  # noqa: BLE001
                print('kokoro 失败降级: ' + str(e)[:120], file=sys.stderr)
    if wav is None:
        wav, _ = _espeak(text)
    _cache_write(cache_file, wav)  # 原子落盘（P1-12）
    return wav


def main() -> int:
    argv = sys.argv[1:]
    voice_name = os.environ.get('OPENPET_VOICE', 'melo')
    if '--voice' in argv:
        i = argv.index('--voice')
        voice_name = argv[i + 1] if i + 1 < len(argv) else voice_name
        del argv[i:i + 2]
    text = (sys.stdin.read() if not argv else ' '.join(argv)).strip()
    if not text:
        print('空文本', file=sys.stderr)
        return 2

    # ② 台词缓存（2026-12-27 架构清单）：固定台词预合成，重复(声线,文本)零延迟回放
    import hashlib
    cache_dir = os.path.join(MODELS, 'cache')
    cache_key = hashlib.sha1((voice_name + '\u0000' + text).encode('utf-8')).hexdigest()[:24]
    cache_file = os.path.join(cache_dir, cache_key + '.wav')
    raw = _cache_read(cache_file)  # 读侧验 RIFF（P1-12）：坏缓存=当未命中重算
    if raw:
        print('data:audio/wav;base64,' + base64.b64encode(raw).decode('ascii'))
        return 0

    wav = synthesize(text, voice_name)

    _cache_write(cache_file, wav)  # 原子落盘（P1-12）
    print('data:audio/wav;base64,' + base64.b64encode(wav).decode('ascii'))
    return 0


if __name__ == '__main__':
    sys.exit(main())