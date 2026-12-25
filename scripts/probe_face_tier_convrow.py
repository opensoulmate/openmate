#!/usr/bin/env python3
"""probe_face_tier_convrow.py — v3.7 面阶分区+微信式会话行 验证探针（对话页试点）。

用途（两阶段）：
  ① run --tag before|after
     真登录态（真 users 行 /api/user/login 铸 token）→ 真数据铺行（DM 会话+agent 会话，
     消息+未读水位）→ 无头 chromium(CDP) 双端 375/1440 截图 + computed 断言：
       A. 头像高==两行文字块高（≤1px）、头像正方、行高≈头像 1.5 倍、图文距 14-16px
       B. 三区面阶底色（侧栏/主区/顶底右栏）CIE L* 跨度 ∈ [8,15]、两两 ≤15、侧栏最深
       C. 被删发丝线=0px（顶栏下/侧栏边/右栏边/底栏上/会话头下/列表行间）
       D. 三阶字色对比度 ≥4.5:1 逐项（名字 100/消息 72/时间 60）+ 名字>消息>时间 亮度序
     改前跑一次（tag=before，旧构建——只记录基线），改后跑一次（tag=after——全断言）。
  ② compose
     before/after 并排双端 375/1440，落 ~/wiki/evidence/。

用法:
  python3 scripts/probe_face_tier_convrow.py run --tag before
  python3 scripts/probe_face_tier_convrow.py run --tag after
  python3 scripts/probe_face_tier_convrow.py compose
环境: PERSIST_USER/PERSIST_PASS（默认 e2e_spot_1120/SpotVerify2026，真 users 行）。
依赖: websockets、PIL（系统 python3），chromium（/usr/sbin/chromium）。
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
WIDTHS = (375, 1440)

DM_TEXTS = [
    ("接口联调的口径对齐一下：登录走 token 注入，别改握手。", "行，我把断言脚本也顺手补了。"),
    ("设计稿第三版发你了，头像尺寸按两行文字等高算。", "收到，下午给对照截图。"),
    ("周会改到三点，会议室还是 402。", "好，日程我同步到右栏了。"),
]
AGENT_SEEDS = [
    ("会话行试点-A", "帮我把会话列表的行高档距整理成表格。"),
    ("会话行试点-B", "对比一下微信和企业微信的头像留白。"),
    ("会话行试点-C", "把明度差的计算脚本跑一遍出报告。"),
]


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


def seed_data():
    """真数据铺行：DM 会话（名字+消息行+未读）+ agent 会话（名字+时间行）。"""
    tok = _req("POST", "/api/user/login", body={"username": LOGIN_USER, "password": LOGIN_PASS}, form=True)
    token, uid = tok["access_token"], tok["user_id"]
    unread = {}
    # DM 会话行（好友列最近联系）：用户目录挑两个真人 → get-or-create 私聊 → 双向消息
    try:
        directory = _req("GET", "/api/users/directory?limit=5", token=token)
        users = directory.get("users", [])[:2]
    except Exception as e:
        print(f"[seed] 用户目录拉取失败（DM 行降级）: {e}", file=sys.stderr)
        users = []
    for i, u in enumerate(users):
        try:
            conv = _req("POST", "/api/dm/conversations", token=token, body={"peer_id": u["id"]})
            cid = conv["conversation_id"]
            a, b = DM_TEXTS[i % len(DM_TEXTS)]
            now = time.time()
            _req("POST", f"/api/dm/conversations/{cid}/messages", token=token, body={"content": a})
            _req("POST", f"/api/dm/conversations/{cid}/messages", token=token, body={"content": b})
            if i == 0:
                unread[cid] = 3  # 一行真未读 → 头像右上角红点
            print(f"[seed] dm conv={cid} peer={u.get('nickname')}")
        except Exception as e:
            print(f"[seed] DM 会话失败: {e}", file=sys.stderr)
    # agent 会话行（AI 列会话树）：真 sessions 行 + 真消息（第二行=时间/消息行）
    for i, (name, msg) in enumerate(AGENT_SEEDS):
        try:
            sid = f"face-tier-{i}-{int(time.time())}"
            _req("POST", "/api/sessions", token=token, body={"id": sid, "agent_id": "soulmate", "name": name})
            now = time.time()
            _req("POST", f"/api/sessions/{sid}/messages", None, {
                "agent_id": "soulmate",
                "messages": [
                    {"role": "user", "content": msg, "timestamp": now - 120},
                    {"role": "assistant", "content": "好的，整理如下：行高=头像 1.5 倍、图文距 14px、三阶字色。", "timestamp": now - 60},
                ],
            })
            if i == 0:
                unread[sid] = 2
            print(f"[seed] agent session={sid}")
        except Exception as e:
            print(f"[seed] agent 会话失败: {e}", file=sys.stderr)
    # 真未读=对端来信（服务端 session_reads 为真源；本地缓存会被 syncUnreadFromServer
    # 归正，红点必须由对端消息铸成）：以 e2e_spot_1121 登录向两人 DM 会话发 2 条
    try:
        peer_tok = _req("POST", "/api/user/login", body={"username": "e2e_spot_1121", "password": LOGIN_PASS}, form=True)
        conv2 = _req("POST", "/api/dm/conversations", token=peer_tok["access_token"], body={"peer_id": uid})
        cid2 = conv2["conversation_id"]
        _req("POST", f"/api/dm/conversations/{cid2}/messages", token=peer_tok["access_token"],
             body={"content": "在吗？下午的对照截图记得留档。"})
        _req("POST", f"/api/dm/conversations/{cid2}/messages", token=peer_tok["access_token"],
             body={"content": "另外面阶明度差的口径按 L* 算。"})
        print(f"[seed] peer(e2e_spot_1121) → conv={cid2} 真未读 2")
    except Exception as e:
        print(f"[seed] 对端来信失败（红点降级为本地水位）: {e}", file=sys.stderr)
    return token, uid, unread


class CDP:
    def __init__(self, port=9334):
        import websockets, asyncio
        self._ws_mod, self._asyncio = websockets, asyncio
        self.port = port
        self.proc = subprocess.Popen(
            ["/usr/sbin/chromium", "--headless=new", f"--remote-debugging-port={port}",
             "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "about:blank"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.ws = None
        self.rid = 0
        self.loop = self._asyncio.new_event_loop()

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


# ── 测量/断言 JS ─────────────────────────────────────────────────────────────
SELF_HEAL_JS = r"""(() => {
  const inner = document.querySelector('[data-slot="sidebar"]');
  const outer = inner ? inner.parentElement : null;
  const w0 = outer ? outer.getBoundingClientRect().width : 0;
  if (!inner || w0 < 100) {
    const t = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === '切换侧边栏');
    if (t) t.click();
  }
  return outer ? outer.getBoundingClientRect().width : -1;
})()"""

# 好友列（DM 两行式会话行）：before/after 同列对照
FRIENDS_TAB_JS = r"""(() => {
  const t = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === '好友列');
  if (t) t.click();
  return 1;
})()"""

MEASURE_JS = r"""(() => {
  const lum = (rgb) => { const f = c => { c/=255; return c<=0.04045 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); };
    return 0.2126*f(rgb[0]) + 0.7152*f(rgb[1]) + 0.0722*f(rgb[2]); };
  const parse = (s) => {
    s = (s || '').trim();
    let m = s.match(/rgba?\(([^)]+)\)/);
    if (m) { const p = m[1].split(',').map(x => parseFloat(x)); return { rgb: p.slice(0,3), a: p.length > 3 ? p[3] : 1 }; }
    // color-mix 计算值=Chrome 归一为 oklab(L a b)（dark）/color(srgb …)（视管线）——双解
    m = s.match(/color\(srgb\s+([^)]+)\)/);
    if (m) {
      const p = m[1].replace('/', ' ').split(/\s+/).filter(Boolean).map(x => parseFloat(x));
      return { rgb: p.slice(0,3).map(v => Math.round(v * 255)), a: p.length > 3 ? p[3] : 1 };
    }
    m = s.match(/oklab\(([^)]+)\)/);
    if (m) {
      const [L, A, B] = m[1].split(/\s+/).filter(Boolean).map(x => parseFloat(x));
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
      return { rgb: lin.map(enc), a: 1 };
    }
    return null;
  };
  const ratio = (fg, bg) => { const L1 = lum(fg), L2 = lum(bg); const hi = Math.max(L1,L2), lo = Math.min(L1,L2);
    return (hi+0.05)/(lo+0.05); };
  const bgOf = (el) => { let e = el;
    while (e) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.9) return c.rgb; e = e.parentElement; }
    return [255,255,255]; };
  const Lstar = (rgb) => { const Y = lum(rgb); return Y > 0.008856 ? 116*Math.cbrt(Y)-16 : 903.3*Y; };
  const px = (v) => parseFloat(v) || 0;

  // ── 区面阶底色 ──
  const rpWide = document.querySelector('[data-testid="rightpanel-column"] > div');
  const rpNarrow = document.querySelector('[data-testid="rightpanel-column"].fixed');
  const pickRp = () => {
    for (const el of [rpNarrow, rpWide]) {
      if (!el) continue;
      const z = parse(getComputedStyle(el).backgroundColor);
      if (z && z.a > 0.9) return el;
    }
    return rpWide || rpNarrow;
  };
  const zoneEls = {
    topbar: document.querySelector('[data-slot="top-bar"]'),
    sidebar: document.querySelector('[data-slot="sidebar"]'),
    main: document.querySelector('.om-face-tier') || document.body,
    rightpanel: pickRp(),
    bottombar: document.querySelector('[data-slot="bottom-bar"]'),
    dock: document.querySelector('[data-testid="workspace-dock"] > div'),
  };
  const zones = {};
  for (const [k, el] of Object.entries(zoneEls)) {
    zones[k] = el ? parse(getComputedStyle(el).backgroundColor) : null;
  }
  const zoneL = {};
  for (const [k, z] of Object.entries(zones)) if (z && z.a > 0.9) zoneL[k] = Lstar(z.rgb);

  // ── 发丝线 ──
  const lineEl = document.querySelector('[data-slot="topbar-line"]');
  const lineInner = lineEl && lineEl.querySelector(':scope > [data-slot="topbar-line-rule"]');
  const hairlines = {
    topbar_border_bottom: zoneEls.topbar ? getComputedStyle(zoneEls.topbar).borderBottomWidth : null,
    sidebar_border_right: zoneEls.sidebar ? getComputedStyle(zoneEls.sidebar).borderRightWidth : null,
    rightpanel_border_left: zoneEls.rightpanel ? getComputedStyle(zoneEls.rightpanel).borderLeftWidth : null,
    dock_border_left: zoneEls.dock ? getComputedStyle(zoneEls.dock).borderLeftWidth : null,
    bottombar_border_top: zoneEls.bottombar ? getComputedStyle(zoneEls.bottombar).borderTopWidth : null,
    conv_header_line_height: lineEl ? getComputedStyle(lineEl).height : null,
    conv_header_line_bg: lineInner ? getComputedStyle(lineInner).backgroundColor : null,
  };

  // ── 会话列表行（两行式） ──
  const rows = [...document.querySelectorAll('.om-conv-row[data-lines="2"]')].slice(0, 8);
  const rowData = rows.map(row => {
    const av = row.querySelector('.om-conv-avatar');
    const txt = row.querySelector('.om-conv-text');
    const name = row.querySelector('.om-conv-name');
    const msg = row.querySelector('.om-conv-msg, .om-conv-time');
    const dot = row.querySelector('.om-conv-unread-dot');
    const r = row.getBoundingClientRect();
    const ar = av ? av.getBoundingClientRect() : null;
    const tr = txt ? txt.getBoundingClientRect() : null;
    const csName = name ? getComputedStyle(name) : null;
    const csMsg = msg ? getComputedStyle(msg) : null;
    const rowBg = bgOf(row);
    const nameColor = name ? parse(csName.color).rgb : null;
    const msgColor = msg ? parse(csMsg.color).rgb : null;
    return {
      avatar_h: ar ? +ar.height.toFixed(2) : null,
      avatar_w: ar ? +ar.width.toFixed(2) : null,
      text_h: tr ? +tr.height.toFixed(2) : null,
      row_h: +r.height.toFixed(2),
      avatar_left: ar ? +(ar.left - r.left).toFixed(2) : null,
      gap: (ar && tr) ? +(tr.left - ar.right).toFixed(2) : null,
      name_size: csName ? px(csName.fontSize) : null,
      name_line: csName ? px(csName.lineHeight) : null,
      msg_size: csMsg ? px(csMsg.fontSize) : null,
      msg_line: csMsg ? px(csMsg.lineHeight) : null,
      name_color: nameColor, msg_color: msgColor,
      name_ratio: nameColor ? +ratio(nameColor, rowBg).toFixed(2) : null,
      msg_ratio: msgColor ? +ratio(msgColor, rowBg).toFixed(2) : null,
      name_lum: nameColor ? +lum(nameColor).toFixed(4) : null,
      msg_lum: msgColor ? +lum(msgColor).toFixed(4) : null,
      row_border_top: getComputedStyle(row).borderTopWidth,
      row_border_bottom: getComputedStyle(row).borderBottomWidth,
      has_dot: !!dot,
      dot_bg: dot ? (getComputedStyle(dot).backgroundColor || getComputedStyle(dot).getPropertyValue('background-color')) : null,
      indent: row.getAttribute('data-indent') || '0',
    };
  });

  // 三阶字色：时间戳行（时间最暗）——树内第二行 .om-conv-time 单独取
  const timeEls = [...document.querySelectorAll('.om-conv-row .om-conv-time')].slice(0, 4);
  const timeData = timeEls.map(el => {
    const c = parse(getComputedStyle(el).color).rgb;
    return { ratio: +ratio(c, bgOf(el)).toFixed(2), lum: +lum(c).toFixed(4) };
  });

  // 行字色 token 三阶实测（对面阶侧栏底）：无时间行实例时也能量到 60 档
  const sideBg = (zones.sidebar && zones.sidebar.a > 0.9) ? zones.sidebar.rgb : [0, 0, 0];
  const tokenRatios = {};
  {
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:-9999px;top:0;';
    document.body.appendChild(host);
    for (const [k, cls] of [['name', 'om-conv-name'], ['msg', 'om-conv-msg'], ['time', 'om-conv-time']]) {
      const s = document.createElement('span');
      s.className = cls;
      s.textContent = 'x';
      host.appendChild(s);
      const c = parse(getComputedStyle(s).color).rgb;
      tokenRatios[k] = +ratio(c, sideBg).toFixed(2);
    }
    host.remove();
  }

  return { zones, zoneL, hairlines, rows: rowData, times: timeData, tokenRatios,
           row_count: document.querySelectorAll('.om-conv-row').length,
           two_line_rows: rows.length };
})()"""


def do_asserts(m, tag):
    """tag=after：全断言；tag=before：只记录（旧 DOM 无 .om-conv-row）。"""
    zl = m["zoneL"]
    errs = []
    if tag == "after":
        # B. 面阶三区明度（v3.7 判据：侧栏最深、跨度 ∈ [8,15] L*、两两 ≤15；
        #    纯白基准主题白无可抬=chrome 持平，跨度由侧栏压深承担）
        need = ["sidebar", "main", "topbar"]
        if not all(zl.get(k) is not None for k in need):
            errs.append(f"面阶区缺失: {zl}")
        else:
            vals = [v for v in (zl.get("sidebar"), zl.get("main"), zl.get("topbar"), zl.get("bottombar"), zl.get("rightpanel")) if v is not None]
            spread = max(vals) - min(vals)
            if not (8 <= spread <= 15):
                errs.append(f"三区明度跨度 {spread:.1f} ∉ [8,15]: {zl}")
            if zl["sidebar"] >= zl["main"]:
                errs.append(f"侧栏未压深: side={zl['sidebar']:.1f} main={zl['main']:.1f}")
            for a in vals:
                for b in vals:
                    if abs(a - b) > 15:
                        errs.append(f"区间明度差 >15: {a:.1f} vs {b:.1f}")
            white_base = zl["main"] >= 98
            for k in ("topbar", "bottombar", "rightpanel"):
                if zl.get(k) is None:
                    continue
                d = abs(zl[k] - zl["main"])
                if d < 3 and not (white_base and zl[k] >= zl["main"] - 0.5):
                    errs.append(f"{k} 与主区明度差 <3（未分层）: {zl[k]:.1f} vs {zl['main']:.1f}")

        # C. 发丝线=0px
        h = m["hairlines"]
        for k in ("topbar_border_bottom", "sidebar_border_right", "rightpanel_border_left", "bottombar_border_top"):
            if h.get(k) not in ("0px", None):
                errs.append(f"发丝线未删净 {k}={h.get(k)}")
        if h.get("dock_border_left") not in ("0px", None):
            errs.append(f"工作台边线未删净 dock_border_left={h.get('dock_border_left')}")
        if h.get("conv_header_line_height") not in ("0px", None):
            errs.append(f"会话头下线未删净 height={h.get('conv_header_line_height')}")

        # A/D. 会话行
        if m["two_line_rows"] == 0:
            errs.append("两行式会话行=0（行未渲染或未打标）")
        if not any(r.get("has_dot") for r in m["rows"]):
            errs.append("未读红点未出现在任何两行式会话行（真未读缺失）")
        for i, r in enumerate(m["rows"]):
            if r["avatar_h"] is None or r["text_h"] is None:
                errs.append(f"row{i}: 头像/文字块缺失")
                continue
            if abs(r["avatar_h"] - r["text_h"]) > 1:
                errs.append(f"row{i}: 头像高{r['avatar_h']} != 文字块高{r['text_h']}（差>1px）")
            if abs(r["avatar_h"] - r["avatar_w"]) > 1:
                errs.append(f"row{i}: 头像非正方 {r['avatar_w']}x{r['avatar_h']}")
            rh_ratio = r["row_h"] / r["avatar_h"] if r["avatar_h"] else 0
            if not (1.4 <= rh_ratio <= 1.6):
                errs.append(f"row{i}: 行高/头像={rh_ratio:.2f} ∉ [1.4,1.6]")
            if not (14 <= r["gap"] <= 16):
                errs.append(f"row{i}: 图文距 {r['gap']} ∉ [14,16]")
            if r["indent"] == "0" and not (12 <= r["avatar_left"] <= 14):
                errs.append(f"row{i}: 头像左留白 {r['avatar_left']} ∉ [12,14]")
            if r["name_size"] and r["msg_size"]:
                f = r["name_size"] / r["msg_size"]
                if not (1.2 <= f <= 1.3):
                    errs.append(f"row{i}: 名字/消息字号比 {f:.2f} ∉ [1.2,1.3]")
            if not (r["name_ratio"] and r["name_ratio"] >= 4.5):
                errs.append(f"row{i}: 名字对比度 {r['name_ratio']} < 4.5")
            if not (r["msg_ratio"] and r["msg_ratio"] >= 4.5):
                errs.append(f"row{i}: 消息对比度 {r['msg_ratio']} < 4.5")
            if r["name_lum"] is not None and r["msg_lum"] is not None and not (r["name_lum"] > r["msg_lum"]):
                errs.append(f"row{i}: 名字亮度 {r['name_lum']} 未高于消息 {r['msg_lum']}")
            if r["row_border_top"] not in ("0px",) or r["row_border_bottom"] not in ("0px",):
                errs.append(f"row{i}: 行间发丝线 {r['row_border_top']}/{r['row_border_bottom']}")
        for i, t in enumerate(m["times"]):
            if not (t["ratio"] >= 4.5):
                errs.append(f"time{i}: 时间对比度 {t['ratio']} < 4.5")
        tr = m.get("tokenRatios") or {}
        for k in ("name", "msg", "time"):
            if tr.get(k) is not None and tr[k] < 4.5:
                errs.append(f"token {k}: 对比度 {tr[k]} < 4.5")
        if m["times"] and m["rows"] and m["rows"][0]["msg_lum"] is not None:
            tl = min(t["lum"] for t in m["times"])
            if not (tl < m["rows"][0]["msg_lum"]):
                errs.append(f"时间亮度 {tl} 未最暗于消息 {m['rows'][0]['msg_lum']}")
    return errs


def run(tag: str):
    token, uid, unread = seed_data()
    print(f"[seed] user={uid} unread={unread}")
    cdp = CDP()
    try:
        # 视口先钉 1440 再导航：侧栏缺省值在 store 创建时按 window.innerWidth 定
        # （窄视口起跑会把缺省冻成移动端=桌面无左栏，先钉宽再进页）
        cdp.call("Emulation.setDeviceMetricsOverride", width=1440, height=900, deviceScaleFactor=1, mobile=False)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        # 先落到应用域再写登录态+未读水位（真行数据驱动红点）
        cdp.call("Page.navigate", url=f"{APP}/login")
        time.sleep(3)
        cdp.js(f"""(() => {{ localStorage.setItem('openmate-token', {json.dumps(token)});
          localStorage.setItem('openmate-user-id', {json.dumps(uid)});
          localStorage.setItem('openmate-user-name', {json.dumps(LOGIN_USER)});
          localStorage.setItem('openmate-theme', 'dark');
          localStorage.setItem('openmate-theme-mode', 'dark');
          localStorage.setItem('openmate-unread:' + {json.dumps(uid)}, {json.dumps(json.dumps(unread))});
          localStorage.setItem('om-ai-groups-last-seen', JSON.stringify({{}}));
          return 1; }})()""")
        cdp.call("Page.navigate", url=f"{APP}/chat")
        time.sleep(6)
        # 侧栏开合自愈（外层壳宽度=真开合；内层恒 256 不可作判据）+ 好友列（DM 两行式会话行）
        cdp.js(SELF_HEAL_JS)
        time.sleep(2)
        cdp.js(FRIENDS_TAB_JS)
        time.sleep(2)
        print(f"[dom] om-conv-row={cdp.js('document.querySelectorAll(\".om-conv-row\").length') or 0}")
        for w in WIDTHS:
            cdp.call("Emulation.setDeviceMetricsOverride", width=w, height=900, deviceScaleFactor=1, mobile=(w == 375))
            time.sleep(1.5)
            sw = cdp.js(SELF_HEAL_JS)
            time.sleep(1.5)
            print(f"[sidebar {w}] outer_w={sw}")
            m = cdp.js(MEASURE_JS)
            print(f"[measure {w}]", json.dumps(m, ensure_ascii=False))
            errs = do_asserts(m, tag)
            EVID.mkdir(parents=True, exist_ok=True)
            (EVID / f"face-tier-{tag}-{w}.json").write_text(json.dumps(m, ensure_ascii=False, indent=1))
            # 视口截（captureBeyondViewport 会重排 vh 系布局=侧栏假性闭合，血训）；
            # 壳=固定视口高（100svh），视口截即全貌
            shot = cdp.call("Page.captureScreenshot", format="png")
            out = EVID / f"face-tier-{tag}-{w}.png"
            out.write_bytes(base64.b64decode(shot["data"]))
            print(f"[shot] {out}")
            if errs:
                for e in errs:
                    print(f"[FAIL {w}] {e}")
                if tag == "after":
                    raise SystemExit(f"断言失败 {len(errs)} 项（详见上）")
            else:
                print(f"[PASS {w}] 记录/断言全过")
        if tag == "after":
            sweep_themes(cdp)
        print(f"[PASS] {tag}: 双端截图+computed 落盘")
    finally:
        cdp.close()


SWEEP_THEMES = ["dark", "light", "purple", "deep-abyss", "deep-abyss-light", "cream-mocha",
                "cream-mocha-light", "nord-night", "nord-night-light", "obsidian-cyan",
                "obsidian-cyan-light", "twilight-violet", "twilight-violet-light",
                "dune-sand", "dune-sand-light"]


def sweep_themes(cdp: CDP):
    """15 主题逐一切换（localStorage openmate-theme+reload）：面阶跨度 + 行三阶对比度逐主题实测。"""
    report = {}
    fails = []
    for tid in SWEEP_THEMES:
        # 主题家族×明暗模式叠加（theme-core normalizeTheme）：亮色变体必须同设 mode=light
        mode = 'light' if (tid == 'light' or tid.endswith('-light')) else 'dark'
        cdp.js(f"""(() => {{ localStorage.setItem('openmate-theme', {json.dumps(tid)});
          localStorage.setItem('openmate-theme-mode', {json.dumps(mode)}); return 1; }})()""")
        cdp.call("Page.navigate", url=f"{APP}/chat")
        time.sleep(5)
        cdp.js(SELF_HEAL_JS)
        time.sleep(1.5)
        cdp.js(FRIENDS_TAB_JS)
        time.sleep(1.5)
        m = cdp.js(MEASURE_JS)
        zl = m["zoneL"]
        vals = [v for v in (zl.get("sidebar"), zl.get("main"), zl.get("topbar"), zl.get("bottombar"), zl.get("rightpanel")) if v is not None]
        spread = round(max(vals) - min(vals), 2) if vals else None
        ratios = []
        for r in m["rows"]:
            ratios += [r["name_ratio"], r["msg_ratio"]]
        ratios += [t["ratio"] for t in m["times"]]
        ratios += [v for v in (m.get("tokenRatios") or {}).values() if v]
        ratios = [x for x in ratios if x]
        worst = min(ratios) if ratios else None
        report[tid] = {"spread": spread, "worst_contrast": worst, "zoneL": {k: round(v, 1) for k, v in zl.items()}}
        if spread is None or not (8 <= spread <= 15):
            fails.append(f"{tid}: 明度跨度 {spread} ∉ [8,15]")
        if worst is None or worst < 4.5:
            fails.append(f"{tid}: 对比度 {worst} < 4.5")
        print(f"[sweep] {tid}: spread={spread} worst={worst}")
    EVID.mkdir(parents=True, exist_ok=True)
    (EVID / "face-tier-theme-sweep.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    print(f"[sweep] 报告落盘 face-tier-theme-sweep.json")
    if fails:
        for f in fails:
            print(f"[FAIL sweep] {f}")
        raise SystemExit(f"主题扫描断言失败 {len(fails)} 项")
    print("[PASS sweep] 15 主题面阶跨度+对比度全过")


def compose():
    from PIL import Image
    for w in WIDTHS:
        paths = [EVID / f"face-tier-before-{w}.png", EVID / f"face-tier-after-{w}.png"]
        imgs = [Image.open(p).convert("RGB") for p in paths]
        h = max(i.height for i in imgs)
        imgs = [i.resize((int(i.width * h / i.height), h)) for i in imgs]
        gap = 24
        canvas = Image.new("RGB", (sum(i.width for i in imgs) + gap, h), (18, 18, 18))
        x = 0
        for i in imgs:
            canvas.paste(i, (x, 0))
            x += i.width + gap
        out = EVID / f"face-tier-compare-{w}.png"
        canvas.save(out)
        print(f"[compose] {out}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--tag", required=True, choices=["before", "after"])
    sub.add_parser("compose")
    a = ap.parse_args()
    if a.cmd == "run":
        run(a.tag)
    else:
        compose()
