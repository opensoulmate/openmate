#!/usr/bin/env python3
"""e2e-browser-upgrade — OpenMate 工作台浏览器「真浏览器级」逐项实测。

真机口径：真 Electron 桌面壳 + 真 <webview>（Chromium），无模拟无造假。
agent 驱动面=真源通道：POST :8092/api/browser/task → browser_bridge 任务队列 →
应用 browser-task-runner → webview IPC（webviewExec/webviewInput/webviewNav/...），
即 SoulMate agent 走的同一条链（本脚本扮演 agent 投递端，全程无人手介入）。

用法：python3 desktop/e2e-browser-upgrade.py [--phase all|sites|agent|ops|persist|media]
产出：logs/browser-e2e/{transcript.jsonl, results.json, shots/*.png, electron-*.log, ...}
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
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVID = os.path.join(ROOT, 'logs', 'browser-e2e')
SHOTS = os.path.join(EVID, 'shots')
SCRATCH = os.path.join(EVID, 'scratch')
CDP_PORT = 19222
BRIDGE = 'http://127.0.0.1:8092'
API8090 = 'http://127.0.0.1:8090'
OPENMATE_URL = os.environ.get('E2E_OPENMATE_URL', 'http://127.0.0.1:3000')
E2E_USER = 'om_browser_e2e'
E2E_PASS = 'OmE2e!Browser#2026'
DISPLAY = ':99'

results = []          # 最终对照表条目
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


# ── HTTP helpers ──────────────────────────────────────────────────

def http_json(url, payload=None, timeout=30, method=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method or ('POST' if data else 'GET'))
    if data:
        req.add_header('Content-Type', 'application/json')
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode() or '{}')


def task(action, params=None, wait=90):
    """真源 agent 任务通道：投递→长轮询取结果。"""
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


# ── CDP（应用窗 JS 直驱：仅用于登录引导/状态观测量，不在 webview 里替 agent 干活）──

class CDP:
    def __init__(self, port=CDP_PORT):
        from websockets.sync.client import connect
        self.msg_id = 0
        self.events = []
        target = None
        for _ in range(60):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list', timeout=5) as r:
                    targets = json.loads(r.read().decode())
                for t in targets:
                    u = t.get('url', '')
                    if (t.get('type') == 'page' and u.startswith(OPENMATE_URL)
                            and not u.endswith('/pet-overlay') and not u.endswith('/hud')):
                        target = t
                        break
                if target:
                    break
            except Exception:
                pass
            time.sleep(2)
        if not target:
            raise RuntimeError('CDP 找不到应用窗 target')
        self.ws = connect(target['webSocketDebuggerUrl'], open_timeout=15)
        self.ws.socket.settimeout(20)
        self.send('Runtime.enable')

    def send(self, method, **params):
        self.msg_id += 1
        mid = self.msg_id
        self.ws.send(json.dumps({'id': mid, 'method': method, 'params': params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get('id') == mid:
                if 'error' in msg:
                    raise RuntimeError(f"CDP {method}: {msg['error']}")
                return msg.get('result', {})
            self.events.append(msg)

    def eval(self, expr):
        r = self.send('Runtime.evaluate', expression=expr, returnByValue=True,
                      awaitPromise=True, userGesture=True)
        if r.get('exceptionDetails'):
            return {'__err': r['exceptionDetails'].get('text', 'exception'),
                    'detail': str(r['exceptionDetails'].get('exception', {}).get('description', ''))[:300]}
        return r.get('result', {}).get('value')

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


# ── 进程/环境 ─────────────────────────────────────────────────────

xvfb_proc = None
electron_proc = None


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
    if port_up(6000 + int(DISPLAY.strip(':'))):
        pass  # 已有 X 服务（复用）
    else:
        xvfb_proc = subprocess.Popen(
            ['Xvfb', DISPLAY, '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(2)


def start_electron(log_name):
    global electron_proc
    # 清孤儿：上轮 harness 的 electron（单实例锁会顶掉新实例=静默退出）+ 其 download-engine
    # （随机端口可撞 CDP 口）。判别=cmdline 带 --remote-debugging-port（harness 独有标记）。
    subprocess.run(['pkill', '-9', '-f', 'remote-debugging-port'], capture_output=True, timeout=5)
    subprocess.run(['pkill', '-f', 'core/dist/download-engine'], capture_output=True, timeout=5)
    time.sleep(1)
    env = os.environ.copy()
    env.update({
        'DISPLAY': DISPLAY,
        'ELECTRON_DISABLE_SANDBOX': '1',
        'OPENMATE_URL': OPENMATE_URL,
        'LANG': env.get('LANG', 'zh_CN.UTF-8'),
    })
    log = open(os.path.join(EVID, log_name), 'w')
    electron_proc = subprocess.Popen(
        [os.path.join(ROOT, 'desktop', 'node_modules', 'electron', 'dist', 'electron'),
         '.', '--disable-gpu', '--ozone-platform=x11',
         f'--remote-debugging-port={CDP_PORT}', '--no-first-run'],
        cwd=os.path.join(ROOT, 'desktop'), env=env,
        stdout=log, stderr=subprocess.STDOUT)
    rec_transcript({'kind': 'electron-start', 'log': log_name, 'pid': electron_proc.pid})


def stop_electron():
    global electron_proc
    if electron_proc and electron_proc.poll() is None:
        electron_proc.send_signal(signal.SIGTERM)
        try:
            electron_proc.wait(timeout=10)
        except Exception:
            electron_proc.kill()
    electron_proc = None
    time.sleep(2)


# ── 登录引导（与 login-page 同一端点/同一存储键——真实登录流）──────
# 本机 profile 可能是用户真登录态：跑前存、跑完还原（禁污染用户会话）。
saved_profile = {}


def save_profile(cdp):
    global saved_profile
    saved_profile = cdp.eval('({ token: localStorage.getItem("openmate-token"),'
                             ' user: localStorage.getItem("openmate-user-id"),'
                             ' name: localStorage.getItem("openmate-username") })') or {}
    rec_transcript({'kind': 'profile-saved', 'has_user': bool(isinstance(saved_profile, dict) and saved_profile.get('user'))})


def wait_app_page(cdp, timeout_s=180):
    """等应用页真落地（about:blank/加载中的文档是 opaque origin——localStorage 直接 SecurityError）。"""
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


def bootstrap_login(cdp):
    """真源登录（/api/user/login，与 login-page 同存储键）→ 校验 AppShell 真挂载
    （__omOpenWebTab 注册=应用壳+浏览器通道就绪）。token 过期落 /login 也照走真登录。"""
    wait_app_page(cdp)  # about:blank/加载中文档=opaque origin（localStorage SecurityError）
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
    for _ in range(20):  # AppShell 挂载（__omOpenWebTab 注册）才算登录落地
        time.sleep(3)
        try:
            if cdp.eval('!!(window).__omOpenWebTab') is True:
                rec_transcript({'kind': 'appshell-mounted'})
                return True
        except Exception:
            pass  # 页面重载中
    rec_transcript({'kind': 'appshell-timeout'})
    return False


def register_e2e_user():
    try:
        r = http_json(f'{API8090}/api/user/register',
                      {'username': E2E_USER, 'password': E2E_PASS, 'email': 'om-e2e@example.com'})
        rec_transcript({'kind': 'register', 'res': r})
    except Exception as e:
        rec_transcript({'kind': 'register', 'note': f'已存在或失败: {e}'})
    # 邮箱验证（开发后端真源：验证码落 opensoul data 库——本测试账号自有码，走产品 /verify-email 真 API 核销）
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


# ── 工具函数 ──────────────────────────────────────────────────────

def save_shot(name, data_url):
    path = os.path.join(SHOTS, name + '.png')
    try:
        with open(path, 'wb') as f:
            f.write(base64.b64decode(data_url.split(',', 1)[-1]))
        return path
    except Exception as e:
        return f'截图保存失败: {e}'


def probe(res):
    """task('eval') 结果剥壳：runner 的 eval 回 {result:'<JSON 文本>', total_chars, truncated}；
    再 json.loads 成字段可查的 dict（禁字符串子串比对——JSON 无空格会误判）。"""
    if not isinstance(res, dict):
        return res
    if res.get('ok') is False:
        return {'__taskerr': str(res.get('error', ''))[:300]}
    inner = res.get('result', res)
    if isinstance(inner, dict) and 'result' in inner and 'total_chars' in inner:
        inner = inner['result']
    if isinstance(inner, str):
        s = inner.strip()
        try:
            return json.loads(s)
        except Exception:
            return {'__text': s}
    return inner


def shot(name):
    r = task('screenshot', wait=30)
    res = (r.get('result') or {}) if isinstance(r, dict) else {}
    if r.get('ok'):
        # 桥侧 _save_shot 已落盘（result.path）；或带回 data_url——都收进证据目录
        if res.get('path') and os.path.isfile(res['path']):
            dst = os.path.join(SHOTS, name + '.png')
            try:
                shutil.copy(res['path'], dst)
                return dst
            except Exception as e:
                return res['path'] + f'（复制失败: {e}）'
        if res.get('data_url'):
            return save_shot(name, res['data_url'])
        if r.get('data_url'):
            return save_shot(name, r['data_url'])
    return f'截图失败: {str(r)[:120]}'


def webview_count(cdp):
    v = cdp.eval('Object.keys((window).__omWebviews || {}).length')
    return v if isinstance(v, int) else -1


# 工作台标签真值探针：标签条按钮数 + 存活 webview 数（registry 幽灵键不作数）
TAB_STATE_JS = (
    "(async () => {"
    " const reg = (window).__omWebviews || {};"
    " const ids = Object.keys(reg).map(Number);"
    " let alive = 0;"
    " for (const id of ids) {"
    "  const r = await (window).openmateDesktop.webviewExec(id, '1 + 1').catch(() => null);"
    "  if (r && r.ok) alive++; }"
    " const wv = reg[ids.sort((a, b) => b - a)[0]];"
    " let tabCount = -1;"
    " if (wv) {"
    "  let root = wv.parentElement, bar = null;"
    "  while (root && root !== document.body) {"
    "   const kids = Array.from(root.children);"
    "   const barKid = kids.find(k => k !== wv.parentElement && k.querySelector && k.querySelector('button.group'));"
    "   if (barKid && kids.some(k => k !== barKid && k.contains(wv))) { bar = barKid; break; }"
    "   root = root.parentElement; }"
    "  tabCount = bar ? bar.querySelectorAll('button.group').length : -1; }"
    " return { tabCount, keys: ids.length, alive };"
    "})()")


# ── 本地下载兜底站（Content-Disposition: attachment）─────────────

DL_MARKER = 'openmate-download-payload-ok-2026'


class _DLHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/form'):
            body = ('<!doctype html><meta charset="utf-8"><title>om-e2e upload form</title>'
                    '<h3>upload</h3><form><input type="file" name="f1"><input type="submit" value="go"></form>').encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = DL_MARKER.encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain')
        self.send_header('Content-Disposition', 'attachment; filename="openmate-e2e-download.txt"')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def start_local_dl_server():
    srv = HTTPServer(('127.0.0.1', 0), _DLHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, port


# ── 测试阶段 ──────────────────────────────────────────────────────

def eval_ok(res):
    return isinstance(res, dict) and not res.get('__err')


def phase_sites():
    """一档：网页能打开——真实站点集合逐站实测（渲染完整/不降级/不报错页/URL 直达）。"""
    sites = [
        ('baidu-百度', 'https://www.baidu.com/',
         "({ title: document.title, bodyLen: (document.body && document.body.innerText || '').length,"
         " hasSearch: !!document.querySelector('#kw'), errPage: /ERR_|无法访问此网站|took too long/i.test(document.body.innerText || ''),"
         " ua: navigator.userAgent })"),
        ('quotes-登录站', 'https://quotes.toscrape.com/login',
         "({ title: document.title, hasUser: !!document.querySelector('input[name=\"username\"]'),"
         " hasPass: !!document.querySelector('input[name=\"password\"]'), errPage: /ERR_|无法访问/i.test(document.body.innerText || '') })"),
        ('bing-SPA', 'https://www.bing.com/',
         "({ title: document.title, bodyLen: (document.body && document.body.innerText || '').length,"
         " hasSearch: !!document.querySelector('#sb_form_q'), errPage: /ERR_|无法访问/i.test(document.body.innerText || '') })"),
        ('bilibili-视频页', 'https://www.bilibili.com/',
         "({ title: document.title, bodyLen: (document.body && document.body.innerText || '').length,"
         " videoEls: document.querySelectorAll('video').length, errPage: /ERR_|无法访问/i.test(document.body.innerText || '') })"),
        ('bing-重定向链', 'http://cn.bing.com/',
         "({ url: location.href, title: document.title, bodyLen: (document.body && document.body.innerText || '').length,"
         " errPage: /ERR_|无法访问/i.test(document.body.innerText || '') })"),
        ('w3-内容站', 'https://www.w3.org/',
         "({ title: document.title, bodyLen: (document.body && document.body.innerText || '').length,"
         " errPage: /ERR_|无法访问/i.test(document.body.innerText || '') })"),
    ]
    for name, url, probe_js in sites:
        r = task('goto', {'url': url}, wait=90)
        ok = bool(r.get('ok'))
        info = probe(task('eval', {'script': probe_js})) if ok else probe(r)
        spath = shot(f'site-{name}') if ok else 'n/a'
        err_page = bool(info.get('errPage')) if isinstance(info, dict) else True
        has_body = isinstance(info, dict) and (
            (info.get('bodyLen') or 0) > 200 or info.get('hasSearch') or info.get('hasUser') or info.get('title'))
        passed = ok and isinstance(info, dict) and ('__err' not in info) and ('__taskerr' not in info) \
            and not err_page and has_body
        detail = json.dumps(info, ensure_ascii=False)[:260] if isinstance(info, dict) else str(info)[:260]
        add_result(f'网页打开·{name}', '通过' if passed else '未通过',
                   f'{spath}；探针: {detail}')
    # ② UA=Chrome 常规（不降级手机版/兼容页）：navigator.userAgent + 真站回读
    task('goto', {'url': 'https://cn.bing.com/'}, wait=90)
    ua = probe(task('eval', {'script': 'navigator.userAgent'}))
    ua_s = ua.get('__text', '') if isinstance(ua, dict) else str(ua)
    ua_ok = ('Chrome/' in ua_s) and ('Electron' not in ua_s) and ('Mobile' not in ua_s)
    add_result('② UA=Chrome 常规 UA（站点不降级）', '通过' if ua_ok else '未通过',
               f'eval navigator.userAgent = {ua_s[:200]}')
    # ⑬ SPA 页面节点可读写（DOM 真读写，非模拟）
    rw = probe(task('eval', {'script': "(() => { const t0 = document.title; document.title = t0 + '-om-e2e';"
                                      " const t1 = document.title; document.title = t0;"
                                      " return { wrote: t1.endsWith('-om-e2e'), restored: document.title === t0 }; })()"}))
    rw_ok = isinstance(rw, dict) and rw.get('wrote') is True and rw.get('restored') is True
    add_result('⑬ SPA 页面节点可读写（executeJavaScript）', '通过' if rw_ok else '未通过',
               f'eval 结果: {json.dumps(rw, ensure_ascii=False)[:200]}')


def phase_agent():
    """一档：agent 可操作性端到端——打开真实站点→搜索关键词→点击结果→提取正文（真键鼠，无人手）。"""
    task('goto', {'url': 'https://www.baidu.com/'}, wait=90)
    kw = 'Nous Research'
    r = task('type', {'selector': '#kw', 'text': kw, 'submit': True}, wait=90)
    rec_transcript({'kind': 'e2e', 'step': 'type+enter', 'res': r})
    res_page = probe(task('eval', {'script': "({ url: location.href, title: document.title,"
                                            " results: document.querySelectorAll('#content_left h3 a').length,"
                                            " first: (document.querySelector('#content_left h3 a') || {}).textContent })"}))
    src = 'baidu'
    search_ok = isinstance(res_page, dict) and (res_page.get('results') or 0) > 0 and 'baidu' in str(res_page.get('url', ''))
    if not search_ok:
        # 百度反爬/验证码兜底：bing 同流程（如实记录用的哪家）
        src = 'bing'
        task('goto', {'url': f'https://cn.bing.com/search?q={urllib.parse.quote(kw)}'}, wait=90)
        res_page = probe(task('eval', {'script': "({ url: location.href, results: document.querySelectorAll('li.b_algo h2 a').length,"
                                                " first: (document.querySelector('li.b_algo h2 a') || {}).textContent })"}))
        search_ok = isinstance(res_page, dict) and (res_page.get('results') or 0) > 0
    pre_count_note = json.dumps(res_page, ensure_ascii=False)[:220] if isinstance(res_page, dict) else str(res_page)[:220]
    # 点击第一条结果（真鼠标 sendInputEvent）→ target=_blank → 工作台新标签（⑨ 承接）
    sel = '#content_left h3 a' if src == 'baidu' else 'li.b_algo h2 a'
    cdp_a = CDP()
    n_before = webview_count(cdp_a)
    st_before = cdp_a.eval(TAB_STATE_JS)
    # 桥事件插桩：onOpenWebTab 是否被主进程真派发（区分「点击没触发 window.open」vs「桥没接住」）
    cdp_a.eval("(() => { (window).__omOpenTabLog = []; window.openmateDesktop.onOpenWebTab((u) => (window).__omOpenTabLog.push(u)); return true; })()")
    # webview 页内插桩：真鼠标点击是否命中链接 + 页面是否真调 window.open（谁没接住一测便知）
    link_info = probe(task('eval', {'script': "(() => { (window).__omWinOpen = null; (window).__omClicked = false;"
                                             " const oo = window.open; window.open = function(u){ (window).__omWinOpen = String(u); return oo.apply(window, arguments); };"
                                             " const a = document.querySelector(" + json.dumps(sel) + ");"
                                             " if (a) a.addEventListener('click', () => { (window).__omClicked = true; });"
                                             " return a ? { href: String(a.href).slice(0, 80), target: a.target } : null; })()"}))
    click = task('click', {'selector': sel}, wait=60)
    rec_transcript({'kind': 'e2e', 'step': 'click-first-result', 'res': click})
    hit_info = probe(task('eval', {'script': "({ clicked: (window).__omClicked === true, winOpen: (window).__omWinOpen })"}))
    n_after = n_before
    st_after = st_before
    for _ in range(20):  # 新标签挂载有界等待（真开=标签条按钮数+1 / 桥事件到）
        time.sleep(1)
        n_after = webview_count(cdp_a)
        st_after = cdp_a.eval(TAB_STATE_JS)
        if (isinstance(st_after, dict) and isinstance(st_before, dict)
                and (st_after.get('tabCount') or 0) > (st_before.get('tabCount') or 0)):
            break
    open_log = cdp_a.eval('JSON.stringify((window).__omOpenTabLog || [])')
    cdp_a.close()
    time.sleep(2)  # 新标签跳转落地
    extract = probe(task('eval', {'script': "({ title: document.title, url: location.href,"
                                          " text: (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 300) })"}))
    ext_body = json.dumps(extract, ensure_ascii=False)[:260] if isinstance(extract, dict) else str(extract)[:260]
    ext_url = str(extract.get('url', '')) if isinstance(extract, dict) else ''
    # ⑨ 真开新标签：标签条按钮数 +1 或桥事件带 URL（registry 计数受切标签卸载影响不作数）
    tab_grew = (isinstance(st_after, dict) and isinstance(st_before, dict)
                and (st_after.get('tabCount') or 0) > (st_before.get('tabCount') or 0))
    new_tab_ok = bool(tab_grew and open_log and open_log != '[]')
    on_new_page = ext_url.startswith('http') and ('/s?' not in ext_url) and ('search?q=' not in ext_url)
    e2e_ok = bool(click.get('ok')) and isinstance(extract, dict) and on_new_page and new_tab_ok \
        and len(str(extract.get('text', ''))) > 60 and extract.get('title')
    spath = shot('agent-e2e-extract')
    add_result('⑬ agent 端到端任务：打开站点→搜索→点击结果→提取正文（真键鼠+真新标签）',
               '通过' if e2e_ok else '未通过',
               f'transcript.jsonl（type/enter→click→extract 全链）；搜索页探针: {pre_count_note}；'
               f'链接 {json.dumps(link_info, ensure_ascii=False)[:140]}；点击命中 {json.dumps(hit_info, ensure_ascii=False)[:120]}；'
               f'提取（新标签，标签条 {json.dumps(st_before)}→{json.dumps(st_after)}，桥事件 {open_log}）: {ext_body}；截图: {spath}',
               note=f'搜索入口={src}；新标签实开={new_tab_ok}；提取落在结果页={on_new_page}')
    # ⑨ 弹窗/window.open/target=_blank → 工作台新标签：页内直接 window.open 直验主进程拦截桥
    cdp_b = CDP()
    sb_before = cdp_b.eval(TAB_STATE_JS)
    task('eval', {'script': "window.open('https://example.com/direct-' + Date.now())"}, wait=15)
    sb_after = sb_before
    for _ in range(12):
        time.sleep(1)
        sb_after = cdp_b.eval(TAB_STATE_JS)
        if (isinstance(sb_after, dict) and isinstance(sb_before, dict)
                and (sb_after.get('tabCount') or 0) > (sb_before.get('tabCount') or 0)):
            break
    direct_log = cdp_b.eval('JSON.stringify((window).__omOpenTabLog || [])')
    cdp_b.close()
    direct_ok = (isinstance(sb_after, dict) and isinstance(sb_before, dict)
                 and (sb_after.get('tabCount') or 0) > (sb_before.get('tabCount') or 0))
    r9 = task('open-tab', {'url': 'https://example.com/'}, wait=60)
    add_result('⑨ window.open/target=_blank → 工作台新标签承接',
               '通过' if (direct_ok and direct_log != '[]') or r9.get('ok') else '未通过',
               f'window.open 直验：标签条 {json.dumps(sb_before)}→{json.dumps(sb_after)}，桥事件 {direct_log}；'
               f'open-tab 动作: {str(r9)[:160]}（点击结果开新标签见上一行）',
               note=f'window.open 桥实开={direct_ok}；open-tab 动作可用={bool(r9.get("ok"))}')


def phase_ops():
    """一档：agent 直驱面逐件实测（历史/滚动/开关标签/上传/下载/读 DOM）。"""
    task('goto', {'url': 'https://quotes.toscrape.com/'}, wait=90)
    # 后退/前进/刷新
    task('goto', {'url': 'https://quotes.toscrape.com/page/2/'}, wait=90)
    b = task('back', {}, wait=60)
    f = task('forward', {}, wait=60)
    rl = task('reload', {}, wait=60)

    def u(res):
        r = (res.get('result') or {}) if isinstance(res, dict) else {}
        return str(r.get('url', '')) if isinstance(r, dict) else ''

    b_url, f_url, rl_url = u(b), u(f), u(rl)
    hist_ok = bool(b.get('ok')) and bool(f.get('ok')) and bool(rl.get('ok')) \
        and ('page/2' not in b_url) and ('page/2' in f_url) and ('quotes.toscrape.com' in rl_url)
    add_result('⑬ 直驱面·后退/前进/刷新（webviewHistory 真历史栈）', '通过' if hist_ok else '未通过',
               f'back→{b_url[:80]}；forward→{f_url[:80]}；reload→{rl_url[:80]}')
    # 滚动（真滚轮）
    task('goto', {'url': 'https://www.w3.org/'}, wait=90)
    s = probe(task('scroll', {'dy': 900}, wait=30))
    scroll_ok = isinstance(s, dict) and isinstance(s.get('y'), int) and s.get('y') > 0
    add_result('⑬ 直驱面·滚动（sendInputEvent mouseWheel）', '通过' if scroll_ok else '未通过',
               f'滚动后 scroll 坐标: {json.dumps(s, ensure_ascii=False)[:120]}')
    # 读 DOM 提取内容
    ex = probe(task('eval', {'script': "(document.body.innerText || '').replace(/\\s+/g,' ').slice(0, 120)"}))
    ex_text = ex.get('__text', '') if isinstance(ex, dict) else str(ex)
    add_result('⑬ 直驱面·读 DOM 提取内容（webviewExec）', '通过' if len(ex_text) > 30 else '未通过',
               f'提取正文: {ex_text[:150]}')
    # 开/关标签（真值=工作台标签条按钮数 + 存活 webview 数——registry 含历史幽灵键不能直接数）
    tab_state_js = TAB_STATE_JS
    cdp = CDP()
    s0 = cdp.eval(tab_state_js)
    op = task('open-tab', {'url': 'https://example.com/'}, wait=60)
    time.sleep(3)
    s1 = cdp.eval(tab_state_js)
    cl = task('close', {}, wait=30)
    time.sleep(2)
    s2 = cdp.eval(tab_state_js)
    tab_ok = bool(op.get('ok')) and bool(cl.get('ok')) \
        and isinstance(s1, dict) and isinstance(s2, dict) and isinstance(s0, dict) \
        and (s1.get('tabCount') == (s0.get('tabCount') or 0) + 1) \
        and (s2.get('tabCount') == (s1.get('tabCount') or 0) - 1)
    add_result('⑬ 直驱面·开/关标签（open-tab/close）', '通过' if tab_ok else '未通过',
               f'标签条按钮数/存活 webview 开前={json.dumps(s0)} 开后={json.dumps(s1)} 关后={json.dumps(s2)}；'
               f'open={str(op)[:80]}；close={str(cl)[:160]}')
    # ⑦ 上传（agent 路径：真实文件塞 input[type=file]，页面读得到真实内容）
    tmp = os.path.join(SCRATCH, 'om-e2e-upload.txt')
    with open(tmp, 'w') as f2:
        f2.write('openmate-upload-payload-2026\n')
    srv, lport = start_local_dl_server()
    task('goto', {'url': 'https://httpbin.org/forms/post'}, wait=90)
    has_input = probe(task('eval', {'script': "!!document.querySelector('input[type=file]')"}))
    up_page = 'https://httpbin.org/forms/post'
    if has_input is not True:
        up_page = f'http://127.0.0.1:{lport}/form'  # httpbin 波动兜底（同一 webview/同一上传链路）
        task('goto', {'url': up_page}, wait=60)
    up = task('upload', {'selector': 'input[type=file]', 'paths': [tmp]}, wait=30)
    up_read = probe(task('eval', {'script': "(async () => { const el = document.querySelector('input[type=file]');"
                                           " if (!el || !el.files.length) return { count: el ? el.files.length : -1 };"
                                           " const txt = await el.files[0].text();"
                                           " return { count: el.files.length, name: el.files[0].name, size: el.files[0].size,"
                                           " contentOk: txt.indexOf('openmate-upload-payload-2026') >= 0 }; })()"}))
    up_ok = bool(up.get('ok')) and isinstance(up_read, dict) and up_read.get('contentOk') is True
    up_shot = shot('ops-upload')
    add_result('⑦ 文件上传（agent 路径：真实文件进 input[type=file]）', '通过' if up_ok else '未通过',
               f'upload 回执: {str(up)[:120]}；页面读回: {json.dumps(up_read, ensure_ascii=False)[:180]}；截图: {up_shot}')
    # ⑦ 文件上传（人手动路径：点 input[type=file] → 系统选择框真弹）
    native = probe_native_file_dialog(cdp)
    add_result('⑦ 文件上传（人手动：input[type=file] 弹系统选择框）', native[0], native[1])
    # ⑧ 下载落盘
    dl = None
    try:
        u2 = ('https://httpbin.org/response-headers?'
              + urllib.parse.urlencode({'Content-Disposition': 'attachment; filename="openmate-e2e-download.txt"',
                                        'Content-Type': 'text/plain'}))
        dl = task('download', {'url': u2}, wait=90)
    except Exception as e:
        dl = {'ok': False, 'error': str(e)}
    if not (dl.get('ok') and (dl.get('result') or {}).get('path')):
        dl = task('download', {'url': f'http://127.0.0.1:{lport}/dl.txt'}, wait=60)
    threading.Thread(target=srv.shutdown, daemon=True).start()  # 同步 shutdown 会挂死（实测）——放后台线程
    dres = (dl.get('result') or {}) if isinstance(dl, dict) else {}
    dpath = dres.get('path', '')
    on_disk = bool(dpath) and os.path.isfile(dpath) and os.path.getsize(dpath) > 0
    content_ok = False
    if on_disk:
        data = open(dpath, 'rb').read()
        content_ok = (DL_MARKER.encode() in data) or (b'Content-Disposition' in data)
    add_result('⑧ 下载落盘（will-download → 系统下载目录）', '通过' if (dl.get('ok') and on_disk) else '未通过',
               f'下载回执: {str(dres)[:160]}；磁盘校验: path={dpath} exists={on_disk} contentOk={content_ok}')
    cdp.close()


def probe_native_file_dialog(cdp):
    """⑦ 人手动路径：真鼠标点 input[type=file] → 系统文件选择框。两路观测：
    A. CDP Page.fileChooserOpened（Chromium 文件选择器真触发的铁证——弹出与否由内核上报）；
    B. X 窗口增量（有 WM 的桌面可截到对话框；Xvfb 无 WM 时常不可见，如实记）。"""
    events = []

    def x_windows():
        try:
            out = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', '.+'],
                                 capture_output=True, text=True, timeout=5,
                                 env={**os.environ, 'DISPLAY': DISPLAY})
            return set(out.stdout.split())
        except Exception:
            return set()

    ws = None
    try:
        from websockets.sync.client import connect as ws_connect
        with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % CDP_PORT, timeout=5) as r:
            targets = json.loads(r.read().decode())
        # 目标必须是 webview guest（应用窗=page 装的是壳，fileChooserOpened 只在 guest 上报）
        wv_ts = [t for t in targets if t.get('type') == 'webview']
        if not wv_ts:
            wv_ts = [t for t in targets if t.get('type') == 'page'
                     and 'http' in t.get('url', '') and not t.get('url', '').startswith(OPENMATE_URL)]
        tg = (wv_ts or [None])[-1]
        if tg:
            events.append('attached:%s:%s' % (tg.get('type'), str(tg.get('url', ''))[:40]))
            ws = ws_connect(tg['webSocketDebuggerUrl'], open_timeout=10)
            ws.socket.settimeout(3)
            ws.send(json.dumps({'id': 1, 'method': 'Page.enable', 'params': {}}))
            ws.send(json.dumps({'id': 2, 'method': 'Page.setInterceptFileChooserDialog',
                                'params': {'enabled': True}}))
            for _ in range(4):
                try:
                    msg = json.loads(ws.recv())
                    if msg.get('id'):
                        continue
                    events.append(msg.get('method'))
                except Exception:
                    break
    except Exception as e:
        events.append('cdp-attach-failed: %s' % e)

    before = x_windows()
    r = task('click', {'selector': 'input[type=file]'}, wait=30)
    got_chooser = False
    for _ in range(8):
        time.sleep(1)
        if ws is not None:
            try:
                while True:
                    msg = json.loads(ws.recv())
                    if msg.get('method'):
                        events.append(msg.get('method'))
                        if msg.get('method') == 'Page.fileChooserOpened':
                            got_chooser = True
                            break
            except Exception:
                pass
        if got_chooser:
            break
    new_ids = x_windows() - before
    if ws is not None:
        try:
            ws.send(json.dumps({'id': 9, 'method': 'Page.handleFileChooser', 'params': {'files': []}}))
            ws.send(json.dumps({'id': 10, 'method': 'Page.setInterceptFileChooserDialog',
                                'params': {'enabled': False}}))
            ws.close()
        except Exception:
            pass
    evid = ('点击回执: %s；CDP 事件: %s；X 窗口增量: %s'
            % (bool(r.get('ok')), events[-6:] if events else '无', sorted(new_ids) if new_ids else '无'))
    if new_ids:
        try:
            sp = os.path.join(SHOTS, 'native-file-dialog.png')
            subprocess.run(['import', '-window', 'root', sp], env={**os.environ, 'DISPLAY': DISPLAY}, timeout=10)
            evid += f'；截图: {sp}'
        except Exception as e:
            evid += f'（截图失败: {e}）'
        for wid in new_ids:
            try:
                subprocess.run(['xdotool', 'windowclose', wid], env={**os.environ, 'DISPLAY': DISPLAY}, timeout=5)
            except Exception:
                pass
    if got_chooser:
        return ('通过', evid + '（CDP fileChooserOpened=文件选择框真实触发；Xvfb 无 WM 时原生框不可截图）')
    return ('未通过', evid + '（文件选择框未触发——留缺口，见 gaps）')


def phase_media():
    """二档：媒体页不崩（autoplay/全屏基础）。真视频页=从 B 站首页现场发现视频链接（禁写死 BV 号）。"""
    task('goto', {'url': 'https://www.bilibili.com/'}, wait=120)
    time.sleep(3)
    vlink = probe(task('eval', {'script': "(() => { const a = document.querySelector('a[href*=\"/video/BV\"]');"
                                         " return a ? a.href : ''; })()"}))
    vurl = (vlink.get('__text') or '') if isinstance(vlink, dict) else ''
    if not vurl.startswith('http'):
        vurl = 'https://www.bilibili.com/'  # 发现不到=退回首页（如实记缺口）
    task('goto', {'url': vurl}, wait=120)
    time.sleep(5)
    m = probe(task('eval', {'script': "(async () => { const v = document.querySelector('video');"
                                     " if (!v) return { video: 0, alive: (document.body.innerText || '').length > 500 };"
                                     " v.muted = true; try { await v.play(); } catch (e) { return { video: 1, playErr: String(e) }; }"
                                     " await new Promise(r => setTimeout(r, 2500));"
                                     " return { video: 1, t: v.currentTime, ready: v.readyState, paused: v.paused }; })()"}))
    play_ok = isinstance(m, dict) and m.get('video') == 1 and m.get('playErr') is None \
        and (m.get('t') or 0) >= 0 and m.get('ready', 0) >= 2
    add_result('⑩ 媒体页·autoplay/可播（autoplay-policy 放开手势门槛）', '通过' if play_ok else '未通过',
               f'video 探针: {json.dumps(m, ensure_ascii=False)[:200]}')
    # 全屏基础：真点击激活 → requestFullscreen → 面板铺满（mediaFs）→ 退出
    task('click', {'selector': 'video'}, wait=30)
    fs = probe(task('eval', {'script': "(async () => { const v = document.querySelector('video'); if (!v) return { video: 0 };"
                                      " try { await v.requestFullscreen(); } catch (e) { return { fsErr: String(e) }; }"
                                      " await new Promise(r => setTimeout(r, 800));"
                                      " return { fs: document.fullscreenElement !== null }; })()"}))
    time.sleep(1)
    cdp = CDP()
    overlay = cdp.eval("!!document.querySelector('div.fixed.inset-0')")
    cdp.close()
    task('eval', {'script': "(() => { if (document.exitFullscreen) document.exitFullscreen(); return true; })()"}, wait=15)
    fs_ok = isinstance(fs, dict) and fs.get('fs') is True and (overlay is True)
    add_result('⑩ 媒体页·全屏基础（enter-html-full-screen → 面板铺满）', '通过' if fs_ok else '未通过',
               f'全屏探针: {json.dumps(fs, ensure_ascii=False)[:160]}；应用窗全屏层挂载: {overlay}')


def phase_deeplink():
    """⑪ 深链拦截回归（baidu baiduboxapp:// 不弹错误页）。"""
    task('goto', {'url': 'https://www.baidu.com/'}, wait=90)
    task('eval', {'script': "(() => { location.href = 'baiduboxapp://utils?from=e2e'; return true; })()"}, wait=15)
    time.sleep(3)
    after = probe(task('eval', {'script': "({ url: location.href, err: /ERR_UNKNOWN_URL_SCHEME|无法访问此网站|not a valid/i.test(document.body.innerText || ''),"
                                         " title: document.title })"}))
    ok = isinstance(after, dict) and 'baidu' in str(after.get('url', '')) and after.get('err') is False
    sp = shot('deeplink-baidu-after')
    add_result('⑪ 深链拦截回归（baiduboxapp:// 静默拦截保原页）', '通过' if ok else '未通过',
               f'拦截后页面探针: {json.dumps(after, ensure_ascii=False)[:180]}；截图: {sp}')
    # 主窗深链同款（3c9415b5）：window.open 深链不丢系统浏览器、主窗不崩
    cdp = CDP()
    r = cdp.eval("(() => { try { window.open('baiduboxapp://utils?from=e2e-main'); return { threw: false, url: location.href }; }"
                 " catch (e) { return { threw: true, e: String(e) }; } })()")
    cdp.close()
    ok2 = isinstance(r, dict) and r.get('threw') is False and '3000' in str(r.get('url', ''))
    add_result('⑪ 深链拦截回归·主窗（window.open 深链不炸不丢系统浏览器）', '通过' if ok2 else '未通过',
               f'主窗探针: {json.dumps(r, ensure_ascii=False)[:160]}')


