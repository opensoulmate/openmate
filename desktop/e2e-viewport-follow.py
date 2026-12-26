#!/usr/bin/env python3
"""e2e-viewport-follow — 远程浏览器「流分辨率跟随面板尺寸」真机验收（2026-12-26 发虚根修）。

根修验证：旧版视口只在挂载时量一次（面板动画/未布局量到 0→吃 960×640 兜底甚至更小，
之后永不跟随）→ <video> object-fill 拉伸小流 = 发虚。修后：首测延后一帧 + ResizeObserver
持续跟随。本 harness 真机改窗口尺寸，验流分辨率（源侧 webview innerWidth/innerHeight +
RTC frameWidth/frameHeight）与视频面板尺寸一致跟随。

用法：python3 desktop/e2e-viewport-follow.py
产出：logs/viewport-follow/{transcript.jsonl, results.json}
"""
import importlib.util
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'desktop'))


def load(name, fname):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, 'desktop', fname))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


H = load('h', 'e2e-agent-screen-rtc.py')
W = load('w', 'e2e-workbench-modes.py')

EVID = os.path.join(ROOT, 'logs', 'viewport-follow')
os.makedirs(EVID, exist_ok=True)
# 独立 userData（单实例锁按 userData 路径隔离）：探针可与用户真机应用并存，互不挤掉
os.environ['XDG_CONFIG_HOME'] = os.path.join(EVID, 'fake-config')
W.EVID = EVID
W.SHOTS = os.path.join(EVID, 'shots')
W.transcript_path = os.path.join(EVID, 'transcript.jsonl')
H.transcript_path = W.transcript_path
open(W.transcript_path, 'w').close()

results = []


def add(item, status, evidence, note=''):
    results.append({'item': item, 'status': status, 'evidence': evidence, 'note': note})
    print(f'[{status}] {item} —— {evidence}', flush=True)


def src_vp(app):
    d = W.source_dump(app, 'innerWidth + "|" + innerHeight')
    ok = [x for x in (d or []) if x.get('ok')]
    if not ok:
        return None
    try:
        w, h = [float(x) for x in str(ok[0]['result']).split('|')[:2]]
        return {'w': w, 'h': h}
    except Exception:
        return None


def rtc_size(app):
    app.eval('window.__omAgentScreenViewer && window.__omAgentScreenViewer.refreshPcStats()')
    time.sleep(1.2)
    st = W.viewer_stats(app) or {}
    return {'w': st.get('width') or 0, 'h': st.get('height') or 0, 'live': st.get('live')}


