// HUD⇄主窗互通总线（Hermes 借鉴清单第 4 件：悬浮 HUD+会话交接）
//
// 架构：主窗持有会话 ACP 传输（ws_acp 单观察窗语义=同一会话只绑一条 socket，
// 双窗各开 WS 必互踢 4000 superseded），HUD=同源镜像窗：
//   · 消息互通 = 主窗消息态漏斗（sessionDataMap）差量广播 → HUD 镜像渲染；
//     HUD 发送走总线 relay → 主窗真实发送链（onSend 单一真源）→ 双窗同时更新
//   · 草稿共享 = 服务端 session_drafts 真源 + 总线即时互推（收推即用对端字段刷新，
//     防双写分叉：事件带 from，本窗事件不自回环）
//   · 会话交接 = HUD 关闭发 handoff → 主窗接回该会话（切换/续聊/草稿重绘）
//
// 传输纪律：BroadcastChannel 结构化克隆（Date 原样过桥，禁 JSON 序列化）；
// 一切事件带 sid，接收方按当前会话过滤——切会话不串的结构保证。

export const HUD_SYNC_CHANNEL = 'openmate-hud-sync-v1';

/** 窗口身份（防本窗事件自回环） */
export const HUD_WIN_ID = Math.random().toString(36).slice(2, 10);

export type HudSide = 'hud' | 'main';

/** 草稿字段（与 SmartPrompt/服务端 session_drafts 的 fieldsJson 同形） */
export interface HudDraftFields {
  task: string;
  role: string;
  background: string;
  constraints: string;
  format: string;
}

export const EMPTY_HUD_DRAFT: HudDraftFields = { task: '', role: '', background: '', constraints: '', format: '' };

/** 转录消息（与 chat-client Message 结构同形；timestamp 过桥保真 Date） */
export interface HudMessage {
  id: string;
  role: 'user' | 'agent';
  parts: Array<{ type: string; text?: string; [key: string]: unknown }>;
  timestamp: Date | null;
  source?: string;
  thinking?: Array<{ [key: string]: unknown }>;
  [key: string]: unknown;
}

export type HudSyncEvent =
  /** HUD 上线/心跳：主窗回 active-session + state-full */
  | { t: 'hello'; from: HudSide }
  /** HUD 订阅会话镜像（sid=null=无会话）——主窗只广播该 sid 的消息差量 */
  | { t: 'hud-attach'; sid: string | null }
  | { t: 'hud-detach' }
  /** 主窗活跃会话变更（HUD 自动跟随=「同会话」语义） */
  | { t: 'active-session'; sid: string | null; agentId?: string | null; title?: string }
  /** 全量转录快照（握手/回补，来自主窗内存态=含在途流式尾巴） */
  | { t: 'state-full'; sid: string; messages: HudMessage[]; loading: boolean }
  /** 消息差量（主窗 sessionDataMap 差分器产出） */
  | { t: 'msg-append'; sid: string; msg: HudMessage }
  | { t: 'msg-patch'; sid: string; msg: HudMessage }
  | { t: 'msg-replace'; sid: string; messages: HudMessage[] }
  | { t: 'loading'; sid: string; loading: boolean }
  /** 草稿即时互推（服务端 session_drafts 为落盘真源） */
  | { t: 'draft'; sid: string; fields: HudDraftFields; from: HudSide }
  /** HUD→主窗 发送 relay（主窗真实发送链执行=单一真源） */
  | { t: 'send'; sid: string; text: string }
  /** HUD 关闭→主窗接回会话（提交迁移：在途回合本就跑在主窗传输上，零迁移丢失） */
  | { t: 'handoff'; sid: string | null };

export interface HudSyncEnvelope {
  ev: HudSyncEvent;
  origin: string;
}

type HudSyncHandler = (ev: HudSyncEvent) => void;

const handlers = new Set<HudSyncHandler>();
let channel: BroadcastChannel | null = null;

function ensureChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(HUD_SYNC_CHANNEL);
    channel.onmessage = (e: MessageEvent<HudSyncEnvelope>) => {
      const data = e.data;
      if (!data || data.origin === HUD_WIN_ID || !data.ev) return;
      for (const h of handlers) {
        try { h(data.ev); } catch (err) { console.error('[hud-sync] handler error:', err); }
      }
    };
  }
  return channel;
}

/** 广播事件（结构化克隆直发；本窗不自收） */
export function broadcastHudEvent(ev: HudSyncEvent): void {
  const ch = ensureChannel();
  if (!ch) return;
  ch.postMessage({ ev, origin: HUD_WIN_ID } satisfies HudSyncEnvelope);
}

/** 订阅事件（返回退订句柄） */
export function onHudEvent(handler: HudSyncHandler): () => void {
  ensureChannel();
  handlers.add(handler);
  return () => { handlers.delete(handler); };
}

/** 本窗=HUD 窗口（路由 /hud 判定；浏览器直开 /hud 同样按 HUD 窗语义走） */
export function isHudWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/+$/, '') === '/hud';
}

/** 消息差量计算（引用相等=未变；updater 全量不可变，天然可分）。
 *  入参为任意消息数组（chat-client Message / HUD HudMessage 同形），事件内统一按
 *  HudMessage 过桥（结构化克隆保真）；sid=目标会话（事件直出成完整形）。 */
export function diffMessages(prev: readonly unknown[], next: readonly unknown[], sid: string): HudSyncEvent[] {
  // 找首个引用变化位
  let i = 0;
  const n = Math.min(prev.length, next.length);
  while (i < n && prev[i] === next[i]) i++;
  if (i === prev.length && i === next.length) return []; // 无变化
  if (i === prev.length && next.length > prev.length) {
    return next.slice(prev.length).map((msg) => ({ t: 'msg-append' as const, sid, msg: msg as HudMessage }));
  }
  if (i === prev.length - 1 && next.length === prev.length) {
    // 末条原位替换（流式尾巴累积/字段补全）
    return [{ t: 'msg-patch', sid, msg: next[i] as HudMessage }];
  }
  return [{ t: 'msg-replace', sid, messages: next as HudMessage[] }];
}
