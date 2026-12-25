#!/usr/bin/env python3
"""probe_placeholder_tier.py — 输入框占位符墨阶最淡档（--color-text-placeholder）合规探针。

背景（docs/design-spec.md §13.2 / §八 红线 3）：文字墨阶=3-4 档实色 100/72/60（同一墨色
向背景派生的实色，禁 alpha）；「40% 透明度当次级文字」=永久禁令；一切可读文本 ≥4.5:1。
占位符=最淡档实色（AA 底线附近 4.5~4.8:1），真源 token=packages/openface/styles/face-tier.css
的 --color-text-placeholder（color-mix 实色派生，15 主题自动跟随，禁新造数）。
病灶修前=src/components/codemirror-editor.tsx placeholder 覆层 hsl(var(--muted-foreground)/0.3)
（alpha 文字 + 低于 AA 双踩红线）。

两阶段：
  ① tune    —— 落码前：真机 15 主题 × color-mix 比例网格动态实测（零文件改动），选 AA 底线
                档比例 P（worst 主题落 4.5~4.8:1），stdout 出推荐值。
  ② verify  —— 落码+rebuild-openface-consumers.sh all 之后：真机 15 主题逐测——
                占位符/背景对比度全 ≥4.5、contrast_min ∈ [4.5,4.8]、占位符=最淡档（与
                tertiary 实色档 L* 步距 ≥3 可辨）、颜色零 alpha、空态真机截图（亮暗双族）。

用法:
  python3 scripts/probe_placeholder_tier.py tune
  python3 scripts/probe_placeholder_tier.py verify
环境: PERSIST_USER/PERSIST_PASS（真 users 行）。
依赖: websockets、chromium（/usr/sbin/chromium）。
输出: stdout JSON + ~/wiki/evidence/placeholder-tier-{tune,verify}.json
      + ~/wiki/evidence/placeholder-tier-empty-{dark,light}.png（verify）
"""
from __future__ import annotations

import argparse
import base64
import json
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

SOUL = "http://127.0.0.1:8090"
APP = "http://localhost:3000"
EVID = Path.home() / "wiki" / "evidence"
LOGIN_USER = "e2e_spot_1120"
LOGIN_PASS = "SpotVerify2026"
PROBE_SID = "placeholder-tier-probe"
# 15 主题（含亮暗双族）——与 probe_face_texture.SWEEP_THEMES 同一清单
SWEEP_THEMES = ["dark", "light", "purple", "deep-abyss", "deep-abyss-light", "cream-mocha",
                "cream-mocha-light", "nord-night", "nord-night-light", "obsidian-cyan",
                "obsidian-cyan-light", "twilight-violet", "twilight-violet-light",
                "dune-sand", "dune-sand-light"]
# tune 比例网格（%）：粗扫 20→45 步 0.5，落点=worst 主题对比度 ∈ [4.5, 4.8] 的最大 P（最淡）
TUNE_GRID = [p / 2 for p in range(40, 91)]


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


def seed_login():
    tok = _req("POST", "/api/user/login", body={"username": LOGIN_USER, "password": LOGIN_PASS}, form=True)
    token, uid = tok["access_token"], tok["user_id"]
    try:
        _req("POST", "/api/sessions", token,
             {"id": PROBE_SID, "agent_id": "soulmate", "name": "占位符墨阶合规验证"})
    except Exception as e:  # 幂等容忍：会话已存在
        print(f"[seed] 探针会话已存在（幂等容忍）: {e}", file=sys.stderr)
    return token, uid


class CDP:
    def __init__(self, port=9346):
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


