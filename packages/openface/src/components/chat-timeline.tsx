'use client';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '../lib/utils';

/**
 * ChatTimeline —— 消息历史刻度轨（移植自 hermes desktop timeline；2026-11-21 从
 * src/components/message-timeline.tsx 迁入 openface：会话/群组/私聊共用一张竖轨脸）
 *
 * 视觉：轨道一列小横线（每条消息一根），鼠标放到哪根横条上就显示对应消息预览，
 * 点击跳转到该消息。左侧轨预览 agent 回复，右侧轨预览用户消息。
 *
 * 结构要点：外层定位壳（position:relative，不裁剪）> 内层滚动盒（overflow），
 * 预览浮层挂在外层壳上——若挂在滚动盒内会被 overflow-x-hidden 裁掉（首版踩过）。
 *
 * 设计参数（与 hermes 对齐）：pitch=7px（0.4375rem），横线高 1px（0.0625rem），
 * 基础宽 8px（0.5rem），悬停加宽至 16px（1rem），
 * transition: width 180ms cubic-bezier(0.2, 0.8, 0.2, 1)。
 */

export interface TimelineEntry {
  id: string;
  preview: string;
}

export interface TimelineMessage {
  id: string;
  role: string;
  text: string;
}

const PREVIEW_MAX = 120;
const PITCH = 7; // px — 0.4375rem
const BAR_BASE = 8; // px — 0.5rem
const BAR_SPAN = 8; // px — 悬停再加 0.5rem = 1rem

/** 折叠空白、超长截断（hermes timelinePreview 同款） */
export function timelinePreview(text: string, max: number = PREVIEW_MAX): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

/** 从消息里取指定角色的刻度（跳过空文本） */
export function deriveTimelineEntries(
  messages: readonly TimelineMessage[],
  role: 'user' | 'agent'
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const m of messages) {
    if (m.role !== role) continue;
    const text = m.text.trim();
    if (!text) continue;
    entries.push({ id: m.id, preview: timelinePreview(text) });
  }
  return entries;
}

/**
 * 滚动位置 → 当前消息刻度索引（hermes activeTimelineIndex 同款）：
 * 取「已滚过视口顶（≤8px 余量）的最后一条」，否则取第一条已渲染的。
 */
export function useTimelineActiveIndex(
  scrollRef: RefObject<HTMLElement | null>,
  entries: readonly TimelineEntry[]
): number {
  const [active, setActive] = useState(0);

  const compute = useCallback(() => {
    const el = scrollRef.current;
    if (!el || entries.length === 0) return;
    const top = el.getBoundingClientRect().top;
    let last = -1;
    let first = -1;
    // 单次收集节点再对刻度（2026-11-21）：修前每刻度一次 querySelector=滚动事件
    // O(N) 次 DOM 查询，大会话滚动肉；现一次 querySelectorAll 建索引 O(N)。
    const nodeById = new Map<string, HTMLElement>();
    for (const n of el.querySelectorAll<HTMLElement>('[id^="msg-"]')) {
      nodeById.set(n.id.slice('msg-'.length), n);
    }
    for (let i = 0; i < entries.length; i++) {
      const node = nodeById.get(entries[i].id);
      if (!node) continue;
      if (first === -1) first = i;
      if (node.getBoundingClientRect().top - top <= 8) last = i;
    }
    const next = last !== -1 ? last : first !== -1 ? first : 0;
    setActive(prev => (prev === next ? prev : next));
  }, [entries, scrollRef]);

  useEffect(() => {
    compute();
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener('scroll', compute, { passive: true });
    return () => el.removeEventListener('scroll', compute);
  }, [compute, scrollRef]);

  return entries.length === 0 ? 0 : Math.min(active, entries.length - 1);
}

export interface MessageTimelineRailProps {
  entries: readonly TimelineEntry[];
  /** 显式指定当前刻度（旧口径，向后兼容）；缺省+scrollRef=轨内自算 */
  activeIndex?: number;
  /** 消息滚动盒（activeIndex 缺省时轨内自算当前刻度——滚动 setState 只重渲本轨） */
  scrollRef?: RefObject<HTMLElement | null>;
  /** 点击刻度跳转消息 */
  onJump: (id: string) => void;
  /** 悬停预览浮层出现的一侧：right 轨浮层在左（贴对话区），left 轨浮层在右 */
  side: 'left' | 'right';
  className?: string;
  style?: React.CSSProperties;
}

// 无滚动盒的旧口径调用方共用的稳定空 ref（禁每次渲染新建对象→订阅反复重挂）
const NULL_SCROLL_REF: RefObject<HTMLElement | null> = { current: null };

