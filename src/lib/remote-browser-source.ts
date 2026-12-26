// remote-browser-source — 执行侧「远程浏览器画源」管理器（多标签=多远程画源，画源常驻）。
//
// 用户拍板（2026-12-25 纠偏）：工作台浏览器地址栏「本地|远程」二选一，默认=远程——
// 「实际上是在远程打开的网页」：任何地址/新标签的网页由**执行侧 webview**（本机真浏览器）
// 加载，工作台内容区=WebRTC 流+DataChannel 输入。本模块=这些执行侧 webview 的家：
// - 每个远程标签一个真 webview 实例（隐藏容器常驻，观看端切标签不卸载=残余②根治）；
// - 一条 /ws/agent-screen app 信令连接，多会话信号按观看端 sid 路由（transport 注入）；
// - 会话级命令：open（同键复用=切回秒续）/navigate/back/forward/reload/viewport/close；
// - 默认会话（sessionKey 空）=「agent 当前浏览器」：代理 __omAgentScreenCtl 取帧/送输入
//   （既有 aliveTabId 语义，agent 通道零改动）。
//
// webview 注册进独立注册表 __omRemoteSources（不进 __omWebviews——旧 e2e 的标签条/注册表
// 探针以 __omWebviews 为真源，禁污染）；agent 通道经 openWebTabAndWait 预置本地直渲标签
// 继续驱动工作台 webview，两条链互不踩。

import {
  AgentScreenProducer,
  type AgentScreenInputEvent,
} from '@opensoulmate/openface/lib/agent-screen-rtc';

type Bridge = {
  webviewExec: (tabId: number, code: string) => Promise<{ ok: boolean; result?: any; error?: string }>;
  webviewInput: (tabId: number, event: any) => Promise<{ ok: boolean; error?: string }>;
  webviewNav: (tabId: number, url: string) => Promise<{ ok: boolean; error?: string }>;
  webviewCapture: (tabId: number) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  webviewHistory?: (tabId: number, action: string) => Promise<{ ok: boolean; error?: string }>;
};

function bridge(): Bridge | null {
  const b = (window as any).openmateDesktop;
  return b?.webviewCapture ? b : null;
}

function ctl(): any {
  return (window as any).__omAgentScreenCtl;
}

const DEFAULT_VIEWPORT = { w: 1280, h: 800 };
const DETACH_GC_MS = 300_000; // 与观看端宽限同代：真关标签 ≤5 分钟回收，切标签永不被动卸载

interface Session {
  key: string;
  viewerSid: string;
  webview: any | null; // <webview> el（默认会话=null：代理 agent 当前浏览器）
  tabId: number;
  producer: AgentScreenProducer;
  url: string;
  viewport: { w: number; h: number };
  detachedAt: number | null;
  ready: boolean;
}

class RemoteBrowserSourceManager {
  private ws: WebSocket | null = null;
  private closed = false;
  private reconnectTimer: any = null;
  private sessions = new Map<string, Session>();
  private container: HTMLElement | null = null;
  // 外置画源回退口（2026-12-26 移动端远程浏览器根修）：桌面壳只有本管理器一条
  // role=app 信令连接（旧 standalone producer 自开第二条会顶掉中继唯一 _APP 槽，
  // session 消息被静默吞掉=观看端永远等不到 ready）——外置画源经此共享同一条连接
  private fallback: ((msg: any) => void) | null = null;

  start(): void {
    if (this.closed === false && this.ws) return;
    this.closed = false;
    this.openWs();
    setInterval(() => this.gc(), 60_000);
  }

  private ensureContainer(): HTMLElement {
    if (this.container && document.body.contains(this.container)) return this.container;
    const c = document.createElement('div');
    c.id = '__om-remote-sources';
    // 画源必须保持合成（capturePage 无表面=永久挂起，实测教训）：移出视口会丢合成表面——
    // 改「屏内 + scale(0.001) + z-index:-1」（布局仍在屏内=guest 视口/合成正常，视觉≈不可见；
    // A/B 实测：off-viewport capturePage 超时，scale/zindex 两法皆真出帧）
    c.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none;z-index:-1;transform:scale(0.001);transform-origin:0 0;';
    document.body.appendChild(c);
    this.container = c;
    return c;
  }

