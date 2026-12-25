#!/usr/bin/env python3
"""e2e-agent-screen-rtc — Agent Screen WebRTC 视频管线真机实测（前后对比）。

真机口径：真 Electron 桌面壳（画源：真 <webview> webviewCapture 帧→canvas→
captureStream(30fps)→RTCPeerConnection 视频轨）+ 真 Chromium 远程客户端（观看端：
工作台浏览器 Agent Screen 远程模式 <video> 硬解 + DataChannel 输入回传），信令走
acp-proxy /ws/agent-screen 中继。无模拟无造假。

对照面（同一条真源链）：
  前=兜底快照模式（旧 2fps PNG 拉帧，?snapshot=1）——帧率/帧大小实测
  后=WebRTC 30fps 视频流——呈现帧率（rVFC）、采集→呈现帧龄、DataChannel RTT、
     编解码（H.264/VP8）、码率实测；输入→画面端到端（点击/真键鼠/滚轮）；
     接管/交还真流转；输入零 HTTP 往返核验。

用法：python3 desktop/e2e-agent-screen-rtc.py [--phase all|before|after|input|control]
产出：logs/agent-screen-rtc/{transcript.jsonl, results.json, stats.json, shots/*}
"""
import argparse
import base64
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVID = os.path.join(ROOT, 'logs', 'agent-screen-rtc')
SHOTS = os.path.join(EVID, 'shots')
CDP_APP = 19222          # Electron 应用窗（画源壳）
CDP_VIEWER = 19333       # Chromium 远程客户端（观看端）
BRIDGE = 'http://127.0.0.1:8092'
API8090 = 'http://127.0.0.1:8090'
OPENMATE_URL = os.environ.get('E2E_OPENMATE_URL', 'http://127.0.0.1:3000')
E2E_USER = 'om_agent_screen_e2e'
E2E_PASS = 'OmE2e!Screen#2026'
DISPLAY = ':99'

results = []
transcript_path = None


def now():
    return time.strftime('%Y-%m-%dT%H:%M:%S')


def rec_transcript(entry):
    entry = {'ts': now(), **entry}
    with open(transcript_path, 'a', encoding='utf-8') as f:
        f.write(json.dumps(entry, ensure_ascii=False) + '\n')


def add_result(item, status, evidence, note=''):
    results.append({'item': item, 'status': status, 'evidence': evidence, 'note': note})
    rec_transcript({'kind': 'result', 'item': item, 'status': status, 'evidence': evidence, 'note': note})
    print(f"[{status}] {item} —— {evidence}", flush=True)


def http_json(url, payload=None, timeout=30, method=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method or ('POST' if data else 'GET'))
    if data:
        req.add_header('Content-Type', 'application/json')
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode() or '{}')


def task(action, params=None, wait=90):
    """真源 agent 任务通道：投递→长轮询取结果（画源壳 webview 驱动面）。"""
    r = http_json(f'{BRIDGE}/api/browser/task',
                  {'action': action, 'params': params or {}, 'session_id': ''})
    tid = r.get('task_id') or ''
    rec_transcript({'kind': 'task', 'action': action, 'params': params, 'task_id': tid})
    if not tid:
        return {'ok': False, 'error': f'投递失败: {r}'}
    res = http_json(f'{BRIDGE}/api/browser/result/{tid}?wait_s={wait}', timeout=wait + 20)
    rec_transcript({'kind': 'task-result', 'action': action, 'task_id': tid, 'res': res})
    return res


def ensure_webview(timeout=40):
    for _ in range(int(timeout / 4)):
        try:
            r = http_json(f'{BRIDGE}/api/browser/ensure-webview', {'timeout': 30}, timeout=40)
            if r.get('ok'):
                return True
            rec_transcript({'kind': 'ensure', 'res': r})
        except Exception as e:
            rec_transcript({'kind': 'ensure', 'error': str(e)})
        time.sleep(4)
    return False


# ── CDP（应用窗/观看端 JS 直驱 + 真实输入事件）────────────────────────