def main():
    for p, name in [(3000, 'next(:3000)'), (8090, 'api(:8090)'), (8092, 'acp-proxy(:8092)')]:
        if not H.port_up(p):
            print(f'前置依赖未起: {name}', flush=True)
            sys.exit(2)

    H.register_e2e_user()
    W.start_test_server()
    H.start_xvfb()
    H.start_electron('electron-main.log')

    app = H.CDP(H.CDP_APP, H.OPENMATE_URL, 'app')
    if not H.wait_app_page(app):
        add('画源壳应用页加载', '未通过', '应用页未落地')
        app.close(); H.stop_all(); sys.exit(3)
    H.save_profile(app)
    if not H.bootstrap_login(app):
        add('画源壳登录', '未通过', '登录引导失败')
        H.restore_profile(app); app.close(); H.stop_all(); sys.exit(3)

    try:
        # 开远程标签（默认=远程）
        base = f'http://127.0.0.1:{W.TEST_PORT}'
        app.eval(f'window.__omOpenWebTab({json.dumps(base + "/rtc-a.html#vp-follow-" + str(int(time.time())))})')
        st = W.wait_for(app, lambda: (lambda s: s if (W.toggle_state(app) == 'remote' and s and s.get('live')) else None)(W.viewer_stats(app)),
                        45, '默认远程出画')
        if not st:
            add('远程流就绪', '未通过', '远程态未出画')
            return
        add('远程流就绪', '通过', f'live={st.get("live")} toggle={W.toggle_state(app)}')

        # ── before：面板尺寸 / 源侧视口 / RTC 帧尺寸 ──
        box1 = W.video_box(app)
        vp1 = src_vp(app)
        rtc1 = rtc_size(app)
        add('基线记录', '通过', f'box={box1 and int(box1["w"])}x{box1 and int(box1["h"])} vp={vp1} rtc={rtc1}')

        # ── 页面侧埋点：setViewport 调用序列 + video 元素身份（诊断跟随失真）──
        app.eval('''(() => {
          window.__omVpLog = [];
          const h = window.__omAgentScreenViewer;
          const orig = h.setViewport.bind(h);
          h.setViewport = (w, hh) => {
            const vids = Array.from(document.querySelectorAll('video')).map((v) => {
              const r = v.getBoundingClientRect();
              return { w: Math.round(r.width), h: Math.round(r.height), hasSrc: !!v.srcObject };
            });
            window.__omVpLog.push({ w, h: hh, t: Date.now() % 100000, vids });
            return orig(w, hh);
          };
          return 'spying';
        })()''')

        # ── 改窗口尺寸（真机触发面板尺寸变化；Electron CDP 无 Browser.setWindowBounds → xdotool 真改）──
        import subprocess as _sp
        env_x = {**os.environ, 'DISPLAY': H.DISPLAY}
        def _xdo(cmd):
            return _sp.run(cmd, shell=True, capture_output=True, text=True, env=env_x).stdout.strip()
        # 按探针 electron PID 定位其主窗（同 PID 还有 HUD/桌宠小窗，取最大=主窗；真机应用窗口在场，禁误伤）
        import re as _re0
        wins = [w for w in _xdo(f'xdotool search --pid {H.electron_proc.pid}').split() if w]
        best, area = None, 0
        for w in wins:
            g = _xdo(f'xdotool getwindowgeometry {w}')
            m = _re0.search(r'Geometry: (\d+)x(\d+)', g)
            if m and int(m.group(1)) * int(m.group(2)) > area:
                best, area = w, int(m.group(1)) * int(m.group(2))
        new_w, new_h = 1100, 760
        _xdo(f'xdotool windowsize {best} {new_w} {new_h}')
        time.sleep(1)
        g2 = _xdo(f'xdotool getwindowgeometry {best}')
        import re as _re2
        m2 = _re2.search(r'Geometry: (\d+)x(\d+)', g2) if best else None
        rw, rh = (int(m2.group(1)), int(m2.group(2))) if m2 else (0, 0)
        add('窗口改尺寸', '通过' if abs(rw - new_w) < 40 else '未通过',
            f'win={best} → {rw}x{rh}（目标 {new_w}x{new_h}）')

        # ── after：跟随判定（debounce 150ms + WS + 采集泵，留 6s）──
        time.sleep(6)
        box2 = W.video_box(app)
        vp2 = src_vp(app)
        rtc2 = rtc_size(app)
        vlog = app.eval('JSON.stringify(window.__omVpLog || [])')
        allvids = app.eval('JSON.stringify(Array.from(document.querySelectorAll("video")).map((v) => { const r = v.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), hasSrc: !!v.srcObject }; }))')
        add('④ setViewport 调用序列（页面埋点）', '通过', f'{str(vlog)[:400]}')
        add('⑤ video 元素清单（消歧测量对象）', '通过', f'{str(allvids)[:300]}')
        # 手动 setViewport（隔离观看端测量 vs 传输/执行端）
        app.eval(f'window.__omAgentScreenViewer.setViewport({int(box2["w"])}, {int(box2["h"])})')
        time.sleep(2.5)
        vp3 = src_vp(app)
        add('⑥ 手动 setViewport 直达生效（传输+执行端健康）', '通过' if vp3 and abs(vp3['w'] - box2['w']) <= 4 else '未通过',
            f'手动指定 {int(box2["w"])}x{int(box2["h"])} → 源侧 {vp3}')
        followed = bool(box2 and vp2 and abs(vp2['w'] - box2['w']) <= max(4, box2['w'] * 0.02)
                        and abs(vp2['h'] - box2['h']) <= max(4, box2['h'] * 0.02))
        changed = bool(vp1 and vp2 and (abs(vp2['w'] - vp1['w']) > 4 or abs(vp2['h'] - vp1['h']) > 4))
        rtc_match = bool(box2 and rtc2['w'] and abs(rtc2['w'] - box2['w']) <= max(8, box2['w'] * 0.04))
        add('① 源侧视口跟随面板尺寸', '通过' if followed else '未通过',
            f'box2={box2 and int(box2["w"])}x{box2 and int(box2["h"])} vp2={vp2}')
        add('② 尺寸真的变了（非静止假跟随）', '通过' if changed else '未通过', f'vp1={vp1} → vp2={vp2}')
        add('③ RTC 帧尺寸=面板尺寸（流分辨率真值）', '通过' if rtc_match else '未通过',
            f'rtc={rtc2["w"]}x{rtc2["h"]} vs box={box2 and int(box2["w"])}x{box2 and int(box2["h"])} live={rtc2["live"]}')
    finally:
        with open(os.path.join(EVID, 'results.json'), 'w', encoding='utf-8') as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        try:
            H.restore_profile(app)
        except Exception:
            pass
        app.close()
        H.stop_all()
    print(f'\n对照表已落盘: {os.path.join(EVID, "results.json")}', flush=True)


if __name__ == '__main__':
    main()
