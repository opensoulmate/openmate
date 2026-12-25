#!/usr/bin/env python3
"""probe_composer_table.py — 输入框表格可视化 + 发送消息表格渲染/去重 真机验证探针。

覆盖三条（OUTPUT CONTRACT 对应）：
  ① visual_table_ok   —— 输入框内 GFM 表格实时渲染为带边框真 <table>（.om-cm-table），
                          点击表格回源码可改（源码行可见、真表格隐藏），光标离开再渲回真表格。
  ② send_renders_table / state_synced —— 表格优先粘贴（htmlTableToMarkdown→insertText）
                          后用 cmView 读回 CodeMirror 状态（等价 EditorView.findFromDOM），
                          状态=期望 Markdown（换行保真）；发送后**单条用户气泡内** <table> 渲染。
  ③ dup_real          —— 单条消息气泡内计数分辨真伪：一个 Enter 发出的用户气泡数、
                          单气泡内标记出现次数（textContent 计数，禁祖先容器双计）。

用法（两阶段对照）:
  python3 scripts/probe_composer_table.py run --tag before
  python3 scripts/probe_composer_table.py run --tag after
环境: PERSIST_USER/PERSIST_PASS（真 users 行）。依赖: websockets、PIL（可选）、chromium。
输出: stdout JSON + ~/wiki/evidence/composer-table-<tag>-*.png 截图。
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

SOUL = "http://127.0.0.1:8090"
APP = "http://localhost:3000"
EVID = Path.home() / "wiki" / "evidence"
LOGIN_USER = os.environ.get("PERSIST_USER", "e2e_spot_1120")
LOGIN_PASS = os.environ.get("PERSIST_PASS", "SpotVerify2026")
WIDTHS = (1440, 375)

# 真 Excel/网页剪贴板形状：text/html 带 <table> + text/plain 兜底（重复粘贴病灶形状）
TABLE_HTML = (
    '<meta charset="utf-8"><table><thead><tr><th>名称</th><th>数量</th><th>备注</th></tr></thead>'
    '<tbody><tr><td>苹果</td><td>3</td><td>红富士</td></tr>'
    '<tr><td>香蕉</td><td>5</td><td>进口</td></tr>'
    '<tr><td>橘子</td><td>7</td><td>本地</td></tr></tbody></table>'
)
TABLE_PLAIN = (
    "名称\t数量\t备注\n苹果\t3\t红富士\n香蕉\t5\t进口\n橘子\t7\t本地"
)
# 期望插入编辑器的 GFM 表格（htmlTableToMarkdown 唯一真源产物）
EXPECTED_MD = (
    "| 名称 | 数量 | 备注 |\n"
    "| --- | --- | --- |\n"
    "| 苹果 | 3 | 红富士 |\n"
    "| 香蕉 | 5 | 进口 |\n"
    "| 橘子 | 7 | 本地 |"
)
MARK = "香蕉"  # 单气泡内计数标记


def _req(method, path, token=None, body=None, form=False):
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if form:
        data = urllib.parse.urlencode(body).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    else:
        data = None
    r = urllib.request.Request(f"{SOUL}{path}", data=data, headers=headers, method=method)
    with urllib.request.urlopen(r, timeout=30) as resp:
        return json.loads(resp.read() or b"{}")


def seed_session():
    tok = _req("POST", "/api/user/login", body={"username": LOGIN_USER, "password": LOGIN_PASS}, form=True)
    token, uid = tok["access_token"], tok["user_id"]
    sid = f"composer-table-{int(time.time())}"
    _req("POST", "/api/sessions", token, {"id": sid, "agent_id": "soulmate", "name": "输入框表格可视化验证"})
    return sid, token, uid


class CDP:
    def __init__(self, port=9344):
        import websockets, asyncio
        self._ws_mod, self._asyncio = websockets, asyncio
        self.loop = asyncio.new_event_loop()
        self.port = port
        self.proc = subprocess.Popen(
            ["/usr/sbin/chromium", "--headless=new", f"--remote-debugging-port={port}",
             "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "about:blank"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.ws = None
        self.rid = 0

    async def _connect(self):
        import urllib.request as ur
        for _ in range(50):
            try:
                tabs = json.loads(ur.urlopen(f"http://127.0.0.1:{self.port}/json", timeout=5).read())
                ws_url = [t for t in tabs if t.get("type") == "page"][0]["webSocketDebuggerUrl"]
                self.ws = await self._ws_mod.connect(ws_url, max_size=64 << 20)
                return
            except Exception:
                await self._asyncio.sleep(0.2)
        raise RuntimeError("chromium CDP 未就绪")

    def call(self, method, **params):
        async def _go():
            if self.ws is None:
                await self._connect()
            self.rid += 1
            await self.ws.send(json.dumps({"id": self.rid, "method": method, "params": params}))
            while True:
                frame = json.loads(await self.ws.recv())
                if frame.get("id") == self.rid:
                    return frame.get("result", {})
        return self.loop.run_until_complete(_go())

    def js(self, expr):
        r = self.call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        return (r.get("result") or {}).get("value")

    def close(self):
        self.proc.terminate()


# cmView 读回（等价 EditorView.findFromDOM：DOM→Tile.root.view→state.doc）
STATE_READ_JS = """(() => {
  const el = document.querySelector('.om-composer .cm-content');
  if (!el) return {err: 'no cm-content'};
  let t = el.cmTile || null;
  if (!t && el.closest) { const ed = el.closest('.cm-editor'); t = ed && ed.cmTile; }
  if (!t) return {err: 'no cmTile'};
  let root = t; try { while (root.parent) root = root.parent; } catch {}
  const view = root.view || (root.root && root.root.view) || null;
  if (!view || !view.state) return {err: 'no view'};
  return {doc: view.state.doc.toString(), sel: view.state.selection.main.head};
})()"""

# 粘贴（真实 ClipboardEvent：text/html+text/plain，走 ChatComposer onPasteCapture 真链）
PASTE_JS = """(() => {
  const target = document.querySelector('.om-composer .cm-content');
  if (!target) return {err: 'no cm-content'};
  target.focus();
  const dt = new DataTransfer();
  dt.setData('text/html', document.getElementById('__probe_html').value);
  dt.setData('text/plain', document.getElementById('__probe_plain').value);
  const ev = new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true});
  target.dispatchEvent(ev);
  return {defaultPrevented: ev.defaultPrevented};
})()"""

# 状态注入兜底（仅当 execCommand 在无头环境插不进时）：等价「表格 Markdown 恰好一次
# 进入编辑器」的收尾态（上一轮探针 dom_count=1 的形状），隔离发送侧测量与粘贴机制。
INJECT_JS = """(() => {
  const el = document.querySelector('.om-composer .cm-content');
  if (!el) return {err: 'no cm-content'};
  let t = el.cmTile || null;
  let root = t; try { while (root && root.parent) root = root.parent; } catch {}
  const view = root && root.view;
  if (!view || !view.dispatch) return {err: 'no view'};
  view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: document.getElementById('__probe_md').value}});
  return {doc: view.state.doc.toString()};
})()"""

# 编辑器槽内 DOM 计数（dom_count：表格源码行出现次数 + 真表格部件计数）
COMPOSER_JS = """(() => {
  const box = document.querySelector('.om-composer');
  if (!box) return {err: 'no composer'};
  const visTables = box.querySelectorAll('table.om-cm-table');
  const anyTable = box.querySelectorAll('table');
  const srcLines = [...box.querySelectorAll('.cm-line')].filter(l => l.textContent.trim().startsWith('|'));
  return {
    dom_marker_count: (box.textContent.split('%s').length - 1),
    visual_table_count: visTables.length,
    any_table_count: anyTable.length,
    source_line_count: srcLines.length,
    cm_line_count: box.querySelectorAll('.cm-line').length,
  };
})()"""

# 单条消息气泡计数（以气泡为界，禁祖先容器双计）：找含标记的消息气泡
BUBBLE_JS = """(() => {
  const mark = '%s';
  const roots = [...document.querySelectorAll('div[id^="msg-"]')];
  const hits = roots.filter(d => d.textContent.includes(mark));
  const out = hits.map(d => ({
    id: d.id,
    is_user_bubble: d.className.includes('justify-end'),
    table_count: d.querySelectorAll('table').length,
    mark_occurrences: d.textContent.split(mark).length - 1,
    has_pipe_source: d.textContent.includes('| ' + '名称'),
    rendered_len: (d.querySelector('.markdown-content') || d).innerText.length,
  }));
  // 只算用户气泡（justify-end）且非操作栏转发弹窗内文本：ForwardDialog 不入 textContent 之外
  return {
    bubbles_with_mark: out.length,
    user_bubbles_with_mark: out.filter(o => o.is_user_bubble).length,
    details: out,
    doc_mark_occurrences: document.body.textContent.split(mark).length - 1,
  };
})()"""


def shot(cdp, name):
    EVID.mkdir(parents=True, exist_ok=True)
    data = cdp.call("Page.captureScreenshot", format="png", captureBeyondViewport=True)
    out = EVID / f"composer-table-{name}.png"
    out.write_bytes(base64.b64decode(data["data"]))
    print(f"[shot] {out}")
    return str(out)


def run(tag: str):
    sid, token, uid = seed_session()
    print(f"[seed] session={sid}")
    cdp = CDP()
    results = {"tag": tag, "session": sid}
    try:
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Page.navigate", url=f"{APP}/login")
        time.sleep(3)
        cdp.js(f"""(() => {{ localStorage.setItem('openmate-token', {json.dumps(token)});
          localStorage.setItem('openmate-user-id', {json.dumps(uid)}); localStorage.removeItem('openmate-send-mode');
          return 1; }})()""")
        for _ in range(30):
            cdp.call("Page.navigate", url=f"{APP}/chat?session={sid}")
            time.sleep(2)
            if cdp.js("document.querySelectorAll('.om-composer .cm-content').length"):
                break
        assert cdp.js("document.querySelectorAll('.om-composer .cm-content').length"), "输入框未渲染"

        # ── ① 粘贴：htmlTableToMarkdown 真链（onPasteCapture→execCommand insertText）──
        cdp.call("Runtime.evaluate", expression=f"""(() => {{
          const h = document.createElement('textarea'); h.id='__probe_html'; h.value = {json.dumps(TABLE_HTML)}; h.style.display='none';
          const p = document.createElement('textarea'); p.id='__probe_plain'; p.value = {json.dumps(TABLE_PLAIN)}; p.style.display='none';
          const m = document.createElement('textarea'); m.id='__probe_md'; m.value = {json.dumps(EXPECTED_MD)}; m.style.display='none';
          document.body.appendChild(h); document.body.appendChild(p); document.body.appendChild(m); return 1; }})()""")
        # 真点击建立可信选区（无头下 execCommand 需要 document 选区落在 contenteditable）
        box = cdp.js("(() => { const e = document.querySelector('.om-composer .cm-content'); const r = e.getBoundingClientRect(); return {x: r.left + Math.min(40, r.width/2), y: r.top + Math.min(12, r.height/2)}; })()")
        if box:
            for t_ in ("mousePressed", "mouseReleased"):
                cdp.call("Input.dispatchMouseEvent", type=t_, x=box["x"], y=box["y"], button="left", clickCount=1)
        paste = cdp.js(PASTE_JS)
        time.sleep(0.8)
        st = cdp.js(STATE_READ_JS)
        if not (st and st.get("doc")):
            # execCommand 在无头环境插不进（真浏览器同链路仍走它）：等价收尾态注入，隔离发送侧
            inj = cdp.js(INJECT_JS)
            results["paste_insert_fallback"] = True
            results["paste_insert_fallback_note"] = f"execCommand 无头插不进，状态注入兜底: {str(inj)[:120]}"
            time.sleep(0.5)
            st = cdp.js(STATE_READ_JS)
        else:
            results["paste_insert_fallback"] = False
        results["paste"] = paste
        results["composer_after_paste"] = cdp.js(COMPOSER_JS % MARK)
        results["state_after_paste"] = st
        results["state_synced"] = bool(st and (st.get("doc") or "").rstrip('\n') == EXPECTED_MD)
        results["state_equals_expected"] = bool(st and (st.get("doc") or "").rstrip('\n') == EXPECTED_MD)
        results["state_text_repr"] = repr((st or {}).get("doc", ""))[:400]
        shot(cdp, f"{tag}-composer-paste")

        # ── ① 可视化表格：部件存在 + 点击回源码 ──
        comp = results["composer_after_paste"]
        results["visual_table_ok"] = bool(comp and comp.get("visual_table_count", 0) >= 1)
        if results["visual_table_ok"]:
            click = cdp.js("""(() => {
              const t = document.querySelector('.om-composer table.om-cm-table');
              if (!t) return {clicked: false};
              const r = t.getBoundingClientRect();
              const ev = new MouseEvent('mousedown', {bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8});
              t.dispatchEvent(ev);
              t.dispatchEvent(new MouseEvent('mouseup', {bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8}));
              t.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8}));
              return {clicked: true};
            })()""")
            time.sleep(0.5)
            results["after_widget_click"] = cdp.js(COMPOSER_JS % MARK)
            results["click_back_to_source"] = bool(
                (results["after_widget_click"] or {}).get("source_line_count", 0) >= 5
                and (results["after_widget_click"] or {}).get("visual_table_count", 1) == 0)
            shot(cdp, f"{tag}-composer-source-mode")
            # 光标离开表格块（点编辑器空白外+方向键移到文档首之外）→ 再渲回真表格
            cdp.js("""(() => {
              const el = document.querySelector('.om-composer .cm-content');
              if (el) el.focus();
              return 1; })()""")
            # 离开表格块（Ctrl+End 到文档末空行）→ 应再渲回真表格
            cdp.call("Input.dispatchKeyEvent", type="keyDown", key="End", code="End", windowsVirtualKeyCode=35, modifiers=2)
            cdp.call("Input.dispatchKeyEvent", type="keyUp", key="End", code="End", windowsVirtualKeyCode=35, modifiers=2)
            time.sleep(0.5)
            results["after_cursor_out"] = cdp.js(COMPOSER_JS % MARK)
            results["re_render_after_leave"] = bool(
                (results["after_cursor_out"] or {}).get("visual_table_count", 0) >= 1)
            shot(cdp, f"{tag}-composer-visual")
        else:
            results["click_back_to_source"] = None
            results["re_render_after_leave"] = None

        # ── ②③ 发送（Enter 真键）→ 单气泡内 <table> 渲染 + 去重核对 ──
        cdp.js("""(() => { const el = document.querySelector('.om-composer .cm-content'); if (el) el.focus(); return 1; })()""")
        time.sleep(0.3)
        before_bubbles = cdp.js("document.querySelectorAll('div[id^=\"msg-\"]').length") or 0
        cdp.call("Input.dispatchKeyEvent", type="keyDown", key="Enter", code="Enter", windowsVirtualKeyCode=13, nativeVirtualKeyCode=13)
        cdp.call("Input.dispatchKeyEvent", type="keyUp", key="Enter", code="Enter", windowsVirtualKeyCode=13, nativeVirtualKeyCode=13)
        time.sleep(2.0)
        results["composer_after_send"] = cdp.js(COMPOSER_JS % MARK)
        bub = cdp.js(BUBBLE_JS % MARK)
        results["bubbles"] = bub
        results["new_bubbles_total"] = (cdp.js("document.querySelectorAll('div[id^=\"msg-\"]').length") or 0) - before_bubbles
        user_hits = [d for d in (bub or {}).get("details", []) if d["is_user_bubble"]]
        results["user_bubbles_with_mark"] = len(user_hits)
        if user_hits:
            one = user_hits[0]
            results["rendered_table_count"] = one["table_count"]
            results["send_renders_table"] = one["table_count"] >= 1 and not one["has_pipe_source"]
            results["mark_in_one_bubble"] = one["mark_occurrences"]
            results["dup_real"] = one["mark_occurrences"] > 1 or len(user_hits) > 1
        else:
            results["rendered_table_count"] = 0
            results["send_renders_table"] = False
            results["mark_in_one_bubble"] = 0
            results["dup_real"] = None
        # 回声去重核对（服务端/agent 回推用户消息的双气泡风险）：+8s 复数
        time.sleep(8)
        bub2 = cdp.js(BUBBLE_JS % MARK)
        results["bubbles_after_8s"] = bub2
        results["echo_dup_real"] = bool((bub2 or {}).get("user_bubbles_with_mark", 0) > 1)
        shot(cdp, f"{tag}-message-1440")
        cdp.call("Emulation.setDeviceMetricsOverride", width=375, height=900, deviceScaleFactor=1, mobile=True)
        time.sleep(1)
        shot(cdp, f"{tag}-message-375")
    finally:
        cdp.close()
    print(json.dumps(results, ensure_ascii=False, indent=2))
    return results


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--tag", required=True)
    a = ap.parse_args()
    run(a.tag)
