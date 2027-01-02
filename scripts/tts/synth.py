#!/usr/bin/env python3
# synth.py — 数字人统一 TTS（桌宠说话 + 对话朗读 同一条链，2026-12-27 用户令：
# 「语音要和对话中朗读的是一个」「提供多种声线模式」）。
#
# 声线档（--voice NAME / env OPENPET_VOICE / API body.voice）：
#   melo    少女音（默认，MeloTTS 中英混合，音质最自然）
#   shaonv  甜少女   luoli 小萝莉   yujie 御姐   zhengtai 正太
#   qingnian 青年男  dashu 大叔      （theresa 804 声线档，speaker id 见 models/voice_map.json）
# Pocket 音色库（2027-01-02）：pocket=默认音色；pocket:<name>=models/pocket-zh/voices/<name>.wav
#   参考音频（预制 warm_female/energetic_female/young_male/uncle/broadcaster + 自定义
#   pocket:custom-<id> 录音克隆，见 list_voices/add_custom_voice）。首用编码音色状态缓存。
# 英文文本自动走 kokoro af_heart（数字人英文声）。
#
# 合成优先级（中文）：melo/theresa（声调准，听感自然）→ kokoro zf_xiaobei/cmn
#   → espeak-ng cmn（兜底出声不装哑巴）。全线本地离线零外发。
# 用法：echo 文本 | python3 synth.py [--voice 名] → stdout 打 data:audio/wav;base64,…
import base64
import io
import json
import os
import re
import struct
import sys
import wave

# P0③（2027-01-02 用户报障「啸叫+部分句不读」）：pocket 默认对「达最大长度无 EOS」只打
# warning 照样交付垃圾音频=啸叫被播出。置 1=无 EOS 直接 raise，本层捕获后整段丢弃并
# 重试/降级——垃圾音绝不 yield 出去（生成循环内 os.environ 实时读取，运行时置位即生效）。
os.environ.setdefault('KPOCKET_TTS_ERROR_WITHOUT_EOS', '1')

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)  # prosody.py 同目录直引（ttsd/CLI/AB 脚本三种宿主同口径）
MODELS = os.path.join(HERE, 'models')
MELO_DIR = os.path.join(MODELS, 'vits-melo-tts-zh_en')
THERESA_DIR = os.path.join(MODELS, 'vits-zh-hf-theresa')
KOKORO_MODEL = os.path.join(MODELS, 'kokoro-v1.0.onnx')
KOKORO_VOICES = os.path.join(MODELS, 'voices-v1.0.bin')
VOICE_MAP = os.path.join(MODELS, 'voice_map.json')
# Pocket 音色库（2027-01-02 音色体系）：voices/<name>.wav=参考音频（预制 5 档+自定义 custom-*），
# voice-states/<key>.safetensors=音色状态磁盘缓存（get_state_for_audio_prompt 编码一次复用）。
VOICES_DIR = os.path.join(MODELS, 'pocket-zh', 'voices')
VOICE_STATES_DIR = os.path.join(MODELS, 'pocket-zh', 'voice-states')

