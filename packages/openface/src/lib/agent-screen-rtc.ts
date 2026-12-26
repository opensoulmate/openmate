// agent-screen-rtc — Agent Screen 浏览器同款视频管线（WebRTC）核心：观看端+画源端。
//
// 架构定案（用户令 2026-12-25「来回传图片当然卡啊」「应该跟浏览器一样」）：
// 画面源（webviewCapture/capturePage 帧）→canvas→captureStream(30fps)→RTCPeerConnection
// 视频轨（H.264/VP8 优先=硬编码，码率 10-20Mbps 内网拉满，degradationPreference=
// maintain-resolution=文字锐利）；输入（点击/真键鼠/滚轮）走 DataChannel 回传（同连接，
// 禁 HTTP 往返）；观看端=<video> 硬解。旧 2fps PNG 拉帧只留作兜底快照模式（?snapshot=1）。
//
// 铁律：纯自研——WebRTC=Chromium 内置 API（RTCPeerConnection/canvas.captureStream），
// 禁引 ffmpeg/SFU/串流外部件。信令走 acp-proxy /ws/agent-screen 中继（SDP/ICE 转发，
// 媒体字节 P2P 不经服务端）。本模块零 React/零样式依赖，UI 层各自持有。

export type AgentScreenInputEvent = Record<string, unknown>;

export interface AgentScreenStreamStats {
  connected: boolean; // 信令 WS 已连
  live: boolean; // 视频轨已到且在出帧
  fps: number; // 观看端呈现帧率（requestVideoFrameCallback 实测）
  frames: number;
  latencyMs: number; // 采集→呈现 实测帧龄均值（本地同钟=输入→画面主项）
  latencyP95Ms: number;
  rttMs: number; // DataChannel 回传 RTT（输入通路）
  width: number;
  height: number;
  codec: string;
  kbps: number;
  error: string;
}

export interface AgentScreenProducerStats {
  running: boolean;
  viewers: number;
  frames: number; // 采集并上画布的帧数
  captureFps: number; // 采集泵实际频率
  captureMs: number; // 单帧采集+解码+绘制均值
  error: string;
}

// ── URL 语义：工作台浏览器里输地址即进远程模式（「说白了就跟浏览器是一样的」）──
// 规范形态：http://<host>:<port>/agent-screen（port 缺省 8092=acp-proxy）；
// 短写：agent-screen:remote → 当前主机 8092。?snapshot=1 → 强制兜底快照模式（2fps PNG）。

export function isAgentScreenRemoteUrl(u: string): boolean {
  const s = String(u || '').trim();
  if (/^agent-screen:/i.test(s)) return true;
  return /^https?:\/\//i.test(s) && /^\/agent-screen(\/|$|\?|#)/i.test(new URLSafe(s).path);
}

export function isAgentScreenSnapshot(u: string): boolean {
  return /[?&](snapshot|mode=snapshot)=/i.test(String(u || ''));
}

