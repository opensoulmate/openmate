#!/usr/bin/env python3
"""OpenMate 常驻 TTS 合成服务（2026-12-27 架构清单「独立 TTS Worker」）。

模型加载一次常驻内存，后续请求亚秒~秒级回音（此前每句冷启动 325MB 模型=大延迟根因）。
仅监听 127.0.0.1（默认 61850），纯本机服务零外发。

  GET  /health            -> {"ok": true, "voices": [...]}
  GET  /voices            -> {"ok": true, "voices": [{id,label,custom}]}   （音色库：预制+自定义）
  GET  /preview?voice=x   -> audio/wav（固定试听句，选音色前先听声）
  POST /voice             -> 裸 wav body 5-30s → {"ok": true, "voice": "pocket:custom-<id>"}
  DELETE /voice?name=x    -> 删自定义音色（仅 custom-*）{"ok": true}
  POST /synthesize        -> {"text": "...", "voice": "melo"} -> {"ok": true, "dataUrl": "data:audio/wav;base64,..."}

按端口占用单实例：已被占用时直接退出（由 route.ts 按需拉起）。
"""
import base64
import re
import struct
import json
import os
import socket
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import synth  # noqa: E402  —— 复用同一合成实现，模型随首个请求常驻

PORT = int(os.environ.get('OPENPET_TTS_PORT', '61850'))

# ── 情绪/韵律参数（2027-01-02 情绪进语音链，今天清单 2/2：与上一路 prosody 字段合并）──
# 请求两种形态并存（旧调用零破坏）：
#   · 平铺（上一路 prosody 字段）：{mood:'happy', mood_strength, speed, pitch, energy,
#     pause_scale, tail, emphasis} → synth.prosody_params_from 原样解析；
#   · 结构化（soulmate 情绪元数据，随 say 队列信封 mood 字段）：mood={mood, mood_strength,
#     emphasis_words[], pause_after[], tail, breath} + prosody=平铺显式键——本层摊平合并
#     （显式 prosody 覆盖推导，mergeVoiceParams 同口径）后走同一解析。
# 强度阈值（用户拍板）：<0.3 不调参数（只留 tail/停顿事件——tail 语调与 pause_after/语气词
# 文本整形照走）；0.3-0.7 保守幅度（偏差×强度）；>0.7 也只到保守上限（mood_strength 截 0.7，
# 幅度出口由 prosody.CAPS 再钳）。语音参数到达 ttsd 日志=冒烟验收点（_mood_log）。
MOOD_LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ttsd-params.log')
_TAIL_BIAS = ('rising', 'falling', 'flat', 'trailing')
_PAUSE_CHARS = '，。！？…、；：,.!?;:'
_BREATH_PAUSE = {'light': 1.15, '轻': 1.15, 'deep': 1.3, '深': 1.3}


