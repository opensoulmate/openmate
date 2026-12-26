// browser-task-runner — 内置浏览器自动化执行器（SoulMate ↔ OpenMate 应用的客户端侧）。
//
// 连 acp-proxy 的 /ws/browser 长连接领任务，在 Electron <webview>（workspace 浏览器
// 标签，真 Chromium 面板）里执行：真实键鼠（sendInputEvent）+ 页面本体 DOM（executeJavaScript）。
// 同一扇窗语义：用户随时手动接管（真实输入立刻生效）；接管检测=页面输入时间戳 > AI 动作
// 结束时刻 → 执行器暂停（⏸），直到 agent 调 resume（用户说"继续"）。
// 窗口折叠=webview 隐藏照跑，展开=用户实时观看（真浏览器画面，不是截图流）。
//
// 凭据保险柜（Hermes 借鉴清单第 10 件）：vault 动作在此解析凭据引用并直写页面字段——
// **明文只在本执行器与页面字段之间短暂存在**，WS/bridge/回执/agent 上下文只见引用与
// 计数；已代填的值注册进本地脱敏器，后续任何页面读取（snapshot/eval）回吐前一律 ***。

import {
  listCredentials,
  resolveCredential,
  touchCredential,
  emitVaultAudit,
  isSensitiveFieldKey,
  type CredentialPublic,
} from './credential-vault';
import { generateTotp } from './totp';
import { registerFilledSecrets, scrubText, scrubDeep } from './secret-redactor';
import { startAgentScreenRtcProducer } from './agent-screen-rtc-producer';
import { startRemoteBrowserSource } from './remote-browser-source';
import { isAgentScreenRemoteUrl, agentScreenCanonicalUrl, agentScreenSessionKey, updateTabMemory } from '@opensoulmate/openface/lib/agent-screen-rtc';

type Bridge = {
  webviewExec: (tabId: number, code: string) => Promise<{ ok: boolean; result?: any; error?: string }>;
  webviewInput: (tabId: number, event: any) => Promise<{ ok: boolean; error?: string }>;
  webviewNav: (tabId: number, url: string) => Promise<{ ok: boolean; error?: string }>;
  webviewCapture: (tabId: number) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  // 直驱面补齐（2026-12-25 盘缺口）：历史导航（后退/前进/刷新/停止）+ 文件上传（真实文件塞
  // input[type=file]）；下载回执流（will-download 落盘逐条回传，agent 取路径）。
  webviewHistory?: (tabId: number, action: string) => Promise<{ ok: boolean; error?: string }>;
  webviewUpload?: (tabId: number, selector: string, paths: string[]) => Promise<{ ok: boolean; result?: any; error?: string }>;
  getDownloadLog?: () => { name: string; path: string; state: string; url?: string; at: number }[];
};

const INJECT_BEHAVIOR_LOG = `(() => {
  if (window.__omInputHooked) return true;
  window.__omInputHooked = true;
  window.__omInputLog = [];
  window.__omBehaviorLog = [];
  function push(ev) {
    ev.ts = Date.now();
    window.__omBehaviorLog.push(ev);
    if (window.__omBehaviorLog.length > 100) window.__omBehaviorLog.shift();
  }
  function describe(el) {
    if (!el) return '';
    var tag = (el.tagName || '').toLowerCase();
    var text = ((el.innerText || '') + '').trim().replace(/\\s+/g, ' ').slice(0, 24)
      || ((el.placeholder || '') + '').slice(0, 24)
      || ((el.getAttribute && el.getAttribute('aria-label')) || '').slice(0, 24)
      || ((el.id || el.name || '') + '').slice(0, 24);
    return text ? tag + '「' + text + '」' : tag;
  }
  ['mousedown','keydown','wheel'].forEach(function (t) {
    window.addEventListener(t, function () {
      window.__omInputLog.push(Date.now());
      if (window.__omInputLog.length > 30) window.__omInputLog.shift();
    }, { capture: true, passive: true });
  });
  window.addEventListener('mousedown', function (e) {
    push({ type: 'click', target: describe(e.target), url: location.href });
    recStep({ action: 'click', selector: cssPath(e.target), text: describe(e.target) });
  }, { capture: true, passive: true });
  var hoverTimer = null, lastHoverEl = null;
  window.addEventListener('mousemove', function (e) {
    var el = document.elementFromPoint(e.clientX, e.clientY);
    if (el === lastHoverEl) return;
    lastHoverEl = el;
    if (hoverTimer) clearTimeout(hoverTimer);
    var x = Math.round(e.clientX), y = Math.round(e.clientY);
    hoverTimer = setTimeout(function () {
      push({ type: 'hover', target: describe(el), x: x, y: y, url: location.href });
    }, 400);
  }, { capture: true, passive: true });
  var SECRET = /password|passwd|pwd|secret|token|otp|captcha|验证码|密码|密钥|口令|card|cvv|iban|卡号|信用卡|安全码|expir/i;
  var VALUE_OK = /search|query|keyword|^q$|搜索|查找/i;
  var timers = new WeakMap();
  window.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.tagName) return;
    var desc = describe(el);
    if (SECRET.test(desc)) { push({ type: 'input', target: desc, url: location.href }); return; }
    var fire = function () {
      var v = ((el.value || '') + '');
      var rec = { type: 'input', target: desc, url: location.href, length: v.length };
      if (v && VALUE_OK.test(desc)) rec.value = v;
      push(rec);
      var isSecret = SECRET.test(desc);
      recStep({ action: 'fill', selector: cssPath(el), text: describe(el),
                value: isSecret ? '{{password}}' : v, secret: isSecret });
    };
    var prev = timers.get(el);
    if (prev) clearTimeout(prev);
    timers.set(el, setTimeout(fire, 1200));
  }, { capture: true, passive: true });
  window.addEventListener('submit', function () {
    push({ type: 'submit', target: 'form', url: location.href });
  }, { capture: true, passive: true });
  window.addEventListener('copy', function () {
    var s = (window.getSelection ? String(window.getSelection()) : '');
    push({ type: 'copy', length: s.length, url: location.href });
  }, { capture: true, passive: true });
  var lastScroll = 0;
  window.addEventListener('scroll', function () {
    var now = Date.now();
    if (now - lastScroll < 2000) return;
    lastScroll = now;
    push({ type: 'scroll', scroll_y: Math.round(window.scrollY), url: location.href });
  }, { capture: true, passive: true });
  // ── 录制（显式开启才捕获输入值：录制=录教学；密码字段参数化 {{password}} 永不落盘）──
  // sessionStorage 承载步骤=跨同源页面导航不丢（业务流程多为同源多页表单）。
  function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + el.id;
    var path = [];
    while (el && el.nodeType === 1 && path.length < 5) {
      if (el.id) { path.unshift('#' + el.id); break; }
      var seg = el.tagName.toLowerCase();
      var p = el.parentNode;
      if (p && p.children) {
        var i = 1;
        for (var k = 0; k < p.children.length; k++) { if (p.children[k] === el) { i = k + 1; break; } }
        seg += ':nth-child(' + i + ')';
      }
      path.unshift(seg);
      el = el.parentElement;
    }
    return path.join(' > ');
  }
  function recOn() { try { return sessionStorage.getItem('__omRecOn') === '1'; } catch (e) { return false; } }
  function recStep(step) {
    if (!recOn()) return;
    step.ts = Date.now();
    try {
      var all = JSON.parse(sessionStorage.getItem('__omSteps') || '[]');
      all.push(step);
      sessionStorage.setItem('__omSteps', JSON.stringify(all));
    } catch (e) { /* 隐私模式/存储满 */ }
  }
  window.__omStartRecording = function () {
    try {
      sessionStorage.setItem('__omRecOn', '1');
      if (!sessionStorage.getItem('__omSteps')) sessionStorage.setItem('__omSteps', '[]');
    } catch (e) {}
    return true;
  };
  window.__omTakeSteps = function () {
    try {
      var all = JSON.parse(sessionStorage.getItem('__omSteps') || '[]');
      sessionStorage.setItem('__omSteps', '[]');
      return all;
    } catch (e) { return []; }
  };
  window.__omStopRecording = function () {
    var left = window.__omTakeSteps();
    try { sessionStorage.removeItem('__omRecOn'); } catch (e) {}
    return left;
  };
  return true;
})()`;