class URLSafe {
  path: string;
  constructor(u: string) {
    try {
      this.path = new URL(u).pathname || '/';
    } catch {
      const m = String(u).match(/^https?:\/\/[^/]*(\/[^?#]*)?/i);
      this.path = (m && m[1]) || '/';
    }
  }
}

/** 规范化为 http://<host>:<port>/agent-screen（工作台浏览器地址栏真值；?snapshot=1 等查询透传）。 */
export function agentScreenCanonicalUrl(u: string, fallbackHost?: string): string {
  const s = String(u || '').trim();
  const host = fallbackHost
    || (typeof location !== 'undefined' ? location.hostname || '127.0.0.1' : '127.0.0.1');
  if (/^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      const port = parsed.port ? `:${parsed.port}` : ':8092';
      return `http://${parsed.hostname}${port}/agent-screen${parsed.search}${parsed.hash}`;
    } catch { /* 落短写兜底 */ }
  }
  const i = s.search(/[?#]/);
  const tail = i >= 0 ? s.slice(i) : '';
  return `http://${host}:8092/agent-screen${tail}`;
}

/** 信令 WS 地址（acp-proxy agent_screen_rtc 中继）。恒为应用主机 :8092——会话 URL 是
 *  被浏览的页面地址（任意站），与信令端点无关（实测：按页面 URL 派生会打到站点端口）。 */
export function agentScreenSignalingUrl(_u?: string): string {
  const host = typeof location !== 'undefined' ? location.hostname || '127.0.0.1' : '127.0.0.1';
  return `ws://${host}:8092/ws/agent-screen`;
}

/** 兜底快照模式的 HTTP 面（旧 2fps PNG 拉帧，仅 RTC 不可用/显式 ?snapshot=1 时用）。 */
export function agentScreenHttpBase(u?: string): string {
  try {
    return new URL(agentScreenCanonicalUrl(u || '')).origin;
  } catch {
    return 'http://127.0.0.1:8092';
  }
}

export async function fetchSnapshot(httpBase: string, timeoutS = 5): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  try {
    const r = await fetch(`${httpBase}/api/agent-screen/frame?timeout=${timeoutS}`);
    const d = await r.json();
    if (d?.ok && d.data_url) return { ok: true, dataUrl: d.data_url };
    return { ok: false, error: String(d?.error || '无画面') };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/** 输入事件坐标归一（0..1）：本地/远程映射共用，规避 DPR/缩放差异。 */
export function normFromBox(e: { clientX: number; clientY: number }, el: HTMLElement | null): { u: number; v: number } | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return {
    u: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    v: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
  };
}

// ── 编解码偏好：H.264 优先（硬编码/硬解），VP8 兜底——「文字锐利肉眼无差」的编码侧保障 ──
function orderVideoCodecs(codecs: any[]): any[] {
  const rank = (c: any): number => {
    const m = String(c?.mimeType || '').toLowerCase();
    if (m.startsWith('video/h264')) return 0;
    if (m.startsWith('video/vp8')) return 1;
    if (m.startsWith('video/vp9')) return 2;
    if (m.startsWith('video/av1')) return 3;
    return 4;
  };
  return [...(codecs || [])].sort((a, b) => rank(a) - rank(b));
}

async function loadBitmap(dataUrl: string): Promise<{ draw: CanvasImageSource; close: () => void }> {
  if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const bmp = await createImageBitmap(blob);
      return { draw: bmp, close: () => bmp.close?.() };
    } catch { /* 落 <img> 兜底 */ }
  }
  return await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ draw: img, close: () => { img.src = ''; } });
    img.onerror = () => reject(new Error('帧解码失败'));
    img.src = dataUrl;
  });
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i];
}

// ── 观看端（工作台浏览器远程模式 / 屏幕窗）：<video> 硬解 + DataChannel 输入回传 ──

export class AgentScreenViewer {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private closed = false;
  private reconnectTimer: any = null;
  private vfcHandle = 0;
  private pingTimer: any = null;
  private pendingTs: number[] = [];
  private latencies: number[] = [];
  private frameTimes: number[] = [];
  private frames = 0;
  private rttMs = 0;
  private live = false;
  private error = '';
  private lastPcStats: { codec: string; kbps: number; width: number; height: number } = { codec: '', kbps: 0, width: 0, height: 0 };
  private lastBytes = 0;
  private lastBytesAt = 0;

  private sessionKey = '';
  private viewport: { w: number; h: number } | null = null;
  private tabId: number | null = null;

  constructor(private opts: {
    url?: string;
    onState?: (s: { connected: boolean; live: boolean; error: string }) => void;
    /** 源侧导航回读（远程浏览器内点链接/前进后退 → 地址栏同步，「跟浏览器一样」） */
    onUrl?: (url: string) => void;
    /** 远程会话（每标签一个远程浏览器实例）；缺省=「agent 当前浏览器」默认会话 */
    session?: { key?: string; viewport?: { w: number; h: number } };
  } = {}) {
    this.sessionKey = String(opts.session?.key || '');
    this.viewport = opts.session?.viewport || null;
  }

  start(video: HTMLVideoElement): void {
    this.closed = false;
    this.openWs();
    this.pingTimer = setInterval(() => this.ping(), 1000);
    this.attach(video);
  }

  /** 换绑 <video>（切标签/切模式重挂载复用同一条连接——画源常驻的前提） */
  attach(video: HTMLVideoElement): void {
    this.videoEl = video;
    const stream = this.stream;
    if (stream && video) {
      try { video.srcObject = stream; video.play?.().catch(() => { /* 手势后已满足 */ }); } catch { /* noop */ }
    }
    this.startFrameMeter();
  }

