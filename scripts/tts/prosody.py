#!/usr/bin/env python3
# prosody.py — 韵律参数轻量后处理（2027-01-02 情绪参数管线 2/2）。
#
# 铁律：Pocket 主链路（generate_audio_stream 原样出块）不动，首音 0.08-0.11s/RTF 0.70
# 是生命线——本模块只对 PCM 做 numpy 向量化后处理，且仅当请求携带参数时才挂载
# （不传参数=原行为零开销；首句默认参数=零前瞻零延迟，见 apply_stream 一桶前瞻注释）。
# 幅度保守（用户拍板）：语速 ±10%、音高 ±5%、能量 ±10%、停顿 0.8-1.3——CAPS 再钳一次。
#
# 处理链（单次解码进 numpy，禁多轮编解码/反复重采样）：
#   句尾 3-5 字轻微变调（末桶上 ≤4% 升/降斜坡，时长保持）→ 流式线性变调（np.interp，
#   跨块相位连续）→ 流式 WSOLA 变速（保音高，分段变速、块间单实例连续）→ RMS 能量
#   ±10%（削顶保护）→ 尾帧补静音（按 pause_scale；tail=trailing 拖长）。
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MOODS_FILE = os.path.join(HERE, 'moods.yaml')

# 幅度铁律（2027-01-02 用户拍板）：无论配置/请求写多大，出口一律钳回这里。
CAPS = {
    'speed': (0.90, 1.10),
    'pitch': (0.95, 1.05),
    'energy': (0.90, 1.10),
    'pause_scale': (0.80, 1.30),
}
TAILS = ('rising', 'falling', 'flat', 'trailing')
TAIL_PITCH = {'rising': 1.035, 'falling': 0.965, 'trailing': 1.02, 'flat': 1.0}
DEFAULT_STRENGTH = 0.7
REQ_KEYS = ('mood', 'mood_strength', 'speed', 'pitch', 'energy', 'pause_scale', 'tail', 'emphasis')

_MOODS = None


def load_moods() -> dict:
    """moods.yaml 读取（PyYAML 在 venv 内可用；失败=空表=中性参数兜底，不拦出声）。"""
    global _MOODS
    if _MOODS is not None:
        return _MOODS
    try:
        import yaml
        with open(MOODS_FILE, 'r', encoding='utf-8') as f:
            data = yaml.safe_load(f) or {}
        _MOODS = {str(k): dict(v or {}) for k, v in data.items() if isinstance(v, dict)}
    except Exception as e:  # noqa: BLE001
        print('moods.yaml 读取失败（中性参数兜底）: ' + repr(e)[:120], file=sys.stderr)
        _MOODS = {}
    return _MOODS


def _clamp(key: str, v: float) -> float:
    lo, hi = CAPS[key]
    return float(min(hi, max(lo, v)))


