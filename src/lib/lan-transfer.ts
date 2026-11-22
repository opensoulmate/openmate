'use client';
/**
 * lan-transfer —— 局域网文件直发引擎（2026-11-22 用户令「局域网直发，保证速度」）。
 *
 * 最优方案：WebRTC DataChannel 多通道条带化（浏览器 P2P 速度天花板）——
 * 4 条可靠有序通道并行分片（256KB/块），bufferedAmount 流控（4MB 在途上限防
 * bufferbloat），逐块 SHA-256 校验，实时速率/ETA。信令走现有 DM 消息通道
 * （::rtc:: 前缀帧，UI 过滤），文件字节零过服务器；直传完成补一条 ::file::
 * 历史卡（双方留档，标注「局域网直传」）。
 */

export const RTC_MARK = '::rtc::';
export const FILE_MARK = '::file::';

// 分片 63KB：帧=4B 头+载荷须 < 65536——SCTP 单消息上限（Chrome 谈判值 262144、
// iOS Safari 64KB），256KB 分片曾首帧即炸（2026-11-22 e2e 实锤 TypeError: send）
const CHUNK = 63 * 1024;
const CHANNELS = 4;
const MAX_BUFFERED = 4 * 1024 * 1024; // 每通道在途上限

export interface TransferState {
  id: string;
  convId: string;
  name: string;
  size: number;
  bytes: number;
  speed: number;      // B/s
  status: 'connecting' | 'sending' | 'receiving' | 'done' | 'error';
  error?: string;
  direction: 'send' | 'recv';
  /** 实测通道（ICE 选中候选对判定）：lan=局域网直传 / wan=P2P 外网直传 / undefined=尚未连通 */
  path?: 'lan' | 'wan';
  /** 接收完成的文件体（下载/预览用） */
  blob?: Blob;
  sha256?: string;
}

type Listener = (s: TransferState) => void;
type SignalSend = (payload: string) => void;

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