# ── 色彩数学（与 probe_face_texture 同口径：全格式 computed color 解析 + WCAG + CIE L*）──
JS_COLOR = r"""
  const lum = (rgb) => { const f = c => { c/=255; return c<=0.04045 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); };
    return 0.2126*f(rgb[0]) + 0.7152*f(rgb[1]) + 0.0722*f(rgb[2]); };
  const parse = (s) => {
    s = (s || '').trim();
    let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h.split('').map(c => c + c).join('');
      return { rgb: [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)), a: 1, raw: s };
    }
    m = s.match(/rgba?\(([^)]+)\)/);
    if (m) { const p = m[1].split(',').map(x => parseFloat(x)); return { rgb: p.slice(0,3), a: p.length > 3 ? p[3] : 1, raw: s }; }
    m = s.match(/color\(srgb\s+([^)]+)\)/);
    if (m) {
      const p = m[1].replace('/', ' ').split(/\s+/).filter(Boolean).map(x => parseFloat(x));
      return { rgb: p.slice(0,3).map(v => Math.round(v * 255)), a: p.length > 3 ? p[3] : 1, raw: s };
    }
    m = s.match(/^lab\(([^)]+)\)/);
    if (m) {
      const p = m[1].replace('/', ' ').split(/\s+/).filter(Boolean).map(x => parseFloat(x));
      const [L, A, B] = p;
      const f = (t) => t > 6 / 29 ? t * t * t : 3 * (6 / 29) * (6 / 29) * (t - 4 / 29);
      const fx = (L + 16) / 116 + A / 500, fy = (L + 16) / 116, fz = (L + 16) / 116 - B / 200;
      let X = 0.96422 * f(fx), Y = 1.00000 * f(fy), Z = 0.82521 * f(fz);
      const X2 =  0.9555766 * X - 0.0230393 * Y + 0.0631636 * Z;
      const Y2 = -0.0282895 * X + 1.0099416 * Y + 0.0210077 * Z;
      const Z2 =  0.0122982 * X - 0.0204830 * Y + 1.3299098 * Z;
      X = X2; Y = Y2; Z = Z2;
      const lin = [
         3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
        -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z,
         0.0556434 * X - 0.0204830 * Y + 1.0572252 * Z,
      ];
      const enc = (c) => { c = Math.max(0, Math.min(1, c)); const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; return Math.round(Math.max(0, Math.min(255, v * 255))); };
      return { rgb: lin.map(enc), a: p.length > 3 ? p[3] : 1, raw: s };
    }
    m = s.match(/oklab\(([^)]+)\)/);
    if (m) {
      const p = m[1].replace('/', ' ').split(/\s+/).filter(Boolean).map(x => parseFloat(x));
      const [L, A, B] = p;
      const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
      const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
      const s_ = L - 0.0894841775 * A - 1.2914855480 * B;
      const l = l_ * l_ * l_, mm = m_ * m_ * m_, ss = s_ * s_ * s_;
      const lin = [
         4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * ss,
        -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * ss,
        -0.0041960863 * l - 0.7034186147 * mm + 1.7076147010 * ss,
      ];
      const enc = (c) => { c = Math.max(0, Math.min(1, c)); const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; return Math.round(Math.max(0, Math.min(255, v * 255))); };
      return { rgb: lin.map(enc), a: p.length > 3 ? p[3] : 1, raw: s };
    }
    return null;
  };
  const ratio = (fg, bg) => { const L1 = lum(fg), L2 = lum(bg); const hi = Math.max(L1,L2), lo = Math.min(L1,L2);
    return +((hi+0.05)/(lo+0.05)).toFixed(2); };
  const lstar = (rgb) => { const y = lum(rgb);
    const f = y > 216/24389 ? Math.cbrt(y) : (24389/27 * y + 16) / 116;
    return +(116 * f - 16).toFixed(1); };
  const hex = (rgb) => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
"""