def resolve_params(raw) -> dict | None:
    """请求参数 → 规范参数（None=全中性=原行为）。

    两路参数面同锅收敛（2027-01-02）：本参数面直传键 {mood,mood_strength,speed,pitch,
    energy,pause_scale,tail,emphasis}（最高优先）+ 情绪元数据链路同款键（mood=PetMoodParams
    dict、prosody={rate,pitch,volume} 显式语音键——rate→speed、volume→energy 映射，
    口径与 pet-mood.mergeVoiceParams 一致：显式键优先、mood 推导只补缺口）。
    mood+mood_strength 先按 moods.yaml 展开（偏差 ×strength）；emphasis=轻量强调
    （能量 +6%、语速 -2%，仍走限幅）。
    """
    if not isinstance(raw, dict) or not raw:
        return None
    # mood 两态：情绪名字符串（本面）或情绪元数据 dict（sibling 情绪链路 PetMoodParams）
    mood_raw = raw.get('mood')
    mood_meta = mood_raw if isinstance(mood_raw, dict) else {}
    mood = str(mood_meta.get('mood') if mood_meta else (mood_raw or '')).strip()
    strength_raw = raw.get('mood_strength')
    if strength_raw in (None, ''):
        strength_raw = mood_meta.get('mood_strength') if mood_meta else None
    try:
        strength = float(strength_raw)
    except (TypeError, ValueError):
        strength = DEFAULT_STRENGTH
    strength = min(1.0, max(0.0, strength))
    base = load_moods().get(mood) or {}
    voice = raw.get('prosody') if isinstance(raw.get('prosody'), dict) else {}
    voice_key = {'speed': 'rate', 'pitch': 'pitch', 'energy': 'volume'}

    def pick(key: str, default: float = 1.0) -> float:
        b = float(base.get(key, default))
        v = 1.0 + (b - 1.0) * strength  # 情绪偏差按强度缩放（保守）
        vk = voice_key.get(key)  # legacy 语音键只有 rate/pitch/volume 三键
        rv = voice.get(vk) if vk else None  # sibling 显式语音键（rate/pitch/volume）覆盖推导
        if rv not in (None, ''):
            try:
                v = float(rv)
            except (TypeError, ValueError):
                pass
        rv = raw.get(key)  # 本参数面直传键=最终值，不与情绪叠加
        if rv not in (None, ''):
            try:
                v = float(rv)
            except (TypeError, ValueError):
                pass
        return _clamp(key, v)

    tail = str(raw.get('tail') or '').strip()
    if tail not in TAILS:
        tail = str(base.get('tail_bias') or 'flat').strip()
        if tail not in TAILS:
            tail = 'flat'
    emphasis = str(raw.get('emphasis')).lower() in ('1', 'true', 'yes', 'on') if raw.get('emphasis') is not None else False

    p = {
        'speed': pick('speed'),
        'pitch': pick('pitch'),
        'energy': pick('energy'),
        'pause_scale': pick('pause_scale'),
        'tail': tail,
        'emphasis': emphasis,
        'mood': mood,
        'strength': strength,
    }
    if emphasis:
        p['energy'] = _clamp('energy', p['energy'] * 1.06)  # ！→exclaim+能量（±10% 限幅内）
        p['speed'] = _clamp('speed', p['speed'] * 0.98)
    neutral = (abs(p['speed'] - 1.0) < 1e-6 and abs(p['pitch'] - 1.0) < 1e-6
               and abs(p['energy'] - 1.0) < 1e-6 and abs(p['pause_scale'] - 1.0) < 1e-6
               and p['tail'] == 'flat' and not p['emphasis'])
    return None if neutral else p


def params_sig(p) -> str:
    """参数指纹（并入台词缓存键）：None/中性=空串=与旧缓存键完全一致（零迁移）。"""
    if not p:
        return ''
    return 'p1:%(speed).3f-%(pitch).3f-%(energy).3f-%(pause_scale).3f-%(tail)s-%(emphasis)d' % {
        'speed': p['speed'], 'pitch': p['pitch'], 'energy': p['energy'],
        'pause_scale': p['pause_scale'], 'tail': p['tail'], 'emphasis': 1 if p['emphasis'] else 0,
    }


# ── 流式变调（线性插值重采样，一次插值、跨块相位连续）────────────────────────
class _PitchStream:
    """音高 ×p（时长 ÷p）：输出样本 j 取输入 j*p 处插值，块间共用全局游标不裂相。"""

    def __init__(self, p: float):
        self.p = float(p)
        self.in_pos = 0.0    # 已消费输入全局坐标
        self.out_pos = 0.0   # 下一输出样本对应的输入全局坐标
        self.hist = np.zeros(2, dtype=np.float32)  # 前块尾 2 样本（跨界插值）
        self.hist_start = -2.0

    def feed(self, x: np.ndarray) -> np.ndarray:
        x = np.asarray(x, dtype=np.float32)
        if abs(self.p - 1.0) < 0.002:  # 中性=直通（零拷贝快路径）
            self.in_pos += x.size
            self.out_pos += x.size
            return x
        base = self.in_pos - self.hist.size
        buf = np.concatenate([self.hist, x]) if self.hist.size else x
        end = self.in_pos + x.size
        if self.out_pos >= end - 1e-9:
            self.in_pos = end
            self.hist = buf[-2:].copy() if buf.size >= 2 else buf.copy()
            return np.zeros(0, dtype=np.float32)
        m = int(np.ceil((end - self.out_pos) / self.p)) + 1
        coords = self.out_pos + np.arange(m, dtype=np.float64) * self.p
        coords = coords[coords < end]
        if coords.size == 0:
            self.in_pos = end
            self.hist = buf[-2:].copy() if buf.size >= 2 else buf.copy()
            return np.zeros(0, dtype=np.float32)
        y = np.interp(coords - base, np.arange(buf.size, dtype=np.float64), buf).astype(np.float32)
        self.out_pos = float(coords[-1] + self.p)
        self.in_pos = end
        self.hist = buf[-2:].copy() if buf.size >= 2 else buf.copy()
        return y