# 声线档定义：theresa 的 speaker id 由 probe_voices.py 按基频/亮度甄选后写进
# models/voice_map.json（探针选声=真值，不拍脑袋）；缺映射时统一落 melo。
PROFILES = {
    'melo': {'engine': 'melo', 'label': '少女音'},
    # PocketTTS-ZH-6L（Apache-2.0 可商用）：int8 CPU 实测合成 RTF 0.70（1.4 倍实时），
    # 音色状态编码一次缓存（~1.1s）；melo 实测 ~1s/字=延迟主源（2026-12-28 跑分后切主）
    'pocket': {'engine': 'pocket', 'label': 'Pocket中文（低延迟）'},
    # Pocket 音色库预制档（2027-01-02）：参考音=自家 kokoro 引擎产物（零版权风险），
    # 存 models/pocket-zh/voices/<name>.wav，首用编码音色状态缓存（内存+磁盘双缓存）。
    # 自定义音色（录音克隆）= pocket:custom-<id>，动态入库不进本表（见 list_voices）。
    'pocket:warm_female': {'engine': 'pocket', 'label': 'Pocket·温柔女'},
    'pocket:energetic_female': {'engine': 'pocket', 'label': 'Pocket·活力女'},
    'pocket:young_male': {'engine': 'pocket', 'label': 'Pocket·青年男'},
    'pocket:uncle': {'engine': 'pocket', 'label': 'Pocket·大叔'},
    'pocket:broadcaster': {'engine': 'pocket', 'label': 'Pocket·播音腔'},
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
# 音色状态库（2027-01-02 音色体系）：states=内存 dict（voice_name→state），磁盘缓存
# voice-states/<key>.safetensors（export_model_state 官方格式，再启动直装免重编）。
_POCKET = {'demo': None, 'model': None, 'states': {}}
_POCKET_LOCK = __import__('threading').Lock()       # 生成互斥（pocket 模型非线程安全，整段串行）
_POCKET_INIT_LOCK = __import__('threading').Lock()  # 初始化双检锁（P2-2：模型只构造一次）


def _pocket_init():
    """PocketTTS 初始化单点（2027-01-01 审查 P2-2 双实现收敛）：_pocket_synth 与
    _pocket_stream 原各拷一份初始化=改一处漏一处。抽单点+双检锁——快路径免锁命中，
    慢路径二次确认后构造，模型整个进程只建一次。音色状态不在这里编码：
    2027-01-02 起走 pocket_state 音色库（多音色按需编码+缓存）。"""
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
    return _POCKET['demo'], _POCKET['model']


def _pocket_wav(voice_name: str) -> str:
    """pocket 参考音解析：无后缀 pocket=默认音色（pocket_prompt.wav），
    pocket:<name>=音色库 voices/<name>.wav（预制与自定义同目录同链路）。"""
    if ':' not in voice_name:
        return os.path.join(MODELS, 'pocket-zh', 'pocket_prompt.wav')
    return os.path.join(VOICES_DIR, voice_name.split(':', 1)[1] + '.wav')


def _voice_engine(voice_name: str) -> str:
    """声线→引擎（_cache_id 用）：PROFILES 静态档 + pocket:* 动态档（音色库全体）。"""
    p = PROFILES.get(voice_name)
    if p is not None:
        return p.get('engine', 'melo')
    return 'pocket' if voice_name.startswith('pocket:') else 'melo'


def _voice_sig(voice_name: str) -> str:
    """音色指纹（缓存键分量）：pocket 音色库成员带上参考 wav 的 mtime+size——
    换/删参考音频=旧台词缓存整体失效，不串旧音。"""
    if voice_name == 'pocket' or voice_name.startswith('pocket:'):
        try:
            st = os.stat(_pocket_wav(voice_name))
            return '%x-%x' % (st.st_mtime_ns, st.st_size)
        except OSError:
            return 'missing'
    return '-'


def _profile(voice_name: str) -> dict:
    """声线档解析：PROFILES 静态档 + pocket:<name> 动态档（音色库 wav 实存为准）。"""
    p = PROFILES.get(voice_name)
    if p is not None:
        return p
    if voice_name.startswith('pocket:') and os.path.exists(_pocket_wav(voice_name)):
        return {'engine': 'pocket', 'label': voice_name.split(':', 1)[1]}
    return PROFILES['pocket']


def pocket_state(voice_name: str):
    """音色状态库单点（2027-01-02）：内存 dict + 磁盘 safetensors 双缓存。
    首次使用 get_state_for_audio_prompt 编码（~1.1s）→export_model_state 落盘；
    再启动/再使用直取缓存。参考 wav 比缓存新=自动重编（换音色不串旧声）。
    注意：调用方不得持 _POCKET_LOCK 进入（本函数自取锁，先取状态再进生成锁）。"""
    cached = _POCKET['states'].get(voice_name)
    if cached is not None:
        return cached
    demo, model = _pocket_init()
    with _POCKET_LOCK:
        cached = _POCKET['states'].get(voice_name)  # 排队期间可能已被别的线程编好
        if cached is not None:
            return cached
        wav = _pocket_wav(voice_name)
        key = voice_name.split(':', 1)[1] if ':' in voice_name else 'default'
        state_file = os.path.join(VOICE_STATES_DIR, key + '.safetensors')
        st = None
        try:
            if (os.path.exists(state_file)
                    and os.path.getmtime(state_file) >= os.path.getmtime(wav)):
                st = model.get_state_for_audio_prompt(state_file)  # .safetensors 直装
        except Exception as e:  # noqa: BLE001 —— 坏缓存=当未命中重编
            print('pocket 音色状态缓存损坏重编: ' + repr(e)[:120], file=sys.stderr)
        if st is None:
            trimmed = demo._trim_prompt(wav)  # 静音尾巴进状态=短句哑音（demo 同款先修）
            try:
                st = model.get_state_for_audio_prompt(trimmed)
            finally:
                if trimmed != wav:
                    try:
                        os.unlink(trimmed)
                    except OSError:
                        pass
            try:  # 落盘缓存（官方 export_model_state safetensors 格式）：失败不拦出声
                from pocket_tts.models.model_state import export_model_state
                os.makedirs(VOICE_STATES_DIR, exist_ok=True)
                tmp = state_file + '.tmp.%d' % os.getpid()
                export_model_state(st, tmp)
                os.replace(tmp, state_file)
            except Exception as e:  # noqa: BLE001
                print('pocket 音色状态落盘失败（内存缓存兜底）: ' + repr(e)[:120], file=sys.stderr)
        _POCKET['states'][voice_name] = st
        return st


def encode_pocket_voice(voice_name: str) -> None:
    """预编码音色状态（自定义音色入库时立即编，坏音色当场暴露不留库）。"""
    pocket_state(voice_name)


PREVIEW_TEXT = '你好，这是我的声音，听听这个声线适不适合你，喜欢就选我吧。'


def preview_wav(voice_name: str) -> bytes:
    """试听：固定试听句合成整段 wav——选音色前先听声，不盲选。"""
    return synthesize(PREVIEW_TEXT, (voice_name or 'pocket').strip() or 'pocket')


def list_voices() -> list:
    """音色库清单：PROFILES 静态档（pocket:* 以参考 wav 实存为准）+ voices/ 目录扫描
    （自定义 custom-* 与未注册预制 wav 同库）。返回 [{id,label,custom}]。"""
    out, seen = [], set()
    for name, prof in PROFILES.items():
        if name.startswith('pocket:') and not os.path.exists(_pocket_wav(name)):
            continue  # 参考 wav 被删=下架，不出坏档
        out.append({'id': name, 'label': prof.get('label', name),
                    'custom': name.startswith('pocket:custom-')})
        seen.add(name)
    try:
        for fn in sorted(os.listdir(VOICES_DIR)):
            if not fn.endswith('.wav'):
                continue
            stem = fn[:-4]
            vid = 'pocket:' + stem
            if vid in seen:
                continue
            out.append({'id': vid,
                        'label': ('我的音色 ' + stem[7:]) if stem.startswith('custom-') else stem,
                        'custom': stem.startswith('custom-')})
    except OSError:
        pass
    return out


def add_custom_voice(wav_bytes: bytes) -> str:
    """自定义音色入库（录音/克隆）：校验 wav（5-30s、8k-48k 采样、有声）→存
    voices/custom-<id>.wav→立即编码音色状态（失败=删档回滚，不留坏音色）。
    返回 'pocket:custom-<id>'。全线本地离线零外发。"""
    import io as _io
    import time as _time

    import numpy as np
    import soundfile as sf
    try:
        info = sf.info(_io.BytesIO(wav_bytes))
    except Exception as e:  # noqa: BLE001
        raise ValueError('不是可读的 WAV: ' + repr(e)[:120])
    if info.format != 'WAV':
        raise ValueError('仅支持 WAV（当前 %s）' % info.format)
    if not 1 <= int(info.channels) <= 2:
        raise ValueError('仅支持单/双声道')
    sr = int(info.samplerate or 0)
    if not 8000 <= sr <= 48000:
        raise ValueError('采样率需 8k-48k（当前 %d）' % sr)
    dur = info.frames / float(sr or 1)
    if not 5.0 <= dur <= 30.0:
        raise ValueError('时长需 5-30 秒（当前 %.1f 秒）' % dur)
    data, _sr = sf.read(_io.BytesIO(wav_bytes), dtype='float32', always_2d=True)
    mono = data.mean(axis=1)
    if float(np.sqrt(np.mean(np.square(mono)))) <= 0.01:  # 与哑音判定同口径（0.01）
        raise ValueError('录音太小声/全静音')
    stem = 'custom-%d-%s' % (int(_time.time() * 1000), __import__('os').urandom(2).hex())
    os.makedirs(VOICES_DIR, exist_ok=True)
    path = os.path.join(VOICES_DIR, stem + '.wav')
    sf.write(path, mono, sr, subtype='PCM_16')  # 下混单声道 PCM16（pocket 参考音口径）
    try:
        encode_pocket_voice('pocket:' + stem)  # 入库即编状态：坏音色当场报错回滚
    except Exception:
        try:
            os.remove(path)
        except OSError:
            pass
        raise
    return 'pocket:' + stem


def delete_custom_voice(voice_name: str) -> bool:
    """删自定义音色（仅 custom-* 可删，预制档禁删）：参考 wav+状态缓存+内存态一起清。"""
    stem = voice_name.split(':', 1)[1] if ':' in voice_name else voice_name
    if not stem.startswith('custom-'):
        return False
    ok = False
    try:
        os.remove(os.path.join(VOICES_DIR, stem + '.wav'))
        ok = True
    except OSError:
        pass
    try:
        os.remove(os.path.join(VOICE_STATES_DIR, stem + '.safetensors'))
    except OSError:
        pass
    _POCKET['states'].pop('pocket:' + stem, None)
    return ok


def _pocket_norm(demo, text: str) -> str:
    """TN/标点宽度归一（P2-2 收敛：两实现共用同一份，不再各拷）。"""
    t = text
    if demo.normalize_tn is not None:
        t = demo.normalize_tn(t)
        t = t.replace('\n', '').replace('\r', '').replace('\t', '')
    if demo.normalize_punct_width is not None:
        t = demo.normalize_punct_width(t)
    return t


# ── 模型文本门（2027-01-02 P0①②：啸叫+不读根修）────────────────────────────────
# ① 任何标记/韵律符号绝不漏进模型文本：指令标签/情绪标记/markdown 残渣/emoji/装饰符号
#    全剥净（emphasis/pause_after/tail 只做参数不进文本）；标点一律降级纯停顿载体（，。）
#    ——与 pet-sync.sanitizeSpeech 同口径（TN 会把符号念出来=「标点被念」根因）。
# ② 空文本/纯标点段一律跳过不合成：纯标点段是 pocket 失控生成（无 EOS 啸叫）的温床。
_MODEL_STRIP_TAGS = [
    (re.compile(r'```[\s\S]*?```'), ' '),          # 代码块=不念
    (re.compile(r'`[^`]*`'), ' '),                 # 行内代码=不念
    (re.compile(r'\[\[[\s\S]*?\]\]'), ' '),        # 指令标签=不念
    (re.compile(r'\[mood:[^\]]*\]', re.I), ' '),   # 情绪标记=不念（只做参数，P0①）
    (re.compile(r'\[([^\]]*)\]\([^)]*\)'), r'\1'), # markdown 链接留文字
    (re.compile(r'https?://\S+'), ''),             # 链接=不念
    (re.compile(r'[*_`#>|~～]'), ''),              # 装饰符号=不念
    (re.compile(r'[\[\]()（）【】「」『』〈〉《》{}]'), ' '),  # 括号类=不念
    (re.compile(r'[—–‐‑‒―-]+'), '，'),             # 破折号=停顿（不念「破折号」）
    (re.compile(r'[!！]+'), '。'),                 # 感叹=句停顿（语调走 tail/emphasis 参数）
    (re.compile(r'、'), '，'),                     # 顿号=逗号停顿
    (re.compile(r'[？?；：]'), '，'),              # 问号/分号/冒号=纯停顿
    (re.compile(r'[“”‘’"\']'), ' '),               # 引号=不念
    (re.compile(r'…{1,}|\.{2,}'), '。'),           # 省略号=句停顿
    (re.compile('[\U0001F000-\U0001FAFF\u2190-\u27BF\uFE0F]'), ''),  # emoji=不念
]


def _model_text(text: str):
    """模型文本门：返回净化文本，None=跳过不合成（空串/纯标点/纯符号段）。"""
    t = str(text or '')
    for rx, rep in _MODEL_STRIP_TAGS:
        t = rx.sub(rep, t)
    t = re.sub(r'[^，。]', lambda m: '，' if m.group(0) in ',;:!?~`@#$%^&*+=_|\\<>' else m.group(0), t)  # 残余西文标点=停顿/剥净
    t = re.sub(r'[，。]{2,}', lambda m: m.group(0)[0], t)  # 连续标点=留一个
    t = re.sub(r'\s+', ' ', t)
    t = re.sub(r'^[，。\s]+', '', t).strip()
    if not t:
        return None
    if not re.search(r'[\u4e00-\u9fffA-Za-z0-9]', t):  # ② 纯标点/纯符号段=不合成
        return None
    return t


def _runaway_limit_s(t: str) -> float:
    """跑飞判定阈值（P0③「输出时长远超文本预期」）：~0.35s/字实测上限 ×2.2 + 2.0s 容差
    ——正常句（含慢情绪/停顿）永不触顶；无 EOS 跑飞段（几十秒啸叫）远超即断。"""
    chars = len(re.sub(r'[\s，。]', '', t))
    return chars * 0.35 * 2.2 + 2.0


def _pcm_rms_ok(pcm: bytes) -> bool:
    """整段 PCM16 判哑音（0.01 阈值与 _pocket_synth 逐段口径一致，P2-2 对齐）。"""
    import numpy as np
    if not pcm:
        return False
    a = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0
    return float(np.sqrt(np.mean(np.square(a)))) > 0.01


def _pocket_synth(text: str, voice_name: str) -> bytes:
    import io
    import numpy as np
    import soundfile as sf
    demo, model = _pocket_init()  # 初始化单点（P2-2 双检锁，模型只构造一次）
    state = pocket_state(voice_name)  # 音色库单点：先取状态（自取锁），再进生成锁
    with _POCKET_LOCK:
        t = _pocket_norm(demo, text)
        outs = []
        for piece in demo._split_for_generation(model, t):
            limit_s = _runaway_limit_s(piece)  # P0③ 跑飞判定=按段预期
            a_out = None
            last_err = None
            for _attempt in range(2):  # 段内跑飞=丢弃重试一遍（粒度=段，好段不陪葬）
                try:
                    audio = model.generate_audio(state, piece)  # 无 EOS=KPOCKET 置位下 raise（P0③）
                except Exception as e:  # noqa: BLE001 —— 非 EOS/生成错误=跑飞段
                    last_err = e
                    continue  # 跑飞段整段丢弃（垃圾音绝不外传），重试
                a = audio.detach().cpu().numpy() if hasattr(audio, 'detach') else np.asarray(audio)
                dur = a.size / float(model.sample_rate or 24000)
                if dur > limit_s:  # 时长远超文本预期=跑飞（兜底判据）
                    last_err = RuntimeError('pocket 跑飞: 段 %.1fs > %.1fs 预期' % (dur, limit_s))
                    continue
                # 安静≠坏（2027-01-02「有的字丢了」根修）：0.01 阈值把轻声字/短助词
                # 判哑音→重试→丢段→字丢。只有真空静音（全零）才算哑；轻声段照常收。
                if a.size and not (float(np.max(np.abs(a))) < 1e-6):
                    a_out = a.astype('float32')
                    break
                last_err = RuntimeError('pocket 哑音段')
            if a_out is None:
                if last_err is not None and '跑飞' in str(last_err):
                    raise RuntimeError('pocket 跑飞两遍未恢复: ' + repr(last_err)[:120])
                # 非跑飞的两遍失败（如纯静音）=跳过该段不丢整句（字不丢，宁少一声不删词）
                continue
            outs.append(a_out)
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


def _fix_wav_header(raw: bytes) -> bytes:
    """WAV 头长度归真（2027-01-02 啸叫+不读根修）：流式占位头（data_size=巨值）被
    存进缓存→回放当完整 wav=时长 13.5 小时→播放排期把下句推到 13 小时后（不读）
    +解码错乱（啸叫）。缓存进出口统一重写 RIFF/data 长度为真值（44 字节规范头），
    存量坏件读时自愈。"""
    if len(raw) <= 44 or raw[:4] != b'RIFF' or raw[8:12] != b'WAVE':
        return raw
    real = len(raw) - 44
    try:
        if struct.unpack('<I', raw[40:44])[0] == real and struct.unpack('<I', raw[4:8])[0] == len(raw) - 8:
            return raw  # 头本来就真
    except struct.error:
        return raw
    b = bytearray(raw)
    struct.pack_into('<I', b, 4, len(raw) - 8)
    struct.pack_into('<I', b, 40, real)
    return bytes(b)


def _cache_read(cache_file: str):
    """读缓存：先验 RIFF 魔数（2027-01-01 审查 P1-12：坏/半截缓存毒化=直接回放坏音频），
    不合格=当未命中并删坏件；合格返回 wav 字节（头长度归真=自愈流式占位头坏件）。"""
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
        return _fix_wav_header(raw)
    except OSError:
        return None


def _cache_write(cache_file: str, wav: bytes) -> None:
    """原子落盘（2027-01-01 审查 P1-12）：tmp+os.replace——原地 open('wb') 直写，写一半
    被打断（进程被杀/断电/并发读）=坏缓存毒化后续所有同句请求。写前头长度归真
    （2027-01-02：流式占位头入缓存=回放 13.5 小时假时长）。"""
    try:
        wav = _fix_wav_header(wav)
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

# ── 韵律参数面（2027-01-02 情绪参数管线：文本前端+轻量后处理，Pocket 主链路不动）──
# /synthesize/stream 可选 JSON：{mood,mood_strength,speed,pitch,energy,pause_scale,
# tail,emphasis}——不传=原行为零开销（首句默认参数不阻塞首音）。
PROSODY_REQ_KEYS = ('mood', 'mood_strength', 'speed', 'pitch', 'energy', 'pause_scale', 'tail', 'emphasis')


def prosody_params_from(req) -> dict | None:
    """ttsd 请求 JSON → 韵律参数子集（不传/全空=None=原行为）。
    直传键 + 情绪元数据链路的 mood（名字或 PetMoodParams dict）/prosody（{rate,pitch,
    volume}）一并透传——resolve_params 两态同锅收敛（显式直传键最高优先）。"""
    if not isinstance(req, dict):
        return None
    p = {k: req[k] for k in PROSODY_REQ_KEYS if req.get(k) not in (None, '')}
    if isinstance(req.get('prosody'), dict) and req['prosody']:
        p['prosody'] = req['prosody']
    return p or None


def _prosody_for(params):
    """参数→规范韵律（None=中性/原行为）；解析失败=原行为兜底不拦出声。"""
    if not params:
        return None
    try:
        from prosody import resolve_params
        return resolve_params(params)
    except Exception as e:  # noqa: BLE001
        print('韵律参数解析失败（原行为兜底）: ' + repr(e)[:120], file=sys.stderr)
        return None


def _prosody_sig(p) -> str:
    if not p:
        return ''
    try:
        from prosody import params_sig
        return params_sig(p)
    except Exception:  # noqa: BLE001
        return ''


def _apply_prosody_wav(wav: bytes, p: dict) -> bytes:
    """整段 wav 后处理（非流式路径）：一次解码进 numpy→prosody 链→一次编码回 wav
    （禁多轮编解码/反复重采样）。"""
    import io
    import numpy as np
    import soundfile as sf
    from prosody import process_pcm
    data, sr = sf.read(io.BytesIO(wav), dtype='float32', always_2d=True)
    mono = data.mean(axis=1)
    pcm = (np.clip(mono, -1.0, 1.0) * 32767.0).astype('<i2').tobytes()
    out = process_pcm(pcm, int(sr), p)
    a = np.frombuffer(out, dtype='<i2').astype(np.float32) / 32768.0
    buf = io.BytesIO()
    sf.write(buf, a, int(sr), format='WAV', subtype='PCM_16')
    return buf.getvalue()


def _cache_id(voice_name: str, text: str, params_sig: str = '') -> str:
    """缓存键：normalize(text)（全半角/空白归一）+声线+引擎名+音色指纹+模型版本 → sha1 前 24 位。
    音色指纹（2027-01-02）：pocket 音色库成员带参考 wav 的 mtime+size，换/删音色=旧缓存失效。
    参数指纹（2027-01-02 情绪参数管线）：韵律参数并入键——参数句不串普通句缓存；
    空指纹=与旧键完全一致（零迁移，不作废旧缓存）。"""
    import hashlib
    import unicodedata
    norm = ' '.join(unicodedata.normalize('NFKC', text).split())
    engine = _voice_engine(voice_name)
    parts = [norm, voice_name, engine, _voice_sig(voice_name), MODEL_VERSION]
    if params_sig:
        parts.append(params_sig)
    return hashlib.sha1('\u0000'.join(parts).encode('utf-8')).hexdigest()[:24]


def _cache_get(voice_name: str, text: str, params_sig: str = ''):
    """缓存读单点（P2-1）：坏件/半截件由 _cache_read 当未命中处理（P1-12）。"""
    return _cache_read(os.path.join(MODELS, 'cache', _cache_id(voice_name, text, params_sig) + '.wav'))


def _cache_put(voice_name: str, text: str, wav: bytes, params_sig: str = '') -> None:
    """缓存写单点（P2-1）：原子落盘（P1-12）+ 写后 LRU 治量（500MB 上限）。"""
    _cache_write(os.path.join(MODELS, 'cache', _cache_id(voice_name, text, params_sig) + '.wav'), wav)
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


def synthesize_stream(text: str, voice_name: str, params: dict | None = None, use_cache: bool = True):
    """流式合成（2026-12-29 首声提速主刀）：yield (pcm_bytes, sample_rate)。
    pocket=generate_audio_stream 真逐块（首帧实测 0.105s，整段 0.53s）；其余引擎
    整段合成后切块 yield（行为兼容，路由/客户端无需感知引擎差异）。

    韵律参数（2027-01-02 情绪参数管线）：params=可选 {mood,mood_strength,speed,pitch,
    energy,pause_scale,tail,emphasis}，不传/全中性=原行为零开销（首句默认参数不阻塞
    首音）；参数句挂 prosody.apply_stream 轻量后处理（一桶前瞻+句尾变调+尾帧静音，
    幅度限幅见 prosody.CAPS）。一句一参数：块间不切参数（一次请求一套）。
    use_cache=False=跳过缓存读写（A/B 实测用，防命中把数字测成 0ms）。"""
    p = _prosody_for(params)
    sig = _prosody_sig(p)
    gated = _model_text(text)  # P0①②：标记/符号剥净+空文本/纯标点段跳过
    if gated is None:
        return  # ② 纯标点段=不合成（pocket 失控温床，跳过=静音不啸叫）
    text = gated
    raw = _cache_get(voice_name, text, sig) if use_cache else None  # 读侧验 RIFF 魔数（P1-12）：坏缓存=当未命中重算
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
    prof = _profile(voice_name)  # 声线档解析（2027-01-02：含 pocket:<name> 音色库动态档）
    if prof.get('engine') == 'pocket':
        import io
        import numpy as np
        import soundfile as sf
        parts = []
        sr0 = 24000
        done = False
        stat: dict = {}  # P2-2：_pocket_stream 哑音重试标记（重试拼接件不回填缓存）
        try:
            src = _pocket_stream(text, voice_name, stat)
            if p is not None:
                from prosody import apply_stream  # 延迟导入：无参数路径零开销
                src = apply_stream(src, p)
            for pcm, sr in src:
                parts.append(pcm)
                sr0 = sr
                yield pcm, sr
            done = True
        except RuntimeError as e:  # noqa: BLE001 —— 跑飞两遍未恢复=整段已丢弃（P0③），走降级链禁哑巴
            print('pocket 跑飞降级: ' + repr(e)[:120], file=sys.stderr)
        finally:
            # 回填缓存放 try/finally（2027-01-01 审查 P1-12）：原写在 yield 循环之后=
            # 消费方中途弃单（GeneratorExit，如客户端断开）时同句永不回填、每次重算。
            # 仅合成完整才落缓存（半截音频落盘=坏缓存毒化），落盘走 tmp+os.replace 原子写；
            # 出过哑音重试的拼接件（静音+补正）不落盘（P2-2），下次重算干净件。
            if done and parts and not stat.get('retried') and use_cache:
                try:
                    amp = np.frombuffer(b''.join(parts), dtype='<i2').astype(np.float32) / 32768.0
                    buf = io.BytesIO()
                    sf.write(buf, amp, sr0, format='WAV', subtype='PCM_16')
                    _cache_put(voice_name, text, buf.getvalue(), sig)  # 单点写+LRU 治量（P2-1）
                except Exception:  # noqa: BLE001 —— 缓存写失败不影响出声
                    pass
        if done:
            return
        # 跑飞降级（P0③）：pocket 两遍都废=落 kokoro/espeak 整段兜底（synthesize 内部
        # 同口径文本门+降级链；pocket 在里面再试一遍仍废即继续降，最终禁哑巴）。
    wav = synthesize(text, voice_name, params, use_cache)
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


def _pocket_stream(text: str, voice_name: str, stat: dict | None = None):
    """pocket 流式：按生成段校验后出声（2027-01-02 P0③ 整段丢弃语义）。

    ⚠️ P0 后改「先校验后 yield」：跑飞判据（无 EOS/时长远超文本预期）到段尾才成立，
    垃圾音绝不 yield 出去（用户令「绝不把垃圾音 yield 出去」），代价=首音从首帧 ~0.1s
    退到首段合成完（排队预取吃掉回合中段成本）。
    校验/丢弃粒度=分段（demo._split_for_generation 的 piece=一次生成）：跑飞段只废
    自己、只重试自己，好段照常出声——200 字长句不再一段跑飞整句重来。
    校验口径：无 EOS=KPOCKET_TTS_ERROR_WITHOUT_EOS=1 下 generate 直接 raise；输出时长
    >_runaway_limit_s(piece)=跑飞兜底判据（stop 事件即时断掉失控生成）；整段 RMS 过低
    =哑音（P2-2 口径）。段内两遍都废=抛错——上层降级 kokoro/espeak（禁哑巴）。"""
    demo, model = _pocket_init()  # 初始化单点（P2-2 双检锁，模型只构造一次）
    state = pocket_state(voice_name)  # 音色库单点：先取状态（自取锁），再进生成锁
    with _POCKET_LOCK:
        t = _pocket_norm(demo, text)
        sr = model.sample_rate
        sr = int(sr() if callable(sr) else sr)
        for piece in demo._split_for_generation(model, t):
            limit_s = _runaway_limit_s(piece)  # 跑飞判定=按段预期（P0③「远超文本预期」）
            out = []
            last_err = None
            yielded = False  # 本段是否已实时出过声（出过=禁重试防同段播两遍）
            for _attempt in range(2):  # 段内跑飞/哑音=丢弃重试一遍，仍废=整句抛错走降级
                out = []
                secs = 0.0
                bad = None
                hold = None  # 留 1 块后手（2027-01-02 真流式回归）：实时出声仅押后一块，
                stop_ev = __import__('threading').Event()  # 跑飞丢后手=垃圾最多漏 ~0.05s
                gen = model.generate_audio_stream(state, piece, stop=stop_ev)
                try:
                    for chunk in gen:
                        pcm = _pcm16(chunk)
                        if not pcm:
                            continue
                        out.append(pcm)
                        secs += len(pcm) / 2.0 / sr
                        if hold is not None:
                            yield hold, sr  # 实时出声（首音=首块生成，不再等整段校验）
                            yielded = True
                        hold = pcm
                        if secs > limit_s:  # 时长远超文本预期=跑飞（P0③ 兜底判据）
                            bad = 'runaway'
                            hold = None  # 后手=垃圾丢弃
                            break
                except Exception as e:  # noqa: BLE001 —— 无 EOS/生成错误=跑飞段（P0③ 判据一）
                    last_err = e
                    bad = 'runaway'
                    hold = None
                finally:
                    stop_ev.set()  # 断掉失控生成（不等 max_gen_len 烧完 CPU）
                    try:
                        gen.close()
                    except Exception:  # noqa: BLE001
                        pass
                if bad is None and out:
                    # 安静≠坏（2027-01-02「有的字丢了」根修②）：轻声段照收，只有全零才弃。
                    import numpy as _np
                    _arr = _np.frombuffer(b''.join(out), dtype='<i2')
                    if _arr.size and float(_np.max(_np.abs(_arr))) < 1e-6:
                        bad = 'mute'
                if bad is None:
                    if hold is not None:
                        yield hold, sr  # 尾块 flush（实时路径只剩后手一块未出）
                    break
                out = []  # 跑飞/真静音段整段丢弃（P0③：垃圾音绝不 yield 出去）
                if stat is not None:
                    stat['retried'] = True  # 重试拼接件不回填缓存（P2-2 口径）
                if yielded:
                    break  # 已实时出过声=不重试（重试=同段播两遍）
            if not out:
                if last_err is not None:
                    raise RuntimeError('pocket 跑飞两遍未恢复: ' + repr(last_err)[:120])
                continue  # 真静音段=跳过不丢整句（字不丢）


def synthesize(text: str, voice_name: str, params: dict | None = None, use_cache: bool = True) -> bytes:
    """唯一合成入口：声线档(theresa) → melo → kokoro → espeak-ng 四级。返回 wav 字节。
    params/use_cache（2027-01-02 情绪参数管线）：可选韵律参数走轻量后处理（不传=原行为），
    参数指纹并入缓存键（参数句不串普通句缓存）。"""
    # 台词缓存进合成入口（2026-12-27）：此前缓存只在 CLI main()，ttsd 直调本函数=缓存
    # 白建、重复台词每次 5-10s 重算。常见台词（问候/应答/固定句）命中即 0ms。
    # 读写走 _cache_get/_cache_put 单点（P2-1）：键含 normalize(text)+引擎名+模型版本。
    p = _prosody_for(params)
    sig = _prosody_sig(p)
    gated = _model_text(text)  # P0①②：标记/符号剥净+空文本/纯标点段跳过
    if gated is None:
        return b''  # ② 纯标点段=不合成（pocket 失控温床，跳过=静音不啸叫）
    text = gated
    raw = _cache_get(voice_name, text, sig) if use_cache else None  # 读侧验 RIFF（P1-12）：坏缓存=当未命中重算
    if raw:
        return raw
    prof = _profile(voice_name)  # 默认=Pocket 低延迟（2026-12-28）；pocket:<name>=音色库动态档
    wav = None
    if _has_cjk(text):
        try:
            if prof.get('engine') == 'pocket':
                wav = _pocket_synth(text, voice_name)  # 低延迟主引擎（音色库多音色，状态常驻缓存）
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
    if p is not None:
        try:
            wav = _apply_prosody_wav(wav, p)  # 轻量后处理（一次解码→numpy→一次编码）
        except Exception as e:  # noqa: BLE001 —— 后处理失败=原声兜底，不拦出声
            print('韵律后处理失败（原声兜底）: ' + repr(e)[:120], file=sys.stderr)
    if use_cache:
        _cache_put(voice_name, text, wav, sig)  # 原子落盘（P1-12）+LRU 治量（P2-1 单点）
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