function uuid(): string {
  return (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

class BaseSession {
  pc: RTCPeerConnection;
  chans: RTCDataChannel[] = [];
  state: TransferState;
  listeners = new Set<Listener>();
  protected signalSend: SignalSend;
  protected closed = false;
  private wakeLock: any = null;
  // trickle-ICE 竞态围栏（2026-11-22 e2e 实锤）：候选可能先于 SDP 到达，
  // 未 setRemoteDescription 前 addIceCandidate 必抛 InvalidStateError——先排队后灌入
  protected remoteDescSet = false;
  private pendingRemoteCands: any[] = [];
  // answer 幂等围栏（2026-11-22 双投实锤）：WS 会把同一 answer 帧投两次，两帧都落进
  // have-local-offer 窗口=并发 setRemoteDescription 第二发必炸——协议语义：一个 offer
  // 只对应一个 answer，重复帧=重复投递，幂等丢弃
  private answerHandled = false;
  async setRemote(desc: RTCSessionDescriptionInit): Promise<void> {  // public：Hub 信令路由合法驱动
    await this.pc.setRemoteDescription(desc);
    this.remoteDescSet = true;
    for (const c of this.pendingRemoteCands) {
      try { await this.pc.addIceCandidate(c); } catch { /* 单个坏候选不拖垮会话 */ }
    }
    this.pendingRemoteCands = [];
  }

  /** 移动端保速：传输期持有屏幕唤醒锁（锁屏/后台=浏览器冻结网络=断传），回前台自动重取 */
  private async acquireWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        this.wakeLock = await (navigator as any).wakeLock.request('screen');
        this.wakeLock.addEventListener?.('release', () => { this.wakeLock = null; });
      }
    } catch { /* 不支持/被拒=不阻断传输 */ }
  }
  private releaseWakeLock() {
    try { this.wakeLock?.release?.(); } catch { }
    this.wakeLock = null;
  }

  constructor(state: TransferState, signalSend: SignalSend) {
    this.state = state;
    this.signalSend = signalSend;
    // 纯局域网：host candidates 即达；无 STUN 依赖（企业内网不泄外网）
    this.pc = new RTCPeerConnection({ iceServers: [], iceCandidatePoolSize: 2 });
    this.pc.onicecandidate = (e) => {
      if (e.candidate) this.emitSignal({ t: 'cand', id: this.state.id, d: e.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'connected') this.detectPath();
      if (['failed', 'closed'].includes(this.pc.connectionState) && !this.closed && this.state.status !== 'done') { // disconnected=瞬态不杀（规范可恢复）
        this.fail(`连接${this.pc.connectionState}`);
      }
    };
  }

  protected emitSignal(d: object) {
    try {
      console.debug(`[lan-transfer] sig #${this.state.id.slice(0, 8)} -> ${(d as any).t}`);
      this.signalSend(RTC_MARK + JSON.stringify(d));
    } catch { /* 信令通道断=会话自会超时失败 */ }
  }
  onUpdate(l: Listener) { this.listeners.add(l); return () => this.listeners.delete(l); }
  protected notify(patch: Partial<TransferState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(l => l(this.state));
  }
  protected fail(msg: string) {
    if (this.closed) return;
    console.warn(`[lan-transfer] fail #${this.state.id.slice(0, 8)} ${this.state.direction}: ${msg}`);
    this.closed = true;
    this.notify({ status: 'error', error: msg });
    this.cleanup();
  }
  protected cleanup() {
    this.releaseWakeLock();
    document.removeEventListener('visibilitychange', this.onVisible);
    this.chans.forEach(c => { try { c.close(); } catch { } });
    try { this.pc.close(); } catch { }
  }
  private onVisible = () => {
    if (document.visibilityState === 'visible' && !this.closed && !this.wakeLock) void this.acquireWakeLock();
  };
  /** 会话进入传输态时调用（子类 run/onChunk 首帧触发） */
  protected beginTransfer() {
    void this.acquireWakeLock();
    document.addEventListener('visibilitychange', this.onVisible);
  }

  /** 内网地址判定：私段+CGNAT(100.64/10，NetBird/Tailscale 段)+mDNS(.local)=同链路 */
  private static isLanAddr(a: string): boolean {
    if (!a) return false;
    if (a.endsWith('.local') || a === 'localhost' || a === '::1' || /^(fe80:|fc|fd)/i.test(a)) return true;
    a = a.replace(/^::ffff:/i, ''); // v4-mapped v6（::ffff:127.0.0.1）先归一再判
    const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
    if (!m) return false;
    const x = Number(m[1]), y = Number(m[2]);
    return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31)
      || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127);
  }

  /** 通道实测标注（豆包建议「UI 标注传输模式」采纳）：按 ICE 实际选中的
   *  候选对判定——remote 是 host=局域网直传，srflx=打洞成功外网直传，不猜。 */
  protected detectPath() {
    try {
      this.pc.getStats().then((stats) => {
        let pair: any = null;
        stats.forEach((r: any) => { if (r.type === 'candidate-pair' && (r.nominated || r.selected)) pair = r; });
        if (!pair) stats.forEach((r: any) => { if (r.type === 'candidate-pair' && r.state === 'succeeded') pair = r; });
        const remote = pair && stats.get(pair.remoteCandidateId);
        const typ = (remote as any)?.candidateType;
        const addr = String((remote as any)?.address || (remote as any)?.ip || '');
        // prflx≠外网（同机/局域网也出 peer-reflexive）：host=局域网；prflx 按地址判内网
        // 私段；srflx=打洞成功外网直传——标注只说实话
        console.debug(`[lan-transfer] path #${this.state.id.slice(0, 8)} remote typ=${typ} addr=${addr}`);
        // 类型语义（零 STUN 配置下 srflx 不可能存在）：host/prflx=直连=局域网；
        // srflx=STUN 打洞成功=外网直传（外网互联上了 STUN 后才有）——标注只说实话
        if (typ === 'host' || typ === 'prflx') this.notify({ path: 'lan' });
        else if (typ === 'srflx') this.notify({ path: 'wan' });
      }).catch(() => { });
    } catch { /* getStats 不可用=不标注 */ }
  }
  abort() {
    this.closed = true;
    this.emitSignal({ t: 'abort', id: this.state.id });
    this.notify({ status: 'error', error: '已取消' });
    this.cleanup();
  }

  /** 接收信令帧（Hub 路由进来）。answer/offer 的 SDP 就位、候选走排队围栏。 */
  async handleSignal(d: any): Promise<void> {
    if (d.id !== this.state.id) return;
    console.debug(`[lan-transfer] sig #${this.state.id.slice(0, 8)} <- ${d.t} sigState=${(this.pc as any).signalingState}`);
    try {
      if (d.t === 'answer' && d.d) {
        // 协议状态机：answer 只在 have-local-offer 态可应用；自己的帧回声
        // （WS 把自己发的信令也推回来）=stable 态，丢弃（2026-11-22 e2e 实锤）
        if (this.answerHandled) return; // 重复投递的同一 answer：幂等丢弃
        if (this.pc.signalingState !== 'have-local-offer') return;
        this.answerHandled = true;
        await this.setRemote(d.d);
        await this.onRemoteReady();
      } else if (d.t === 'cand' && d.d) {
        if (!this.remoteDescSet) this.pendingRemoteCands.push(d.d);
        else { try { await this.pc.addIceCandidate(d.d); } catch { /* 坏候选忽略 */ } }
      } else if (d.t === 'abort') this.fail('对端取消');
    } catch (err) { this.fail(`信令失败: ${String(err).slice(0, 80)}`); }
  }
  /** SDP 对端就位后的钩子（发送端=开跑发送） */
  protected async onRemoteReady(): Promise<void> { }
}