# ── 流式 WSOLA 变速（保音高；分段变速、块间单实例连续）─────────────────────────
class _StretchStream:
    """时长比 st（输出/输入）的 WSOLA：固定合成跳距、分析跳距=hop_s/st，逐帧互相关
    对齐防相位撕裂；单实例跨块喂入，块间无缝（喂块=增量入缓冲，不重头处理）。"""

    def __init__(self, st: float, frame: int = 1024, hop_s: int = 256, search: int = 96):
        self.st = float(st)
        self.frame = frame
        self.hop_s = hop_s
        self.search = search
        self.win = np.hanning(frame).astype(np.float32)
        self.buf = np.zeros(0, dtype=np.float32)   # 输入缓存（全局坐标=下标）
        self.next_a = 0.0                          # 下一分析帧的 buf 内坐标
        self.prev = None                           # 上一分析帧（未加窗）
        self.out = np.zeros(0, dtype=np.float32)   # 输出累积（窗叠加）
        self.norm = np.zeros(0, dtype=np.float32)  # 窗和（OLA 归一：叠加窗和恒 2，不除=响度翻倍）
        self.emit_pos = 0.0                        # 已发射输出长度
        self.frames = 0
        self.real_in = 0                           # 真实输入样本数（冲刷补零不计）
        self.drained = False

    def _place(self, frame: np.ndarray):
        pos_s = self.frames * self.hop_s
        end = int(pos_s + self.frame)
        if end > self.out.size:
            grow = end - self.out.size
            self.out = np.concatenate([self.out, np.zeros(grow, dtype=np.float32)])
            self.norm = np.concatenate([self.norm, np.zeros(grow, dtype=np.float32)])
        self.out[int(pos_s):end] += frame * self.win
        self.norm[int(pos_s):end] += self.win
        self.frames += 1

    def _emit(self, upto: float) -> np.ndarray:
        if upto <= self.emit_pos:
            return np.zeros(0, dtype=np.float32)
        lo, hi = int(self.emit_pos), int(upto)
        seg = self.out[lo:hi] / np.maximum(self.norm[lo:hi], 1e-6)
        self.emit_pos = float(hi)
        return seg

    def _pump(self):
        """抽帧→对齐→叠放（不发射）：喂入与冲刷共用同一段逻辑。"""
        while self.next_a + self.frame <= self.buf.size:
            a = self.next_a
            delta = 0
            if self.prev is not None:
                # 逐移位点积对齐（±96=193 次 dot(768)：numpy 内核，每帧微秒级）
                ov = self.frame - self.hop_s
                target = self.prev[self.hop_s:] * self.win[self.hop_s:]
                lo = int(a) - self.search
                hi = int(a) + self.search
                if lo >= 0 and hi + self.frame <= self.buf.size:
                    scores = np.empty(hi - lo + 1, dtype=np.float32)
                    for k, pos in enumerate(range(lo, hi + 1)):
                        cand = self.buf[pos:pos + ov] * self.win[:ov]
                        scores[k] = float(np.dot(cand, target))
                    delta = int(np.argmax(scores)) + lo - int(a)
            pos = int(a) + delta
            frame = self.buf[pos:pos + self.frame].copy()
            if frame.size < self.frame:
                frame = np.concatenate([frame, np.zeros(self.frame - frame.size, dtype=np.float32)])
            self.prev = frame
            self._place(frame)
            self.next_a = a + self.hop_a

    def feed(self, x: np.ndarray) -> np.ndarray:
        x = np.asarray(x, dtype=np.float32)
        self.real_in += x.size
        if abs(self.st - 1.0) < 0.002:  # 中性=直通
            return x
        if x.size:
            self.buf = np.concatenate([self.buf, x])
        self._pump()
        # 发射已定稿区间：下一帧起点之前不再被覆盖
        return self._emit(self.frames * self.hop_s)

    @property
    def hop_a(self) -> float:
        return self.hop_s / self.st

    def flush(self) -> np.ndarray:
        if abs(self.st - 1.0) < 0.002 or self.drained:
            return np.zeros(0, dtype=np.float32)
        self.drained = True
        expect = int(round(self.real_in * self.st))  # 补零前定口径：总输出=真实输入×时长比
        self.buf = np.concatenate([self.buf, np.zeros(self.frame * 2, dtype=np.float32)])
        self._pump()  # 补零让末帧窗函数收尾（补零帧不进时长口径，发射处截齐）
        upto = max(self.emit_pos, min(float(self.out.size), float(expect)))
        seg = self._emit(upto)
        return seg if seg.size else np.zeros(0, dtype=np.float32)