  /** 解绑 <video>（连接/会话保留——观看端切标签不拆流，源侧不随之卸载） */
  detach(): void {
    if (this.videoEl) { try { this.videoEl.srcObject = null; } catch { /* noop */ } }
    this.videoEl = null;
    this.vfcHandle = 0;
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    this.sendControl({ action: 'close' });
    this.teardownPc();
    try { this.ws?.close(); } catch { /* 已关 */ }
    this.ws = null;
    if (this.videoEl) { try { this.videoEl.srcObject = null; } catch { /* noop */ } }
    this.videoEl = null;
  }

  /** 远程浏览器控制面（会话级命令，同 WS 信令通道；输入不走这里=DataChannel 同连接） */
  private sendControl(msg: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      // 每条会话命令都盖 sessionKey 章（2026-12-26 发虚根修②）：漏键的命令会被源侧
      // onSession 路由到 __default__ 静默丢弃（viewport/navigate/back/forward/reload/close
      // 全中招）——挂载时视口能对只因搭了 open 消息（open 带键）的顺风车，之后跟随消息全丢。
      try { this.ws.send(JSON.stringify({ type: 'session', sessionKey: this.sessionKey, ...msg })); } catch { /* 断线重连 */ }
    }
  }

  /** 地址栏导航 → 远程浏览器真导航（webviewNav 同语义） */
  navigate(url: string): void { this.sendControl({ action: 'navigate', url }); }
  back(): void { this.sendControl({ action: 'back' }); }
  forward(): void { this.sendControl({ action: 'forward' }); }
  reload(): void { this.sendControl({ action: 'reload' }); }
  setViewport(w: number, h: number): void {
    this.viewport = { w: Math.round(w), h: Math.round(h) };
    this.sendControl({ action: 'viewport', w: this.viewport.w, h: this.viewport.h });
  }
  /** 源侧 webview id（自动化面直驱同一远程浏览器用） */
  getTabId(): number | null { return this.tabId; }
  getSessionKey(): string { return this.sessionKey; }

  /** 输入（点击/真键鼠/滚轮）→ DataChannel 回传（同连接，禁 HTTP 往返）。false=通道未通。 */
  sendInput(ev: AgentScreenInputEvent): boolean {
    if (this.dc && this.dc.readyState === 'open') {
      try { this.dc.send(JSON.stringify({ t: 'in', ev })); return true; } catch { /* 落兑底 */ }
    }
    return false;
  }

  inputReady(): boolean {
    return !!(this.dc && this.dc.readyState === 'open');
  }

  stats(): AgentScreenStreamStats {
    const now = Date.now();
    this.frameTimes = this.frameTimes.filter((t) => now - t < 5000);
    const lat = [...this.latencies].sort((a, b) => a - b);
    const avg = lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : 0;
    return {
      connected: !!this.ws && this.ws.readyState === WebSocket.OPEN,
      live: this.live,
      fps: Math.round((this.frameTimes.length / 5) * 10) / 10,
      frames: this.frames,
      latencyMs: Math.round(avg * 10) / 10,
      latencyP95Ms: Math.round(percentile(lat, 0.95) * 10) / 10,
      rttMs: Math.round(this.rttMs * 10) / 10,
      width: this.lastPcStats.width,
      height: this.lastPcStats.height,
      codec: this.lastPcStats.codec,
      kbps: this.lastPcStats.kbps,
      error: this.error,
    };
  }

  /** 编码/码率真值（pc.getStats）：harness 观测口，不进业务面。 */
  async refreshPcStats(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    try {
      const rep: any = await pc.getStats();
      let codec = '';
      const codecs = new Map<string, any>();
      rep.forEach((s: any) => { if (s.type === 'codec') codecs.set(s.id, s); });
      rep.forEach((s: any) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          const c = codecs.get(s.codecId || '');
          codec = c?.mimeType || codec;
          const now = Date.now();
          if (this.lastBytesAt && now > this.lastBytesAt) {
            this.lastPcStats.kbps = Math.round(((s.bytesReceived - this.lastBytes) * 8) / (now - this.lastBytesAt));
          }
          this.lastBytes = s.bytesReceived || 0;
          this.lastBytesAt = now;
          this.lastPcStats.width = s.frameWidth || this.lastPcStats.width;
          this.lastPcStats.height = s.frameHeight || this.lastPcStats.height;
        }
      });
      if (codec) this.lastPcStats.codec = codec;
    } catch { /* 统计不可读不拦业务 */ }
  }

  private emit(): void {
    this.opts.onState?.({ connected: !!this.ws && this.ws.readyState === WebSocket.OPEN, live: this.live, error: this.error });
  }

  private openWs(): void {
    if (this.closed) return;
    const url = agentScreenSignalingUrl(this.opts.url);
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.error = '';
      ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
      this.emit();
    };
    ws.onmessage = (e) => {
      let msg: any = null;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg?.type === 'hello-ok' || msg?.type === 'app-ready') this.openSession();
      else if (msg?.type === 'session' && msg?.action === 'ready') {
        if (typeof msg.tabId === 'number') this.tabId = msg.tabId;
        if (msg.url) this.opts.onUrl?.(String(msg.url));
        this.negotiate();
      } else if (msg?.type === 'session' && msg?.action === 'url') {
        if (msg.url) this.opts.onUrl?.(String(msg.url));
      } else if (msg?.type === 'signal') this.onSignal(msg.signal);
      else if (msg?.type === 'error') { this.error = String(msg.error || ''); this.emit(); }
    };
    ws.onclose = () => { this.ws = null; this.emit(); this.scheduleReconnect(); };
    ws.onerror = () => { try { ws.close(); } catch { /* 已关 */ } };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.openWs(); }, 3000);
  }

  /** 会话开/续（每标签一个远程浏览器实例；画源侧按 sessionKey 常驻复用=切标签不重建） */
  private openSession(): void {
    this.sendControl({
      action: 'open',
      sessionKey: this.sessionKey,
      url: this.opts.url || '',
      viewport: this.viewport || undefined,
    });
  }

  private negotiate(): void {
    if (this.closed) return;
    this.teardownPc();
    const pc = new RTCPeerConnection({ iceServers: [] }); // NetBird/内网=host candidate 直连，禁外置 STUN/TURN
    this.pc = pc;
    try {
      const tr = pc.addTransceiver('video', { direction: 'recvonly' });
      const caps = (window as any).RTCRtpReceiver?.getCapabilities?.('video');
      if (caps?.codecs?.length && tr.setCodecPreferences) {
        try { tr.setCodecPreferences(orderVideoCodecs(caps.codecs)); } catch { /* 版本差异不拦 */ }
      }
    } catch { /* addTransceiver 失败=ontrack 仍可来 */ }
    const dc = pc.createDataChannel('input', { ordered: true }); // 输入回传=同连接 DataChannel（禁 HTTP 往返）
    this.dc = dc;
    dc.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m?.t === 'pong') this.rttMs = Date.now() - Number(m.v || 0);
        else if (m?.t === 'ts') {
          this.pendingTs.push(Number(m.v || 0));
          if (this.pendingTs.length > 120) this.pendingTs.splice(0, this.pendingTs.length - 120);
        }
      } catch { /* 非法载荷丢弃 */ }
    };
    pc.ontrack = (e) => {
      const stream = e.streams[0] || new MediaStream([e.track]);
      this.stream = stream;
      const v = this.videoEl;
      if (v) {
        try { v.srcObject = stream; } catch { /* noop */ }
        v.play?.().catch(() => { /* 自动播放策略：用户手势后已满足 */ });
      }
      this.live = true;
      this.error = '';
      this.startFrameMeter();
      this.emit();
    };
    pc.onicecandidate = (e) => {
      this.sendSignal({ kind: 'ice', candidate: e.candidate ? {
        candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid,
        sdpMLineIndex: e.candidate.sdpMLineIndex,
      } : null });
    };
    pc.createOffer().then(async (offer) => {
      await pc.setLocalDescription(offer);
      this.sendSignal({ kind: 'offer', sdp: pc.localDescription?.sdp || offer.sdp });
    }).catch((e) => { this.error = String(e?.message || e); this.emit(); });
  }

  private async onSignal(sig: any): Promise<void> {
    const pc = this.pc;
    if (!pc || !sig) return;
    try {
      if (sig.kind === 'answer' && sig.sdp) {
        await pc.setRemoteDescription({ type: 'answer', sdp: sig.sdp });
      } else if (sig.kind === 'ice') {
        if (sig.candidate) await pc.addIceCandidate(sig.candidate);
      } else if (sig.kind === 'reject') {
        this.error = String(sig.reason || '串流被拒'); this.emit();
      }
    } catch (e) {
      this.error = String((e as Error)?.message || e); this.emit();
    }
  }

  private sendSignal(signal: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'signal', signal })); } catch { /* 断线重连 */ }
    }
  }

  private ping(): void {
    if (this.dc && this.dc.readyState === 'open') {
      try { this.dc.send(JSON.stringify({ t: 'ping', v: Date.now() })); } catch { /* noop */ }
    }
  }

  /** 帧率/帧龄实测：rVFC=呈现真值；帧龄=呈现时刻-采集时刻（同机同钟=输入→画面主项）。 */
  private startFrameMeter(): void {
    const v = this.videoEl as any;
    if (!v || typeof v.requestVideoFrameCallback !== 'function') return;
    if (this.vfcHandle) return;
    const tick = (now: number, meta: any) => {
      this.frames += 1;
      const wallNow = Date.now();
      const presentTime = Number(meta?.presentationTime || now);
      const presentWall = wallNow - Math.max(0, performance.now() - presentTime);
      // 帧龄=呈现时刻-最新采集时刻（帧序消费：采集快于呈现时旧帧戳排队会虚增帧龄，
      // 实测教训——FIFO 配对把整条队列算成帧龄均值 747ms，而输入→画面端到端实测 60ms）
      const ts = this.pendingTs.length ? this.pendingTs[this.pendingTs.length - 1] : 0;
      this.pendingTs = [];
      if (typeof ts === 'number' && ts > 0) {
        const age = presentWall - ts;
        if (age >= 0 && age < 5000) {
          this.latencies.push(age);
          if (this.latencies.length > 300) this.latencies.splice(0, this.latencies.length - 300);
        }
      }
      this.frameTimes.push(wallNow);
      if (this.frameTimes.length > 600) this.frameTimes.splice(0, this.frameTimes.length - 600);
      this.live = true;
      this.vfcHandle = v.requestVideoFrameCallback(tick);
    };
    this.vfcHandle = v.requestVideoFrameCallback(tick);
  }

  private teardownPc(): void {
    this.live = false;
    this.vfcHandle = 0;
    this.pendingTs = [];
    this.stream = null;
    try { this.dc?.close(); } catch { /* noop */ }
    this.dc = null;
    try { this.pc?.close(); } catch { /* noop */ }
    this.pc = null;
  }
}