// ── 发送端 ─────────────────────────────────────────────────────────
class SendSession extends BaseSession {
  private hashList: string[] = [];
  private sentBytes = 0;
  private t0 = 0;

  constructor(state: TransferState, signalSend: SignalSend, private file: File) {
    super(state, signalSend);
    for (let i = 0; i < CHANNELS; i++) {
      const ch = this.pc.createDataChannel(`f${i}`, { ordered: true });
      ch.binaryType = 'arraybuffer';
      ch.bufferedAmountLowThreshold = 1024 * 1024;
      this.chans.push(ch);
    }
  }

  async start(): Promise<void> {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.emitSignal({ t: 'offer', id: this.state.id, d: this.pc.localDescription, meta: {
      name: this.state.name, size: this.state.size, type: this.file.type, chunk: CHUNK, channels: CHANNELS,
    }});
    this.notify({ status: 'connecting' });
  }

  private started = false;
  /** answer 就位 → 开跑（Hub 路由 answer 到 handleSignal → onRemoteReady） */
  protected override async onRemoteReady(): Promise<void> {
    if (!this.started) { this.started = true; await this.run(); }
  }

  /** 收到对端 answer 后开跑 */
  async run(): Promise<void> {
    await Promise.all(this.chans.map(ch => new Promise<void>(res => {
      if (ch.readyState === 'open') return res();
      ch.onopen = () => res();
    })));
    this.t0 = performance.now();
    this.beginTransfer();
    this.notify({ status: 'sending' });
    // 元数据（通道 0 文本帧）
    this.chans[0].send(JSON.stringify({ t: 'meta', name: this.state.name, size: this.state.size, type: this.file.type, chunk: CHUNK, channels: CHANNELS }));
    // 分片条带：块 i 走通道 i % CHANNELS（4 字节块号头+数据）；每通道跑自己的等差子序列
    const total = Math.ceil(this.state.size / CHUNK) || 1;
    await Promise.all(this.chans.map((ch, ci) => (async () => {
      for (let i = ci; i < total; i += CHANNELS) {
        if (this.closed) return;
        const blob = this.file.slice(i * CHUNK, Math.min((i + 1) * CHUNK, this.state.size));
        const buf = await blob.arrayBuffer();
        this.hashList[i] = await sha256Hex(buf);
        const frame = new Uint8Array(4 + buf.byteLength);
        new DataView(frame.buffer).setUint32(0, i);
        frame.set(new Uint8Array(buf), 4);
        if (ch.bufferedAmount > MAX_BUFFERED) {
          await new Promise<void>(res => {
            const h = () => { ch.removeEventListener('bufferedamountlow', h); res(); };
            ch.addEventListener('bufferedamountlow', h);
            setTimeout(res, 500);
          });
        }
        if (this.closed) return;
        ch.send(frame);
        this.sentBytes += buf.byteLength;
        const elapsed = (performance.now() - this.t0) / 1000;
        this.notify({ bytes: this.sentBytes, speed: elapsed > 0 ? this.sentBytes / elapsed : 0 });
      }
    })()));
    if (this.closed) return;
    // 校验清单+收尾（通道 0 文本帧）
    const digest = await sha256Hex(await this.file.arrayBuffer());
    this.chans[0].send(JSON.stringify({ t: 'done', hashes: this.hashList, sha256: digest }));
    this.closed = true;
    this.notify({ status: 'done', bytes: this.state.size, sha256: digest });
    setTimeout(() => this.cleanup(), 3000); // 留 3s 让尾帧出队
  }
}

