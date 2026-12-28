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
  /** 形象渲染产物发布（3D 时代已由 slug 直建接管，事件保留兼容旧窗） */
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

const consumedDirectives = new Set<string>(); // 标签级判重（同标签只消费一次）
// ── 台词格式化层（2026-12-29 用户报障「很多说话重复/语调不完善」根修）────────
// 大模型流式吐的标签原文不干净：近似重复片段（差一个标点就逃过精确判重）、夹
// markdown/emoji/链接、4-8 字碎片逐条独立合成=语调碎。格式化层三件事：
// 净化 → 判重（标签+内容子串覆盖）→ 按停顿并句（攒到自然语段再合成——pocket
// 真流式首帧 0.1s，并句不牺牲开口速度，只把碎语调拼回自然语段）。
const spokenKeys: string[] = [];   // 已念 key（滚动 200）
const spokenCover: string[] = [];  // 近窗念过的内容（子串覆盖判重）
const speakBuf: string[] = [];     // 并句缓冲
let speakFlushTimer: ReturnType<typeof setTimeout> | null = null;

/** 净化：markdown/链接/emoji/多余空白，保留标点（TTS 靠它取语调） */
export function sanitizeSpeech(s: string): string {
  return String(s || '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>|~]/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/^[，。、；：！？…,.!?;:\s]+/, '')
    .trim();
}

function speechKey(s: string): string {
  return sanitizeSpeech(s)
    .replace(/[\s，。、；：！？…,.!?;:～~—\-·「」“”"'()（）]/g, '')
    .toLowerCase();
}

function flushSpeak(): void {
  if (speakFlushTimer) { clearTimeout(speakFlushTimer); speakFlushTimer = null; }
  const clean = sanitizeSpeech(speakBuf.join(''));
  speakBuf.length = 0;
  const key = speechKey(clean);
  if (!key) return;
  // 覆盖判重（近窗已念过的内容=重复发言）：≥3 字才做子串判（短字防误吞）
  if (key.length >= 3 && spokenCover.some((c) => c.includes(key))) return;
  spokenKeys.push(key);
  if (spokenKeys.length > 200) spokenKeys.shift();
  spokenCover.push(key);
  if (spokenCover.length > 6) spokenCover.shift();
  broadcastPetEvent({ t: 'command', text: `说：${clean}` });
}

function queueSpeech(frag: string): void {
  const clean = sanitizeSpeech(frag);
  if (!clean) return;
  const key = speechKey(clean);
  if (!key) return;
  if (spokenKeys.includes(key)) return;                              // 同标签重复
  if (key.length >= 3 && spokenCover.some((c) => c.includes(key))) return; // 近窗覆盖
  speakBuf.push(clean);
  const joined = sanitizeSpeech(speakBuf.join(''));
  // 并句 flush：句末标点=立即成段；攒够 ~18 字=一段；软标点且 ≥2 片=自然断点；
  // 否则 420ms 静默兜底（流末片不留夜）。
  if (/[。！？…!?]$/.test(clean) || joined.length >= 18
      || (/[，、；：,;]$/.test(clean) && speakBuf.length >= 2)) {
    flushSpeak();
    return;
  }
  if (speakFlushTimer) clearTimeout(speakFlushTimer);
  speakFlushTimer = setTimeout(flushSpeak, 420);
}

/** 回合起点清账：判重窗/缓冲跨回合互不相吞（下回合同句=合法重说） */
export function resetSpeechConsumption(): void {
  spokenKeys.length = 0;
  spokenCover.length = 0;
  speakBuf.length = 0;
  if (speakFlushTimer) { clearTimeout(speakFlushTimer); speakFlushTimer = null; }
  consumedDirectives.clear();
}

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
      if (act === 'speak') queueSpeech(sayText);
      else {
        // 动作自带台词也走格式化层（判重+并句），广播体只管动
        if (sayText) queueSpeech(sayText);
        broadcastPetEvent({ t: 'act', act });
      }
    } else {
      queueSpeech(arg);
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
