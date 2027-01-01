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
_POCKET_LOCK = __import__('threading').Lock()       # 生成互斥（pocket 模型非线程安全，整段串行）
_POCKET_INIT_LOCK = __import__('threading').Lock()  # 初始化双检锁（P2-2：模型只构造一次）


def _pocket_init():
    """PocketTTS 初始化单点（2027-01-01 审查 P2-2 双实现收敛）：_pocket_synth 与
    _pocket_stream 原各拷一份初始化=改一处漏一处。抽单点+双检锁——快路径免锁命中，
    慢路径二次确认后构造，模型/音色状态整个进程只建一次。"""
    if _POCKET['demo'] is not None:  # 快路径：已构造=免锁直取
        return _POCKET['demo'], _POCKET['model']
    import importlib.util
    with _POCKET_INIT_LOCK:
        if _POCKET['demo'] is None:  # 慢路径二次确认（双检锁）：并发只构造一次
            demo_path = os.path.join(MODELS, 'pocket-zh', 'demo.py')
            spec = importlib.util.spec_from_file_location('pocket_demo', demo_path)
            demo = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(demo)
            _POCKET['demo'] = demo
            _POCKET['model'] = demo.load()
            prompt = os.path.join(MODELS, 'pocket-zh', 'pocket_prompt.wav')
            trimmed = demo._trim_prompt(prompt)
            _POCKET['state'] = _POCKET['model'].get_state_for_audio_prompt(trimmed)
    return _POCKET['demo'], _POCKET['model']


def _pocket_norm(demo, text: str) -> str:
    """TN/标点宽度归一（P2-2 收敛：两实现共用同一份，不再各拷）。"""
    t = text
    if demo.normalize_tn is not None:
        t = demo.normalize_tn(t)
        t = t.replace('\n', '').replace('\r', '').replace('\t', '')
    if demo.normalize_punct_width is not None:
        t = demo.normalize_punct_width(t)
    return t


def _pcm_rms_ok(pcm: bytes) -> bool:
    """整段 PCM16 判哑音（0.01 阈值与 _pocket_synth 逐段口径一致，P2-2 对齐）。"""
    import numpy as np
    if not pcm:
        return False
    a = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0
    return float(np.sqrt(np.mean(np.square(a)))) > 0.01


def _pocket_synth(text: str) -> bytes:
    import io
    import numpy as np
    import soundfile as sf
    demo, model = _pocket_init()  # 初始化单点（P2-2 双检锁，模型只构造一次）
    with _POCKET_LOCK:
        t = _pocket_norm(demo, text)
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


# ── 缓存单点（2027-01-01 审查 P2-1 缓存治理）───────────────────────────────
# 此前 synthesize_stream/synthesize/main 三处各写一份「hash→读→写」=改一处漏两处。
# 收敛为 _cache_get/_cache_put 唯一出入口；缓存键并入 normalize(text)（NFKC 全半角+
# 空白归一）+引擎名+模型版本：同句不同全半角/空白写法命中同一份，换引擎/换模型
# （改 MODEL_VERSION）旧件全体失效=不串旧音。
MODEL_VERSION = '2027-01-01.p2'  # 换模型/换合成口径时改这里=旧缓存整体作废不串旧音
CACHE_MAX_BYTES = 500 * 1024 * 1024  # 缓存总量上限 500MB（写后超额=按 mtime LRU 删最旧）


def _cache_id(voice_name: str, text: str) -> str:
    """缓存键：normalize(text)（全半角/空白归一）+声线+引擎名+模型版本 → sha1 前 24 位。"""
    import hashlib
    import unicodedata
    norm = ' '.join(unicodedata.normalize('NFKC', text).split())
    engine = PROFILES.get(voice_name, PROFILES['pocket']).get('engine', 'melo')
    return hashlib.sha1(
        '\u0000'.join((norm, voice_name, engine, MODEL_VERSION)).encode('utf-8')
    ).hexdigest()[:24]


def _cache_get(voice_name: str, text: str):
    """缓存读单点（P2-1）：坏件/半截件由 _cache_read 当未命中处理（P1-12）。"""
    return _cache_read(os.path.join(MODELS, 'cache', _cache_id(voice_name, text) + '.wav'))


def _cache_put(voice_name: str, text: str, wav: bytes) -> None:
    """缓存写单点（P2-1）：原子落盘（P1-12）+ 写后 LRU 治量（500MB 上限）。"""
    _cache_write(os.path.join(MODELS, 'cache', _cache_id(voice_name, text) + '.wav'), wav)
    _cache_evict()


def _cache_evict() -> None:
    """总量上限 500MB（P2-1）：写入后超额=按 mtime 删最旧（LRU）直到回到限额内。"""
    cache_dir = os.path.join(MODELS, 'cache')
    try:
        entries = []
        total = 0
        for name in os.listdir(cache_dir):
            if not name.endswith('.wav'):  # .tmp.* 半截件不参战
                continue
            p = os.path.join(cache_dir, name)
            try:
                st = os.stat(p)
            except OSError:
                continue
            entries.append((st.st_mtime, st.st_size, p))
            total += st.st_size
        if total <= CACHE_MAX_BYTES:
            return
        for _mtime, size, p in sorted(entries):  # mtime 最旧在前=LRU 先出
            if total <= CACHE_MAX_BYTES:
                break
            try:
                os.remove(p)
                total -= size
            except OSError:
                pass
    except OSError:
        pass