// ── 画源端（OpenMate 桌面壳）：webviewCapture 帧→canvas→captureStream(30fps)→视频轨 ──

export class AgentScreenProducer {
  private ws: WebSocket | null = null;
  private closed = true;
  private canvas: HTMLCanvasElement | null = null;
  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private pumpTimer: any = null;
  private pumpBusy = false;
  private frames = 0;
  private captureMs = 0;
  private frameTimes: number[] = [];
  private error = '';
  // 单画源多观看端：每 sid 一个 pc，共享同一条视频轨（captureStream 采样一次）
  private peers = new Map<string, RTCPeerConnection>();
  private dcs = new Map<string, RTCDataChannel>();
  private reconnectTimer: any = null;
  private lastMeta: { tabId: number; vw: number; vh: number } = { tabId: 0, vw: 0, vh: 0 };

  constructor(private opts: {
    url?: string;
    captureFrame: () => Promise<{ ok: boolean; dataUrl?: string; tabId?: number; vw?: number; vh?: number; error?: string }>;
    onInput?: (ev: AgentScreenInputEvent, meta: { tabId: number; vw: number; vh: number }) => void | Promise<void>;
    onStatus?: (s: { viewers: number; error: string }) => void;
    /** 外置信令通道（多画源会话共用一条 app WS 时由源管理器路由；缺省=自开 /ws/agent-screen） */
    transport?: { send(to: string, signal: Record<string, unknown>): void };
  }) {}

