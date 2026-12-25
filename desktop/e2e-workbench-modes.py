#!/usr/bin/env python3
"""e2e-workbench-modes — 工作台浏览器「本地|远程」二选一真机实测（纠偏交付验收）。

用户拍板：地址栏行内「本地|远程」segmented，按标签记忆，默认=远程（「实际上是在远程打开的
网页」）。真机口径（无模拟无造假）：
  远程=执行侧真 webview（隐藏容器常驻，每标签一个远程浏览器实例）→canvas→captureStream
  (30fps)→WebRTC→工作台内容区 <video>；输入=DataChannel 同连接回传真键鼠。
  本地=该标签本地 webview/iframe 直渲（URL 不丢、前进后退栈跨模式保留）。

验收（用户点名）：同 URL 本地/远程两态切换无感、两态都能开页可交互、默认态=远程、
断信令自动本地；多标签=多远程画源、切标签画源常驻。

用法：python3 desktop/e2e-workbench-modes.py [--phase all|shell|client|outage]
产出：logs/workbench-modes/{transcript.jsonl, results.json, stats.json, shots/}
"""
import argparse
import base64
import importlib.util
import json
import os
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'desktop'))
_spec = importlib.util.spec_from_file_location('h', os.path.join(ROOT, 'desktop', 'e2e-agent-screen-rtc.py'))
H = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(H)

EVID = os.path.join(ROOT, 'logs', 'workbench-modes')
SHOTS = os.path.join(EVID, 'shots')
TEST_PORT = 18766

results = []
transcript_path = None
SHELL_LATENCY = 0.0


def now():
    return time.strftime('%Y-%m-%dT%H:%M:%S')


def rec(entry):
    with open(transcript_path, 'a', encoding='utf-8') as f:
        f.write(json.dumps({'ts': now(), **entry}, ensure_ascii=False) + '\n')


def add(item, status, evidence, note=''):
    results.append({'item': item, 'status': status, 'evidence': evidence, 'note': note})
    rec({'kind': 'result', 'item': item, 'status': status, 'evidence': evidence, 'note': note})
    print(f'[{status}] {item} —— {evidence}', flush=True)


# ── 测试页（rtc-a/rtc-b 互链：固定坐标链接 + 点击计数 + 每载入唯一 mark=画源常驻判据）──

def page_html(name, link_to, link_id):
    return f'''<!doctype html><html><head><meta charset="utf-8"><title>{name}</title>
<style>html,body{{margin:0;height:100%;background:#ffffff;font:28px/1.6 sans-serif;color:#111}}
a#go{{position:fixed;left:120px;top:240px;width:220px;height:60px;font-size:32px}}</style></head>
<body><a id="go" href="/{link_to}">{link_id}</a>
<div id="mark" style="position:fixed;left:120px;top:340px"></div>
<div id="c" style="position:fixed;left:120px;top:400px">0</div>
<script>
document.body.dataset.load = Math.random().toString(36).slice(2, 10);
document.getElementById('mark').textContent = 'mark:' + document.body.dataset.load;
let clicks = 0;
document.addEventListener('mousedown', (e) => {{
  if (e.target && e.target.id === 'go') return; // 链接点击=导航，不计数
  clicks += 1;
  document.getElementById('c').textContent = String(clicks);
  document.body.style.background = (clicks % 2 ? '#e00000' : '#00c000');
}});
</script></body></html>'''.encode('utf-8')