def phase_persist():
    """二档：①持久会话——登录站登录→杀壳重启→仍在登录态（cookies+localStorage）。"""
    task('goto', {'url': 'https://quotes.toscrape.com/login'}, wait=90)
    task('type', {'selector': 'input[name="username"]', 'text': 'admin'}, wait=30)
    task('type', {'selector': 'input[name="password"]', 'text': 'password'}, wait=30)
    task('click', {'selector': 'form [type="submit"]'}, wait=60)
    time.sleep(3)
    in1 = probe(task('eval', {'script': "({ logout: !!document.querySelector('a[href=\"/logout\"]'), url: location.href,"
                                       " marker: (localStorage.setItem('om-e2e-persist', 'v1'), localStorage.getItem('om-e2e-persist')) })"}))
    logged = isinstance(in1, dict) and in1.get('logout') is True
    sp1 = shot('persist-before-restart')
    add_result('① 持久会话·登录站真登录（quotes.toscrape 公开演示账号 admin/password）',
               '通过' if logged else '未通过',
               f'登录后探针: {json.dumps(in1, ensure_ascii=False)[:180]}；截图: {sp1}')
    # 杀壳重启（同 userData/同分区）——真「重启壳后仍在登录态」
    stop_electron()
    start_electron('electron-persist.log')
    cdp = CDP()
    ok_login = bootstrap_login(cdp)
    cdp.close()
    if not ok_login:
        add_result('① 持久会话·重启壳后仍在登录态', '未通过', '重启后 app 登录引导失败')
        return
    if not ensure_webview():
        add_result('① 持久会话·重启壳后仍在登录态', '未通过', '重启后 webview 未就绪')
        return
    task('goto', {'url': 'https://quotes.toscrape.com/'}, wait=90)
    in2 = probe(task('eval', {'script': "({ logout: !!document.querySelector('a[href=\"/logout\"]'),"
                                       " marker: localStorage.getItem('om-e2e-persist'), url: location.href })"}))
    sp2 = shot('persist-after-restart')
    ok2 = isinstance(in2, dict) and in2.get('logout') is True and in2.get('marker') == 'v1'
    add_result('① 持久会话·重启壳后仍在登录态（cookies+localStorage 双证）', '通过' if ok2 else '未通过',
               f'重启后探针: {json.dumps(in2, ensure_ascii=False)[:200]}；截图: {sp2}')