  start(): void {
    this.closed = false;
    if (!this.opts.transport) this.openWs();
  }

  /** 外置信令入口（transport 模式由源管理器调用） */
  handleSignal(from: string, signal: any): void {
    this.onSignal(from, signal);
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.stopPump();
    for (const pc of this.peers.values()) { try { pc.close(); } catch { /* noop */ } }
    this.peers.clear();
    this.dcs.clear();
    try { this.track?.stop(); } catch { /* noop */ }
    this.track = null;
    this.stream = null;
    try { this.ws?.close(); } catch { /* 已关 */ }
    this.ws = null;
  }

  stats(): AgentScreenProducerStats {
    const now = Date.now();
    this.frameTimes = this.frameTimes.filter((t) => now - t < 5000);
    return {
      running: !this.closed,
      viewers: this.peers.size,
      frames: this.frames,
      captureFps: Math.round((this.frameTimes.length / 5) * 10) / 10,
      captureMs: Math.round(this.captureMs * 10) / 10,
      error: this.error,
    };
  }

  private openWs(): void {
    if (this.closed) return;
    const url = agentScreenSignalingUrl(this.opts.url);
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'app' }));
    ws.onmessage = (e) => {
      let msg: any = null;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg?.type === 'signal') this.onSignal(String(msg.from || ''), msg.signal);
      else if (msg?.type === 'viewer-joined') this.opts.onStatus?.({ viewers: this.peers.size, error: '' });
      else if (msg?.type === 'viewer-left') this.dropPeer(String(msg.from || ''));
      else if (msg?.type === 'error') { this.error = String(msg.error || ''); this.opts.onStatus?.({ viewers: this.peers.size, error: this.error }); }
    };
    ws.onclose = () => { this.ws = null; this.scheduleReconnect(); };
    ws.onerror = () => { try { ws.close(); } catch { /* 已关 */ } };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.openWs(); }, 3000);
  }

  private dropPeer(sid: string): void {
    const pc = this.peers.get(sid);
    if (pc) { try { pc.close(); } catch { /* noop */ } }
    this.peers.delete(sid);
    this.dcs.delete(sid);
    if (!this.peers.size) this.stopPump();
    this.opts.onStatus?.({ viewers: this.peers.size, error: '' });
  }

  private async onSignal(sid: string, sig: any): Promise<void> {
    if (!sig || !sid) return;
    try {
      if (sig.kind === 'offer' && sig.sdp) {
        await this.acceptOffer(sid, sig.sdp);
      } else if (sig.kind === 'ice') {
        const pc = this.peers.get(sid);
        if (pc && sig.candidate) await pc.addIceCandidate(sig.candidate);
      }
    } catch (e) {
      this.error = String((e as Error)?.message || e);
      this.opts.onStatus?.({ viewers: this.peers.size, error: this.error });
    }
  }

  private async acceptOffer(sid: string, sdp: string): Promise<void> {
    if (this.closed) return;
    // 同 sid 重协商=替换旧 pc；不同 sid=并流（共享同一条 captureStream 视频轨）
    const old = this.peers.get(sid);
    if (old) { try { old.close(); } catch { /* noop */ } }
    const pc = new RTCPeerConnection({ iceServers: [] }); // host candidate 直连（NetBird/内网），禁 STUN/TURN
    this.peers.set(sid, pc);
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      this.dcs.set(sid, dc);
      dc.onmessage = (me) => {
        try {
          const m = JSON.parse(me.data);
          if (m?.t === 'in') {
            // 输入回传（DataChannel 同连接，禁 HTTP 往返）→ webview 真实键鼠（凭据零读取零留存）
            const meta = this.lastMeta;
            Promise.resolve(this.opts.onInput?.(m.ev || {}, meta)).catch(() => { /* 过渡期忽略 */ });
          } else if (m?.t === 'ping') {
            dc.send(JSON.stringify({ t: 'pong', v: m.v }));
          }
        } catch { /* 非法载荷丢弃 */ }
      };
    };
    pc.onicecandidate = (e) => {
      this.sendSignal(sid, { kind: 'ice', candidate: e.candidate ? {
        candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid,
        sdpMLineIndex: e.candidate.sdpMLineIndex,
      } : null });
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    // 画源帧：webviewCapture/capturePage 帧→canvas→captureStream(30fps)→视频轨（H.264/VP8 硬编码）
    await this.ensureStream();
    const tr = pc.getTransceivers().find((t) => t.receiver?.track?.kind === 'video') || pc.getTransceivers()[0];
    if (tr && this.track) {
      tr.direction = 'sendonly';
      await tr.sender.replaceTrack(this.track);
      this.tuneSender(tr.sender);
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.sendSignal(sid, { kind: 'answer', sdp: pc.localDescription?.sdp || answer.sdp });
    this.startPump();
    this.opts.onStatus?.({ viewers: this.peers.size, error: '' });
  }

  /** 码率 10-20Mbps 内网拉满 + 不降分辨率（文字锐利靠 maintain-resolution）。 */
  private tuneSender(sender: RTCRtpSender): void {
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = 20_000_000;
      p.encodings[0].maxFramerate = 30;
      (p as any).degradationPreference = 'maintain-resolution';
      sender.setParameters(p).catch(() => { /* 编码器差异不拦 */ });
    } catch { /* 参数面差异不拦 */ }
    try { (this.track as any).contentHint = 'detail'; } catch { /* noop */ }
  }

  private async ensureStream(): Promise<void> {
    if (this.stream && this.track) return;
    this.canvas = this.canvas || Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });
    const stream = this.canvas.captureStream(30); // 30fps——2fps 拉 PNG 的治卡点
    this.stream = stream;
    this.track = stream.getVideoTracks()[0] || null;
  }

  /** 采集泵：webviewCapture 帧→解码→画布；captureStream 自行 30fps 采样画布出帧。 */
  private startPump(): void {
    if (this.pumpTimer) return;
    const tick = async () => {
      if (this.closed) return;
      const t0 = performance.now();
      await this.pumpOnce();
      const elapsed = performance.now() - t0;
      this.captureMs = this.captureMs ? this.captureMs * 0.8 + elapsed * 0.2 : elapsed;
      // 自适应节拍：向 30fps 收敛（采集慢时=采集速度即上限，如实受硬件/页面成本约束）
      this.pumpTimer = setTimeout(tick, Math.max(2, 33 - elapsed));
    };
    tick();
  }

  private stopPump(): void {
    if (this.pumpTimer) { clearTimeout(this.pumpTimer); this.pumpTimer = null; }
  }

  private async pumpOnce(): Promise<void> {
    if (this.pumpBusy || !this.canvas) return;
    this.pumpBusy = true;
    try {
      const res = await this.opts.captureFrame();
      if (!(res?.ok && res.dataUrl)) {
        if (res?.error) { this.error = String(res.error); }
        return;
      }
      const meta = { tabId: res.tabId || 0, vw: res.vw || 0, vh: res.vh || 0 };
      if (meta.tabId) this.lastMeta = meta;
      const bmp = await loadBitmap(res.dataUrl);
      const c = this.canvas!;
      if (bmp.draw && (bmp.draw as any).width && (c.width !== (bmp.draw as any).width || c.height !== (bmp.draw as any).height)) {
        c.width = (bmp.draw as any).width;
        c.height = (bmp.draw as any).height;
      }
      const ctx = c.getContext('2d');
      if (ctx) ctx.drawImage(bmp.draw, 0, 0, c.width, c.height);
      bmp.close();
      this.frames += 1;
      const now = Date.now();
      this.frameTimes.push(now);
      if (this.frameTimes.length > 600) this.frameTimes.splice(0, this.frameTimes.length - 600);
      // 采集时刻戳随帧走 DataChannel（观看端算帧龄=采集→呈现）；tiny JSON，30/s 可忽略
      for (const dc of this.dcs.values()) {
        if (dc.readyState === 'open') { try { dc.send(JSON.stringify({ t: 'ts', v: now })); } catch { /* noop */ } }
      }
    } catch (e) {
      this.error = String((e as Error)?.message || e);
    } finally {
      this.pumpBusy = false;
    }
  }

  private sendSignal(sid: string, signal: Record<string, unknown>): void {
    if (this.opts.transport) { this.opts.transport.send(sid, signal); return; }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'signal', to: sid, signal })); } catch { /* 断线重连 */ }
    }
  }
}