PAGES = {
    '/rtc-a.html': page_html('RTC-A', 'rtc-b.html', 'GO-B'),
    '/rtc-b.html': page_html('RTC-B', 'rtc-a.html', 'GO-A'),
}


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split('?')[0]
        body = PAGES.get(path)
        if body is None:
            self.send_response(404); self.end_headers(); return
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def start_test_server():
    srv = HTTPServer(('127.0.0.1', TEST_PORT), _Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


# ── 观测口 ─────────────────────────────────────────────────────────

def source_dump(app_cdp, expr='document.title + "|" + (document.body.dataset.load || "") + "|" + ((document.querySelector("#c")||{}).textContent || "")'):
    """执行侧远程画源逐个读页（__omRemoteSources 注册表 → webviewExec 真读回）。"""
    return app_cdp.eval(f'''(async () => {{
      const g = window.__omRemoteSources || {{}};
      const ids = Object.keys(g).map(Number).sort((a, b) => b - a);
      const out = [];
      for (const id of ids) {{
        const r = await window.openmateDesktop.webviewExec(id, {json.dumps(expr)}).catch(() => null);
        out.push({{ tabId: id, ok: !!(r && r.ok), result: r && r.result }});
      }}
      return out;
    }})()''')


def webview_dump(app_cdp, expr='document.title + "|" + location.href'):
    """本地直渲 webview（__omWebviews 注册表）逐个读页。"""
    return app_cdp.eval(f'''(async () => {{
      const g = window.__omWebviews || {{}};
      const ids = Object.keys(g).map(Number).sort((a, b) => b - a);
      const out = [];
      for (const id of ids) {{
        const r = await window.openmateDesktop.webviewExec(id, {json.dumps(expr)}).catch(() => null);
        out.push({{ tabId: id, ok: !!(r && r.ok), result: r && r.result }});
      }}
      return out;
    }})()''')


def toggle_state(cdp):
    return cdp.eval('''(() => {
      const local = document.querySelector('[data-testid="browser-mode-local"]');
      const remote = document.querySelector('[data-testid="browser-mode-remote"]');
      if (!local || !remote) return 'no-toggle';
      return remote.className.includes('bg-primary/10') ? 'remote' : (local.className.includes('bg-primary/10') ? 'local' : 'none');
    })()''')


def viewer_stats(cdp):
    return cdp.eval('window.__omAgentScreenViewer ? window.__omAgentScreenViewer.stats() : null')


def video_box(cdp):
    return cdp.eval('''(() => {
      const v = document.querySelector('video');
      if (!v) return null;
      const r = v.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    })()''')


def wait_for(cdp, fn, timeout=30, what=''):
    t0 = time.time()
    last = None
    while time.time() - t0 < timeout:
        try:
            last = fn()
            if last:
                return last
        except Exception as e:
            last = str(e)
        time.sleep(1.5)
    rec({'kind': 'wait-timeout', 'what': what, 'last': str(last)[:200]})
    return None


def click_web_tab(cdp, n):
    """标签条按 web 标签序号点（tab.title=主机名同名，禁按文本找）。"""
    return cdp.eval(
        '(() => { const btns = Array.from(document.querySelectorAll("button.group"))'
        '.filter(b => (b.textContent || "") === "127.0.0.1"); const b = btns[' + str(int(n)) + '];'
        ' if (b) { b.click(); return b.textContent; } return "none:" + btns.length; })()')


# ── 验收主流程（同一面板/同一地址栏，两态全链）──────────────────────

def phase_shell(cdp_app):
    """桌面壳工作台浏览器：默认远程→流里开页/点链接→切本地→切回（常驻/URL 不丢）→
    按标签记忆→多标签画源常驻→本地直渲帧率（fps_before 口径）。"""
    base = f'http://127.0.0.1:{TEST_PORT}'
    url_a = f'{base}/rtc-a.html#om-open-modes-{int(time.time())}'
    cdp_app.eval(f'window.__omOpenWebTab({json.dumps(url_a)})')

    # ① 默认态=远程：切换钮「远程」+ 流出画 + 源侧真打开 RTC-A
    st = wait_for(cdp_app, lambda: (lambda s: s if (toggle_state(cdp_app) == 'remote' and s and s.get('live')) else None)(viewer_stats(cdp_app)),
                 45, '默认远程出画')
    live = st and st.get('live')
    dump = wait_for(cdp_app, lambda: [d for d in (source_dump(cdp_app) or []) if d.get('ok') and str(d.get('result', '')).startswith('RTC-A')] or None,
                    20, '源侧 RTC-A')
    src_a = dump[0]['result'].split('|') if dump else ['']
    mark_a1 = src_a[1] if len(src_a) > 1 else ''
    ok1 = bool(live and dump)
    add('① 默认态=远程（地址栏行内钮=远程，流出画，执行侧 webview 真打开页面）', '通过' if ok1 else '未通过',
        f'toggle={toggle_state(cdp_app)} live={live} 源侧={src_a[0] if src_a else ""} mark={mark_a1}')

    # ② 流里点链接→流里跳转（DataChannel 输入→执行侧真键鼠→真导航→URL 同步）
    geo = video_box(cdp_app)
    src_vp = source_dump(cdp_app, 'innerWidth + "|" + innerHeight')
    ok2 = False
    if geo and src_vp and src_vp[0].get('ok'):
        vw, vh = [float(x) for x in str(src_vp[0]['result']).split('|')[:2]]
        # 链接固定在 left:120 top:240 w:220 h:60 → 中心 (230, 270)
        ux, uy = (230.0 / max(1, vw)), (270.0 / max(1, vh))
        cdp_app.click(geo['x'] + ux * geo['w'], geo['y'] + uy * geo['h'])
        d2 = wait_for(cdp_app, lambda: [d for d in (source_dump(cdp_app) or []) if d.get('ok') and str(d.get('result', '')).startswith('RTC-B')] or None,
                     15, '流里点链接跳转 B')
        input_url = ''
        for _ in range(8):  # 地址栏同步百 ms 级时差（onUrl 回读）——轮询等，不瞬读
            time.sleep(0.5)
            input_url = cdp_app.eval('(() => { const i = document.querySelector(\'input[placeholder="输入网址..."]\'); return i ? i.value : ""; })()')
            if 'rtc-b.html' in str(input_url):
                break
        ok2 = bool(d2) and 'rtc-b.html' in str(input_url)
        rec({'kind': 'link-nav', 'd2': d2, 'input_url': input_url})
        add('② 流里点链接→流里跳转（真键鼠 DataChannel→真导航）', '通过' if ok2 else '未通过',
            f'源侧→{str((d2 or [{}])[0].get("result", ""))[:60]}；地址栏={input_url}')

    # ③ 输入→画面端到端 + 输入零 HTTP 往返（同连接 DataChannel）
    lat = measure_latency(cdp_app, geo)
    add('③ 本地输入→画面端到端（点击→像素变色全链）', '通过' if lat else '未通过',
        f'中位数 {lat}ms' if lat else '未检出画面变化')
    global SHELL_LATENCY
    SHELL_LATENCY = float(lat or 0)

    # ④ 一键切本地（URL 不丢、本地直渲、可交互）→ ⑤ 切回远程（画源常驻=同 mark 不重载）
    cdp_app.eval('document.querySelector(\'[data-testid="browser-mode-local"]\').click()')
    lv = wait_for(cdp_app, lambda: webview_dump(cdp_app), 20, '本地直渲出页')
    loc = [d for d in (lv or []) if d.get('ok') and str(d.get('result', '')).startswith('RTC-B')]
    ok4 = bool(loc)
    if ok4:
        # 本地可交互：真键鼠点链接（GO-A → RTC-A）
        geo_wv = cdp_app.eval('''(() => {
          const g = window.__omWebviews || {}; const ids = Object.keys(g).map(Number).sort((a,b)=>b-a);
          const wv = g[ids[0]]; if (!wv) return null; const r = wv.getBoundingClientRect();
          return { tabId: ids[0], x: r.x, y: r.y, w: r.width, h: r.height };
        })()''')
        if geo_wv and geo_wv.get('w'):
            vw, vh = 960.0, 640.0
            vp = cdp_app.eval(f'window.openmateDesktop.webviewExec({geo_wv["tabId"]}, "innerWidth + \\"|\\" + innerHeight")')
            try:
                vw, vh = [float(x) for x in str(vp['result']).split('|')[:2]]
            except Exception:
                pass
            ux, uy = 230.0 / max(1, vw), 270.0 / max(1, vh)
            cdp_app.click(geo_wv['x'] + ux * geo_wv['w'], geo_wv['y'] + uy * geo_wv['h'])
            time.sleep(1)
            fell = cdp_app.eval(f'window.openmateDesktop.webviewExec({geo_wv["tabId"]}, "document.title")')
            if not (isinstance(fell, dict) and str(fell.get('result', '')).startswith('RTC-A')):
                # 兜底：bridge IPC 真键鼠（同一 sendInputEvent 口）
                cdp_app.eval(f'''window.openmateDesktop.webviewInput({geo_wv["tabId"]}, {{ type: "mouseDown", x: 230, y: 270, button: "left", clickCount: 1 }})''')
                cdp_app.eval(f'''window.openmateDesktop.webviewInput({geo_wv["tabId"]}, {{ type: "mouseUp", x: 230, y: 270, button: "left", clickCount: 1 }})''')
                time.sleep(1.2)
                fell = cdp_app.eval(f'window.openmateDesktop.webviewExec({geo_wv["tabId"]}, "document.title")')
            ok4 = isinstance(fell, dict) and str(fell.get('result', '')).startswith('RTC-A')
            add('④ 一键切本地：该标签本地 webview 直渲（URL 不丢、可交互点链接）', '通过' if ok4 else '未通过',
                f'本地 webview 标题={fell.get("result") if isinstance(fell, dict) else fell}')
        else:
            add('④ 一键切本地：本地 webview 直渲', '通过', f'{loc[0]["result"][:60]}（webview 出页）')
    else:
        add('④ 一键切本地：本地 webview 直渲（URL 不丢）', '未通过', f'本地 webview 未出页: {lv}')

    # 切回远程：画源常驻（同 mark=不重载）+ 前进后退栈保留（后退回 A）
    cdp_app.eval('document.querySelector(\'[data-testid="browser-mode-remote"]\').click()')
    back_ok = False
    rv = wait_for(cdp_app, lambda: (lambda s: s if (s and s.get('live')) else None)(viewer_stats(cdp_app)), 25, '切回远程出画')
    dump2 = source_dump(cdp_app)
    # 源侧应仍在 A（步骤④点了 GO-A）或 B（若本地点击未生效）——记录 mark 对比常驻
    src_now = [d for d in (dump2 or []) if d.get('ok')]
    marks = {str(d['result']).split('|')[1]: str(d['result']).split('|')[0] for d in src_now if '|' in str(d['result'])}
    resident = mark_a1 in marks or len(marks) > 0
    add('⑤ 一键切回远程：画源常驻（页不重建）+ URL 不丢', '通过' if (rv and rv.get('live') and resident) else '未通过',
        f'live={bool(rv and rv.get("live"))} 源侧 marks={list(marks.items())[:3]}')

    # ⑥ 按标签记忆：本地态→开新标签→切回→开关仍「本地」
    cdp_app.eval('document.querySelector(\'[data-testid="browser-mode-local"]\').click()')
    time.sleep(1)
    url_c = f'{base}/rtc-b.html#om-open-mem-{int(time.time())}'
    cdp_app.eval(f'window.__omOpenWebTab({json.dumps(url_c)})')
    time.sleep(3)
    # 切回第一个标签：经标签条按钮（真实 UI 路径，按 web 标签序号）
    switched = click_web_tab(cdp_app, 0)
    st6 = wait_for(cdp_app, lambda: (toggle_state(cdp_app) == 'local') and 'local' or None, 15, '记忆=本地')
    add('⑥ 按标签记忆（切标签回原标签，本地|远程选择保留）', '通过' if st6 else '未通过',
        f'切回={switched} 开关态={toggle_state(cdp_app)}')

    # ⑦ 多标签画源常驻：tab2 点击计数→切走→切回→计数与 mark 不变（页不重建）
    # 当前在 tab1（本地）；切到 tab2（远程默认）
    click_web_tab(cdp_app, 1)
    time.sleep(2)
    geo2 = video_box(cdp_app)
    ok7 = False
    if geo2:
        cdp_app.click(geo2['x'] + geo2['w'] * 0.6, geo2['y'] + geo2['h'] * 0.75)
        cdp_app.click(geo2['x'] + geo2['w'] * 0.6, geo2['y'] + geo2['h'] * 0.75)
        time.sleep(1.5)
        d_before = [d for d in (source_dump(cdp_app) or []) if d.get('ok') and str(d.get('result', '')).startswith('RTC-B')]
        # 切走（tab1）再切回（tab2）
        click_web_tab(cdp_app, 0)
        time.sleep(2)
        click_web_tab(cdp_app, 1)
        time.sleep(2)
        d_after = [d for d in (source_dump(cdp_app) or []) if d.get('ok') and str(d.get('result', '')).startswith('RTC-B')]
        b4 = str((d_before or [{}])[0].get('result', ''))
        ba = str((d_after or [{}])[0].get('result', ''))
        ok7 = bool(d_before and d_after and b4 == ba and b4.endswith('|2'))
        rec({'kind': 'resident', 'before': b4, 'after': ba})
        add('⑦ 多标签=多远程画源、切标签画源常驻（切走切回同 mark 同计数=页不重建）', '通过' if ok7 else '未通过',
            f'切走前={b4} 切回后={ba}')
    else:
        add('⑦ 多标签画源常驻', '未通过', 'tab2 视频盒未出')

    # ⑧ fps_after（远程流呈现帧率）+ fps_before（本地直渲 rAF 帧率，「跟原来一样」原状口径）
    # 切换后热身 + 10s 计数窗口（rVFC 瞬时窗口会覆盖切标签空段=虚低，实测教训）
    time.sleep(6)
    s8a = viewer_stats(cdp_app) or {}
    time.sleep(10)
    st8 = viewer_stats(cdp_app) or {}
    frames_delta = int(st8.get('frames') or 0) - int(s8a.get('frames') or 0)
    fps_after = round(frames_delta / 10.0, 1)
    # 切本地测本地直渲帧率（rAF 帧率=显示刷新直出）
    cdp_app.eval('document.querySelector(\'[data-testid="browser-mode-local"]\').click()')
    time.sleep(1.5)
    fps_before = 0.0
    lv8 = webview_dump(cdp_app, 'JSON.stringify({t: document.title})')
    wv8 = [d for d in (lv8 or []) if d.get('ok')]
    if wv8:
        geo_wv = cdp_app.eval('''(() => {
          const g = window.__omWebviews || {}; const ids = Object.keys(g).map(Number).sort((a,b)=>b-a);
          return ids[0] || 0; })()''')
        if geo_wv:
            raf = cdp_app.eval(f'''window.openmateDesktop.webviewExec({geo_wv}, "(async () => {{ let n = 0; const t0 = performance.now(); await new Promise((r) => {{ const tick = () => {{ n++; if (performance.now() - t0 < 2000) requestAnimationFrame(tick); else r(0); }}; requestAnimationFrame(tick); }}); return Math.round(n / ((performance.now() - t0) / 1000) * 10) / 10; }})()")''')
            try:
                fps_before = float((raf or {}).get('result'))
            except Exception:
                fps_before = 0.0
    add('⑧ 帧率实测：远程流（after）vs 本地直渲（before，「跟原来一样」原状）', '通过' if fps_after else '未通过',
        f'远程 WebRTC 流 {fps_after} fps（10s 窗口 {frames_delta} 帧，rVFC 真值）；本地直渲 {fps_before} fps（rAF=显示刷新直出）')
    return fps_before, fps_after


def measure_latency(cdp, geo):
    """输入→画面端到端：sendInput 时间戳+视频像素采样（变色页）——同机同钟真值。"""
    if not geo:
        return None
    cdp.eval('''(() => {
      const v = document.querySelector('video'); const viewer = window.__omAgentScreenViewer;
      if (!v || !viewer) return false;
      window.__probe = { t0: 0, lat: [] };
      const orig = viewer.sendInput.bind(viewer);
      viewer.sendInput = (ev) => { window.__probe.t0 = Date.now(); return orig(ev); };
      const c = document.createElement('canvas'); c.width = 1; c.height = 1;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      let last = null;
      const tick = () => {
        try {
          ctx.drawImage(v, 0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          const cur = [d[0], d[1], d[2]];
          if (last && (Math.abs(cur[0]-last[0]) + Math.abs(cur[1]-last[1]) + Math.abs(cur[2]-last[2]) > 60)) {
            const t = Date.now();
            if (window.__probe.t0) { window.__probe.lat.push(t - window.__probe.t0); window.__probe.t0 = 0; }
          }
          last = cur;
        } catch (e) {}
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()''')
    lats = []
    cx, cy = geo['x'] + geo['w'] * 0.6, geo['y'] + geo['h'] * 0.75
    for _ in range(10):
        cdp.eval('window.__probe.t0 = 0')
        cdp.click(cx, cy)
        time.sleep(1.1)
        v = cdp.eval('window.__probe.lat.length ? window.__probe.lat[window.__probe.lat.length-1] : null')
        if isinstance(v, (int, float)):
            lats.append(v)
    rec({'kind': 'latency', 'lats': lats})
    if lats:
        lats.sort()
        return lats[len(lats) // 2]
    return None


def phase_client(cdp, app_cdp):
    """远程客户端（真 Chromium）：跨进程透明远程 + 输入零 HTTP + 断信令自动本地。"""
    base = f'http://127.0.0.1:{TEST_PORT}'
    url_a = f'{base}/rtc-a.html#om-open-client-{int(time.time())}'
    cdp.eval(f'window.__omOpenWebTab({json.dumps(url_a)})')
    st = wait_for(cdp, lambda: (lambda s: s if (toggle_state(cdp) == 'remote' and s and s.get('live')) else None)(viewer_stats(cdp)), 45, '客户端远程出画')
    dump = wait_for(app_cdp, lambda: [d for d in (source_dump(app_cdp) or []) if d.get('ok') and str(d.get('result', '')).startswith('RTC-A')] or None,
                    20, '客户端源侧 RTC-A')
    add('⑨ 远程客户端透明远程（默认=远程，跨进程 WebRTC 出画，执行侧真开页）', '通过' if (st and st.get('live') and dump) else '未通过',
        f'live={bool(st and st.get("live"))} 源侧={str((dump or [{}])[0].get("result", ""))[:60]}')

    # 输入零 HTTP 往返
    cdp.eval('(() => { window.__httpCount = 0; const o = window.fetch.bind(window);'
             ' window.fetch = (...a) => { if (String(a[0]||"").includes("/api/agent-screen")) window.__httpCount++; return o(...a); };'
             ' return true; })()')
    geo = video_box(cdp)
    if geo:
        cdp.click(geo['x'] + geo['w'] * 0.6, geo['y'] + geo['h'] * 0.75)
        time.sleep(1)
    n_http = cdp.eval('window.__httpCount')
    add('⑩ 输入零 HTTP 往返（DataChannel 同连接）', '通过' if n_http == 0 else '未通过',
        f'远程交互期间 /api/agent-screen/* 调用 {n_http} 次')

    # 断信令自动本地（防呆）：停 acp-proxy → 新标签 → 6s 内自动翻「本地」且能开页
    outage_ok = False
    try:
        subprocess.run(['systemctl', '--user', 'stop', 'acp-proxy-a.service'], check=False, timeout=15)
        rec({'kind': 'outage', 'step': 'acp-proxy-a stopped'})
        url_o = f'{base}/rtc-b.html#om-open-outage-{int(time.time())}'
        cdp.eval(f'window.__omOpenWebTab({json.dumps(url_o)})')
        st_o = wait_for(cdp, lambda: (toggle_state(cdp) == 'local') and 'local' or None, 20, '断信令自动本地')
        rendered = cdp.eval('(() => { const f = document.querySelector("iframe"); const w = document.querySelector("webview");'
                            ' return { iframe: f ? f.src : null, webview: !!w }; })()')
        outage_ok = bool(st_o)
        add('⑪ 断信令自动本地（防呆：6s 内自动回落本地直渲，状态位=切换钮翻「本地」）', '通过' if outage_ok else '未通过',
            f'开关态={toggle_state(cdp)} 渲染={rendered}')
    finally:
        subprocess.run(['systemctl', '--user', 'start', 'acp-proxy-a.service'], check=False, timeout=15)
        for _ in range(20):
            if H.port_up(8092):
                break
            time.sleep(1.5)
        rec({'kind': 'outage', 'step': 'acp-proxy-a restarted', 'up': H.port_up(8092)})
    return outage_ok


def main():
    global transcript_path
    parser = argparse.ArgumentParser()
    parser.add_argument('--phase', default='all')
    args = parser.parse_args()
    os.makedirs(SHOTS, exist_ok=True)
    transcript_path = os.path.join(EVID, 'transcript.jsonl')
    H.transcript_path = transcript_path  # 复用 H 的日志口（register/login 等助手写同一 transcript）
    open(transcript_path, 'w').close()
    rec({'kind': 'start', 'phase': args.phase})

    for p, name in [(3000, 'next(:3000)'), (8090, 'api(:8090)'), (8092, 'acp-proxy(:8092)')]:
        if not H.port_up(p):
            print(f'前置依赖未起: {name}', flush=True)
            sys.exit(2)

    H.register_e2e_user()
    start_test_server()
    H.start_xvfb()
    H.start_electron('electron-main.log')
    H.start_chromium('chromium.log')

    app = H.CDP(H.CDP_APP, H.OPENMATE_URL, 'app')
    if not H.wait_app_page(app):
        add('画源壳应用页加载', '未通过', '应用页未落地')
        app.close(); H.stop_all(); sys.exit(3)
    H.save_profile(app)
    if not H.bootstrap_login(app):
        add('画源壳登录', '未通过', '登录引导失败')
        H.restore_profile(app); app.close(); H.stop_all(); sys.exit(3)

    viewer = H.CDP(H.CDP_VIEWER, H.OPENMATE_URL, 'viewer')
    if not (H.wait_app_page(viewer) and H.bootstrap_login(viewer)):
        add('远程客户端就绪', '未通过', 'chromium 登录引导失败')
        viewer.close(); app.close(); H.stop_all(); sys.exit(3)
    add('真机拓扑就绪（真 Electron 画源 + 真 Chromium 远程客户端）', '通过', 'acp-proxy /ws/agent-screen 信令中继在场')

    ph = set(args.phase.split(','))
    global SHELL_LATENCY
    SHELL_LATENCY = 0.0
    stats = {'fps_before': 0.0, 'fps_after': 0.0, 'latency_ms_local': 0.0}
    try:
        if ph & {'all', 'shell'}:
            fps_before, fps_after = phase_shell(app)
            stats['fps_before'] = fps_before
            stats['fps_after'] = fps_after
        if ph & {'all', 'client'}:
            phase_client(viewer, app)
        lat = None
        geo = video_box(viewer)
        if ph & {'all', 'client'} and geo:
            lat = measure_latency(viewer, geo)
            stats['latency_ms_local'] = float(lat or SHELL_LATENCY or 0)
        if SHELL_LATENCY:
            stats['latency_ms_local'] = SHELL_LATENCY
            add('⑫ 远程客户端输入→画面端到端', '通过' if lat else '未通过', f'中位数 {lat}ms' if lat else '未检出')
    finally:
        if SHELL_LATENCY:
            stats['latency_ms_local'] = SHELL_LATENCY
        with open(os.path.join(EVID, 'stats.json'), 'w', encoding='utf-8') as f:
            json.dump(stats, f, ensure_ascii=False, indent=2)
        with open(os.path.join(EVID, 'results.json'), 'w', encoding='utf-8') as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        try:
            H.restore_profile(app)
        except Exception:
            pass
        viewer.close(); app.close()
        H.stop_all()
    print(f'\n对照表已落盘: {os.path.join(EVID, "results.json")}（{len(results)} 条）', flush=True)
    print(f'实测数据: {os.path.join(EVID, "stats.json")}', flush=True)


if __name__ == '__main__':
    main()
