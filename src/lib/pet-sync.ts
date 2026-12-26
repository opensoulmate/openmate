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
  | { t: 'sprite-markup'; markup: string };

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