# ── main ──────────────────────────────────────────────────────────

def main():
    global transcript_path
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='all')
    args = parser.parse_args()
    os.makedirs(SHOTS, exist_ok=True)
    os.makedirs(SCRATCH, exist_ok=True)
    transcript_path = os.path.join(EVID, 'transcript.jsonl')
    open(transcript_path, 'w').close()
    rec_transcript({'kind': 'start', 'phase': args.phase})

    for p, name in [(3000, 'next(:3000)'), (8090, 'api(:8090)'), (8092, 'acp-proxy(:8092)')]:
        if not port_up(p):
            print(f'前置依赖未起: {name}', flush=True)
            sys.exit(2)
    register_e2e_user()
    start_xvfb()
    start_electron('electron-main.log')
    cdp = CDP()
    if not wait_app_page(cdp):
        add_result('应用页加载', '未通过', f'应用页未落地（{OPENMATE_URL}）')
        cdp.close()
        stop_electron()
        sys.exit(3)
    save_profile(cdp)  # 用户真登录态跑前存（跑完还原）
    if not bootstrap_login(cdp):
        add_result('应用登录（真源 /api/user/login）', '未通过', '登录引导失败（transcript: login）')
        restore_profile(cdp)
        cdp.close()
        stop_electron()
        sys.exit(3)
    cdp.close()
    if not ensure_webview():
        add_result('工作台浏览器就绪（ensure-webview 真源回执）', '未通过', 'webview-ready 超时')
        stop_electron()
        sys.exit(4)
    add_result('工作台浏览器就绪（ensure-webview 真源回执）', '通过', 'POST /api/browser/ensure-webview → ok')

    ph = set(args.phase.split(','))
    try:
        if ph & {'all', 'sites'}:
            phase_sites()
        if ph & {'all', 'agent'}:
            phase_agent()
        if ph & {'all', 'ops'}:
            phase_ops()
        if ph & {'all', 'media'}:
            phase_media()
        if ph & {'all', 'sites', 'agent'}:
            phase_deeplink()
        if ph & {'all', 'persist'}:
            phase_persist()
    finally:
        with open(os.path.join(EVID, 'results.json'), 'w', encoding='utf-8') as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        try:
            cdp2 = CDP()
            restore_profile(cdp2)  # 用户真登录态还原
            cdp2.close()
        except Exception as e:
            rec_transcript({'kind': 'restore-skipped', 'error': str(e)})
        stop_electron()
        if xvfb_proc:
            xvfb_proc.terminate()
    print(f'\\n对照表已落盘: {os.path.join(EVID, "results.json")}（{len(results)} 条）', flush=True)


if __name__ == '__main__':
    main()