# ── 基础测量：占位符覆层/输入框底/墨阶 token（composer 作用域 + ⑤ 实色档作用域）──
BASE_JS = "(() => {" + JS_COLOR + r"""
  const ed = document.querySelector('.om-composer .codemirror-editor') || document.querySelector('.codemirror-editor');
  if (!ed) return { err: 'no codemirror editor' };
  const container = ed.parentElement;
  const ph = Array.from(container.children).find(c => c !== ed && getComputedStyle(c).position === 'absolute') || null;
  const comp = ed.closest('.om-composer') || container;
  // 有效底色=祖先链首个不透明背景
  let bgEl = comp, bg = parse(getComputedStyle(bgEl).backgroundColor);
  while (bg && bg.a < 0.9 && bgEl.parentElement) { bgEl = bgEl.parentElement; bg = parse(getComputedStyle(bgEl).backgroundColor); }
  const tok = (scope, name) => {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:-9999px;top:0;';
    d.style.color = 'var(' + name + ')';
    scope.appendChild(d);
    const c = parse(getComputedStyle(d).color);
    d.remove();
    return c;
  };
  // ⑤ 实色墨阶档作用域（face-tier.css .om-face-tier [data-slot="main-panel"]，合成锚定）
  let s5 = document.getElementById('__probe_tier5');
  if (!s5) {
    s5 = document.createElement('div');
    s5.id = '__probe_tier5';
    s5.style.cssText = 'position:absolute;left:-9999px;top:0;';
    s5.innerHTML = '<div class="om-face-tier"><div data-slot="main-panel"></div></div>';
    document.body.appendChild(s5);
  }
  const s5p = s5.querySelector('[data-slot="main-panel"]');
  const phColor = ph ? parse(getComputedStyle(ph).color) : null;
  const r = comp.getBoundingClientRect();
  const prr = ph ? ph.getBoundingClientRect() : null;
  return {
    placeholder_present: !!ph,
    placeholder_text: ph ? ph.textContent : null,
    placeholder_color: phColor,
    placeholder_rect: prr ? { x: prr.x, y: prr.y, w: prr.width, h: prr.height } : null,
    composer_bg: { rgb: bg.rgb, a: bg.a, hex: hex(bg.rgb), lstar: lstar(bg.rgb) },
    composer_rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    in_tier_scope: !!ph && !!ph.closest('[data-slot="main-panel"], [data-slot="top-bar"], [data-slot="sidebar"]'),
    scope_tokens: {
      primary: tok(comp, '--color-text-primary'),
      secondary: tok(comp, '--color-text-secondary'),
      tertiary: tok(comp, '--color-text-tertiary'),
    },
    tier5_tokens: {
      primary: tok(s5p, '--color-text-primary'),
      secondary: tok(s5p, '--color-text-secondary'),
      tertiary: tok(s5p, '--color-text-tertiary'),
    },
  };
})()
"""

# ── tune：动态 --color-text-placeholder 比例网格（零文件改动，纯计算值实测）──
TUNE_JS = "((ps) => {" + JS_COLOR + r"""
  const ed = document.querySelector('.om-composer .codemirror-editor') || document.querySelector('.codemirror-editor');
  if (!ed) return { err: 'no codemirror editor' };
  const container = ed.parentElement;
  const comp = ed.closest('.om-composer') || container;
  let bgEl = comp, bg = parse(getComputedStyle(bgEl).backgroundColor);
  while (bg && bg.a < 0.9 && bgEl.parentElement) { bgEl = bgEl.parentElement; bg = parse(getComputedStyle(bgEl).backgroundColor); }
  const tok = (scope, name) => {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:-9999px;top:0;';
    d.style.color = 'var(' + name + ')';
    scope.appendChild(d);
    const c = parse(getComputedStyle(d).color);
    d.remove();
    return c;
  };
  let s5 = document.getElementById('__probe_tier5');
  if (!s5) {
    s5 = document.createElement('div');
    s5.id = '__probe_tier5';
    s5.style.cssText = 'position:absolute;left:-9999px;top:0;';
    s5.innerHTML = '<div class="om-face-tier"><div data-slot="main-panel"></div></div>';
    document.body.appendChild(s5);
  }
  const s5p = s5.querySelector('[data-slot="main-panel"]');
  const ter5 = tok(s5p, '--color-text-tertiary');
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;';
  container.appendChild(probe);
  const out = {};
  for (const p of ps) {
    probe.style.color = 'color-mix(in oklab, var(--color-text-primary), var(--color-background) ' + p + '%)';
    const c = parse(getComputedStyle(probe).color);
    out[p] = { hex: hex(c.rgb), lstar: lstar(c.rgb), contrast_bg: ratio(c.rgb, bg.rgb),
               delta_ter5: +(lstar(c.rgb) - lstar(ter5.rgb)).toFixed(1) };
  }
  probe.remove();
  return { bg: { hex: hex(bg.rgb), lstar: lstar(bg.rgb) },
           ter5: { hex: hex(ter5.rgb), lstar: lstar(ter5.rgb) }, grid: out };
})"""