def _mood_log(line: str) -> None:
    """语音参数日志：stdout（进程被 spawn 丢 stdio 时）+ 文件（冒烟/事后核验真源）。"""
    print('[ttsd] ' + line, flush=True)
    try:
        with open(MOOD_LOG, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except OSError:
        pass


def _merge_req(req: dict) -> tuple[dict, dict | None]:
    """结构化 mood 元数据摊平合并进请求（prosody 显式键优先）；平铺旧调用原样直通。"""
    flat = dict(req)
    mood = req.get('mood') if isinstance(req.get('mood'), dict) else None
    prosody = req.get('prosody') if isinstance(req.get('prosody'), dict) else None
    if mood is not None:
        flat.pop('mood', None)  # 结构化对象不进平铺解析（摊平后以字符串 mood 进）
        try:
            s = float(mood.get('mood_strength') or 0.0)
        except (TypeError, ValueError):
            s = 0.0
        if s >= 0.3:  # <0.3 不调参数（只留 tail/停顿事件）
            flat['mood'] = str(mood.get('mood') or '')
            flat['mood_strength'] = min(s, 0.7)  # >0.7 也只到保守上限
            if mood.get('emphasis_words'):
                flat['emphasis'] = True
            tail = str(mood.get('tail') or '').strip()
            if tail in _TAIL_BIAS:
                flat['tail'] = tail
            breath = str(mood.get('breath') or '').strip().lower()
            if breath in _BREATH_PAUSE:
                flat['pause_scale'] = _BREATH_PAUSE[breath]
    if prosody:
        flat.update(prosody)  # 显式 prosody 键=最终值（与上一路字段合并口径）
        # 韵律事件形态（上一路 ProsodyEvent：标点语调线索）→ 平铺键映射（pet-mood 镜像）：
        # tail 直取（同枚举）；exclaim→emphasis；ellipsis→pause_scale 上调（拖音）；
        # pauses=播放层气口不进合成参数（prosody_params_from 只认平铺键，多余键忽略）。
        if prosody.get('exclaim'):
            flat['emphasis'] = True
        if prosody.get('ellipsis'):
            try:
                flat['pause_scale'] = max(float(flat.get('pause_scale') or 1.0), 1.15)
            except (TypeError, ValueError):
                flat['pause_scale'] = 1.15
    return flat, mood


def _shape_text(text: str, mood: dict | None) -> str:
    """tail/停顿事件（阈下也保留，用户拍板）：强调词前置短停顿、pause_after 后补停顿、
    tail 非语调枚举值=句尾语气词追加（rising/falling/flat/trailing 是语调参数，不进文本）。"""
    if not isinstance(mood, dict):
        return text
    t = text
    for w in [x for x in (mood.get('emphasis_words') or []) if x][:2]:
        i = t.find(w)
        if i > 0 and t[i - 1] not in _PAUSE_CHARS:
            t = t[:i] + '，' + t[i:]
    for tok in [x for x in (mood.get('pause_after') or []) if x][:3]:
        idx = 0
        while True:
            i = t.find(tok, idx)
            if i < 0:
                break
            j = i + len(tok)
            if j >= len(t) or t[j] not in _PAUSE_CHARS:
                t = t[:j] + '，' + t[j:]
            idx = j + 1
    tail = str(mood.get('tail') or '').strip()
    if tail and tail != '-' and tail not in _TAIL_BIAS:
        core = t.rstrip()
        m = re.search(r'([。！？…!?]*)$', core)
        punct = m.group(1) if m else ''
        head = core[: len(core) - len(punct)] if punct else core
        if not head.endswith(tail):
            t = head + tail + punct
    return t


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # noqa: ANN002 —— 静音访问日志
        pass

    def _json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('content-type', 'application/json; charset=utf-8')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith('/health'):
            self._json({'ok': True, 'voices': list(synth.PROFILES.keys())})
        elif self.path.startswith('/voices'):
            # 音色库清单（2027-01-02）：PROFILES 静态档+voices/ 目录（预制/自定义同库）
            self._json({'ok': True, 'voices': synth.list_voices()})
        elif self.path.startswith('/preview'):
            # 试听（2027-01-02）：固定试听句合成整段 wav 直出，选音色前可听
            q = parse_qs(urlparse(self.path).query)
            voice = (q.get('voice') or ['pocket'])[0]
            try:
                wav = synth.preview_wav(voice)
                self.send_response(200)
                self.send_header('Content-Type', 'audio/wav')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('content-length', str(len(wav)))
                self.end_headers()
                self.wfile.write(wav)
            except Exception as e:  # noqa: BLE001 —— 单句失败不拖垮服务
                self._json({'ok': False, 'error': repr(e)[:200]}, 500)
        else:
            self._json({'ok': False, 'error': 'not found'}, 404)

    def do_DELETE(self):
        if self.path.startswith('/voice'):
            q = parse_qs(urlparse(self.path).query)
            name = (q.get('name') or [''])[0]
            if synth.delete_custom_voice(name):
                self._json({'ok': True})
            else:
                self._json({'ok': False, 'error': '只允许删除 custom-* 自定义音色'}, 400)
        else:
            self._json({'ok': False, 'error': 'not found'}, 404)

    def do_POST(self):
        if self.path.startswith('/voice'):
            # 自定义音色入库（2027-01-02）：裸 wav body →校验（5-30s/8k-48k/有声）→
            # 存 voices/custom-<id>.wav→即编音色状态→回 {voice:'pocket:custom-<id>'}
            length = int(self.headers.get('content-length', 0))
            data = self.rfile.read(length)
            try:
                vid = synth.add_custom_voice(data)
                self._json({'ok': True, 'voice': vid})
            except Exception as e:  # noqa: BLE001 —— 校验失败=400 明示原因
                self._json({'ok': False, 'error': str(e)[:200]}, 400)
            return
        if self.path.startswith('/synthesize/stream'):
            # 流式合成（2026-12-29 首声提速主刀）：首帧即发（~0.1s），close-delimited
            # 无 Content-Length=边合成边推；头 44 字节 RIFF（data 长度置未知）+裸 PCM 直拼。
            # 韵律参数面（2027-01-02 情绪参数管线）：body 可选 {mood,mood_strength,speed,
            # pitch,energy,pause_scale,tail,emphasis}——不传=原行为；一句一参数（一次
            # 请求一套，块间不切）；幅度限幅在 prosody.CAPS（语速±10%/音高±5%/能量±10%/
            # 停顿 0.8-1.3）。
            try:
                length = int(self.headers.get('content-length', 0))
                req = json.loads(self.rfile.read(length) or b'{}')
            except Exception:  # noqa: BLE001
                self._json({'ok': False, 'error': 'bad json'}, 400)
                return
            text = (req.get('text') or '').strip()
            voice = (req.get('voice') or 'pocket').strip() or 'pocket'
            if not text:
                self._json({'ok': False, 'error': '空文本'}, 400)
                return
            req, mood = _merge_req(req)  # 结构化 mood+prosody 摊平合并（平铺旧调用=直通）
            text = _shape_text(text, mood)  # tail/停顿事件（阈下也保留）
            params = synth.prosody_params_from(req)  # 不传/全空=None=原行为
            _mood_log('synth/stream voice=%s mood=%s resolved=%s' % (
                voice,
                json.dumps(mood, ensure_ascii=False) if mood else '-',
                json.dumps(params, ensure_ascii=False) if params else 'neutral'))
            gen = None
            try:
                gen = synth.synthesize_stream(text, voice, params)
                first = next(gen, None)
                self.send_response(200)
                self.send_header('Content-Type', 'audio/wav')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Connection', 'close')
                self.end_headers()
                if first is None:
                    return
                pcm, sr = first
                hdr = struct.pack('<4sI4s4sIHHIIHH4sI', b'RIFF', 0xFFFFFFFF, b'WAVE', b'fmt ', 16, 1, 1, int(sr), int(sr) * 2, 2, 16, b'data', 0xFFFFFFFF)
                self.wfile.write(hdr)
                self.wfile.write(pcm)
                self.wfile.flush()
                for pcm, _sr in gen:
                    self.wfile.write(pcm)
                    self.wfile.flush()
            except Exception as e:  # noqa: BLE001 —— 已上头无法改状态码，记账兜底
                print('ttsd 流式中断: ' + repr(e)[:160], file=sys.stderr)
            finally:
                # 断开即收摊（2027-01-01 审查 P1-12 配套）：显式 close 生成器=立刻触发
                # synth 的 try/finally 回填/释放，不等 GC 才收。
                try:
                    if gen is not None:
                        gen.close()
                except Exception:  # noqa: BLE001
                    pass
            return
        if not self.path.startswith('/synthesize'):
            self._json({'ok': False, 'error': 'not found'}, 404)
            return
        try:
            length = int(self.headers.get('content-length', 0))
            req = json.loads(self.rfile.read(length) or b'{}')
        except Exception:  # noqa: BLE001
            self._json({'ok': False, 'error': 'bad json'}, 400)
            return
        text = (req.get('text') or '').strip()
        voice = (req.get('voice') or 'pocket').strip() or 'pocket'
        if not text:
            self._json({'ok': False, 'error': '空文本'}, 400)
            return
        req, mood = _merge_req(req)  # 结构化 mood+prosody 摊平合并（平铺旧调用=直通）
        text = _shape_text(text, mood)  # tail/停顿事件（阈下也保留）
        _mood_log('synth voice=%s mood=%s resolved=%s' % (
            voice,
            json.dumps(mood, ensure_ascii=False) if mood else '-',
            json.dumps(synth.prosody_params_from(req), ensure_ascii=False)))
        try:
            wav = synth.synthesize(text, voice, synth.prosody_params_from(req))  # 韵律参数面（可选，不传=原行为）
            self._json({
                'ok': True,
                'dataUrl': 'data:audio/wav;base64,' + base64.b64encode(wav).decode('ascii'),
            })
        except Exception as e:  # noqa: BLE001 —— 单句失败不拖垮服务
            self._json({'ok': False, 'error': repr(e)[:200]}, 500)


def main() -> int:
    # 单实例守卫：端口已被占=已有 ttsd 在跑，直接退（不是错误）
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.connect(('127.0.0.1', PORT))
        print(f'ttsd 已在 127.0.0.1:{PORT} 运行，本实例退出', file=sys.stderr)
        return 0
    except OSError:
        pass
    finally:
        probe.close()

    # bind 也可能撞车（2027-01-01 审查 P2-3 单实例守卫）：上面的探测-启动窗口存在竞态，
    # 两个实例同时过探测后一个 bind 先赢——输的这个捕 OSError 静默退（不裸栈刷日志），
    # 由 route.ts 兜底一次性合成，链路不因它退掉而哑。
    try:
        srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    except OSError as e:
        print(f'ttsd bind 127.0.0.1:{PORT} 失败，本实例退出: {e}', file=sys.stderr)
        return 0
    # 开机预热（2026-12-27 实测冷启动 26.8s：首句=模型加载惩罚）——把加载挪到服务
    # 启动时，用户第一句就是热的（常驻后亚秒）。失败不拦服务（降级链自己会走）。
    try:
        import time as _time
        _t0 = _time.time()
        # 预热 pocket 主引擎（2026-12-28 切主）：冷启=模型加载 4.5s+音色状态编码 1.1s
        # 一次性付清，用户第一句即热速（1.4-2s/句）；失败退 melo 预热（降级链自己会走）。
        try:
            synth.synthesize('好', 'pocket')
        except Exception:  # noqa: BLE001
            synth.synthesize('好', 'melo')
        print(f'ttsd warmup {( _time.time() - _t0):.1f}s', flush=True)
    except Exception as e:  # noqa: BLE001
        print(f'ttsd warmup 失败（降级链兜底）: {e!r}', file=sys.stderr, flush=True)
    print(f'ttsd listening 127.0.0.1:{PORT}', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
