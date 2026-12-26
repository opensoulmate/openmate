// 桌面宠物活动状态总线（Hermes 借鉴清单第 8 件）
//
// 与 hud-sync 同款 BroadcastChannel 架构：主窗 chat-client 持有会话真源，
// 按活动信号广播 PetActivityState；/pet-overlay 宠物窗=纯监听（禁广播，
// 否则多窗互相触发）。事件带 from 防自回环。
// 浏览器直开 /pet-overlay 时同源标签页同样收得到（桌面壳与 Web 同一条总线）。

import type { PetActivityState } from '@/lib/pet-activity';

export const PET_SYNC_CHANNEL = 'openmate-pet-sync-v1';

/** 窗口身份（防本窗事件自回环） */
export const PET_WIN_ID = Math.random().toString(36).slice(2, 10);

export type PetSyncEvent =
  /** 宠物窗上线：主窗回当前活动状态（晚开的宠物窗不丢态） */
  | { t: 'hello'; from: 'pet' }
  /** 活动状态广播（主窗→宠物窗，唯一上行方向） */
  | { t: 'activity'; state: PetActivityState; from: 'main' }
  /** 形象渲染产物发布（PetSprite 自发布→轻量宠物层 pet.html 展示；2026-12-26 桌宠去加载过程） */
  | { t: 'sprite-markup'; markup: string }
  // 数字人指令（2026-12-26 用户令「你跟它说干什么，它就干什么」）：动作/意图广播
  | { t: 'act'; act: string; say?: string; opts?: Record<string, unknown> }
  | { t: 'command'; text: string };

// ── 身体指令（2026-12-26 用户令「桌宠就是 soulmate 的实体表现」）──────────────
// SoulMate 回复里的动作标签：[[act:动作|台词]] 驱动桌宠身体动起来+说话；
// [[say:话]] 只说话。渲染前剥离（指令原文对用户隐藏），广播给宠物窗执行。
const PET_DIRECTIVE_RE = /\[\[(act|say):([^\]|]+)(?:\|([^\]]*))?\]\]/g;

export function stripPetDirectives(text: string): string {
  return String(text || '')
    .replace(PET_DIRECTIVE_RE, (_full, kind: string, arg: string, say?: string) => {
      // 台词=用户可见的回复正文：隐藏标签语法、留下说的话（裸标签回合=空消息的根修）
      const line = (say || '').trim();
      if (kind === 'act') return line;
      return String(arg || '').trim();
    })
    .replace(/\n{3,}/g, '\n\n').trim();
}

const consumedDirectives = new Set<string>();
/** 流式回合里消费动作标签（同一条只执行一次）：loading 期扫增量文本 */
export function consumePetDirectives(text: string): void {
  const s = String(text || '');
  PET_DIRECTIVE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PET_DIRECTIVE_RE.exec(s))) {
    const [full, kind, arg, say] = m;
    if (consumedDirectives.has(full)) continue;
    consumedDirectives.add(full);
    const sayText = (say || '').trim();
    if (kind === 'act') {
      const act = arg.trim();
      if (act === 'speak') broadcastPetEvent({ t: 'command', text: `说：${sayText}` });
      else broadcastPetEvent({ t: 'act', act, say: sayText || undefined });
    } else {
      broadcastPetEvent({ t: 'command', text: `说：${arg.trim()}` });
    }
  }
}

type PetSyncHandler = (ev: PetSyncEvent) => void;

const handlers = new Set<PetSyncHandler>();
let channel: BroadcastChannel | null = null;

function ensureChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(PET_SYNC_CHANNEL);
    channel.onmessage = (e: MessageEvent<{ ev: PetSyncEvent; origin: string }>) => {
      const data = e.data;
      if (!data || data.origin === PET_WIN_ID || !data.ev) return;
      for (const h of handlers) {
        try {
          h(data.ev);
        } catch (err) {
          console.error('[pet-sync] handler error:', err);
        }
      }
    };
  }
  return channel;
}

/** 广播事件（结构化克隆直发；本窗不自收） */
export function broadcastPetEvent(ev: PetSyncEvent): void {
  const ch = ensureChannel();
  if (!ch) return;
  ch.postMessage({ ev, origin: PET_WIN_ID });
}

/** 订阅事件（返回退订句柄） */
export function onPetEvent(handler: PetSyncHandler): () => void {
  ensureChannel();
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/** 本窗=宠物窗（路由 /pet-overlay 判定）——宠物窗只听不播 */
export function isPetWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/+$/, '') === '/pet-overlay';
}