def open_chat(cdp: CDP, token: str, uid: str, tid: str):
    """切主题 → 直载探针会话 → 保证输入框空态（占位符在场）。"""
    mode = 'light' if (tid == 'light' or tid.endswith('-light')) else 'dark'
    cdp.js(f"""(() => {{ localStorage.setItem('openmate-theme', {json.dumps(tid)});
      localStorage.setItem('openmate-theme-mode', {json.dumps(mode)}); return 1; }})()""")
    cdp.call("Page.navigate", url=f"{APP}/chat?session={PROBE_SID}")
    for _ in range(15):
        time.sleep(1)
        if cdp.js("document.querySelectorAll('.om-composer .cm-content').length"):
            break
    if not cdp.js("document.querySelectorAll('.om-composer .cm-content').length"):
        # 服务重启/加载竞态：重导航重试（probe_composer_table 同款）
        for _ in range(30):
            cdp.call("Page.navigate", url=f"{APP}/chat?session={PROBE_SID}")
            time.sleep(2)
            if cdp.js("document.querySelectorAll('.om-composer .cm-content').length"):
                break
    if not cdp.js("document.querySelectorAll('.om-composer .cm-content').length"):
        raise RuntimeError(f"[{tid}] 输入框未渲染 title={cdp.js('document.title')} "
                           f"url={cdp.js('location.href')}")
    # 空态兜底：输入框非空时 Ctrl+A 清空（占位符=value 为空时才渲染）
    if not cdp.js("document.querySelectorAll('.om-composer .codemirror-editor').length && "
                  "Array.from(document.querySelector('.om-composer .codemirror-editor').parentElement.children)"
                  ".some(c => getComputedStyle(c).position === 'absolute')"):
        cdp.js("(() => { const e = document.querySelector('.om-composer .cm-content'); if (e) e.focus(); return 1; })()")
        cdp.call("Input.dispatchKeyEvent", type="keyDown", key="a", code="KeyA", windowsVirtualKeyCode=65, modifiers=2)
        cdp.call("Input.dispatchKeyEvent", type="keyUp", key="a", code="KeyA", windowsVirtualKeyCode=65, modifiers=2)
        cdp.call("Input.dispatchKeyEvent", type="keyDown", key="Backspace", code="Backspace", windowsVirtualKeyCode=8)
        cdp.call("Input.dispatchKeyEvent", type="keyUp", key="Backspace", code="Backspace", windowsVirtualKeyCode=8)
        time.sleep(0.8)


def boot(cdp: CDP, token: str, uid: str):
    cdp.call("Emulation.setDeviceMetricsOverride", width=1440, height=900, deviceScaleFactor=1, mobile=False)
    cdp.call("Page.enable")
    cdp.call("Runtime.enable")
    cdp.call("Page.navigate", url=f"{APP}/login")
    time.sleep(3)
    cdp.js(f"""(() => {{ localStorage.setItem('openmate-token', {json.dumps(token)});
      localStorage.setItem('openmate-user-id', {json.dumps(uid)});
      localStorage.setItem('openmate-user-name', {json.dumps(LOGIN_USER)});
      localStorage.setItem('openmate-input-mode', 'text');
      localStorage.removeItem('openmate-send-mode');
      return 1; }})()""")


# ── ① tune ──────────────────────────────────────────────────────────────────
def run_tune():
    token, uid = seed_login()
    cdp = CDP()
    report = {}
    try:
        boot(cdp, token, uid)
        for tid in SWEEP_THEMES:
            open_chat(cdp, token, uid, tid)
            m = cdp.js(TUNE_JS + f"({json.dumps(TUNE_GRID)})")
            report[tid] = m
            worst = min(v["contrast_bg"] for v in m["grid"].values())
            print(f"[tune] {tid}: bg={m['bg']['hex']} L*{m['bg']['lstar']} ter5={m['ter5']['hex']} "
                  f"L*{m['ter5']['lstar']} worst@grid={worst}")
    finally:
        cdp.close()
    # 选 P：worst 主题对比度 ∈ [4.5, 4.8] 的最大 P（最淡）；全网格单调降
    def key(p):  # JS 对象键语义：String(20.0) === '20'
        return f"{p:g}"

    def min_at(p):
        return min(report[tid]["grid"][key(p)]["contrast_bg"] for tid in SWEEP_THEMES)

    band = [p for p in TUNE_GRID if 4.5 <= min_at(p) <= 4.8]
    candidates = band or [p for p in TUNE_GRID if min_at(p) >= 4.5]
    p_star = max(candidates) if candidates else None
    summary = {
        "p_star": p_star,
        "min_contrast_at_p_star": min_at(p_star) if p_star is not None else None,
        "in_band": bool(band),
        "per_theme_at_p_star": {
            tid: report[tid]["grid"][key(p_star)] for tid in SWEEP_THEMES
        } if p_star is not None else None,
    }
    out = {"p_star": p_star, "summary": summary, "themes": report}
    EVID.mkdir(parents=True, exist_ok=True)
    (EVID / "placeholder-tier-tune.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print("[tune] 推荐 P =", p_star, " min_contrast =", summary["min_contrast_at_p_star"],
          " band =", summary["in_band"])
    print("[tune] 报告落盘", EVID / "placeholder-tier-tune.json")
    return out