// ── 接收端 ─────────────────────────────────────────────────────────
class RecvSession extends BaseSession {
  private chunks: (ArrayBuffer | null)[] = [];
  private gotBytes = 0;
  private meta: { name: string; size: number; type: string; chunk: number } | null = null;
  private doneInfo: { hashes: string[]; sha256: string } | null = null;
  private t0 = 0;
  onDone: ((blob: Blob, name: string, sha: string) => void) | null = null;

  constructor(state: TransferState, signalSend: SignalSend) {
    super(state, signalSend);
    this.pc.ondatachannel = (e) => {
      const ch = e.channel;
      ch.binaryType = 'arraybuffer';
      this.chans.push(ch);
      ch.onmessage = (ev) => this.onChunk(ev.data);
    };
  }

  private async onChunk(data: ArrayBuffer | string) {
    if (typeof data === 'string') {
      const m = JSON.parse(data);
      if (m.t === 'meta') {
        this.meta = m;
        this.t0 = performance.now();
        this.beginTransfer();
        this.notify({ name: m.name, size: m.size, status: 'receiving' });
      } else if (m.t === 'done') {
        this.doneInfo = m;
        await this.finish();
      } else if (m.t === 'abort') { this.fail('对端取消'); }
      return;
    }
    const idx = new DataView(data).getUint32(0);
    if (!this.t0) this.t0 = performance.now();
    this.chunks[idx] = data.slice(4);
    this.gotBytes += data.byteLength - 4;
    const elapsed = (performance.now() - this.t0) / 1000;
    this.notify({ bytes: this.gotBytes, speed: elapsed > 0 ? this.gotBytes / elapsed : 0 });
  }

  private async finish() {
    if (!this.meta || !this.doneInfo) return;
    // 逐块校验
    for (let i = 0; i < this.doneInfo.hashes.length; i++) {
      const c = this.chunks[i];
      if (!c) return this.fail(`缺块 #${i}`);
      const h = await sha256Hex(c);
      if (h !== this.doneInfo.hashes[i]) return this.fail(`校验失败 #${i}`);
    }
    const blob = new Blob(this.chunks as BlobPart[], { type: this.meta.type || 'application/octet-stream' });
    this.closed = true;
    this.notify({ status: 'done', bytes: this.meta.size, sha256: this.doneInfo.sha256, blob });
    this.onDone?.(blob, this.meta.name, this.doneInfo.sha256);
    setTimeout(() => this.cleanup(), 3000);
  }
}