const SNAPSHOT_SCRIPT = `(() => {
  const links = [];
  let linksTotal = 0;
  document.querySelectorAll('a[href]').forEach(function (a) {
    linksTotal += 1;
    if (links.length < 40) {
      links.push({ text: (a.textContent || '').trim().slice(0, 60), href: a.href });
    }
  });
  const body = (document.body ? document.body.innerText : '');
  const text = body.slice(0, 6000);
  return {
    title: document.title || '', url: location.href,
    text: text, total_chars: body.length, truncated: body.length > text.length,
    links: links, links_total: linksTotal,
  };
})()`;

function bridge(): Bridge | null {
  const b = (window as any).openmateDesktop;
  return b?.webviewExec ? b : null;
}

function tabRegistry(): Record<number, any> {
  const g = window as any;
  g.__omWebviews = g.__omWebviews || {};
  return g.__omWebviews;
}

/** 活 webview 定位：逐个探针 webContents 活性，顺手清掉失活注册（webview 卸载时
 *  清理抛错会留幽灵条目 → pickTab 选到死 tab 的根因）。最近注册的优先。 */
async function aliveTabId(b: Bridge): Promise<number | null> {
  const reg = tabRegistry();
  const ids = Object.keys(reg).map(Number);
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i];
    const r = await b.webviewExec(id, '1 + 1').catch(() => null);
    if (r?.ok) return id;
    delete reg[id]; // webContents 已销毁/未就绪 → 清幽灵注册
  }
  return null;
}

/** 开浏览器标签并等 webview 注册就绪（有界 ~15s，禁无限等）。
 *  与「打开浏览器」按钮/外链新标签同一条代码路径（__omOpenWebTab → workspace web-browser 标签）。
 *  两个真实坑（实测）：①非 http(s) 网址（about:blank/空串）不会开 web-browser 标签——
 *  统一换中性 https 落点；②workspace 对同一 URL 一次性消费（lastHandledWebUrlRef 去重），
 *  重开同 URL 会被忽略——补唯一 fragment 绕过（goto 随后 webviewNav 会按目标 URL 导航）。 */
async function openWebTabAndWait(b: Bridge, url?: string): Promise<number | null> {
  const opener = (window as any).__omOpenWebTab;
  if (!opener) return null;
  const u = String(url || '').trim();
  // Agent Screen 远程屏地址=工作台浏览器的远程模式落点（webview 不装载，走 <video> 流）——
  // 无 webview 注册可等，开标签即成（回 0=非 webview 标签，调用方按远程语义处理）
  const remote = isAgentScreenRemoteUrl(u);
  const base = remote ? agentScreenCanonicalUrl(u)
    : (/^https?:/i.test(u) ? u : 'https://example.com');
  const openerUrl = base + (base.includes('#') ? '&' : '#') + 'om-open-' + Date.now();
  // agent 自动化标签=本地直渲（真历史栈/直驱面契约与既有 e2e 口径不破）；用户地址栏/新标签
  // 默认=远程（按标签记忆的「本地|远程」二选一真源）。一键可切，记忆随会话键存取。
  updateTabMemory(agentScreenSessionKey(openerUrl), { mode: 'local' });
  opener(openerUrl);
  if (remote) return 0;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const id = await aliveTabId(b);
    if (id) return id;
  }
  return null;
}

async function pickTab(b: Bridge, params: any): Promise<number | null> {
  const alive = await aliveTabId(b);
  if (alive) return alive;
  // 没有活的内置浏览器标签（tab 被关/切走卸载）→ 自动开一个（workspace 落点，与外链新标签同款）
  return openWebTabAndWait(b, params?.url);
}

async function execOn(b: Bridge, tabId: number, code: string): Promise<any> {
  // 有界求值（10s）：webview 导航中 executeJavaScript 会一直挂着等加载完（实测慢站
  // 60s+）——不加界会把整个任务拖过应用通道预算。超时如实报错，调用方各自兜底。
  const res = await Promise.race([
    b.webviewExec(tabId, code),
    new Promise<{ ok: false; error: string }>((resolve) =>
      setTimeout(() => resolve({ ok: false, error: '页面求值超时（10s）——页面导航中/卡死' }), 10000)),
  ]);
  if (!res?.ok) throw new Error(res?.error || 'webview 求值失败');
  return res.result;
}

async function pageTitleUrl(b: Bridge, tabId: number): Promise<{ title: string; url: string }> {
  const r = await execOn(b, tabId, '({ title: document.title || "", url: location.href })');
  return { title: r?.title || '', url: r?.url || '' };
}