# ── ② verify ────────────────────────────────────────────────────────────────
def shot(cdp: CDP, name: str, clip_rect=None):
    """视口直拍（禁 captureBeyondViewport——本 chromium 该路径回陈旧帧，红标实证 0 像素）。
    clip_rect 传入时用 PIL 从直拍图裁特写（页面坐标=视口坐标，doc 恒 1440x900 内）。"""
    EVID.mkdir(parents=True, exist_ok=True)
    data = cdp.call("Page.captureScreenshot", format="png")
    out = EVID / f"placeholder-tier-{name}.png"
    out.write_bytes(base64.b64decode(data["data"]))
    if clip_rect:
        from PIL import Image
        im = Image.open(out).convert("RGB")
        r = clip_rect
        x0, y0 = max(0, int(r["x"]) - 8), max(0, int(r["y"]) - 8)
        x1 = min(im.size[0], int(r["x"] + r["w"]) + 8)
        y1 = min(im.size[1], int(r["y"] + r["h"]) + 8)
        im.crop((x0, y0, x1, y1)).save(out)
    print(f"[shot] {out}")
    return str(out)


def ph_pixels_visible(png_path: str, ph_rect, ph_rgb, tol=30) -> int:
    """占位符真实上屏自检：ph 矩形内接近占位符色的像素数（≥20 判可见）。"""
    from PIL import Image
    im = Image.open(png_path).convert("RGB")
    px = im.load()
    n = 0
    for y in range(max(0, int(ph_rect["y"]) - 2), min(im.size[1], int(ph_rect["y"] + ph_rect["h"]) + 2)):
        for x in range(max(0, int(ph_rect["x"]) - 2), min(im.size[0], int(ph_rect["x"] + ph_rect["w"]) + 2)):
            c = px[x, y]
            if abs(c[0] - ph_rgb[0]) <= tol and abs(c[1] - ph_rgb[1]) <= tol and abs(c[2] - ph_rgb[2]) <= tol:
                n += 1
    return n