class CDP:
    def __init__(self, port, url_needle, name='cdp'):
        from websockets.sync.client import connect
        self.msg_id = 0
        self.events = []
        self.name = name
        target = None
        for _ in range(60):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list', timeout=5) as r:
                    targets = json.loads(r.read().decode())
                for t in targets:
                    u = t.get('url', '')
                    if (t.get('type') == 'page' and url_needle in u
                            and not u.endswith('/pet-overlay') and not u.endswith('/hud')):
                        target = t
                        break
                if target:
                    break
            except Exception:
                pass
            time.sleep(2)
        if not target:
            raise RuntimeError(f'CDP 找不到 target（port={port} needle={url_needle}）')
        self.ws = connect(target['webSocketDebuggerUrl'], open_timeout=15)
        self.ws.socket.settimeout(30)
        self.send('Runtime.enable')
        self.send('Page.enable')

    def send(self, method, **params):
        self.msg_id += 1
        mid = self.msg_id
        self.ws.send(json.dumps({'id': mid, 'method': method, 'params': params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get('id') == mid:
                if 'error' in msg:
                    raise RuntimeError(f'CDP {method}: {msg["error"]}')
                return msg.get('result', {})
            self.events.append(msg)

    def eval(self, expr):
        r = self.send('Runtime.evaluate', expression=expr, returnByValue=True,
                      awaitPromise=True, userGesture=True)
        if r.get('exceptionDetails'):
            return {'__err': r['exceptionDetails'].get('text', 'exception'),
                    'detail': str(r['exceptionDetails'].get('exception', {}).get('description', ''))[:300]}
        return r.get('result', {}).get('value')

    def click(self, x, y):
        for typ in ('mousePressed', 'mouseReleased'):
            self.send('Input.dispatchMouseEvent', type=typ, x=x, y=y, button='left', clickCount=1)

    def key(self, key, code, text=None):
        for typ in ('keyDown', 'keyUp'):
            params = {'type': typ, 'key': key, 'code': code,
                      'windowsVirtualKeyCode': ord(key.upper()) if len(key) == 1 else 0}
            if typ == 'keyDown' and text is not None:
                params['text'] = text
            self.send('Input.dispatchKeyEvent', **params)

    def wheel(self, x, y, dx, dy):
        self.send('Input.dispatchMouseEvent', type='mouseWheel', x=x, y=y, deltaX=dx, deltaY=dy)

    def screenshot(self, name, clip=None):
        kw = {'format': 'png'}
        if clip:
            kw['clip'] = {**clip, 'scale': 1}
        r = self.send('Page.captureScreenshot', **kw)
        return save_shot(name, 'data:image/png;base64,' + r.get('data', ''))

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


# ── 进程/环境 ─────────────────────────────────────────────────────

xvfb_proc = None
electron_proc = None
chromium_proc = None


def port_up(port):
    s = socket.socket()
    s.settimeout(1)
    try:
        s.connect(('127.0.0.1', port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def start_xvfb():
    global xvfb_proc
    if not port_up(6000 + int(DISPLAY.strip(':'))):
        xvfb_proc = subprocess.Popen(
            ['Xvfb', DISPLAY, '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(2)


def start_electron(log_name):
    global electron_proc
    subprocess.run(['pkill', '-9', '-f', 'remote-debugging-port'], capture_output=True, timeout=5)
    subprocess.run(['pkill', '-f', 'core/dist/download-engine'], capture_output=True, timeout=5)
    time.sleep(1)
    env = os.environ.copy()
    env.update({'DISPLAY': DISPLAY, 'ELECTRON_DISABLE_SANDBOX': '1',
                'OPENMATE_URL': OPENMATE_URL, 'LANG': env.get('LANG', 'zh_CN.UTF-8')})
    log = open(os.path.join(EVID, log_name), 'w')
    electron_proc = subprocess.Popen(
        [os.path.join(ROOT, 'desktop', 'node_modules', 'electron', 'dist', 'electron'),
         '.', '--disable-gpu', '--ozone-platform=x11',
         f'--remote-debugging-port={CDP_APP}', '--no-first-run'],
        cwd=os.path.join(ROOT, 'desktop'), env=env,
        stdout=log, stderr=subprocess.STDOUT)
    rec_transcript({'kind': 'electron-start', 'log': log_name, 'pid': electron_proc.pid})


def start_chromium(log_name):
    """远程客户端（观看端）：真 Chromium 打开 OpenMate web 应用（与 NetBird 跨机同拓扑，
    本机=双进程模拟：画源壳与观看端不同渲染进程，WebRTC 全真编解码链）。"""
    global chromium_proc
    # profile 必须放仓外（TMPDIR）：放仓内 logs/ 会让 Tailwind 扫到 socket 文件=构建崩（实测）
    profile = tempfile.mkdtemp(prefix='om-rtc-chromium-profile-',
                               dir=os.environ.get('TMPDIR') or '/tmp')
    log = open(os.path.join(EVID, log_name), 'w')
    chromium_proc = subprocess.Popen(
        ['chromium', '--headless=new', '--no-sandbox', '--disable-gpu',
         f'--remote-debugging-port={CDP_VIEWER}', f'--user-data-dir={profile}',
         '--window-size=1280,900', '--no-first-run', '--no-default-browser-check',
         OPENMATE_URL],
        stdout=log, stderr=subprocess.STDOUT)
    rec_transcript({'kind': 'chromium-start', 'log': log_name, 'pid': chromium_proc.pid})


def stop_all():
    for proc in (chromium_proc, electron_proc):
        if proc and proc.poll() is None:
            proc.send_signal(signal.SIGTERM)
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()
    if xvfb_proc:
        xvfb_proc.terminate()
    time.sleep(2)


# ── 登录（与 login-page 同一端点/同一存储键——真实登录流）──────────────

saved_profile = {}


def save_profile(cdp):
    global saved_profile
    saved_profile = cdp.eval('({ token: localStorage.getItem("openmate-token"),'
                             ' user: localStorage.getItem("openmate-user-id"),'
                             ' name: localStorage.getItem("openmate-username") })') or {}
    rec_transcript({'kind': 'profile-saved', 'has_user': bool(isinstance(saved_profile, dict) and saved_profile.get('user'))})


def restore_profile(cdp):
    if not isinstance(saved_profile, dict):
        return
    expr = ('(() => {' +
            f'const s = {json.dumps(saved_profile)};' +
            ' for (const [k, v] of [["openmate-token", s.token], ["openmate-user-id", s.user],'
            ' ["openmate-username", s.name]]) { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); }'
            ' return true; })()')
    try:
        cdp.eval(expr)
        rec_transcript({'kind': 'profile-restored'})
    except Exception as e:
        rec_transcript({'kind': 'profile-restore-failed', 'error': str(e)})


def wait_app_page(cdp, timeout_s=180):
    for _ in range(int(timeout_s / 3)):
        try:
            href = cdp.eval('location.href')
            if isinstance(href, str) and href.startswith(OPENMATE_URL):
                probe = cdp.eval('(() => { try { localStorage.getItem("openmate-token"); return "ok"; } catch (e) { return "denied"; } })()')
                if probe == 'ok':
                    return True
        except Exception:
            pass
        time.sleep(3)
    return False


def bootstrap_login(cdp):
    """真源登录（/api/user/login）→ AppShell 挂载（__omOpenWebTab 注册）才算落地。"""
    wait_app_page(cdp)
    expr = f'''(async () => {{
      const base = localStorage.getItem('openmate-api-url') || ('http://' + location.hostname + ':8090');
      const body = new URLSearchParams({{ username: {json.dumps(E2E_USER)}, password: {json.dumps(E2E_PASS)} }});
      const r = await fetch(base + '/api/user/login', {{ method: 'POST', body: body.toString(),
        headers: {{ 'Content-Type': 'application/x-www-form-urlencoded' }} }});
      const d = await r.json().catch(() => ({{}}));
      if (!d.access_token) return {{ ok: false, status: r.status, d: String(JSON.stringify(d)).slice(0, 200) }};
      localStorage.setItem('openmate-user-id', String(d.user_id));
      localStorage.setItem('openmate-token', d.access_token);
      localStorage.setItem('openmate-username', d.username || {json.dumps(E2E_USER)});
      return {{ ok: true, user: d.user_id }};
    }})()'''
    r = cdp.eval(expr)
    rec_transcript({'kind': 'login', 'res': r})
    if not (isinstance(r, dict) and r.get('ok')):
        return False
    cdp.eval(f"location.href = '{OPENMATE_URL}/';")
    for _ in range(20):
        time.sleep(3)
        try:
            if cdp.eval('!!window.__omOpenWebTab') is True:
                rec_transcript({'kind': 'appshell-mounted'})
                return True
        except Exception:
            pass
    rec_transcript({'kind': 'appshell-timeout'})
    return False


def register_e2e_user():
    try:
        r = http_json(f'{API8090}/api/user/register',
                      {'username': E2E_USER, 'password': E2E_PASS, 'email': 'om-agent-screen@example.com'})
        rec_transcript({'kind': 'register', 'res': r})
    except Exception as e:
        rec_transcript({'kind': 'register', 'note': f'已存在或失败: {e}'})
    try:
        import sqlite3
        con = sqlite3.connect('/home/climbing/opensoul/data/opensoul.db')
        row = con.execute('SELECT verify_code FROM users WHERE username = ?', (E2E_USER,)).fetchone()
        con.close()
        if row and row[0]:
            v = http_json(f'{API8090}/api/user/verify-email',
                          {'username': E2E_USER, 'code': str(row[0])})
            rec_transcript({'kind': 'verify-email', 'res': v})
    except Exception as e:
        rec_transcript({'kind': 'verify-email', 'note': f'跳过/失败: {e}'})


def save_shot(name, data_url):
    path = os.path.join(SHOTS, name + '.png')
    try:
        with open(path, 'wb') as f:
            f.write(base64.b64decode(data_url.split(',', 1)[-1]))
        return path
    except Exception as e:
        return f'截图保存失败: {e}'


def probe(res):
    """task('eval') 结果剥壳：外层 wait_result={ok,result:{result:'<JSON 文本>',...}}，
    内层 result=runner eval 的 JSON 文本——两层都剥再 json.loads（禁字符串子串比对）。"""
    if not isinstance(res, dict):
        return res
    inner = res.get('result')
    for cand in (inner.get('result') if isinstance(inner, dict) else inner, inner):
        if isinstance(cand, str):
            try:
                return json.loads(cand)
            except Exception:
                return {'raw': cand}
        if isinstance(cand, dict) and 'result' not in cand:
            return cand
    return res


# ── 画源侧：真浏览器测试页（点击/键/滚轮可观测）────────────────────

TEST_PORT = 18765


class _TestPageHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/rtc-e2e.html'):
            body = '''<!doctype html><html><head><meta charset="utf-8"><title>RTC-E2E</title>
<style>html,body{margin:0;height:100%;background:#ffffff;font:28px/1.6 sans-serif;color:#111}
#hint{position:fixed;left:24px;top:24px}</style></head><body>
<div id="hint">Agent Screen RTC test page<br>clicks=<b id="c">0</b> keys=<b id="k">0</b> wheels=<b id="w">0</b></div>
<script>
let clicks = 0, keys = 0, wheels = 0;
const paint = () => {
  document.getElementById('c').textContent = clicks;
  document.getElementById('k').textContent = keys;
  document.getElementById('w').textContent = wheels;
  document.title = 'CLICKS:' + clicks + ' KEYS:' + keys + ' WHEELS:' + wheels;
};
document.addEventListener('mousedown', () => {
  clicks += 1;
  // 点击即变色（红/绿交替）——观看端像素采样测输入→画面端到端延迟
  document.body.style.background = (clicks % 2 ? '#e00000' : '#00c000');
  paint();
});
document.addEventListener('keydown', () => { keys += 1; paint(); });
// char 型真实键入（sendInputEvent char）产 keypress 不产 keydown——两种都计才是打字真值
document.addEventListener('keypress', () => { keys += 1; paint(); });
document.addEventListener('wheel', () => { wheels += 1; document.body.style.background = '#0000e0'; paint(); });
</script></body></html>'''.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, *a):
        pass


def start_test_server():
    srv = HTTPServer(('127.0.0.1', TEST_PORT), _TestPageHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


# ── 观测口安装（观看端）：帧龄/输入→画面延迟采样（harness 自带插桩，不改产品代码）──

INSTALL_PROBE = '''(() => {
  const v = document.querySelector('video');
  const viewer = window.__omAgentScreenViewer;
  if (!v || !viewer) return { ok: false, why: 'no video/viewer' };
  // ① 输入 t0 插桩：sendInput 调用时刻（=本地输入出发时刻）
  window.__probe = { t0: 0, detects: [], lat: [], inputHttp: 0 };
  const origSend = viewer.sendInput.bind(viewer);
  viewer.sendInput = (ev) => { window.__probe.t0 = Date.now(); return origSend(ev); };
  // ② 输入零 HTTP 往返核验：DataChannel 通路期间 /api/agent-screen/input 不应被调用
  const origFetch = window.fetch.bind(window);
  window.fetch = (...a) => {
    if (String(a[0] || '').includes('/api/agent-screen/input')) window.__probe.inputHttp += 1;
    return origFetch(...a);
  };
  // ③ 像素采样：每个呈现帧取一像素，变化时刻=画面可见时刻
  const c = document.createElement('canvas'); c.width = 1; c.height = 1;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  let last = null;
  const tick = () => {
    try {
      ctx.drawImage(v, 0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      const cur = [d[0], d[1], d[2]];
      if (last && (Math.abs(cur[0] - last[0]) + Math.abs(cur[1] - last[1]) + Math.abs(cur[2] - last[2]) > 60)) {
        const t = Date.now();
        window.__probe.detects.push(t);
        if (window.__probe.t0) { window.__probe.lat.push(t - window.__probe.t0); window.__probe.t0 = 0; }
      }
      last = cur;
    } catch (e) { /* 未起流 */ }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return { ok: true };
})()'''


def open_remote_tab(cdp, url):
    """观看端工作台浏览器开 Agent Screen 远程模式标签（真 UI 路径：__omOpenWebTab=与
    桌面壳外链新标签/agent open-tab 同一代码路径）。"""
    r = cdp.eval(f'(() => {{ window.__omOpenWebTab({json.dumps(url)}); return true; }})()')
    rec_transcript({'kind': 'open-remote-tab', 'url': url, 'res': r})
    return r is True


def wait_viewer_live(cdp, timeout=45):
    for _ in range(int(timeout / 2)):
        time.sleep(2)
        st = cdp.eval('window.__omAgentScreenViewer ? window.__omAgentScreenViewer.stats() : null')
        rec_transcript({'kind': 'viewer-stats', 'st': st})
        if isinstance(st, dict) and st.get('live'):
            return st
    return None


# ── 阶段：前=兜底快照（旧 2fps PNG 拉帧）───────────────────────────

def phase_before(viewer_cdp):
    open_remote_tab(viewer_cdp, f'{BRIDGE}/agent-screen?snapshot=1')
    # 观测插桩：fetch 计数（仅观测口，不动产品代码）
    viewer_cdp.eval('(() => { if (!window.__fetchLog) { window.__fetchLog = []; const o = window.fetch.bind(window);'
                    ' window.fetch = (...a) => { const u = String(a[0] || "");'
                    ' if (u.includes("/api/agent-screen")) window.__fetchLog.push(u.slice(0, 70)); return o(...a); }; }'
                    ' return true; })()')
    # 快照模式判定：兜底 <img> 出画。查找面收窄到面板盒内（文档级属性选择器在真机上
    # 出过假阴性——盒 innerHTML 明明有 <img> 而 querySelector 打空，实测教训）。
    def img_state():
        return viewer_cdp.eval('''(() => {
          const btn = document.querySelector('[data-testid="agent-screen-takeover"]');
          const pane = btn ? btn.parentElement.parentElement : null;
          const box = pane ? pane.querySelector('div') : null;
          const i = box ? box.querySelector('img') : null;
          return { srcLen: i ? String(i.src || '').length : 0,
                   boxPng: box ? box.innerHTML.includes('data:image/png') : false,
                   fetches: (window.__fetchLog || []).length };
        })()''')

    img_ok = False
    dbg = {}
    for i in range(30):
        time.sleep(2)
        st = img_state()
        rec_transcript({'kind': 'before-poll', 'i': i, 'st': st})
        if isinstance(st, dict) and (st.get('srcLen', 0) > 100 or st.get('boxPng')):
            img_ok = True
            break
    if not img_ok:
        # 调试口：面板在不在/报什么错/从页面直拉一帧什么结果（如实取证）
        dbg = viewer_cdp.eval('''(async () => {
          const pane = !!document.querySelector('[data-testid="agent-screen-takeover"]');
          const err = (document.querySelector('.text-red-400') || {}).textContent || '';
          let fetchRes = '';
          try {
            const r = await fetch('http://127.0.0.1:8092/api/agent-screen/frame?timeout=5');
            const d = await r.json();
            fetchRes = JSON.stringify({ ok: d.ok, hasData: !!d.data_url, err: String(d.error || '').slice(0, 120) });
          } catch (e) { fetchRes = 'FETCH-EXC ' + String(e).slice(0, 120); }
          return { pane, err: err.slice(0, 160), fetchRes };
        })()''')
        rec_transcript({'kind': 'before-debug', 'dbg': dbg})
        add_result('兜底快照模式出画（旧 2fps PNG 拉帧）', '未通过', f'快照 <img> 未见真帧；诊断={dbg}')
        return
    # 帧率实测：50ms 采样 <img> src 去重=观看端可见帧率；单帧字节实测
    # （img 每拍重查（面板可能重挂）；查找面=面板盒内 querySelector('img')，禁文档级属性选择器）
    sample = viewer_cdp.eval('''(async () => {
      const find = () => {
        const b = document.querySelector('[data-testid="agent-screen-takeover"]');
        const pane = b ? b.parentElement.parentElement : null;
        const box = pane ? pane.querySelector('div') : null;
        return box ? box.querySelector('img') : null;
      };
      const seen = new Set(); const t0 = Date.now(); let bytes = 0;
      while (Date.now() - t0 < 10000) {
        const i = find();
        if (i && i.src && i.src.length > 100) { seen.add(i.src); }
        await new Promise(r => setTimeout(r, 50));
      }
      // 单帧真实字节（PNG base64→bytes）
      const snap = await (await fetch('http://127.0.0.1:8092/api/agent-screen/frame?timeout=8')).json();
      if (snap && snap.data_url) bytes = Math.round(snap.data_url.length * 3 / 4);
      const n = seen.size;
      return { frames: n, elapsedMs: Date.now() - t0, fps: Math.round(n / ((Date.now() - t0) / 1000) * 100) / 100, pngBytes: bytes };
    })()''')
    rec_transcript({'kind': 'before-measure', 'sample': sample})
    if isinstance(sample, dict) and sample.get('frames'):
        fps_before = float(sample.get('fps') or 0)
        add_result('前：兜底快照帧率（旧 PNG 拉帧可见帧率）', '通过',
                   f"{fps_before} fps（{sample['frames']} 帧 / 10s），单帧 {round((sample.get('pngBytes') or 0)/1024)}KB PNG",
                   '同一条真源链的「前」实测')
        globals()['FPS_BEFORE'] = fps_before
        globals()['PNG_BYTES'] = sample.get('pngBytes') or 0
    else:
        add_result('前：兜底快照帧率', '未通过', f'采样失败: {sample}')


# ── 阶段：后=WebRTC 30fps 视频流 ─────────────────────────────────

def phase_after(viewer_cdp):
    open_remote_tab(viewer_cdp, f'{BRIDGE}/agent-screen')
    st = wait_viewer_live(viewer_cdp)
    if not st:
        add_result('WebRTC 连通（<video> 出画）', '未通过', '观看端 45s 未 live')
        return
    add_result('WebRTC 连通（<video> 出画）', '通过',
               f"live=true frames={st.get('frames')} {st.get('width')}x{st.get('height')}")
    # 呈现帧率/帧龄/RTT 实测（rVFC 帧龄=采集→呈现；同机同钟=输入→画面主项）
    m = viewer_cdp.eval('''(async () => {
      const v = window.__omAgentScreenViewer;
      const a = v.stats(); await v.refreshPcStats();
      await new Promise(r => setTimeout(r, 10000));
      const b = await v.stats(); await v.refreshPcStats();
      const c = await v.stats();
      return {
        framesDelta: b.frames - a.frames,
        fps: b.fps, latencyMs: b.latencyMs, latencyP95Ms: b.latencyP95Ms,
        rttMs: b.rttMs, codec: c.codec, kbps: c.kbps, width: c.width, height: c.height,
      };
    })()''')
    rec_transcript({'kind': 'after-measure', 'm': m})
    if isinstance(m, dict) and m.get('fps'):
        globals()['FPS_AFTER'] = float(m.get('fps') or 0)
        globals()['LAT_RVFC'] = float(m.get('latencyMs') or 0)
        globals()['CODEC'] = m.get('codec') or ''
        add_result('后：WebRTC 呈现帧率（rVFC 真值）', '通过',
                   f"{m.get('fps')} fps（10s {m.get('framesDelta')} 帧），{m.get('width')}x{m.get('height')}，"
                   f"codec={m.get('codec')}，码率 {m.get('kbps')} kbps")
        add_result('后：采集→呈现帧龄（画面延迟）', '通过',
                   f"均值 {m.get('latencyMs')}ms / P95 {m.get('latencyP95Ms')}ms；DataChannel RTT {m.get('rttMs')}ms")
    else:
        add_result('后：WebRTC 呈现帧率', '未通过', f'采样失败: {m}')
    viewer_cdp.screenshot('after-viewer-webrtc')
    t = task('screenshot', {})
    if isinstance(t, dict) and t.get('ok') and (t.get('result') or {}).get('data_url'):
        save_shot('after-source-webview', t['result']['data_url'])


# ── 阶段：输入转发（DataChannel 真键鼠/滚轮 + 输入→画面端到端）────────

def phase_input(viewer_cdp):
    r = viewer_cdp.eval(INSTALL_PROBE)
    rec_transcript({'kind': 'probe-install', 'r': r})
    if not (isinstance(r, dict) and r.get('ok')):
        add_result('输入→画面端到端插桩', '未通过', f'probe 未装上: {r}')
        return
    # 画源侧插桩：__omAgentScreenCtl.input 真收数（DataChannel→真键鼠链路取证）
    app_cdp = CDP(CDP_APP, OPENMATE_URL, 'app-input')
    app_cdp.eval('(() => { const c = window.__omAgentScreenCtl; window.__inputLog = [];'
                 ' const orig = c.input.bind(c); c.input = (e) => { window.__inputLog.push(e); return orig(e); };'
                 ' return !!c; })()')
    # 视频盒几何（真实点击坐标）
    geo = viewer_cdp.eval('(() => { const v = document.querySelector("video");'
                          ' const r = v.getBoundingClientRect();'
                          ' return { x: r.x, y: r.y, w: r.width, h: r.height }; })()')
    if not (isinstance(geo, dict) and geo.get('w')):
        add_result('视频盒几何', '未通过', f'{geo}')
        app_cdp.close()
        return
    cx, cy = geo['x'] + geo['w'] / 2, geo['y'] + geo['h'] / 2

    # 接管（真实按钮点击：DataChannel 输入才生效）
    viewer_cdp.eval('(() => { const b = document.querySelector(\'[data-testid="agent-screen-takeover"]\');'
                    ' b && b.click(); return !!b; })()')
    time.sleep(1.5)

    # 点击 ×5：每次=画面变色（红/绿交替）→ 像素采样检出=输入→画面端到端
    # （顺带在真动画面期间取码率真值——全屏变色=大关键帧，比静止页更能反映拉满上限）
    viewer_cdp.eval('window.__omAgentScreenViewer && window.__omAgentScreenViewer.refreshPcStats()')
    lats = []
    for i in range(5):
        viewer_cdp.eval('window.__probe.t0 = 0')
        viewer_cdp.click(cx, cy)
        time.sleep(1.2)
        lat = viewer_cdp.eval('window.__probe.lat.length ? window.__probe.lat[window.__probe.lat.length - 1] : null')
        if isinstance(lat, (int, float)):
            lats.append(lat)
    kbps_motion = viewer_cdp.eval('''(async () => { const v = window.__omAgentScreenViewer;
      await v.refreshPcStats(); return v.stats().kbps; })()''')
    rec_transcript({'kind': 'input-latency', 'lats': lats, 'kbps_motion': kbps_motion})
    if isinstance(kbps_motion, (int, float)):
        globals()['KBPS_MOTION'] = float(kbps_motion)
    if lats:
        lats_sorted = sorted(lats)
        med = lats_sorted[len(lats_sorted) // 2]
        globals()['LAT_LOCAL'] = float(med)
        add_result('本地输入→画面端到端（点击→像素变色，真键鼠 DataChannel→webviewInput）', '通过',
                   f'中位数 {med}ms（样本 {lats}）；动画面码率 {kbps_motion} kbps（上限 20Mbps 拉满）')
    else:
        add_result('本地输入→画面端到端', '未通过', '像素采样未检出画面变化（点击未生效或画面未传回）')

    # 真键鼠：聚焦视频盒→键入（char 真实键入产 keypress，测试页已计）
    focus = viewer_cdp.eval('(() => { const v = document.querySelector("video"); const b = v.parentElement;'
                            ' b.focus(); return document.activeElement === b; })()')
    rec_transcript({'kind': 'key-focus', 'focused': focus})
    for ch in ('e', '2', 'e'):
        viewer_cdp.key(ch, 'Key' + ch.upper() if ch.isalpha() else 'Digit' + ch, ch)
        time.sleep(0.3)

    # 真滚轮
    viewer_cdp.wheel(cx, cy, 0, 120)
    time.sleep(1)

    # 输入零 HTTP 往返（铁律：同连接 DataChannel，禁 HTTP 往返）
    input_http = viewer_cdp.eval('window.__probe.inputHttp')
    if input_http == 0:
        add_result('输入零 HTTP 往返（DataChannel 同连接）', '通过', '/api/agent-screen/input 调用 0 次')
    else:
        add_result('输入零 HTTP 往返（DataChannel 同连接）', '未通过', f'/api/agent-screen/input 调用 {input_http} 次')

    # 交还（同会话续用：URL/页面不重建）
    viewer_cdp.eval('(() => { const b = document.querySelector(\'[data-testid="agent-screen-handback"]\');'
                    ' b && b.click(); return !!b; })()')
    time.sleep(2)
    st = http_json(f'{BRIDGE}/api/agent-screen/state')

    # 交还后（agent 恢复）才可走任务通道读页——接管中任务被冻结=真源语义（如实）
    input_log = app_cdp.eval('window.__inputLog ? window.__inputLog.length : -1')
    app_cdp.close()
    snap = probe(task('eval', {'script': '({ title: document.title, url: location.href })'}))
    title = str((snap or {}).get('title', '')) if isinstance(snap, dict) else str(snap or '')
    page = str((snap or {}).get('url', '')) if isinstance(snap, dict) else str(snap or '')
    rec_transcript({'kind': 'handback', 'state': st, 'title': title, 'page': page, 'input_log': input_log})
    ok_session = st.get('mode') == 'agent' and 'rtc-e2e' in page
    if ok_session:
        add_result('交还（agent 同会话续用，会话不重建）', '通过', f'mode=agent，页面仍 {page}|{title}')
    else:
        add_result('交还（agent 同会话续用）', '未通过', f'state={st} page={page}')

    # 键/滚轮真值（交还后读回；计数在页面留存=同会话佐证）
    if 'KEYS:3' in title:
        add_result('真键盘（DataChannel→sendInputEvent char 逐字）', '通过', f'远程页面标题={title}；画源收输入 {input_log} 条')
    else:
        add_result('真键盘（DataChannel→sendInputEvent char 逐字）', '未通过',
                   f'远程页面标题={title}；画源收输入 {input_log} 条（focus={focus}）')
    if 'WHEELS:1' in title:
        add_result('真滚轮（DataChannel→mouseWheel）', '通过', f'远程页面标题={title}')
    else:
        add_result('真滚轮（DataChannel→mouseWheel）', '未通过', f'远程页面标题={title}')
    if 'CLICKS:5' in title:
        add_result('真鼠标点击 ×5（DataChannel→webviewInput 真键鼠）', '通过', f'远程页面标题={title}')
    else:
        add_result('真鼠标点击 ×5（DataChannel→webviewInput 真键鼠）', '未通过', f'远程页面标题={title}')


# ── 阶段：接管/交还状态真源 ───────────────────────────────────────

def phase_control(viewer_cdp):
    viewer_cdp.eval('(() => { const b = document.querySelector(\'[data-testid="agent-screen-takeover"]\');'
                    ' b && b.click(); return !!b; })()')
    time.sleep(1.5)
    st = http_json(f'{BRIDGE}/api/agent-screen/state')
    rec_transcript({'kind': 'takeover-state', 'st': st})
    if st.get('mode') == 'human':
        add_result('接管（执行侧状态真源翻 human，agent 冻结）', '通过', f'GET /api/agent-screen/state → mode={st.get("mode")}')
    else:
        add_result('接管（执行侧状态真源翻 human）', '未通过', f'{st}')
    viewer_cdp.eval('(() => { const b = document.querySelector(\'[data-testid="agent-screen-handback"]\');'
                    ' b && b.click(); return !!b; })()')
    time.sleep(1.5)
    st2 = http_json(f'{BRIDGE}/api/agent-screen/state')
    if st2.get('mode') == 'agent':
        add_result('交还（状态真源翻回 agent）', '通过', f'mode={st2.get("mode")}')
    else:
        add_result('交还（状态真源翻回 agent）', '未通过', f'{st2}')


def main():
    global transcript_path, FPS_BEFORE, FPS_AFTER, LAT_LOCAL, LAT_RVFC, CODEC, PNG_BYTES, KBPS_MOTION
    FPS_BEFORE = FPS_AFTER = LAT_LOCAL = LAT_RVFC = 0.0
    CODEC = ''
    PNG_BYTES = 0
    KBPS_MOTION = 0.0
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='all')
    args = parser.parse_args()
    os.makedirs(SHOTS, exist_ok=True)
    transcript_path = os.path.join(EVID, 'transcript.jsonl')
    open(transcript_path, 'w').close()
    rec_transcript({'kind': 'start', 'phase': args.phase})

    for p, name in [(3000, 'next(:3000)'), (8090, 'api(:8090)'), (8092, 'acp-proxy(:8092)')]:
        if not port_up(p):
            print(f'前置依赖未起: {name}', flush=True)
            sys.exit(2)
    # WebRTC 信令中继在场（新端点；旧 acp-proxy 无此端点=前置失败）
    try:
        rtc = http_json(f'{BRIDGE}/api/agent-screen/rtc/state')
    except Exception as e:
        print(f'前置依赖未起: /api/agent-screen/rtc/state（{e}）', flush=True)
        sys.exit(2)
    rec_transcript({'kind': 'rtc-state', 'st': rtc})

    register_e2e_user()
    start_test_server()
    start_xvfb()
    start_electron('electron-main.log')
    start_chromium('chromium.log')

    app_cdp = CDP(CDP_APP, OPENMATE_URL, 'app')
    if not wait_app_page(app_cdp):
        add_result('画源壳应用页加载', '未通过', f'应用页未落地（{OPENMATE_URL}）')
        app_cdp.close()
        stop_all()
        sys.exit(3)
    save_profile(app_cdp)
    if not bootstrap_login(app_cdp):
        add_result('画源壳登录（真源 /api/user/login）', '未通过', '登录引导失败')
        restore_profile(app_cdp)
        app_cdp.close()
        stop_all()
        sys.exit(3)
    app_cdp.close()
    if not ensure_webview():
        add_result('画源 webview 就绪（ensure-webview 真源回执）', '未通过', 'webview-ready 超时')
        stop_all()
        sys.exit(4)
    add_result('画源 webview 就绪（ensure-webview 真源回执）', '通过', 'POST /api/browser/ensure-webview → ok')
    r = task('goto', {'url': f'http://127.0.0.1:{TEST_PORT}/rtc-e2e.html'})
    rec_transcript({'kind': 'goto-testpage', 'r': r})
    if not (isinstance(r, dict) and r.get('ok')):
        add_result('画源导航到测试页', '未通过', f'{r}')
        stop_all()
        sys.exit(5)
    add_result('画源导航到测试页（真浏览器）', '通过', f"{(r.get('result') or {}).get('url')}")

    viewer_cdp = CDP(CDP_VIEWER, OPENMATE_URL, 'viewer')
    if not wait_app_page(viewer_cdp):
        add_result('观看端应用页加载', '未通过', '远程客户端应用页未落地')
        viewer_cdp.close()
        stop_all()
        sys.exit(3)
    if not bootstrap_login(viewer_cdp):
        add_result('观看端登录（真源 /api/user/login）', '未通过', '登录引导失败')
        viewer_cdp.close()
        stop_all()
        sys.exit(3)
    add_result('观看端就绪（真 Chromium 远程客户端）', '通过', f'chromium --headless CDP {CDP_VIEWER}')

    ph = set(args.phase.split(','))
    try:
        if ph & {'all', 'before'}:
            phase_before(viewer_cdp)
        if ph & {'all', 'after'}:
            phase_after(viewer_cdp)
        if ph & {'all', 'input'}:
            phase_input(viewer_cdp)
        if ph & {'all', 'control'}:
            phase_control(viewer_cdp)
    finally:
        stats = {'fps_before': FPS_BEFORE, 'fps_after': FPS_AFTER,
                 'latency_ms_local': LAT_LOCAL, 'capture_to_present_ms': LAT_RVFC,
                 'codec': CODEC, 'png_bytes': PNG_BYTES, 'kbps_motion': KBPS_MOTION}
        with open(os.path.join(EVID, 'stats.json'), 'w', encoding='utf-8') as f:
            json.dump(stats, f, ensure_ascii=False, indent=2)
        with open(os.path.join(EVID, 'results.json'), 'w', encoding='utf-8') as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        try:
            cdp2 = CDP(CDP_APP, OPENMATE_URL, 'app-restore')
            restore_profile(cdp2)
            cdp2.close()
        except Exception as e:
            rec_transcript({'kind': 'restore-skipped', 'error': str(e)})
        stop_all()
    print(f'\n对照表已落盘: {os.path.join(EVID, "results.json")}（{len(results)} 条）', flush=True)
    print(f'实测数据: {os.path.join(EVID, "stats.json")}', flush=True)


if __name__ == '__main__':
    main()