async function waitSettled(b: Bridge, tabId: number, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeoutMs) {
    try {
      const state = await execOn(b, tabId, 'document.readyState + "|" + location.href');
      if (state.startsWith('complete') && state === last) return;
      last = state;
    } catch { /* 过渡期求值失败=还在导航 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
}

// ── 三模式（openSkydive Top3-①）run 控制区常量/取模式 ───────────────
// 改动性动作（演练/指导零执行）；snapshot/screenshot 只读观察照常。
const MUTATING_ACTIONS = new Set(['goto', 'click', 'type', 'fill', 'back', 'eval', 'vault']);

/** 会话当前模式（acp-proxy /api/task-mode 真源）：5s 内存缓存；取不到=act（缺省）。 */
let _taskModeCache: { sid: string; mode: string; at: number } | null = null;
async function fetchTaskMode(sessionId: string): Promise<string> {
  const now = Date.now();
  if (_taskModeCache && _taskModeCache.sid === sessionId && now - _taskModeCache.at < 5000) {
    return _taskModeCache.mode;
  }
  try {
    const host = typeof location !== 'undefined' ? location.hostname : '127.0.0.1';
    const res = await fetch(`http://${host}:8092/api/task-mode?session_id=${encodeURIComponent(sessionId)}`);
    const d = await res.json();
    const mode = String(d?.mode || 'act');
    _taskModeCache = { sid: sessionId, mode: mode === 'dryrun' || mode === 'guide' ? mode : 'act', at: now };
    return _taskModeCache.mode;
  } catch {
    return 'act'; // 真源不可达=缺省执行态（服务端 gate 仍兜底拦截）
  }
}

// ── 操作后核验区（Verifying After Acting，openSkydive Top3-②）关键步集合 ──
const KEY_VERIFY_ACTIONS = new Set(['fill', 'type', 'goto', 'click']);

// export 仅供验证 harness 直驱核验区（validation/verify_acting_runner_node.cjs）
export class TaskRunner {
  private ws: WebSocket | null = null;
  private paused = false;
  private lastActionEnd = 0;
  private seenHumanAt = 0;
  private reconnectTimer: any = null;
  private _lastAction = '';
  private _suppressReport = false; // set-control 广播处理中：不回报（避免 acp-proxy 回环）
  private _lastTabId = 0; // 最近活 webview（远程输入直达用，避免每次 aliveTabId 探针）
  private _taskChain: Promise<void> = Promise.resolve(); // 任务串行队列（同一 webview 禁并发）

  /** 状态广播：浏览器标签的 UI 显示「▶ 自动执行中 / ⏸ 已接管」+ 继续按钮 */
  private notifyState(action: string, paused: boolean) {
    this._lastAction = action;
    try {
      window.dispatchEvent(new CustomEvent('om-runner-state', {
        detail: { action, paused, at: Date.now() },
      }));
    } catch { /* 非浏览器环境 */ }
    // 执行侧状态真源（acp-proxy agent-screen）同步：动作/模式——远程屏同源可见
    this.reportState(action);
  }

  /** 回报执行侧（acp-proxy /api/agent-screen/report）：fire-and-forget，不可达不影响本地。 */
  private reportState(action = '') {
    if (this._suppressReport) return;
    try {
      const host = typeof location !== 'undefined' ? location.hostname : '127.0.0.1';
      fetch(`http://${host}:8092/api/agent-screen/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: this.paused ? 'human' : 'agent', action }),
      }).catch(() => { /* acp-proxy 不可达 */ });
    } catch { /* 非浏览器环境 */ }
  }

  /** UI 的【继续自动执行/交还】按钮：本地立即解除接管冻结（同会话继续）。 */
  resumeFromUI() {
    this.paused = false;
    this.seenHumanAt = 0;
    this.lastActionEnd = Date.now();
    this.notifyState('resume', false);
  }

  /** Agent Screen【接管】：冻结 agent 动作（⏸），鼠标键盘交用户直达；同会话不重建。 */
  takeoverFromUI() {
    this.paused = true;
    this.seenHumanAt = Date.now();
    this.notifyState('takeover', true);
  }

  /** Agent Screen 当前状态（接管/交还显示）。 */
  getState() {
    return { paused: this.paused, action: this._lastAction };
  }

  /** Agent Screen 本地取一帧画面（webviewCapture）：smooth 本地屏流用。
   *  同帧回带 tabId+viewport（CSS px）——远程屏鼠标键盘映射到 webview 真实键鼠用。 */
  async captureFrameLocal(): Promise<{ ok: boolean; dataUrl?: string; error?: string; tabId?: number; vw?: number; vh?: number }> {
    const b = bridge();
    if (!b) return { ok: false, error: '无内置浏览器桥（非 Electron 壳）' };
    const tabId = await aliveTabId(b);
    if (!tabId) return { ok: false, error: '内置浏览器标签未就绪' };
    try {
      const res = await b.webviewCapture(tabId);
      if (!(res?.ok && res.dataUrl)) return { ok: false, error: res?.error || '截图失败' };
      const wv = tabRegistry()[tabId];
      this._lastTabId = tabId;
      return { ok: true, dataUrl: res.dataUrl, tabId, vw: wv?.clientWidth || 0, vh: wv?.clientHeight || 0 };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  }

  start() {
    if (!bridge() || this.ws) return;
    (window as any).__omBrowserRunnerResume = () => this.resumeFromUI();
    // Agent Screen 控制口（可视远程屏+接管交还）：显示侧屏幕窗经它取画面/接管/交还
    (window as any).__omAgentScreenCtl = {
      takeover: () => this.takeoverFromUI(),
      handback: () => this.resumeFromUI(),
      getState: () => this.getState(),
      captureFrame: () => this.captureFrameLocal(),
      // WebRTC DataChannel 回传的远程输入（真键鼠同口子）：u,v 映射在 producer 侧完成
      input: (event: Record<string, unknown>) => this.remoteInput({ event }),
    };
    // 远程浏览器画源管理器（多标签=多远程画源，执行侧 webview 常驻——工作台浏览器远程态的
    // 本体）：/ws/agent-screen 唯一 app 信令连接的属主（单连接铁律，2026-12-26 根修）
    startRemoteBrowserSource();
    // Agent Screen WebRTC 画源（治卡：2fps 拉 PNG→captureStream 30fps 视频流）：
    // webviewCapture 帧→canvas→视频轨；观看端=<video> 硬解，输入走 DataChannel 同连接。
    // 信令经上面管理器 transport 共享（禁自开第二条 app WS 顶掉唯一槽位）——须在管理器之后起。
    startAgentScreenRtcProducer();
    // 录制控制口（浏览器标签的 ⏺ 录制按钮经它驱动页内步骤捕获）
    (window as any).__omRecordingCtl = {
      start: async (tabId: number) => {
        const b = bridge(); if (!b || !tabId) return false;
        await execOn(b, tabId, '(() => { if (!window.__omBehaviorLog) { ' + INJECT_BEHAVIOR_LOG + ' } return window.__omStartRecording(); })()');
        return true;
      },
      take: async (tabId: number) => {
        const b = bridge(); if (!b || !tabId) return [];
        return (await execOn(b, tabId, '(() => { if (!window.__omBehaviorLog) { ' + INJECT_BEHAVIOR_LOG + ' } return window.__omTakeSteps(); })()')) || [];
      },
      stop: async (tabId: number) => {
        const b = bridge(); if (!b || !tabId) return [];
        return (await execOn(b, tabId, 'window.__omStopRecording ? window.__omStopRecording() : []')) || [];
      },
    };
    this.connect();
    this.startBehaviorPolling();
  }

  /** 全端行为感知的浏览器子流：每 4s 把各 webview 页面内的语义事件汇入 outbox
   *  （由 behavior-sensor 的批量上行统一送往 OpenSense，source=browser）。
   *  __omBrowserBehaviorFlush：用户发话（Enter）时立即清流，消轮询时差。 */
  private async flushBrowserBehavior() {
    const b = bridge();
    if (!b) return;
    const reg = tabRegistry();
    for (const idStr of Object.keys(reg)) {
      try {
        const evs: any[] = await execOn(
          b,
          Number(idStr),
          '(() => { if (!window.__omBehaviorLog) { ' + INJECT_BEHAVIOR_LOG + ' } return (window.__omBehaviorLog = window.__omBehaviorLog || []).splice(0, 100); })()',
        );
        if (Array.isArray(evs) && evs.length) {
          const g = window as any;
          g.__omBehaviorOutbox = g.__omBehaviorOutbox || [];
          for (const ev of evs) g.__omBehaviorOutbox.push({ ...ev, source: 'browser' });
        }
      } catch { /* webview 过渡期（导航中）求值失败=下一拍再取 */ }
    }
  }

  private startBehaviorPolling() {
    (window as any).__omBrowserBehaviorFlush = () => this.flushBrowserBehavior();
    const timer = window.setInterval(() => this.flushBrowserBehavior(), 4000);
    (window as any).__omBehaviorPollTimer = timer;
  }

  private connect() {
    const host = typeof location !== 'undefined' ? location.hostname : '127.0.0.1';
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://${host}:8092/ws/browser`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', session_id: '' }));
    };
    ws.onmessage = (e) => {
      let msg: any = null;
      try { msg = JSON.parse(e.data); } catch { return; }
      // 任务串行执行（同一扇 webview，动作必须排队——并发跑会互踩：上一任务导航中
      // 下一任务就开始打字，值打进半加载页面全丢，held-check 实测抓到）
      if (msg?.type === 'task') {
        this._taskChain = this._taskChain.then(() => this.runTask(msg)).catch(() => { /* runTask 自回执 */ });
      } else if (msg?.type === 'control' && msg?.cmd === 'ensure-webview') this.ensureWebview(msg);
      else if (msg?.type === 'control' && msg?.cmd === 'set-control') this.setControl(msg);
      else if (msg?.type === 'control' && msg?.cmd === 'capture-frame') this.captureFrame(msg);
      else if (msg?.type === 'control' && msg?.cmd === 'remote-input') this.remoteInput(msg);
    };
    ws.onclose = () => { this.ws = null; this.scheduleReconnect(); };
    ws.onerror = () => { try { ws.close(); } catch { /* 已关 */ } };
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 3000);
  }

  private send(payload: any) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  /** 控制消息 ensure-webview（webview 自救）：无活浏览器标签（tab 被关/切走后 webview
   *  卸载）→ 自动创建/切到浏览器标签（复用「打开浏览器」同条代码路径），webview 就绪回
   *  webview-ready。等待有界（~6s），超时如实报因——bridge 侧同样有界，禁无限等。 */
  private async ensureWebview(msg: { request_id?: string; url?: string }) {
    const rid = String(msg?.request_id || '');
    const reply = (ok: boolean, error = '') =>
      this.send({ type: 'control', cmd: 'webview-ready', request_id: rid, ok, error });
    try {
      const b = bridge();
      if (!b) return reply(false, '应用无内置浏览器桥（非 Electron 壳）');
      const alive = await aliveTabId(b);
      if (alive) return reply(true);
      const id = await openWebTabAndWait(b, msg?.url);
      if (id) return reply(true);
      reply(false, 'webview-ready 超时（有界等待）：浏览器标签未就绪（workspace 未创建浏览器标签）');
    } catch (e: any) {
      reply(false, String(e?.message || e));
    }
  }

  /** 远程接管/交还（acp-proxy set-control 广播）：human=冻结 agent 动作，agent=恢复同会话。
   *  来自执行侧真源——处理中抑制回报，避免 set-control↔report 回环。 */
  private setControl(msg: { mode?: string }) {
    const human = String(msg?.mode || '') === 'human';
    this._suppressReport = true;
    if (human) {
      this.paused = true;
      this.seenHumanAt = Date.now();
      this.notifyState('takeover', true);
    } else {
      this.paused = false;
      this.seenHumanAt = 0;
      this.lastActionEnd = Date.now();
      this.notifyState('resume', false);
    }
    this._suppressReport = false;
  }

  /** 远程屏画面拉取（acp-proxy capture-frame）：webviewCapture 一帧回 frame。 */
  private async captureFrame(msg: { request_id?: string }) {
    const rid = String(msg?.request_id || '');
    const reply = (ok: boolean, dataUrl = '', error = '') =>
      this.send({ type: 'control', cmd: 'frame', request_id: rid, ok, data_url: dataUrl, error });
    const res = await this.captureFrameLocal();
    if (res.ok && res.dataUrl) return reply(true, res.dataUrl);
    reply(false, '', res.error || '截图失败');
  }

  /** 远程屏鼠标键盘直达（acp-proxy remote-input）：转发到 webview 真实键鼠（sendInputEvent）。
   *  用户接管中在远程屏上点/打字=直接驱动 agent 执行环境；凭据/密码不在本层记录或留存。 */
  private async remoteInput(msg: { event?: any }) {
    const b = bridge();
    if (!b) return;
    const tabId = this._lastTabId || await aliveTabId(b);
    if (!tabId) return;
    this._lastTabId = tabId;
    try { await b.webviewInput(tabId, msg.event || {}); } catch { /* 过渡期忽略 */ }
  }

  private async runTask(task: { task_id: string; action: string; params: any; session_id?: string }) {
    // 回复一律过脱敏器：vault 代填过的值绝不会出现在 agent 可见的 result/error 里
    const reply = (ok: boolean, result: any = {}, error = '') =>
      this.send({ type: 'result', task_id: task.task_id, ok, result: scrubDeep(result), error: scrubText(error) });
    try {
      const b = bridge();
      if (!b) return reply(false, {}, '应用无内置浏览器桥（非 Electron 壳）');
      if (task.action === 'resume') {
        this.paused = false;
        const tabId = await pickTab(b, {});
        if (tabId) {
          await execOn(b, tabId, 'window.__omInputLog = []').catch(() => null);
          this.seenHumanAt = 0;
        }
        return reply(true, { note: '已恢复自动操作' });
      }
      // ── 三模式（openSkydive Top3-①）run 控制区门：演练/指导=真操作零执行 ──
      // 服务端 permission_gate 已拦 agent 工具调用；这里是最后一道（flow 直投等
      // 绕过工具面的通道同样零操作）——只动 run 控制区，核验/代填区不碰。
      const taskMode = await fetchTaskMode(String(task.session_id || ''));
      if (taskMode !== 'act' && MUTATING_ACTIONS.has(String(task.action || ''))) {
        if (taskMode === 'dryrun') {
          return reply(true, {
            executed: false, dry_run: true, mode: taskMode,
            planned_action: task.action,
            note: '演练模式（Dry run）：计划步骤已记录、零真实操作。切「执行」模式后再动手。',
          });
        }
        return reply(true, {
          executed: false, guide: true, mode: taskMode,
          planned_action: task.action,
          note: '指导模式（Guide）：请给用户出步骤提示卡（📌 步骤 N｜做什么｜在哪操作｜要点），用户自己操作。',
        });
      }
      const tabId = await pickTab(b, task.params);
      if (!tabId) return reply(false, {}, '内置浏览器标签未就绪（workspace 未打开浏览器标签）');
      this._lastTabId = tabId;
      // 接管检测：AI 动作结束后的真实输入时间戳 → 暂停
      await execOn(b, tabId, INJECT_BEHAVIOR_LOG).catch(() => null);
      const log: number[] = (await execOn(b, tabId, 'window.__omInputLog || []').catch(() => [])) || [];
      const humanAt = log.length ? Math.max(...log) : 0;
      if (humanAt > this.lastActionEnd && humanAt > this.seenHumanAt) {
        this.paused = true;
        this.seenHumanAt = humanAt;
        this.notifyState('takeover', true);
      }
      if (this.paused) {
        return reply(false, {}, '⏸ 用户已接管浏览器（正在手动操作）。停手等待，用户说"继续"后调 browser(action=resume) 再继续。');
      }
      this.notifyState(task.action, false);
      let result = await this.execute(b, tabId, task.action, task.params || {}, {
        task_id: task.task_id,
        session_id: String(task.session_id || ''),
      });
      // ── 操作后核验区（Verifying After Acting，openSkydive Top3-②）：关键步动作
      //    后读回/拉新帧核验效果——核验不过抛「核验未通过」走 reply(false) 停在该步 ──
      result = await this.verifyAfterActing(b, tabId, task.action, task.params || {}, result);
      this.lastActionEnd = Date.now();
      reply(true, result);
    } catch (e: any) {
      this.lastActionEnd = Date.now();
      reply(false, {}, String(e?.message || e));
    }
  }

  private async execute(
    b: Bridge,
    tabId: number,
    action: string,
    p: any,
    ctx: { task_id?: string; session_id?: string } = {},
  ): Promise<any> {
    switch (action) {
      case 'goto': {
        const url = String(p.url || '').trim();
        if (!url) throw new Error('缺少 url');
        await b.webviewNav(tabId, url);
        // 慢站如实等待（实测：导航未完时 executeJavaScript 一直挂到加载完，整任务会被
        // 拖过应用通道预算）——有界重试直到页面可求值；约 60s 仍不行=如实报加载超时
        let lastErr = '';
        for (let i = 0; i < 6; i++) {
          try {
            await waitSettled(b, tabId, 8000);
            return await pageTitleUrl(b, tabId);
          } catch (e) {
            lastErr = String((e as Error)?.message || e);
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
        throw new Error(`页面加载超时（约 60s 有界）：${lastErr}`);
      }
      case 'snapshot':
        return execOn(b, tabId, SNAPSHOT_SCRIPT);
      case 'click': {
        let sel = String(p.selector || '').trim();
        if (!sel && p.text) {
          // 文本找元素（容错 agent 只给可见文字）
          sel = await execOn(b, tabId, `(() => {
            const t = ${JSON.stringify(String(p.text))};
            const els = Array.from(document.querySelectorAll('a,button,[role="button"],input[type="submit"]'));
            const el = els.find(function (e) { return (e.textContent || '').trim().includes(t) || (e.value || '') === t; });
            if (!el) return '';
            el.id = el.id || '__om_click_' + Math.random().toString(36).slice(2, 8);
            return '#' + el.id;
          })()`);
        }
        if (!sel) throw new Error('缺少 selector（或 text 未匹配到元素）');
        const pt = await execOn(b, tabId, `(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          if (!el) return null;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        })()`);
        if (!pt) throw new Error('未找到元素: ' + sel);
        await b.webviewInput(tabId, { type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        await b.webviewInput(tabId, { type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 400));
        await execOn(b, tabId, INJECT_BEHAVIOR_LOG).catch(() => null);
        // 点击触发导航时尾读可能撞上加载窗——点击已发生（如实成功），标题/URL 尽力而为
        const pu = await pageTitleUrl(b, tabId).catch(() => ({ title: '', url: '' }));
        return { clicked: sel, ...pu };
      }
      case 'type': {
        const sel = String(p.selector || '').trim();
        const text = String(p.text ?? p.value ?? '');
        if (!sel || !text) throw new Error('缺少 selector 或 text');
        const ok = await execOn(b, tabId, `!!document.querySelector(${JSON.stringify(sel)})?.focus()`);
        if (ok === undefined || ok === null) throw new Error('未找到输入框: ' + sel);
        await execOn(b, tabId, `document.querySelector(${JSON.stringify(sel)})?.focus()`);
        // 逐字符真实键入（sendInputEvent char）：多字符 keyCode 一次发会丢字（实测 13 字只落 3 字），
        // 逐字发+微间隔=真打字节奏，风控可见真实击键序列
        for (const ch of text) {
          await b.webviewInput(tabId, { type: 'char', keyCode: ch });
          await new Promise((r) => setTimeout(r, 5));
        }
        const submit = !!(p.submit || p.press_enter);
        if (submit) {
          await b.webviewInput(tabId, { type: 'keyDown', keyCode: 'Enter' });
          await b.webviewInput(tabId, { type: 'keyUp', keyCode: 'Enter' });
          await waitSettled(b, tabId, 8000).catch(() => null);
        }
        await execOn(b, tabId, INJECT_BEHAVIOR_LOG).catch(() => null);
        const pu = await pageTitleUrl(b, tabId).catch(() => ({ title: '', url: '' }));
        return { chars: text.length, typed_into: sel, submitted: submit, ...pu };
      }
      case 'fill': {
        const sel = String(p.selector || '').trim();
        const text = String(p.text ?? p.value ?? '');
        if (!sel || !text) throw new Error('缺少 selector 或 text');
        await execOn(b, tabId, `(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          if (!el) return false;
          el.focus();
          el.value = ${JSON.stringify(text)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        await execOn(b, tabId, INJECT_BEHAVIOR_LOG).catch(() => null);
        const pu = await pageTitleUrl(b, tabId).catch(() => ({ title: '', url: '' }));
        return { chars: text.length, typed_into: sel, submitted: false, ...pu };
      }
      case 'eval': {
        const script = String(p.script || p.code || '');
        if (!script) throw new Error('缺少 script');
        const raw = await execOn(b, tabId, script);
        const s = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null);
        const out = s.slice(0, 6000);
        return { result: out, total_chars: s.length, truncated: s.length > out.length };
      }
      case 'screenshot': {
        const res = await b.webviewCapture(tabId);
        if (!res?.ok || !res.dataUrl) throw new Error(res?.error || '截图失败');
        return { data_url: res.dataUrl };
      }
      case 'back': {
        await b.webviewHistory?.(tabId, 'back');
        await waitSettled(b, tabId, 8000).catch(() => null);
        return pageTitleUrl(b, tabId);
      }
      case 'forward': {
        const r = await b.webviewHistory?.(tabId, 'forward');
        if (r && !r.ok) throw new Error(r.error || '前进失败');
        await waitSettled(b, tabId, 8000).catch(() => null);
        return pageTitleUrl(b, tabId);
      }
      case 'reload': {
        const r = await b.webviewHistory?.(tabId, 'reload');
        if (r && !r.ok) throw new Error(r.error || '刷新失败');
        await waitSettled(b, tabId, 8000).catch(() => null);
        return pageTitleUrl(b, tabId);
      }
      case 'scroll': {
        // 真滚轮（sendInputEvent mouseWheel）：先 mouseMove 到内容上（无悬停焦点时滚轮可能落空），
        // 大位移拆多发（单发超大 delta 会被合并丢弃）；滚不动=真键 PageDown 兜底（同为真实键鼠）
        const dy = parseInt(String(p.dy ?? p.delta ?? '500')) || 500;
        const vp: any = await execOn(b, tabId, '({ w: window.innerWidth, h: window.innerHeight })') || {};
        const cx = Math.round((vp.w || 640) / 2);
        const cy = Math.round((vp.h || 480) / 2);
        await b.webviewInput(tabId, { type: 'mouseMove', x: cx, y: cy });
        const steps = Math.min(10, Math.max(1, Math.round(Math.abs(dy) / 240)));
        const per = Math.round(dy / steps);
        for (let i = 0; i < steps; i++) {
          await b.webviewInput(tabId, { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: per });
          await new Promise((r) => setTimeout(r, 60));
        }
        await new Promise((r) => setTimeout(r, 300));
        let pos: any = await execOn(b, tabId, '({ x: Math.round(window.scrollX), y: Math.round(window.scrollY) })');
        if (pos && !pos.y) {
          for (let i = 0; i < 3 && pos && !pos.y; i++) {
            await b.webviewInput(tabId, { type: 'keyDown', keyCode: 'PageDown' });
            await b.webviewInput(tabId, { type: 'keyUp', keyCode: 'PageDown' });
            await new Promise((r) => setTimeout(r, 300));
            pos = await execOn(b, tabId, '({ x: Math.round(window.scrollX), y: Math.round(window.scrollY) })');
          }
          return { ...pos, via: 'PageDown 键（滚轮未生效兜底）' };
        }
        return { ...pos, via: 'mouseWheel' };
      }
      case 'open-tab': {
        const remote = isAgentScreenRemoteUrl(String(p.url || ''));
        const id = await openWebTabAndWait(b, p.url);
        // 远程屏标签（Agent Screen 远程模式）=<video> 流，无 webview 注册（0=已开标签）
        if (!id && !remote) throw new Error('开标签失败（workspace web-browser 标签未就绪）');
        return { tabId: id || 0, agentScreenRemote: remote };
      }
      case 'upload': {
        // 真实文件塞 input[type=file]（主进程读盘→页内 DataTransfer 赋值+change 事件）
        const sel = String(p.selector || 'input[type=file]').trim();
        const paths = Array.isArray(p.paths) ? p.paths.map(String) : (p.path ? [String(p.path)] : []);
        if (!paths.length) throw new Error('缺少 paths（真实文件路径）');
        const r = await b.webviewUpload?.(tabId, sel, paths);
        if (!r?.ok) throw new Error(r?.error || '上传失败（webviewUpload 不可用）');
        return r.result || r;
      }
      case 'download': {
        // 触发一次真实下载并等落盘回执（主进程 will-download → 系统下载目录 → getDownloadLog）
        const logNow = () => (b.getDownloadLog ? b.getDownloadLog() : []);
        const before = logNow().length;
        if (p.url) {
          await b.webviewNav(tabId, String(p.url));
        } else if (p.selector || p.text) {
          let sel = String(p.selector || '').trim();
          if (!sel && p.text) {
            sel = await execOn(b, tabId, `(() => {
              const t = ${JSON.stringify(String(p.text))};
              const els = Array.from(document.querySelectorAll('a,button,[role="button"]'));
              const el = els.find(function (e) { return (e.textContent || '').trim().includes(t); });
              if (!el) return '';
              el.id = el.id || '__om_dl_' + Math.random().toString(36).slice(2, 8);
              return '#' + el.id;
            })()`) || '';
          }
          if (!sel) throw new Error('缺少 url/selector（或 text 未匹配到可下载元素）');
          const pt = await execOn(b, tabId, `(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return null;
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          })()`);
          if (!pt) throw new Error('未找到元素: ' + sel);
          await b.webviewInput(tabId, { type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
          await b.webviewInput(tabId, { type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        } else {
          throw new Error('缺少 url 或 selector');
        }
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 500));
          const fresh = logNow().slice(before);
          const done = fresh.find((d) => d.state === 'completed');
          if (done) return done;
          const failed = fresh.find((d) => d.state && d.state.startsWith('failed'));
          if (failed) throw new Error(`下载失败：${failed.state}（${failed.path}）`);
        }
        throw new Error('下载未在 30s 内落盘（getDownloadLog 无新回执）');
      }
      case 'close': {
        // 关当前浏览器标签：点工作台标签行上该标签的真实关闭钮（与人手关闭同一代码路径）。
        // 锚定「与 webview 同父级的标签条」：webview 在内容区，其祖父级的孩子里必有一个
        // 含 button.group 的标签条兄弟——只在那条里找激活标签的关闭钮（禁爬到全局布局误关别家标签）
        const reg = tabRegistry();
        const wv: any = reg[tabId];
        if (!wv) throw new Error('webview 未注册（标签已关闭？）');
        let root: any = wv.parentElement;
        let bar: any = null;
        while (root && root !== document.body) {
          const kids = Array.from(root.children) as any[];
          const barKid = kids.find((k) => k !== wv.parentElement && k.querySelector && k.querySelector('button.group'));
          if (barKid && kids.some((k) => k !== barKid && k.contains(wv))) { bar = barKid; break; }
          root = root.parentElement;
        }
        const btns = bar ? Array.from(bar.querySelectorAll('button.group')) as any[] : [];
        const activeBtn = btns.find((btn) =>
          btn.querySelector('span[role="button"]') && btn.querySelector('span.text-foreground'));
        const closeEl = activeBtn?.querySelector('span[role="button"]');
        if (!closeEl) throw new Error('未找到标签关闭钮（工作台标签行结构变更？）');
        const diag = {
          barFound: !!bar,
          barBtns: btns.map((b2) => String(b2.textContent || '').trim().slice(0, 16)),
          clickedTab: String(activeBtn.textContent || '').trim().slice(0, 24),
          webviewsBefore: Object.keys(reg).length,
        };
        closeEl.click();
        delete reg[tabId];
        await new Promise((r) => setTimeout(r, 500));
        return { closed: true, ...(diag as any), webviewsAfter: Object.keys(reg).length };
      }
      case 'vault':
        return this.executeVault(b, tabId, p, ctx);
      default:
        throw new Error('未知 action: ' + action);
    }
  }

  // ── 操作后核验区（Verifying After Acting，openSkydive Top3-②）──────────────
  // 契约：关键步（fill/type/goto/click）动作后核验效果，出 ✓/× 显式回执（result.note
  // 首行，agent 工具输出头行可见）：
  // - fill/type：页面内值比对（比对在页面里完成，只回传结论与长度——值永不出页面，
  //   密码/卡号零回显）；submit 提交后页面可能跳转，值读回不可比 → 拉新帧留证；
  // - goto：URL 读回比对；
  // - click：无可读回效果 → 拉新帧留证（复用既有 webviewCapture，帧随结果过桥落盘）。
  // 核验不过=抛「× 核验未通过…停在该步（不自夸完成）」，链路（桥回执→agent）如实
  // 停步；核验通道不可用=如实「⚠ 未核验」（动作照算成功，不装过）。
  private async verifyAfterActing(
    b: Bridge,
    tabId: number,
    action: string,
    p: any,
    result: any,
  ): Promise<any> {
    const act = String(action || '');
    if (!KEY_VERIFY_ACTIONS.has(act)) return result;
    const note0 = (result && result.note ? '\n' + String(result.note) : '');
    const pass = (extra: object, line: string) => ({
      ...result, ...extra, verify: 'passed', verify_detail: line, note: line + note0,
    });
    if (act === 'fill' || act === 'type') {
      const sel = String(p.selector || '');
      const exp = String(p.text ?? p.value ?? '');
      if (p.submit || p.press_enter) {
        // 提交步：页面可能已跳转，值读回不再可比 → 新帧留证（不误判停步）
        return this.frameEvidence(b, tabId, result, note0, '提交步值读回不可比，新帧留证');
      }
      const verdict = await execOn(b, tabId, `(() => {
        const el = document.querySelector(${JSON.stringify(sel)});
        if (!el) return 'NO_ELEMENT';
        const norm = (s) => String(s == null ? '' : s).replace(/\\u00a0|\\u3000/g, ' ').trim();
        const got = norm(el.value), want = norm(${JSON.stringify(exp)});
        return got === want ? 'MATCH' : 'MISMATCH:' + want.length + ':' + got.length;
      })()`).catch((e) => 'CHANNEL_DOWN:' + String((e as Error)?.message || e).slice(0, 60));
      if (typeof verdict !== 'string' || verdict.startsWith('CHANNEL_DOWN')) {
        const line = `⚠ 未核验：读回通道不可用（${String(verdict).slice(0, 80)}）`;
        return { ...result, verify: 'unverified', verify_detail: line, note: line + note0 };
      }
      if (verdict === 'MATCH') {
        return pass({}, `✓ 核验：读回一致（${exp.length} 字符）`);
      }
      if (verdict === 'NO_ELEMENT') {
        throw new Error(`× 核验未通过：目标元素不存在（selector=${sel}）——操作未生效，`
          + '已停在该步（不自夸完成）');
      }
      const [, wantLen, gotLen] = verdict.split(':');
      throw new Error(`× 核验未通过：读回不一致（预期 ${wantLen} 字符，实际 ${gotLen} 字符）`
        + '——已停在该步（不自夸完成）');
    }
    if (act === 'goto') {
      const want = String(p.url || '').replace(/\/+$/, '');
      const got = String(result?.url || '').replace(/\/+$/, '');
      if (got && (got === want || got.startsWith(want + '/') || got.startsWith(want + '?'))) {
        return pass({}, '✓ 核验：URL 读回一致');
      }
      // 重定向容忍（真浏览器语义：http→https/地域跳转照常打开）：URL 不一致但页面真加载
      // （可读 title/URL 为 http(s)）→ 算通过并明示跳转，不算核验失败停步。
      if (/^https?:/i.test(got)) {
        const title = await execOn(b, tabId, 'document.title || ""').catch(() => '');
        if (title !== null && title !== undefined && String(title).length > 0) {
          return pass({ redirected_to: got },
            `✓ 核验：页面已加载（重定向 ${want.slice(0, 50)} → ${got.slice(0, 50)}）`);
        }
      }
      throw new Error(`× 核验未通过：URL 读回不一致（预期 ${want.slice(0, 60)} 实际 ${got.slice(0, 60)}）`
        + '——已停在该步（不自夸完成）');
    }
    // click：效果无可读回 → 新帧留证
    return this.frameEvidence(b, tabId, result, note0, '效果见新帧');
  }

  /** 拉新帧留证（复用既有 webviewCapture，禁平行造串流）：帧随结果过桥落盘。
   *  拉不到=如实「⚠ 未核验」（动作照算，不装过）；值永不出页面，帧不含回显文本。 */
  private async frameEvidence(
    b: Bridge,
    tabId: number,
    result: any,
    note0: string,
    detail: string,
  ): Promise<any> {
    try {
      const res = await b.webviewCapture(tabId);
      if (res?.ok && res.dataUrl) {
        const line = `✓ 核验：新帧留证（${detail}）`;
        return {
          ...result, data_url: res.dataUrl,
          verify: 'passed', verify_detail: line, note: line + note0,
        };
      }
      const line = `⚠ 未核验：新帧拉取失败（${res?.error || '无帧'}）`;
      return { ...result, verify: 'unverified', verify_detail: line, note: line + note0 };
    } catch (e) {
      const line = `⚠ 未核验：新帧拉取异常（${String((e as Error)?.message || e).slice(0, 60)}）`;
      return { ...result, verify: 'unverified', verify_detail: line, note: line + note0 };
    }
  }

  // ── 凭据保险柜代填（vault 铁律）────────────────────────────────────────
  // 解析与明文都在本执行器内：值直写页面字段（密码/卡号=直写字段非逐键敲入，
  // 账号=可信输入逐键敲入，Hermes 同款），回执只报计数/键名/origin。每笔代填
  // 发 vault-audit（不记值）；代填值登记进脱敏器，后续页面读取回吐自动 ***。

  private async executeVault(
    b: Bridge,
    tabId: number,
    p: any,
    ctx: { task_id?: string; session_id?: string },
  ): Promise<any> {
    const op = String(p?.op || '').trim();
    if (op === 'list') {
      const list = (await listCredentials()).map((c: CredentialPublic) => ({
        id: c.id,
        label: c.label,
        kind: c.kind,
        sites: c.sites,
        field_keys: c.fieldKeys,
      }));
      return { op, credentials: list };
    }
    const ref = String(p?.credential || '').trim();
    const all = await listCredentials();
    const meta = all.find((c) => c.id === ref) || all.find((c) => c.label === ref);
    const audit = (fields: string[], ok: boolean, error = '', origin = '') => {
      this.send({
        type: 'control',
        cmd: 'vault-audit',
        audit: {
          ts: Date.now() / 1000,
          actor: 'agent',
          session_id: String(ctx.session_id || ''),
          task_id: String(ctx.task_id || ''),
          credential_id: String(meta?.id || ref),
          label: String(meta?.label || ''),
          kind: String(meta?.kind || ''),
          op,
          fields,
          origin,
          ok,
          error,
        },
      });
    };
    if (!meta) {
      audit([], false, 'credential-not-found');
      throw new Error(
        `凭据不存在: ${ref}` +
          (all.length ? `（可用: ${all.map((c) => `${c.id}=${c.label}`).join(', ')}）` : '（保险柜为空）'),
      );
    }
    const resolved = await resolveCredential(meta.id);
    if (!resolved.ok) {
      audit([], false, resolved.reason);
      throw new Error(resolved.reason);
    }
    const cred = resolved.credential;
    // 站点绑定（权限最小化）：页面 origin 不在凭据 sites → 拒绝代填（nothing inferred）
    const pu = await pageTitleUrl(b, tabId);
    let origin = '';
    try {
      origin = new URL(pu.url).origin;
    } catch {
      /* about:blank 等非 URL → origin 空 */
    }
    if (!cred.sites.includes(origin)) {
      audit([], false, 'origin-mismatch', origin);
      throw new Error(
        `凭据「${cred.label}」只绑定 ${cred.sites.join(', ') || '(未绑定)'}，当前页面 ` +
          `${origin || pu.url} —— 拒绝代填（站点绑定，vault 铁律）`,
      );
    }
    // 页面稳定再落笔（慢站资源流中打字会丢字——held-check 实测）；等不齐也照填，
    // 由「填完才算数」复核兜底成败
    await waitSettled(b, tabId, 15000).catch(() => null);
    let filled: { key: string; selector: string; secret: boolean; value: string }[] = [];
    let identifierFilled = false;
    let submitted = false;
    let note = '';
    try {
      if (op === 'fill_login') {
        ({ filled, identifierFilled, submitted, note } = await this.vaultFillLogin(b, tabId, cred.fields, p));
      } else if (op === 'fill_fields') {
        ({ filled, note } = await this.vaultFillFields(b, tabId, cred.fields, p));
      } else if (op === 'fill_code') {
        ({ filled, note } = await this.vaultFillCode(b, tabId, cred.fields, p));
      } else {
        audit([], false, 'unknown-op', origin);
        throw new Error(`vault op 未知: ${op}`);
      }
    } catch (e: any) {
      const msg = String(e?.message || e);
      audit(filled.map((f) => f.key), false, msg.slice(0, 160), origin);
      throw e;
    }
    // 代填值全部登记脱敏器（含账号/地址——凭据值一律不出边界，宁可多脱不可漏脱）
    registerFilledSecrets(filled.map((f) => f.value).filter(Boolean));
    await touchCredential(meta.id);
    audit(filled.map((f) => f.key), true, '', origin);
    return {
      op,
      credential_id: meta.id,
      label: cred.label,
      kind: cred.kind,
      origin,
      fields_filled: filled.map((f) => f.key),
      filled_fields: filled.length,
      ...(op === 'fill_login' ? { identifier_filled: identifierFilled, submitted } : {}),
      ...(note ? { note } : {}),
    };
  }

  /** 直写字段（值进 DOM value + input/change 事件）——密码/卡号/验证码走这条（非按键流）。 */
  private async vaultWriteField(b: Bridge, tabId: number, selector: string, value: string): Promise<void> {
    const ok = await execOn(b, tabId, `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error('未找到输入框: ' + selector);
  }

  /** 可信输入逐键敲入（账号类）——框架受控表单更稳（Hermes：identifier typed as
   *  trusted browser input）。值只走 sendInputEvent（应用内 IPC），不经页面 JS 字符串。
   *  逐字符发（实测：整串一个 char 事件只落 3/7 字符——held-check 抓到的真实 bug）。 */
  private async vaultTypeField(b: Bridge, tabId: number, selector: string, value: string): Promise<void> {
    const ok = await execOn(b, tabId, `!!document.querySelector(${JSON.stringify(selector)})?.focus()`);
    if (ok === undefined || ok === null) throw new Error('未找到输入框: ' + selector);
    for (const ch of value) {
      await b.webviewInput(tabId, { type: 'char', keyCode: ch });
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  /** 「填完才算数」复核（Hermes 同款）：等一拍后只核长度（不读值），被页面改写/清空=拒绝视为成功。 */
  private async vaultCheckHeld(b: Bridge, tabId: number, items: { selector: string; value: string }[]): Promise<void> {
    await new Promise((r) => setTimeout(r, 350));
    for (const it of items) {
      const len = await execOn(b, tabId, `String((document.querySelector(${JSON.stringify(it.selector)}) || {}).value || '').length`);
      if (Number(len) !== it.value.length) {
        throw new Error(
          `页面改写了填写值/焦点被夺走（${it.selector} 持有 ${Number(len)} 字符 ≠ ${it.value.length}）——拒绝视为成功，请用用户接管`,
        );
      }
    }
  }

  private async vaultFillLogin(
    b: Bridge,
    tabId: number,
    fields: Record<string, string>,
    p: any,
  ): Promise<{ filled: { key: string; selector: string; secret: boolean; value: string }[]; identifierFilled: boolean; submitted: boolean; note: string }> {
    const passKey = ['password', 'passwd', 'pwd', 'pass'].find((k) => fields[k]) || '';
    if (!passKey) throw new Error('凭据没有密码字段（password）');
    const userKey = ['username', 'email', 'account', 'user', 'login', 'phone'].find((k) => fields[k]) || '';
    // 选择器：显式优先；缺省在页面自动定位（密码框=首个可见 password input）
    let pwSel = String(p.password_selector || '').trim();
    if (!pwSel) {
      pwSel = await execOn(b, tabId, `(() => {
        const els = Array.from(document.querySelectorAll('input[type="password"]'));
        const el = els.find((e) => e.offsetParent !== null) || els[0];
        if (!el) return '';
        if (!el.id) el.id = '__om_vault_pw';
        return '#' + el.id;
      })()`);
    }
    if (!pwSel) throw new Error('页面没有密码输入框');
    let userSel = String(p.username_selector || '').trim();
    if (!userSel && userKey) {
      userSel = await execOn(b, tabId, `(() => {
        const cands = Array.from(document.querySelectorAll('input[type="email"], input[type="text"], input[type="tel"], input:not([type])'));
        const el = cands.find((e) => e.offsetParent !== null &&
          /user|login|mail|account|phone|账号|用户|手机|邮箱/i.test((e.name || '') + (e.id || '') + (e.placeholder || '') + (e.autocomplete || '')));
        if (!el) return '';
        if (!el.id) el.id = '__om_vault_user';
        return '#' + el.id;
      })()`);
    }
    const filled: { key: string; selector: string; secret: boolean; value: string }[] = [];
    const held: { selector: string; value: string }[] = [];
    let identifierFilled = false;
    let note = '';
    if (userKey && userSel) {
      await this.vaultTypeField(b, tabId, userSel, fields[userKey]);
      filled.push({ key: userKey, selector: userSel, secret: false, value: fields[userKey] });
      held.push({ selector: userSel, value: fields[userKey] });
      identifierFilled = true;
    } else if (userKey && !userSel) {
      note = '表单无单一账号框——账号请先 type 填入再提交（Hermes 同款跳过语义）';
    }
    await this.vaultWriteField(b, tabId, pwSel, fields[passKey]);
    filled.push({ key: passKey, selector: pwSel, secret: true, value: fields[passKey] });
    held.push({ selector: pwSel, value: fields[passKey] });
    await this.vaultCheckHeld(b, tabId, held);
    let submitted = false;
    if (p.submit) {
      await b.webviewInput(tabId, { type: 'keyDown', keyCode: 'Enter' });
      await b.webviewInput(tabId, { type: 'keyUp', keyCode: 'Enter' });
      await waitSettled(b, tabId, 8000).catch(() => null);
      submitted = true;
    }
    return { filled, identifierFilled, submitted, note };
  }

  private async vaultFillFields(
    b: Bridge,
    tabId: number,
    fields: Record<string, string>,
    p: any,
  ): Promise<{ filled: { key: string; selector: string; secret: boolean; value: string }[]; note: string }> {
    const map = (p.map || {}) as Record<string, string>;
    const filled: { key: string; selector: string; secret: boolean; value: string }[] = [];
    const held: { selector: string; value: string }[] = [];
    const missing: string[] = [];
    for (const [sel, key] of Object.entries(map)) {
      const value = fields[String(key)];
      if (typeof value !== 'string' || !value) {
        missing.push(String(key));
        continue;
      }
      const secret = isSensitiveFieldKey(String(key));
      if (!secret && /^(username|email|account|user|login)$/.test(String(key))) {
        await this.vaultTypeField(b, tabId, String(sel), value);
      } else {
        await this.vaultWriteField(b, tabId, String(sel), value);
      }
      filled.push({ key: String(key), selector: String(sel), secret, value });
      held.push({ selector: String(sel), value });
    }
    if (!filled.length) throw new Error(`凭据没有可代填字段（需要: ${missing.join(', ')}）`);
    await this.vaultCheckHeld(b, tabId, held);
    return {
      filled,
      note: missing.length ? `（凭据没有字段: ${missing.join(', ')}）` : '',
    };
  }

  private async vaultFillCode(
    b: Bridge,
    tabId: number,
    fields: Record<string, string>,
    p: any,
  ): Promise<{ filled: { key: string; selector: string; secret: boolean; value: string }[]; note: string }> {
    const sel = String(p.selector || '').trim();
    if (!sel) throw new Error('缺 selector（2FA 码输入框）');
    let code = '';
    let key = '';
    let source = '';
    if (fields.totp_secret) {
      const t = await generateTotp(fields.totp_secret);
      if (!t) throw new Error('2FA 自动码生成失败（种子非法或 WebCrypto 不可用）——请用户接管手输');
      code = t;
      key = 'totp';
      source = 'totp';
    } else if (fields.code) {
      code = String(fields.code);
      key = 'code';
      source = 'stored';
    } else {
      throw new Error('凭据没有 totp_secret/code 字段，无法代填 2FA 码');
    }
    await this.vaultWriteField(b, tabId, sel, code);
    await this.vaultCheckHeld(b, tabId, [{ selector: sel, value: code }]);
    return {
      filled: [{ key, selector: sel, secret: true, value: code }],
      note: `2FA 码来源: ${source === 'totp' ? 'TOTP 自动生成' : '已存码'}`,
    };
  }
}

let runner: TaskRunner | null = null;

/** app-shell 在桌面壳（有 webview 桥）启动时调用一次。 */
export function startBrowserTaskRunner() {
  if (runner) return;
  if (!(window as any).openmateDesktop?.webviewExec) return;
  runner = new TaskRunner();
  runner.start();
}