def run_verify():
    token, uid = seed_login()
    cdp = CDP()
    report, fails = {}, []
    shots = {}
    try:
        boot(cdp, token, uid)
        for tid in SWEEP_THEMES:
            open_chat(cdp, token, uid, tid)
            m = cdp.js(BASE_JS)
            if not m or m.get("err"):
                fails.append(f"{tid}: 测量失败 {m}")
                continue
            phc, bg = m["placeholder_color"], m["composer_bg"]
            if not m["placeholder_present"]:
                fails.append(f"{tid}: 占位符覆层不在场（输入框非空态）")
                continue
            if phc["a"] != 1:
                fails.append(f"{tid}: 占位符非实色 alpha={phc['a']}")
            c_bg = None
            # 对比度（JS 已算色彩，此处 Python 复核一遍——双算口径）
            def lum(rgb):
                def f(c):
                    c /= 255
                    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
                return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2])
            def lstar(rgb):
                y = lum(rgb)
                f = y ** (1 / 3) if y > 216 / 24389 else (24389 / 27 * y + 16) / 116
                return round(116 * f - 16, 1)
            l1, l2 = lum(phc["rgb"]), lum(bg["rgb"])
            hi, lo = max(l1, l2), min(l1, l2)
            c_bg = round((hi + 0.05) / (lo + 0.05), 2)
            if c_bg < 4.5:
                fails.append(f"{tid}: 占位符/背景对比度 {c_bg} < 4.5")
            # 档位阶梯（实色墨阶 ⑤ 档）：占位符=最淡档、与 tertiary L* 步距 ≥3 可辨
            ter5 = m["tier5_tokens"]["tertiary"]
            if ter5["a"] != 1:
                fails.append(f"{tid}: ⑤ tertiary 非实色（alpha={ter5['a']}）")
            d_ph_bg = abs(lstar(phc["rgb"]) - lstar(bg["rgb"]))
            d_ter_bg = abs(lstar(ter5["rgb"]) - lstar(bg["rgb"]))
            step = abs(lstar(phc["rgb"]) - lstar(ter5["rgb"]))
            if not d_ph_bg < d_ter_bg:
                fails.append(f"{tid}: 占位符非最淡档 |ph-bg|={d_ph_bg} ≥ |ter-bg|={d_ter_bg}")
            if step < 3:
                fails.append(f"{tid}: 占位符/tertiary L* 步距 {step} < 3（视觉差不可辨）")
            report[tid] = {
                "placeholder": {"hex": hex_py(phc["rgb"]), "alpha": phc["a"],
                                "lstar": lstar(phc["rgb"]), "raw": phc.get("raw")},
                "background": {"hex": bg["hex"], "lstar": lstar(bg["rgb"])},
                "contrast_bg": c_bg,
                "tier5": {
                    "primary_lstar": lstar(m["tier5_tokens"]["primary"]["rgb"]),
                    "secondary_lstar": lstar(m["tier5_tokens"]["secondary"]["rgb"]),
                    "tertiary_lstar": lstar(ter5["rgb"]),
                    "tertiary_hex": hex_py(ter5["rgb"]),
                },
                "scope_tertiary_raw": (m["scope_tokens"]["tertiary"] or {}).get("raw"),
                "delta_ph_tertiary": round(step, 1),
                "placeholder_is_faintest": bool(d_ph_bg < d_ter_bg),
                "placeholder_text": m["placeholder_text"],
            }
            print(f"[verify] {tid}: ph={report[tid]['placeholder']['hex']} "
                  f"L*{report[tid]['placeholder']['lstar']} bg L*{report[tid]['background']['lstar']} "
                  f"contrast={c_bg} Δter={step}")
            # 真机截图（空态输入框可见占位符）：亮暗双族各一张 + 占位符真实上屏像素自检
            if tid in ("dark", "light"):
                full = shot(cdp, f"full-{tid}")
                n_px = ph_pixels_visible(full, m["placeholder_rect"], phc["rgb"])
                if n_px < 20:
                    fails.append(f"{tid}: 占位符未真实上屏（ph 矩形内匹配像素 {n_px} < 20）")
                shot(cdp, f"empty-{tid}", clip_rect=m["composer_rect"])
                shots[tid] = {"full": full, "closeup": str(EVID / f"placeholder-tier-empty-{tid}.png"),
                              "ph_pixels": n_px}
    finally:
        cdp.close()
    contrasts = [v["contrast_bg"] for v in report.values()]
    contrast_min = round(min(contrasts), 2) if contrasts else None
    all_pass = bool(len(report) == len(SWEEP_THEMES) and all(c >= 4.5 for c in contrasts))
    if not all_pass:
        fails.append(f"对比度全过断言失败：{len(report)}/{len(SWEEP_THEMES)} 主题，min={contrast_min}")
    if contrast_min is not None and not (4.5 <= contrast_min <= 4.8):
        fails.append(f"contrast_min={contrast_min} 不在 AA 底线带 [4.5, 4.8]（需重 tune）")
    two = {t: {k: report[t][k] for k in ("placeholder", "background", "contrast_bg", "tier5",
                                          "delta_ph_tertiary", "placeholder_is_faintest")}
           for t in ("dark", "light") if t in report}
    out = {
        "contrast_all_pass": all_pass,
        "contrast_min": contrast_min,
        "two_themes_lstar": two,
        "shots": shots,
        "fails": fails,
        "themes": report,
    }
    EVID.mkdir(parents=True, exist_ok=True)
    (EVID / "placeholder-tier-verify.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print("[verify] contrast_all_pass =", all_pass, " contrast_min =", contrast_min)
    for f in fails:
        print(f"[FAIL] {f}")
    print("[verify] 报告落盘", EVID / "placeholder-tier-verify.json")
    if fails:
        raise SystemExit(f"断言失败 {len(fails)} 项")
    print("[PASS] 15 主题占位符/背景对比度全过 + 最淡档/零 alpha/步距可辨")


def hex_py(rgb):
    return '#' + ''.join(f'{max(0, min(255, int(round(v)))):02x}' for v in rgb)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("tune")
    sub.add_parser("verify")
    a = ap.parse_args()
    if a.cmd == "tune":
        run_tune()
    else:
        run_verify()