def _tail_ramp(x: np.ndarray, sr: int, target: float) -> np.ndarray:
    """句尾最后 3-5 字轻微变调（≤4%）：末段 ~0.45s 内音高比 1→target 平滑斜坡，
    累积位置映射保持时长不变（单次 np.interp，禁多轮重采样）；边界 8ms 交叉淡化。"""
    n = x.size
    w = min(n, int(sr * 0.45))
    if w < int(sr * 0.08) or abs(target - 1.0) < 0.002:
        return x
    seg = x[-w:]
    rates = np.linspace(1.0, target, w, dtype=np.float64)
    pos = np.cumsum(1.0 / rates)
    pos = pos / pos[-1] * (w - 1)  # 时长保持
    seg2 = np.interp(pos, np.arange(w, dtype=np.float64), seg).astype(np.float32)
    f = min(int(sr * 0.008), w // 4)
    if f > 1:
        seg2[:f] = seg2[:f] * np.linspace(0, 1, f, dtype=np.float32) + seg[:f] * np.linspace(1, 0, f, dtype=np.float32)
    out = x.copy()
    out[-w:] = seg2
    return out


class _UtteranceDSP:
    """一句一参数（块间不切参数）：变调→WSOLA 变速→能量→（末桶）尾帧静音。"""

    def __init__(self, p: dict, sr: int):
        self.p = p
        self.sr = int(sr)
        self.pitch = _PitchStream(p['pitch'])
        self.stretch = _StretchStream(p['pitch'] / p['speed'])  # 音高 ÷p 后时长 ×p/v 回到 1/v
        self.energy = float(p['energy'])

    def feed(self, pcm: bytes, last: bool = False) -> list:
        x = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0 if pcm else np.zeros(0, dtype=np.float32)
        if last and x.size and self.p['tail'] != 'flat':
            x = _tail_ramp(x, self.sr, TAIL_PITCH[self.p['tail']])
        y = self.stretch.feed(self.pitch.feed(x))
        outs = [y]
        if last:
            outs.append(self.stretch.flush())
        chunks = []
        for arr in outs:
            if arr is None or arr.size == 0:
                continue
            arr = arr * self.energy
            peak = float(np.max(np.abs(arr))) if arr.size else 0.0
            if peak > 0.98:  # 削顶保护：超限整体回落，不做多轮归一
                arr = arr * (0.98 / peak)
            chunks.append((np.clip(arr, -1.0, 1.0) * 32767.0).astype('<i2').tobytes())
        if last:
            chunks.append(self.tail_silence())
        return [c for c in chunks if c]

    def tail_silence(self) -> bytes:
        """按 pause_scale 尾帧补静音（0.10s 基准；tail=trailing 拖长 +0.22s；总长 ≤0.7s）。"""
        dur = 0.10 * float(self.p['pause_scale'])
        if self.p['tail'] == 'trailing':
            dur += 0.22
        dur = min(0.7, dur)
        n = int(self.sr * dur)
        return (np.zeros(n, dtype='<i2')).tobytes() if n > 0 else b''


def apply_stream(chunks, p: dict):
    """(pcm, sr) 流 → 后处理流（同形状）。

    一桶前瞻：首桶不直发、等下一桶确认不是末桶才放行（约 +1 桶生成时间 RTF×桶长），
    末桶因此可做句尾变调+冲刷——单桶短句也能收口。代价只落在带参数的句子上：
    首句默认参数（不传=原行为）走原路零前瞻零延迟，首音生命线不动；后续句的合成与
    上一条播放重叠（预取），前瞻成本被播放吃掉。
    """
    it = iter(chunks)
    first = next(it, None)
    if first is None:
        return
    dsp = _UtteranceDSP(p, first[1])
    prev = first
    for cur in it:
        for out in dsp.feed(prev[0]):
            yield out, dsp.sr
        prev = cur
    for out in dsp.feed(prev[0], last=True):
        yield out, dsp.sr


def process_pcm(pcm: bytes, sr: int, p: dict) -> bytes:
    """整段后处理（非流式路径/一次性合成用）：同一条链一把过。"""
    dsp = _UtteranceDSP(p, sr)
    return b''.join(dsp.feed(pcm, last=True))