export function MessageTimelineRail({ entries, activeIndex, scrollRef, onJump, side, className = '', style }: MessageTimelineRailProps) {
  // 滚动驱动的当前刻度：state 关在轨内（2026-12-09 「大内容上滑闪烁/滑不动」根修①）——
  // 此前由页面组件 useTimelineActiveIndex 持 state，滚动跨界即整页 setState→全消息
  // 列表重渲→大表格/长消息整块重排（超大表格一滑就闪、滑不动）。轨自持后滚动零页面重渲。
  const internalActive = useTimelineActiveIndex(scrollRef ?? NULL_SCROLL_REF, entries);
  const active = activeIndex ?? internalActive;
  const [hover, setHover] = useState<number | null>(null);
  const [tipY, setTipY] = useState(0);
  const trackRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHover = useCallback(() => {
    if (dismissTimer.current) { clearTimeout(dismissTimer.current); dismissTimer.current = null; }
    setHover(null);
  }, []);

  // 触屏 tap 后没有 pointerleave，必须兜底：2.5s 自动收起 + 点轨外/滚动立即收起
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) clearHover();
    };
    const onScroll = () => clearHover();
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [clearHover]);

  useEffect(() => () => { if (dismissTimer.current) clearTimeout(dismissTimer.current); }, []);

  const moveFromY = (clientY: number, pointerType: string = 'mouse') => {
    const track = trackRef.current;
    const shell = shellRef.current;
    if (!track || !shell) return;
    const tRect = track.getBoundingClientRect();
    const idx = Math.round(Math.max(0, Math.min(entries.length - 1, (clientY - tRect.top) / PITCH - 0.5)));
    setHover(idx);
    setTipY(clientY - shell.getBoundingClientRect().top);
    if (dismissTimer.current) { clearTimeout(dismissTimer.current); dismissTimer.current = null; }
    if (pointerType !== 'mouse') {
      dismissTimer.current = setTimeout(() => setHover(null), 2500);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const base = hover ?? active;
    const next = { ArrowUp: base - 1, ArrowDown: base + 1, Home: 0, End: entries.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const idx = Math.max(0, Math.min(entries.length - 1, next));
    setHover(idx);
    onJump(entries[idx].id);
  };

  return (
    <div
      ref={shellRef}
      className={cn('relative w-5 lg:w-9 shrink-0', className)}
      style={style}
      onPointerMove={e => moveFromY(e.clientY, e.pointerType)}
      onPointerLeave={e => { if (e.pointerType === 'mouse') clearHover(); }}
      onKeyDown={onKeyDown}
    >
      {/* 内层滚动盒：刻度排布（内容超高自动滚动；滚动条隐去） */}
      <div className="h-full w-full overflow-y-auto overflow-x-hidden flex flex-col [justify-content:safe_center]" style={{ scrollbarWidth: 'none' }}>
        <div ref={trackRef} className="relative w-full" style={{ height: entries.length * PITCH }}>
          {entries.map((entry, index) => {
            const w = index === hover ? BAR_BASE + BAR_SPAN : BAR_BASE;
            const isActive = index === active;
            return (
              <button
                key={entry.id}
                type="button"
                aria-label={entry.preview}
                aria-current={isActive ? 'location' : undefined}
                onClick={() => { clearHover(); onJump(entry.id); }}
                onPointerEnter={e => moveFromY(trackRef.current!.getBoundingClientRect().top + index * PITCH + PITCH / 2, e.pointerType)}
                className={`absolute ${side === 'right' ? 'right-0 pr-1 lg:pr-1.5 justify-end' : 'left-0 pl-1 lg:pl-1.5 justify-start'} flex items-center w-full outline-none rounded-sm focus-visible:ring-1 focus-visible:ring-primary/50`}
                style={{ top: index * PITCH, height: PITCH }}
              >
                {/* 动态宽度走内联样式（Tailwind 动态类名扫不到） */}
                <span
                  aria-hidden
                  className={`block h-px rounded-full transition-[width] duration-[180ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] ${
                    isActive ? 'bg-primary opacity-100' : 'bg-muted-foreground/65'
                  }`}
                  style={{ width: w }}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* 悬停预览浮层：挂外层壳（不被滚动盒裁剪）——鼠标放到哪根横条就显示哪条消息。
          视觉=全站统一 .om-tip（2026-12-17 样式归一，禁自造），只保留本组件定位类 */}
      {hover !== null && entries[hover] && (
        <div
          role="tooltip"
          className={`om-tip absolute w-max ${
            side === 'right' ? 'right-full mr-2 text-right' : 'left-full ml-2 text-left'
          }`}
          style={{ top: Math.max(0, Math.min(tipY - 18, (shellRef.current?.clientHeight ?? 320) - 40)) }}
        >
          {entries[hover].preview}
        </div>
      )}
    </div>
  );
}