// ── 按标签记忆（本地|远程选择 + 跨模式导航栈）：页级会话内存，随会话键存取 ──
// 「你或者是在地址栏选择本地还是远程」（用户拍板）：地址栏行内二选一，按标签记忆，
// 默认=远程（「实际上是在远程打开的网页」）。模式切换 URL 不丢、导航栈跨模式保留。

export interface AgentScreenTabMemory {
  mode: 'local' | 'remote';
  stack: string[];
  idx: number;
}

const tabMemory = new Map<string, AgentScreenTabMemory>();

/** 会话键=标签初始地址（含 om-open- 唯一 fragment=同 URL 多标签天然隔离） */
export function agentScreenSessionKey(initialUrl: string): string {
  const s = String(initialUrl || '').trim();
  try {
    return s ? s : '__default__';
  } catch {
    return s || '__default__';
  }
}

export function getTabMemory(key: string): AgentScreenTabMemory {
  const m = tabMemory.get(key);
  if (m) return m;
  const fresh: AgentScreenTabMemory = { mode: 'remote', stack: [], idx: -1 };
  tabMemory.set(key, fresh);
  return fresh;
}

export function updateTabMemory(key: string, patch: Partial<AgentScreenTabMemory>): AgentScreenTabMemory {
  const m = getTabMemory(key);
  Object.assign(m, patch);
  return m;
}

