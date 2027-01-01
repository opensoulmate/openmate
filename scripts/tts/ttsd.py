#!/usr/bin/env python3
"""OpenMate 常驻 TTS 合成服务（2026-12-27 架构清单「独立 TTS Worker」）。

模型加载一次常驻内存，后续请求亚秒~秒级回音（此前每句冷启动 325MB 模型=大延迟根因）。
仅监听 127.0.0.1（默认 61850），纯本机服务零外发。

  GET  /health            -> {"ok": true, "voices": [...]}
  POST /synthesize        -> {"text": "...", "voice": "melo"} -> {"ok": true, "dataUrl": "data:audio/wav;base64,..."}

按端口占用单实例：已被占用时直接退出（由 route.ts 按需拉起）。
"""
import base64
import struct
import json
import os
import socket
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import synth  # noqa: E402  —— 复用同一合成实现，模型随首个请求常驻

PORT = int(os.environ.get('OPENPET_TTS_PORT', '61850'))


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
        else:
            self._json({'ok': False, 'error': 'not found'}, 404)

    def do_POST(self):
        if self.path.startswith('/synthesize/stream'):
            # 流式合成（2026-12-29 首声提速主刀）：首帧即发（~0.1s），close-delimited
            # 无 Content-Length=边合成边推；头 44 字节 RIFF（data 长度置未知）+裸 PCM 直拼。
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
            gen = None
            try:
                gen = synth.synthesize_stream(text, voice)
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
        try:
            wav = synth.synthesize(text, voice)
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
