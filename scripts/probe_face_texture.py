#!/usr/bin/env python3
"""probe_face_texture.py — v3.8 五层质感试点（材质/阴影/高光/面阶/文字三级）验收探针。

作用域=试点三角区（左面板 sidebar / 会话区 main / 顶栏 top-bar），一页（对话页）。
五层口径（2026-12-25 用户拍板「开工」）：
  ① 材质=底色+微渐变（上亮下暗几%）+程序噪点（纯 SVG feTurbulence data URI，禁外部素材）
  ② elevation 柔阴影 token 三级（--elevation-1/2/3）
  ③ 面板顶部 1px 内高光（inset top highlight）
  ④ 面阶 L* 跨度 12.8→≈20（同色系 ±10~15 分层；白基准主题 chrome 白无可抬照旧由侧栏承担）
  ⑤ 文字 primary/secondary/tertiary 三级分层（L* 有序阶 + 全面 AA ≥4.5:1）

阶段（两阶段制）：
  ① run --tag before|after
     真登录态（probe_face_tier_convrow.seed_data 复用）→ 固定试点会话
     face-texture-pilot（?session= 直载=before/after 同内容同 viewport）→
     无头 chromium(CDP) 375/1440 截图 + computed 断言：
       A. 三角区面阶 L* 跨度 ≈20（默认主题 ∈ [18,22]），侧<主<chrome
       B. 三面（topbar/sidebar/main）材质=程序噪点+微渐变均在场（background-image 双分层）
       C. topbar/sidebar=顶部 1px inset 高光 + elevation 柔阴影在场
       D. 文字三级 L* 有序（primary>secondary>tertiary）+ 三面×三级对比度 ≥4.5:1
          + 会话行 name/msg/time 三级对侧栏底 ≥4.5:1
       E. 铁律：--hairline 8% 墨量不动（前后逐字节同值）；底栏零触碰（bg/shadow/border
          前后快照全等）；用户/AI 气泡色系不同（色相距 ≥15°）
     改前跑一次（tag=before，只记录基线），改后跑一次（tag=after，全断言）。
  ② sweep [--tag before|after]
     15 主题逐切换：三角区面阶跨度 + 三级/行字色对三角区面 + 气泡底 全对比度扫描。
     after 断言最差 ≥4.5；before 只记录（基线证据）。
  ③ compose
     before/after 并排双端 375/1440，落 ~/wiki/evidence/。

用法:
  python3 scripts/probe_face_texture.py run --tag before
  python3 scripts/probe_face_texture.py run --tag after
  python3 scripts/probe_face_texture.py sweep --tag after
  python3 scripts/probe_face_texture.py compose
环境: PERSIST_USER/PERSIST_PASS（默认 e2e_spot_1120/SpotVerify2026，真 users 行）。
依赖: websockets、PIL（系统 python3），chromium（/usr/sbin/chromium）。
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import probe_face_tier_convrow as base  # noqa: E402  CDP/seed/_req/SELF_HEAL/FRIENDS_TAB 复用

CDP = base.CDP
EVID = base.EVID
APP = base.APP
WIDTHS = base.WIDTHS

PILOT_SID = "face-texture-pilot"
PILOT_MESSAGES = [
    {"role": "user", "content": "质感试点：请用一句话概括五层质感的验收口径。", "timestamp": 1766616000.0},
    {"role": "assistant",
     "content": "好的——①材质=底色+微渐变+程序噪点；②elevation 柔阴影三级；③面板顶部 1px 内高光；"
                "④面阶 L* 跨度≈20（同色系±10~15 分层）；⑤文字 primary/secondary/tertiary 三级分层，"
                "全面 AA ≥4.5:1。底栏零触碰、分割线 8% 墨量不动。",
     "timestamp": 1766616060.0},
    {"role": "user", "content": "试点三角区=左面板/会话区/顶栏，先出 before/after 对比图，等我点头再全站。",
     "timestamp": 1766616120.0},
]


def seed_pilot_session(token: str):
    """固定试点会话（幂等）：会话已带消息则不重复灌，保证 before/after 同内容。"""
    try:
        base._req("POST", "/api/sessions", token=token,
                  body={"id": PILOT_SID, "agent_id": "soulmate", "name": "五层质感试点"})
    except Exception as e:
        print(f"[seed] 试点会话已存在或创建失败（幂等容忍）: {e}", file=sys.stderr)
    try:
        got = base._req("GET", f"/api/sessions/{PILOT_SID}/messages", token=token)
        msgs = got.get("messages") if isinstance(got, dict) else got
        if isinstance(msgs, list) and msgs:
            print(f"[seed] 试点会话已有 {len(msgs)} 条消息（幂等跳过灌入）")
            return
    except Exception as e:
        print(f"[seed] 试点会话消息查询失败（直接灌入）: {e}", file=sys.stderr)
    base._req("POST", f"/api/sessions/{PILOT_SID}/messages", None, {
        "agent_id": "soulmate",
        "messages": PILOT_MESSAGES,
    })
    print(f"[seed] 试点会话 {PILOT_SID} 灌入 {len(PILOT_MESSAGES)} 条固定消息")


# ── 测量 JS：五层质感 + 三角区 + 铁律快照 ──────────────────────────────────────
MEASURE_JS = r"""(() => {
  const lum = (rgb) => { const f = c => { c/=255; return c<=0.04045 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); };
    return 0.2126*f(rgb[0]) + 0.7152*f(rgb[1]) + 0.0722*f(rgb[2]); };
  const parse = (s) => {
    s = (s || '').trim();
    let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h.split('').map(c => c + c).join('');
      return { rgb: [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)), a: 1 };
    }
    m = s.match(/rgba?\(([^)]+)\)/);
    if (m) { const p = m[1].split(',').map(x => parseFloat(x)); return { rgb: p.slice(0,3), a: p.length > 3 ? p[3] : 1 }; }
    m = s.match(/color\(srgb\s+([^)]+)\)/);
    if (m) {
      const p = m[1].replace('/', ' ').split(/\s+/).filter(Boolean).map(x => parseFloat(x));
      return { rgb: p.slice(0,3).map(v => Math.round(v * 255)), a: p.length > 3 ? p[3] : 1 };
    }
    m = s.match(/^lab\(([^)]+)\)/);
    if (m) {
      // CSS lab()=CIE L*a*b*（D50 白点）→XYZ D50→Bradford→XYZ D65→线性→sRGB
      // 锚 ^lab(——oklab(...) 内含 "lab(" 子串，不锚定会把 oklab L 当 CIE L* 解（血训）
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
         0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
      ];
      const enc = (c) => { c = Math.max(0, Math.min(1, c)); const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; return Math.round(Math.max(0, Math.min(255, v * 255))); };
      return { rgb: lin.map(enc), a: p.length > 3 ? p[3] : 1 };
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
      return { rgb: lin.map(enc), a: p.length > 3 ? p[3] : 1 };
    }
    return null;
  };
  const ratio = (fg, bg) => { const L1 = lum(fg), L2 = lum(bg); const hi = Math.max(L1,L2), lo = Math.min(L1,L2);
    return (hi+0.05)/(lo+0.05); };
  // 有效底色=祖先链 alpha 逐层合成（旧「首个不透明」取法遇 lab/oklab 带 α 会失真）
  const bgOf = (el) => {
    const chain = [];
    let e = el;
    while (e) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c) chain.push(c);
      e = e.parentElement;
    }
    let acc = [255, 255, 255];
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = chain[i];
      acc = [0,1,2].map(k => c.rgb[k] * c.a + acc[k] * (1 - c.a));
    }
    return acc.map(Math.round);
  };
  const Lstar = (rgb) => { const Y = lum(rgb); return Y > 0.008856 ? 116*Math.cbrt(Y)-16 : 903.3*Y; };
  const hex = (rgb) => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');

  // ── 三角区 + 铁律快照锚 ──
  const zoneEls = {
    topbar: document.querySelector('[data-slot="top-bar"]'),
    sidebar: document.querySelector('[data-slot="sidebar"]'),
    'sidebar-frame': document.querySelector('[data-slot="sidebar-frame"]'),
    main: document.querySelector('.om-face-tier') || document.body,
    bottombar: document.querySelector('[data-slot="bottom-bar"]'),
    rightpanel: document.querySelector('[data-testid="rightpanel-column"] > div')
      || document.querySelector('[data-testid="rightpanel-column"].fixed'),
    dock: document.querySelector('[data-testid="workspace-dock"] > div'),
  };
  const zones = {}, zoneL = {}, texture = {}, panels = {};
  for (const [k, el] of Object.entries(zoneEls)) {
    if (!el) { zones[k] = null; continue; }
    const cs = getComputedStyle(el);
    const bg = parse(cs.backgroundColor);
    zones[k] = bg ? { hex: hex(bg.rgb), a: +bg.a.toFixed(3) } : null;
    if (bg && bg.a > 0.9) zoneL[k] = +Lstar(bg.rgb).toFixed(2);
    if (['topbar', 'sidebar', 'sidebar-frame', 'main', 'bottombar'].includes(k)) {
      const bgi = cs.backgroundImage || '';
      texture[k] = {
        has_noise: /svg\+xml/.test(bgi),
        has_gradient: /linear-gradient/.test(bgi),
        bg_image: bgi.slice(0, 160),
      };
      panels[k] = {
        box_shadow: cs.boxShadow,
        has_inset: /inset/.test(cs.boxShadow),
        has_elevation: cs.boxShadow !== 'none' && /rgba?\(/.test(cs.boxShadow),
        bg_color: cs.backgroundColor,
        border_top: cs.borderTopWidth + ' ' + cs.borderTopColor,
        border_bottom: cs.borderBottomWidth + ' ' + cs.borderBottomColor,
        border_left: cs.borderLeftWidth + ' ' + cs.borderLeftColor,
        border_right: cs.borderRightWidth + ' ' + cs.borderRightColor,
      };
    }
  }
  const triL = [zoneL.topbar, zoneL.sidebar, zoneL.main].filter(v => v != null);
  const span_tri = triL.length === 3 ? +(Math.max(...triL) - Math.min(...triL)).toFixed(2) : null;

  // ── token 解析（探测 span 挂进各面内实解：v3.8 ⑤ 收口在面作用域，body 级只拿到主题原值） ──
  const resolveToken = (name, host) => {
    const s = document.createElement('span');
    s.style.cssText = 'position:absolute;left:-9999px;top:0;';
    s.style.color = `var(${name})`;
    (host || document.body).appendChild(s);
    const c = parse(getComputedStyle(s).color);
    s.remove();
    return c;
  };
  const tierNames = ['--color-text-primary', '--color-text-secondary', '--color-text-tertiary'];
  const tierHosts = {
    topbar: zoneEls.topbar,
    sidebar: zoneEls.sidebar,
    main: document.querySelector('[data-slot="main-panel"]') || zoneEls.main,
  };
  // 每面实解三级 token（作用域收口后面间同值，逐面记录保真）
  const tiersByZone = {};
  for (const [zk, host] of Object.entries(tierHosts)) {
    tiersByZone[zk] = {};
    for (const n of tierNames) {
      const c = resolveToken(n, host);
      tiersByZone[zk][n] = c ? { hex: hex(c.rgb), lstar: +Lstar(c.rgb).toFixed(2) } : null;
    }
  }
  const tiers = tiersByZone.main;  // 三级分层判定口径=会话区实解值
  const rowNames = { name: '--color-text-primary', msg: '--color-text-row-msg', time: '--color-text-row-time' };
  const rowTiers = {};
  for (const [k, n] of Object.entries(rowNames)) {
    const c = resolveToken(n, tierHosts.sidebar);
    rowTiers[k] = c ? { hex: hex(c.rgb), lstar: +Lstar(c.rgb).toFixed(2) } : null;
  }
  const hairline = resolveToken('--hairline');
  const hairlineInfo = hairline ? { hex: hex(hairline.rgb), a: +hairline.a.toFixed(3) } : null;

  // 三面×三级（面内实解值对本面底）+ 行三级 对侧栏底 的对比度
  const surfaceRgb = {};
  for (const k of ['sidebar', 'main', 'topbar']) {
    const z = zones[k];
    if (z) surfaceRgb[k] = parse(z.hex).rgb;
  }
  const tierContrast = {};
  for (const n of tierNames) {
    tierContrast[n] = {};
    for (const [sk, bg] of Object.entries(surfaceRgb)) {
      const t = (tiersByZone[sk] || {})[n];
      tierContrast[n][sk] = t ? +ratio(parse(t.hex).rgb, bg).toFixed(2) : null;
    }
  }
  const rowContrast = {};
  for (const [k, t] of Object.entries(rowTiers)) {
    if (!t) continue;
    rowContrast[k] = surfaceRgb.sidebar ? +ratio(parse(t.hex).rgb, surfaceRgb.sidebar).toFixed(2) : null;
  }

  // ── 文字普查（三角区全部可见文本：逐字色 vs 最近不透明底） ──
  const census = {};
  for (const zk of ['topbar', 'sidebar', 'main']) {
    const root = zoneEls[zk];
    if (!root) { census[zk] = []; continue; }
    const agg = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    let node;
    while ((node = walker.nextNode())) {
      const t = (node.textContent || '').trim();
      if (!t) continue;
      const el = node.parentElement;
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.5) continue;
      const fg = parse(cs.color);
      if (!fg) continue;
      const bg = bgOf(el);
      const cr = +ratio(fg.rgb, bg).toFixed(2);
      const key = hex(fg.rgb) + '@' + hex(bg);
      const rec = agg.get(key) || { color: hex(fg.rgb), bg: hex(bg), ratio: cr, count: 0, sample: '' };
      rec.count += 1;
      if (!rec.sample) rec.sample = t.slice(0, 24);
      rec.min_ratio = Math.min(rec.min_ratio ?? cr, cr);
      agg.set(key, rec);
    }
    census[zk] = [...agg.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 40);
  }

  // ── 面阶覆盖层清零核验（LeftPanel/SidebarInset 不透明盖面=像素层白改） ──
  const covers = {};
  for (const sel of ['[data-slot="left-panel"]', '[data-slot="sidebar-inset"]']) {
    const el = document.querySelector(sel);
    const c = el ? parse(getComputedStyle(el).backgroundColor) : null;
    covers[sel] = el ? { bg: getComputedStyle(el).backgroundColor, alpha: c ? +c.a.toFixed(3) : null } : null;
  }

  // ── 气泡色系（用户 accent 系 / AI container 系，禁同系） ──
  const bubbles = {};
  {
    const u = document.querySelector('.bg-bubble-user');
    if (u) { const c = parse(getComputedStyle(u).backgroundColor); bubbles.user = c ? hex(c.rgb) : null; }
    const ai = [...document.querySelectorAll('div')].find(d =>
      /(^|\s)bg-card(\s|$)/.test(d.className || '') && /(^|\s)rounded-(lg|xl)(\s|$)/.test(d.className || '')
      && d.closest('.om-face-tier'));
    if (ai) { const c = parse(getComputedStyle(ai).backgroundColor); bubbles.ai = c ? hex(c.rgb) : null; }
    const ub = resolveToken('--color-bubble-user');
    bubbles.user_token = ub ? hex(ub.rgb) : null;
  }

  return {
    zones, zoneL, span_tri, texture, panels, tiers, tiersByZone, rowTiers, tierContrast, rowContrast,
    hairline: hairlineInfo, census, bubbles, covers,
  };
})()"""


def hue_of(rgb):
    r, g, b = [c / 255 for c in rgb]
    mx, mn = max(r, g, b), min(r, g, b)
    d = mx - mn
    if d == 0:
        return None
    if mx == r:
        h = ((g - b) / d) % 6
    elif mx == g:
        h = (b - r) / d + 2
    else:
        h = (r - g) / d + 4
    return h * 60


def hex_rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def do_asserts(m, tag, before=None):
    """tag=after：全断言；tag=before：只记录。"""
    errs = []
    if tag != "after":
        return errs
    # A. 三角区面阶 L* 跨度 ≈20
    sp = m.get("span_tri")
    if sp is None or not (18 <= sp <= 22):
        errs.append(f"三角区 L* 跨度 {sp} ∉ [18,22]（≈20 验收）")
    zl = m["zoneL"]
    if not (zl.get("sidebar", 99) < zl.get("main", -1) < zl.get("topbar", -1)):
        errs.append(f"面阶序不合规（应 侧<主<chrome）: {zl}")
    # B. 材质=程序噪点+微渐变（三面）
    for k in ("topbar", "sidebar", "main"):
        t = (m.get("texture") or {}).get(k) or {}
        if not t.get("has_noise"):
            errs.append(f"{k} 程序噪点缺失（background-image 无 svg noise）")
        if not t.get("has_gradient"):
            errs.append(f"{k} 微渐变缺失（background-image 无 linear-gradient）")
    # B2. 面阶覆盖层清零（LeftPanel/SidebarInset 透明，材质/面阶像素可见）
    for sel, c in (m.get("covers") or {}).items():
        if c is None:
            errs.append(f"覆盖层锚缺失 {sel}")
        elif c.get("alpha") not in (0, 0.0):
            errs.append(f"覆盖层未清零 {sel}: bg={c.get('bg')}（应 transparent）")
    # C. inset 高光 + elevation（topbar 全在本体；侧栏=外层壳 overflow-hidden 会裁外影，
    #    影落 sidebar-frame、高光落 sidebar 本体——分工断言）
    for k in ("topbar", "sidebar"):
        p = (m.get("panels") or {}).get(k) or {}
        if not p.get("has_inset"):
            errs.append(f"{k} 顶部 1px 内高光缺失（box-shadow 无 inset）")
    for k in ("topbar", "sidebar-frame"):
        p = (m.get("panels") or {}).get(k) or {}
        if not p.get("has_elevation"):
            errs.append(f"{k} elevation 柔阴影缺失（box-shadow none）")
    # D. 文字三级有序 + 对比度
    tiers = m.get("tiers") or {}
    ls = [(n, (t or {}).get("lstar")) for n, t in tiers.items()]
    ls = [(n, v) for n, v in ls if v is not None]
    if len(ls) == 3:
        # 三级严格单调（暗族降序/亮族升序皆可）+ 相邻步距 ≥3 L*
        desc = ls[0][1] > ls[1][1] > ls[2][1]
        asc = ls[0][1] < ls[1][1] < ls[2][1]
        if not (desc or asc):
            errs.append(f"文字三级 L* 无序（应严格单调）: {ls}")
        for (n1, v1), (n2, v2) in zip(ls, ls[1:]):
            if abs(v1 - v2) < 3:
                errs.append(f"三级分层步距过小 {n1}→{n2}: {abs(v1 - v2):.1f} L* < 3")
    else:
        errs.append(f"文字三级 token 不全: {tiers}")
    for n, per in (m.get("tierContrast") or {}).items():
        for sk, cr in per.items():
            if cr is not None and cr < 4.5:
                errs.append(f"tier {n} 对 {sk} 对比度 {cr} < 4.5")
    for k, cr in (m.get("rowContrast") or {}).items():
        if cr is not None and cr < 4.5:
            errs.append(f"行字 {k} 对侧栏对比度 {cr} < 4.5")
    # E. 铁律
    if before is not None:
        bh = (before.get("hairline") or {})
        ah = (m.get("hairline") or {})
        if bh and ah and bh != ah:
            errs.append(f"--hairline 变动（8% 墨量禁动）: {bh} → {ah}")
        bb0 = (before.get("panels") or {}).get("bottombar")
        bb1 = (m.get("panels") or {}).get("bottombar")
        if bb0 and bb1:
            for f in ("bg_color", "box_shadow", "border_top", "border_bottom", "border_left", "border_right"):
                if bb0.get(f) != bb1.get(f):
                    errs.append(f"底栏零触碰违规 bottombar.{f}: {bb0.get(f)} → {bb1.get(f)}")
        t0 = (before.get("texture") or {}).get("bottombar")
        t1 = (m.get("texture") or {}).get("bottombar")
        if t0 and t1 and t0.get("bg_image") != t1.get("bg_image"):
            errs.append(f"底栏零触碰违规 bottombar.backgroundImage 变动: {t0.get('bg_image')} → {t1.get('bg_image')}")
    bub = m.get("bubbles") or {}
    if bub.get("user") and bub.get("ai"):
        hu, ha = hue_of(hex_rgb(bub["user"])), hue_of(hex_rgb(bub["ai"]))
        if hu is not None and ha is not None:
            d = abs(hu - ha)
            d = min(d, 360 - d)
            if d < 15:
                errs.append(f"用户/AI 气泡色系过近（色相距 {d:.0f}° < 15°）: {bub}")
    elif not bub.get("user") or not bub.get("ai"):
        # 气泡在场性不硬断（视图状态可变），色系不同性在场时才断
        pass
    return errs


def run(tag: str):
    token, uid, unread = base.seed_data()
    print(f"[seed] user={uid} unread={unread}")
    seed_pilot_session(token)
    cdp = CDP()
    try:
        # 视口先钉 1440 再导航（侧栏缺省宽度按 window.innerWidth 冻结，血训）
        cdp.call("Emulation.setDeviceMetricsOverride", width=1440, height=900, deviceScaleFactor=1, mobile=False)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Page.navigate", url=f"{APP}/login")
        time.sleep(3)
        cdp.js(f"""(() => {{ localStorage.setItem('openmate-token', {json.dumps(token)});
          localStorage.setItem('openmate-user-id', {json.dumps(uid)});
          localStorage.setItem('openmate-user-name', {json.dumps(base.LOGIN_USER)});
          localStorage.setItem('openmate-theme', 'dark');
          localStorage.setItem('openmate-theme-mode', 'dark');
          localStorage.setItem('openmate-unread:' + {json.dumps(uid)}, {json.dumps(json.dumps(unread))});
          localStorage.setItem('om-ai-groups-last-seen', JSON.stringify({{}}));
          return 1; }})()""")
        # ?session= 直载固定试点会话 = before/after 同内容
        cdp.call("Page.navigate", url=f"{APP}/chat?session={PILOT_SID}")
        time.sleep(6)
        cdp.js(base.SELF_HEAL_JS)
        time.sleep(2)
        cdp.js(base.FRIENDS_TAB_JS)
        time.sleep(2)
        print(f"[dom] session={cdp.js('document.title')}")
        before = None
        p = EVID / f"face-texture-before-{WIDTHS[0]}.json"
        if tag == "after" and p.exists():
            before = json.loads(p.read_text())
        for w in WIDTHS:
            cdp.call("Emulation.setDeviceMetricsOverride", width=w, height=900, deviceScaleFactor=1, mobile=(w == 375))
            time.sleep(1.5)
            sw = cdp.js(base.SELF_HEAL_JS)
            time.sleep(1.5)
            print(f"[sidebar {w}] outer_w={sw}")
            m = cdp.js(MEASURE_JS)
            print(f"[measure {w}]", json.dumps({k: m[k] for k in ("span_tri", "zoneL")}, ensure_ascii=False))
            errs = do_asserts(m, tag, before=json.loads((EVID / f"face-texture-before-{w}.json").read_text())
                              if tag == "after" and (EVID / f"face-texture-before-{w}.json").exists() else None)
            EVID.mkdir(parents=True, exist_ok=True)
            (EVID / f"face-texture-{tag}-{w}.json").write_text(json.dumps(m, ensure_ascii=False, indent=1))
            shot = cdp.call("Page.captureScreenshot", format="png")
            out = EVID / f"face-texture-{tag}-{w}.png"
            out.write_bytes(base64.b64decode(shot["data"]))
            print(f"[shot] {out}")
            census_min = min([r["ratio"] for zk in m["census"].values() for r in zk] or [99])
            print(f"[census {w}] worst={census_min}")
            if errs:
                for e in errs:
                    print(f"[FAIL {w}] {e}")
                if tag == "after":
                    raise SystemExit(f"断言失败 {len(errs)} 项（详见上）")
            else:
                print(f"[PASS {w}] 记录/断言全过")
        if tag == "after":
            sweep_themes(cdp, tag)
        print(f"[PASS] {tag}: 双端截图+computed 落盘")
    finally:
        cdp.close()


SWEEP_THEMES = ["dark", "light", "purple", "deep-abyss", "deep-abyss-light", "cream-mocha",
                "cream-mocha-light", "nord-night", "nord-night-light", "obsidian-cyan",
                "obsidian-cyan-light", "twilight-violet", "twilight-violet-light",
                "dune-sand", "dune-sand-light"]


def sweep_themes(cdp: CDP, tag: str = "after"):
    """15 主题逐一切换：三角区面阶跨度 + 文字三级/行字色对比度逐主题实测。
    after：最差对比度 ≥4.5 断言；before：只记录。"""
    report = {}
    fails = []
    worst_all = 99
    for tid in SWEEP_THEMES:
        mode = 'light' if (tid == 'light' or tid.endswith('-light')) else 'dark'
        cdp.js(f"""(() => {{ localStorage.setItem('openmate-theme', {json.dumps(tid)});
          localStorage.setItem('openmate-theme-mode', {json.dumps(mode)}); return 1; }})()""")
        cdp.call("Page.navigate", url=f"{APP}/chat?session={PILOT_SID}")
        time.sleep(5)
        cdp.js(base.SELF_HEAL_JS)
        time.sleep(1.5)
        cdp.js(base.FRIENDS_TAB_JS)
        time.sleep(1.5)
        m = cdp.js(MEASURE_JS)
        ratios = []
        for per in (m.get("tierContrast") or {}).values():
            ratios += [v for v in per.values() if v]
        ratios += [v for v in (m.get("rowContrast") or {}).values() if v]
        # 渲染文本普查也入账（三角区真实文字），最差=两者取严
        ratios += [r["ratio"] for zk in m.get("census", {}).values() for r in zk]
        ratios = [x for x in ratios if x]
        worst = round(min(ratios), 2) if ratios else None
        worst_all = min(worst_all, worst or 99)
        tier_worst = round(min([v for per in (m.get("tierContrast") or {}).values() for v in per.values() if v]
                               + [v for v in (m.get("rowContrast") or {}).values() if v] or [99]), 2)
        report[tid] = {
            "span_tri": m.get("span_tri"), "zoneL": m.get("zoneL"),
            "worst_contrast_all": worst, "worst_contrast_tiers": tier_worst,
            "tiers": m.get("tiers"), "rowTiers": m.get("rowTiers"),
            "census_fails": [r for zk in m.get("census", {}).values() for r in zk if r["ratio"] < 4.5][:8],
        }
        print(f"[sweep] {tid}: span={m.get('span_tri')} tiers_worst={tier_worst} all_worst={worst}")
        if tag == "after":
            if tier_worst is None or tier_worst < 4.5:
                fails.append(f"{tid}: 三级/行字对比度最差 {tier_worst} < 4.5")
    EVID.mkdir(parents=True, exist_ok=True)
    (EVID / f"face-texture-theme-sweep-{tag}.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    print(f"[sweep] 报告落盘 face-texture-theme-sweep-{tag}.json  worst_all_15={round(worst_all, 2)}")
    if fails:
        for f in fails:
            print(f"[FAIL sweep] {f}")
        raise SystemExit(f"主题扫描断言失败 {len(fails)} 项")
    print(f"[PASS sweep] 15 主题三级/行字对比度全过（最差 {round(worst_all, 2)}）")


def compose():
    from PIL import Image
    for w in WIDTHS:
        paths = [EVID / f"face-texture-before-{w}.png", EVID / f"face-texture-after-{w}.png"]
        imgs = [Image.open(p).convert("RGB") for p in paths]
        h = max(i.height for i in imgs)
        imgs = [i.resize((int(i.width * h / i.height), h)) for i in imgs]
        gap = 24
        canvas = Image.new("RGB", (sum(i.width for i in imgs) + gap, h), (18, 18, 18))
        x = 0
        for i in imgs:
            canvas.paste(i, (x, 0))
            x += i.width + gap
        out = EVID / f"face-texture-compare-{w}.png"
        canvas.save(out)
        print(f"[compose] {out}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--tag", required=True, choices=["before", "after"])
    s = sub.add_parser("sweep")
    s.add_argument("--tag", default="after", choices=["before", "after"])
    sub.add_parser("compose")
    a = ap.parse_args()
    if a.cmd == "run":
        run(a.tag)
    elif a.cmd == "sweep":
        cdp = CDP()
        try:
            token, uid, unread = base.seed_data()
            seed_pilot_session(token)
            cdp.call("Emulation.setDeviceMetricsOverride", width=1440, height=900, deviceScaleFactor=1, mobile=False)
            cdp.call("Page.enable")
            cdp.call("Runtime.enable")
            cdp.call("Page.navigate", url=f"{APP}/login")
            time.sleep(3)
            cdp.js(f"""(() => {{ localStorage.setItem('openmate-token', {json.dumps(token)});
              localStorage.setItem('openmate-user-id', {json.dumps(uid)});
              localStorage.setItem('openmate-user-name', {json.dumps(base.LOGIN_USER)});
              localStorage.setItem('openmate-unread:' + {json.dumps(uid)}, {json.dumps(json.dumps(unread))});
              localStorage.setItem('om-ai-groups-last-seen', JSON.stringify({{}}));
              return 1; }})()""")
            sweep_themes(cdp, a.tag)
        finally:
            cdp.close()
    else:
        compose()