/** 导航栈（跨模式统一栈：远程/本地共用一套前进后退，切换两态「URL 不丢、栈保留」） */
export function tabMemoryNavigate(key: string, url: string): void {
  const m = getTabMemory(key);
  if (m.stack[m.idx] === url) return;
  m.stack = m.stack.slice(0, m.idx + 1);
  m.stack.push(url);
  m.idx = m.stack.length - 1;
}

export function tabMemoryBack(key: string): string | null {
  const m = getTabMemory(key);
  if (m.idx <= 0) return null;
  m.idx -= 1;
  return m.stack[m.idx] || null;
}

export function tabMemoryForward(key: string): string | null {
  const m = getTabMemory(key);
  if (m.idx >= m.stack.length - 1) return null;
  m.idx += 1;
  return m.stack[m.idx] || null;
}

// ── 远程会话句柄（观看端跨挂载存活：切标签/切模式不重建连接，闲置才 GC）──
// 「切标签画源常驻」：观看端切标签=detach 不 dispose；闲置超过宽限才 session-close，
// 源侧才随之回收（真关标签 5 分钟内回收，切回秒级续流）。

export interface RemoteBrowserHandle {
  key: string;
  attach(video: HTMLVideoElement): void;
  detach(): void;
  sendInput(ev: AgentScreenInputEvent): boolean;
  navigate(url: string): void;
  reload(): void;
  back(): void;
  forward(): void;
  setViewport(w: number, h: number): void;
  getTabId(): number | null;
  stats(): AgentScreenStreamStats;
  refreshPcStats(): Promise<void>;
  stop(): void;
}