  private send(obj: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify(obj)); } catch { /* 断线重连 */ }
    }
  }

  private sendTo(sid: string, obj: Record<string, unknown>): void {
    this.send({ ...obj, to: sid });
  }

  private openWs(): void {
    if (this.closed) return;
    const host = typeof location !== 'undefined' ? location.hostname || '127.0.0.1' : '127.0.0.1';
    let ws: WebSocket;
    try { ws = new WebSocket(`ws://${host}:8092/ws/agent-screen`); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'app' }));
    ws.onmessage = (e) => {
      let msg: any = null;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg?.type === 'session') this.onSession(String(msg.from || ''), msg);
      else if (msg?.type === 'signal') this.onSignal(String(msg.from || ''), msg.signal);
      else if (msg?.type === 'viewer-left') this.onViewerLeft(String(msg.from || ''));
      else if (msg?.type === 'viewer-joined') this.fallback?.(msg);
      else if (msg?.type === 'error') {
        // 被顶替=有人抢了中继唯一 app 槽（僵尸连接/双开）：立即断开重连把注册抢回来
        // （此前 error 被静默丢弃=本连接变僵尸，观看端 session 永远无人应答）
        if (String(msg.error || '').includes('顶替')) {
          try { ws.close(); } catch { /* 已断 */ }
        }
      }
    };
    ws.onclose = () => {
      this.ws = null;
      // 信令断≠画源卸载：会话/webview 原地保留，重连后观看端 re-open 同键秒续
      this.scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* 已关 */ } };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.openWs(); }, 3000);
  }

  private onViewerLeft(sid: string): void {
    for (const s of this.sessions.values()) {
      if (s.viewerSid === sid) { s.detachedAt = Date.now(); s.viewerSid = ''; }
    }
    this.fallback?.({ type: 'viewer-left', from: sid });
  }

  private gc(): void {
    const now = Date.now();
    for (const [key, s] of this.sessions) {
      if (key === '__default__') continue; // agent 当前浏览器代理会话=常驻
      if (s.detachedAt && !s.viewerSid && now - s.detachedAt > DETACH_GC_MS) {
        this.destroy(key);
      }
    }
  }

  private destroy(key: string): void {
    const s = this.sessions.get(key);
    if (!s) return;
    try { s.producer.stop(); } catch { /* 已停 */ }
    if (s.webview) {
      try {
        const g = (window as any).__omRemoteSources || {};
        if (s.tabId && g[s.tabId] === s.webview) delete g[s.tabId];
        s.webview.remove();
      } catch { /* 已销毁 */ }
    }
    this.sessions.delete(key);
  }

  private onSignal(from: string, signal: any): void {
    for (const s of this.sessions.values()) {
      if (s.viewerSid === from) { s.producer.handleSignal(from, signal); return; }
    }
    this.fallback?.({ type: 'signal', from, signal }); // 无主信号→外置画源（standalone ctl 画源）
  }

  /** 外置画源注册（signal/viewer-left/viewer-joined 共享本连接；由 browser-task-runner 接线） */
  setFallback(fn: ((msg: any) => void) | null): void {
    this.fallback = fn;
  }

  /** app→viewer 信令直发（外置画源 transport 用；同一条 app WS，单连接铁律） */
  sendSignalTo(to: string, signal: Record<string, unknown>): void {
    this.sendTo(to, { type: 'signal', signal });
  }

  private async onSession(from: string, msg: any): Promise<void> {
    const action = String(msg.action || '');
    const key = String(msg.sessionKey || '') || '__default__';
    if (action === 'open') {
      await this.openSession(from, key, String(msg.url || ''), msg.viewport);
    } else if (action === 'navigate') {
      const s = this.sessions.get(key);
      const url = String(msg.url || '');
      if (s && url) {
        if (s.webview && bridge()) await bridge()!.webviewNav(s.tabId, url).catch(() => null);
        s.url = url;
      }
    } else if (action === 'back' || action === 'forward' || action === 'reload') {
      const s = this.sessions.get(key);
      const b = bridge();
      if (s && s.webview && b?.webviewHistory) await b.webviewHistory(s.tabId, action).catch(() => null);
    } else if (action === 'viewport') {
      const s = this.sessions.get(key);
      if (s) {
        const w = clamp(Number(msg.w) || s.viewport.w, 320, 2560);
        const h = clamp(Number(msg.h) || s.viewport.h, 240, 1600);
        s.viewport = { w, h };
        if (s.webview) { s.webview.style.width = `${w}px`; s.webview.style.height = `${h}px`; }
      }
    } else if (action === 'close') {
      if (key !== '__default__') this.destroy(key);
    }
  }

  private async openSession(from: string, key: string, url: string, viewport: any): Promise<void> {
    const vp = {
      w: clamp(Number(viewport?.w) || DEFAULT_VIEWPORT.w, 320, 2560),
      h: clamp(Number(viewport?.h) || DEFAULT_VIEWPORT.h, 240, 1600),
    };
    let s = this.sessions.get(key);
    if (s) {
      // 同键复用=画源常驻（切标签/切模式秒续，页面不重建——残余②语义）
      s.viewerSid = from;
      s.detachedAt = null;
      if (viewport) {
        s.viewport = vp;
        if (s.webview) { s.webview.style.width = `${vp.w}px`; s.webview.style.height = `${vp.h}px`; }
      }
      this.sendTo(from, { type: 'session', action: 'ready', tabId: s.tabId, url: s.url });
      return;
    }
    if (key === '__default__') {
      // 默认会话=「agent 当前浏览器」：取帧/输入经既有 ctl（aliveTabId 同语义），无自有 webview
      s = this.makeSession(key, from, null, vp, url);
      this.sessions.set(key, s);
      const meta = await ctl()?.captureFrame?.();
      if (meta?.tabId) s.tabId = meta.tabId;
      s.ready = true;
      this.sendTo(from, { type: 'session', action: 'ready', tabId: s.tabId, url: s.url });
      return;
    }
    // 新会话=真 webview 实例（执行侧远程浏览器本体）
    const b = bridge();
    if (!b) { this.sendTo(from, { type: 'error', error: '执行侧无内置浏览器桥（非桌面壳）' }); return; }
    const c = this.ensureContainer();
    const wv = document.createElement('webview') as any;
    wv.setAttribute('src', url || 'about:blank');
    wv.setAttribute('webpreferences', 'backgroundThrottling=no');
    wv.style.cssText = `width:${vp.w}px;height:${vp.h}px;`;
    c.appendChild(wv);
    s = this.makeSession(key, from, wv, vp, url);
    this.sessions.set(key, s);
    const g = ((window as any).__omRemoteSources = (window as any).__omRemoteSources || {});
    wv.addEventListener('dom-ready', () => {
      try {
        s.tabId = wv.getWebContentsId();
        if (s.tabId) g[s.tabId] = wv;
        s.ready = true;
        this.sendTo(from, { type: 'session', action: 'ready', tabId: s.tabId, url: s.url });
      } catch { /* 未就绪 */ }
    });
    const onNav = (e: any) => {
      const u = String(e?.url || '');
      if (u) {
        s.url = u;
        if (s.viewerSid) this.sendTo(s.viewerSid, { type: 'session', action: 'url', url: u });
      }
    };
    wv.addEventListener('did-navigate', onNav);
    wv.addEventListener('did-navigate-in-page', onNav);
  }

  private makeSession(key: string, viewerSid: string, webview: any, viewport: { w: number; h: number }, url: string): Session {
    const self = this;
    const producer = new AgentScreenProducer({
      captureFrame: async () => {
        const b = bridge();
        if (webview) {
          if (!b) return { ok: false, error: '无内置浏览器桥' };
          const s = self.sessions.get(key);
          const tabId = s?.tabId || 0;
          if (!tabId) return { ok: false, error: '画源 webview 未就绪' };
          const r = await b.webviewCapture(tabId);
          return r?.ok ? { ok: true, dataUrl: r.dataUrl, tabId, vw: webview.clientWidth || viewport.w, vh: webview.clientHeight || viewport.h }
            : { ok: false, error: r?.error || '截图失败' };
        }
        // 默认会话=代理 agent 当前浏览器（既有 ctl 取帧）
        const meta = await ctl()?.captureFrame?.();
        return meta?.ok ? { ok: true, dataUrl: meta.dataUrl, tabId: meta.tabId, vw: meta.vw, vh: meta.vh }
          : { ok: false, error: meta?.error || '暂无画面（需桌面壳内置浏览器就绪）' };
      },
      onInput: async (ev: AgentScreenInputEvent, meta) => {
        if (webview) {
          const b = bridge();
          const s = self.sessions.get(key);
          const tabId = s?.tabId || 0;
          if (!b || !tabId) return;
          const mapped = mapInput(ev, meta);
          if (mapped) await b.webviewInput(tabId, mapped).catch(() => null);
        } else {
          const mapped = mapInput(ev, meta);
          if (mapped) await ctl()?.input?.(mapped);
        }
      },
      transport: { send: (to, signal) => this.send({ type: 'signal', to, signal }) },
    });
    producer.start();
    return { key, viewerSid, webview, tabId: 0, producer, url, viewport, detachedAt: null, ready: false };
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

/** DataChannel 回传事件 → webview 真实键鼠（归一 u,v → CSS px；视口不明不发=禁发无主坐标） */
function mapInput(ev: AgentScreenInputEvent, meta: { vw?: number; vh?: number }): Record<string, unknown> | null {
  const out: any = { ...ev };
  if (typeof out.u === 'number' && typeof out.v === 'number') {
    const vw = Number(meta?.vw || 0);
    const vh = Number(meta?.vh || 0);
    if (!vw || !vh) return null;
    out.x = Math.round(out.u * vw);
    out.y = Math.round(out.v * vh);
    delete out.u;
    delete out.v;
  }
  return out;
}

let manager: RemoteBrowserSourceManager | null = null;

/** 外置画源信令口（standalone ctl 画源共享管理器唯一 app WS——中继 _APP 槽单活，
 *  自开第二条会被顶替/顶替别人：session 消息静默丢失=远程浏览器黑屏，2026-12-26 根修）。 */
export function remoteBrowserHub(): {
  sendSignal: (to: string, signal: Record<string, unknown>) => void;
  setFallback: (fn: ((msg: any) => void) | null) => void;
} | null {
  if (!manager) return null;
  return {
    sendSignal: (to, signal) => manager!.sendSignalTo(to, signal),
    setFallback: (fn) => manager!.setFallback(fn),
  };
}

/** 桌面壳画源启动（browser-task-runner.start() 调；纯 web 客户端=只当观看端不启动） */
export function startRemoteBrowserSource(): RemoteBrowserSourceManager | null {
  const g = window as any;
  if (!g.openmateDesktop?.webviewCapture) return null;
  if (manager) return manager;
  manager = new RemoteBrowserSourceManager();
  manager.start();
  g.__omRemoteSourceManager = manager; // harness/诊断观测口（与 __om* 同约定）
  return manager;
}