def synthesize_stream(text: str, voice_name: str):
    """流式合成（2026-12-29 首声提速主刀）：yield (pcm_bytes, sample_rate)。
    pocket=generate_audio_stream 真逐块（首帧实测 0.105s，整段 0.53s）；其余引擎
    整段合成后切块 yield（行为兼容，路由/客户端无需感知引擎差异）。"""
    # 缓存先查（命中=零延迟整段回放；未命中=流式合成并回填）——读写走 _cache_get/
    # _cache_put 单点（P2-1）：键含 normalize(text)+引擎名+模型版本。
    raw = _cache_get(voice_name, text)  # 读侧验 RIFF 魔数（P1-12）：坏缓存=当未命中重算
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
        stat: dict = {}  # P2-2：_pocket_stream 哑音重试标记（重试拼接件不回填缓存）
        try:
            for pcm, sr in _pocket_stream(text, stat):
                parts.append(pcm)
                sr0 = sr
                yield pcm, sr
            done = True
        finally:
            # 回填缓存放 try/finally（2027-01-01 审查 P1-12）：原写在 yield 循环之后=
            # 消费方中途弃单（GeneratorExit，如客户端断开）时同句永不回填、每次重算。
            # 仅合成完整才落缓存（半截音频落盘=坏缓存毒化），落盘走 tmp+os.replace 原子写；
            # 出过哑音重试的拼接件（静音+补正）不落盘（P2-2），下次重算干净件。
            if done and parts and not stat.get('retried'):
                try:
                    amp = np.frombuffer(b''.join(parts), dtype='<i2').astype(np.float32) / 32768.0
                    buf = io.BytesIO()
                    sf.write(buf, amp, sr0, format='WAV', subtype='PCM_16')
                    _cache_put(voice_name, text, buf.getvalue())  # 单点写+LRU 治量（P2-1）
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


def _pocket_stream(text: str, stat: dict | None = None):
    """pocket 真流式：首帧即 yield（~0.105s）。初始化收敛 _pocket_init（P2-2 双检锁，
    模型只构造一次）；生成互斥沿用 _POCKET_LOCK（pocket 模型非线程安全）。
    整段 RMS 过低=哑音退化（对齐 _pocket_synth 逐段 RMS 重试的产出保障，P2-2）：
    整段重试一次——退化遍≈静音，听感=短顿后补正声，好过整段哑巴；重试置 stat['retried']，
    调用方据此不把「静音+补正」拼接件回填缓存。"""
    demo, model = _pocket_init()  # 初始化单点（P2-2 双检锁，模型只构造一次）
    with _POCKET_LOCK:
        t = _pocket_norm(demo, text)
        sr = model.sample_rate
        sr = int(sr() if callable(sr) else sr)
        for attempt in range(2):
            out = []
            for chunk in model.generate_audio_stream(_POCKET['state'], t):
                pcm = _pcm16(chunk)
                if pcm:
                    out.append(pcm)
                    yield pcm, sr
            if out and _pcm_rms_ok(b''.join(out)):
                break  # 整段有声=收工
            if attempt == 0 and stat is not None:
                stat['retried'] = True  # 整段哑音=重试一次（0.01 阈值与非流式同口径）


def synthesize(text: str, voice_name: str) -> bytes:
    """唯一合成入口：声线档(theresa) → melo → kokoro → espeak-ng 四级。返回 wav 字节。"""
    # 台词缓存进合成入口（2026-12-27）：此前缓存只在 CLI main()，ttsd 直调本函数=缓存
    # 白建、重复台词每次 5-10s 重算。常见台词（问候/应答/固定句）命中即 0ms。
    # 读写走 _cache_get/_cache_put 单点（P2-1）：键含 normalize(text)+引擎名+模型版本。
    raw = _cache_get(voice_name, text)  # 读侧验 RIFF（P1-12）：坏缓存=当未命中重算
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
    _cache_put(voice_name, text, wav)  # 原子落盘（P1-12）+LRU 治量（P2-1 单点）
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

    # ② 台词缓存（2026-12-27 架构清单）：固定台词预合成，重复(声线,文本)零延迟回放。
    # 读写收进 _cache_get/_cache_put 单点（P2-1）：此处只查命中，回填由 synthesize 内部
    # 单点完成（原 main 又查又写=与 synthesize/synthesize_stream 三处重复）。
    raw = _cache_get(voice_name, text)
    if raw:
        print('data:audio/wav;base64,' + base64.b64encode(raw).decode('ascii'))
        return 0

    wav = synthesize(text, voice_name)  # 内部同走缓存单点（命中/回填都在里面）
    print('data:audio/wav;base64,' + base64.b64encode(wav).decode('ascii'))
    return 0


if __name__ == '__main__':
    sys.exit(main())