const remoteSessions = new Map<string, {
  viewer: AgentScreenViewer;
  detachedAt: number | null;
  listener: { onState?: (s: { connected: boolean; live: boolean; error: string }) => void; onUrl?: (url: string) => void };
}>();
const REMOTE_SESSION_GRACE_MS = 300_000;

export function acquireRemoteBrowser(opts: {
  key: string;
  url: string;
  viewport?: { w: number; h: number };
  onState?: (s: { connected: boolean; live: boolean; error: string }) => void;
  onUrl?: (url: string) => void;
}): RemoteBrowserHandle {
  const key = opts.key || '__default__';
  let entry = remoteSessions.get(key);
  if (entry) {
    // 会话复用=换绑当前挂载组件的回调（旧闭包随卸载失效，禁留僵尸 setState）
    entry.listener = { onState: opts.onState, onUrl: opts.onUrl };
    entry.detachedAt = null;
  } else {
    const listener: { onState?: typeof opts.onState; onUrl?: typeof opts.onUrl } = { onState: opts.onState, onUrl: opts.onUrl };
    const viewer = new AgentScreenViewer({
      url: opts.url,
      session: { key, viewport: opts.viewport },
      onState: (s) => listener.onState?.(s),
      onUrl: (u) => listener.onUrl?.(u),
    });
    entry = { viewer, detachedAt: null, listener };
    remoteSessions.set(key, entry);
    viewer.start(document.createElement('video')); // 占位视频（attach 换真元素；流不依赖绑定）
    viewer.detach();
  }
  const viewer = entry.viewer;
  return {
    key,
    attach: (v) => { entry!.detachedAt = null; viewer.attach(v); },
    detach: () => { viewer.detach(); entry!.detachedAt = Date.now(); },
    sendInput: (ev) => viewer.sendInput(ev),
    navigate: (u) => viewer.navigate(u),
    reload: () => viewer.reload(),
    back: () => viewer.back(),
    forward: () => viewer.forward(),
    setViewport: (w, h) => viewer.setViewport(w, h),
    getTabId: () => viewer.getTabId(),
    stats: () => viewer.stats(),
    refreshPcStats: () => viewer.refreshPcStats(),
    stop: () => { viewer.stop(); remoteSessions.delete(key); },
  };
}

// 闲置 GC：detach 超时才真关（会话键不复用=真关标签的画源随回收释放）
if (typeof window !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of remoteSessions) {
      if (entry.detachedAt && now - entry.detachedAt > REMOTE_SESSION_GRACE_MS) {
        try { entry.viewer.stop(); } catch { /* 已关 */ }
        remoteSessions.delete(key);
      }
    }
  }, 60_000);
}