// ── Hub：会话路由（信令进出） ─────────────────────────────────────
class LanTransferHub {
  sessions = new Map<string, BaseSession>(); // transferId → session
  private listeners = new Set<Listener>();
  // 抢跑候选暂存（2026-11-22 实锤竞态）：REST 乱序时候选帧先于 offer 到达，
  // 无会话可路由曾被直接丢弃=ICE 断粮时好时坏；offer 建会话后补灌，5s 过期清
  private orphanCands = new Map<string, any[]>();

  onUpdate(l: Listener) { this.listeners.add(l); return () => this.listeners.delete(l); }
  private broadcast(s: TransferState) { this.listeners.forEach(l => l(s)); }

  /** 发起直发（选完即发） */
  sendFile(convId: string, file: File, signalSend: SignalSend): TransferState {
    const id = uuid();
    const st: TransferState = { id, convId, name: file.name, size: file.size, bytes: 0, speed: 0, status: 'connecting', direction: 'send' };
    const s = new SendSession(st, signalSend, file);
    this.sessions.set(id, s);
    s.onUpdate(x => this.broadcast(x));
    s.start().catch(err => (s as any).fail(String(err).slice(0, 100)));
    return st;
  }

  /** 信令入口（dm-websocket 调用；仅 WS 实时帧调，历史帧禁入防误触发） */
  async handleSignal(convId: string, payload: string): Promise<void> {
    let d: any;
    try { d = JSON.parse(payload.slice(RTC_MARK.length)); } catch { return; }
    const known = d.id ? this.sessions.get(d.id) : undefined;
    if (known) return known.handleSignal(d);
    if (d.t === 'offer' && d.meta) {
      const id = d.id || uuid();
      const st: TransferState = { id, convId, name: d.meta.name, size: d.meta.size, bytes: 0, speed: 0, status: 'connecting', direction: 'recv' };
      const s = new RecvSession(st, (p) => signalSendFns.get(convId)?.(p) || fetchSignal(convId, p));
      this.sessions.set(id, s);
      s.onUpdate(x => this.broadcast(x));
      await s.setRemote(d.d);
      const ans = await s.pc.createAnswer();
      await s.pc.setLocalDescription(ans);
      (s as any).emitSignal({ t: 'answer', id, d: s.pc.localDescription });
      // 补灌抢跑候选（offer 前到达被暂存的；会话内部再排队到 setRemote 后）
      const orphans = this.orphanCands.get(id) || [];
      this.orphanCands.delete(id);
      for (const c of orphans) void s.handleSignal(c);
    } else if (d.t === 'cand' && d.id) {
      // 抢跑候选暂存（无会话暂不能路由）；5s 过期丢弃防泄漏
      const arr = this.orphanCands.get(d.id) || [];
      arr.push(d);
      this.orphanCands.set(d.id, arr);
      setTimeout(() => this.orphanCands.delete(d.id), 5000);
    } else if (d.t === 'answer') {
      // 理论上必有 known；无=过期信令忽略
    }
  }

  bindSignalSend(convId: string, fn: SignalSend) { signalSendFns.set(convId, fn); }
}

// 信令发送口：优先会话内绑定（REST sendDmMessage），无绑定走全局兜底
const signalSendFns = new Map<string, SignalSend>();
async function fetchSignal(convId: string, payload: string) {
  const { sendDmMessage } = await import('@/lib/dm-api');
  await sendDmMessage(convId, payload);
}

export const lanHub = new LanTransferHub();
// debug 钩子（探测/排障用，不进业务路径）
if (typeof window !== 'undefined') (window as any).__omLanHub = lanHub;
