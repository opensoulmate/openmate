'use client';
import type { RefObject, UIEventHandler } from 'react';
import { cn } from '../lib/utils';

/**
 * ChatStream —— 消息流统一壳（2026-11-21 抽入 openface；会话/群组/私聊一处实现）：
 * 外层定位壳 > 左竖轨槽 + 内层滚动盒 + 右竖轨槽（绝对定位浮在滚动盒右缘）。
 * 滚动内边距/滚动条/消息间距统一只此一份，任何聊天窗不得再自定义。
 */
export interface ChatStreamProps {
  scrollRef?: RefObject<HTMLDivElement | null>;
  onScroll?: UIEventHandler<HTMLDivElement>;
  /** 左竖轨槽（agent 回复刻度） */
  railLeft?: React.ReactNode;
  /** 右竖轨槽（用户消息刻度） */
  railRight?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export function ChatStream({ scrollRef, onScroll, railLeft, railRight, className = '', children }: ChatStreamProps) {
  return (
    <div className="relative flex flex-1 min-h-0">
      {railLeft}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={cn('flex-1 min-w-0 overflow-y-auto pl-2 pr-7 lg:pl-6 lg:pr-12 py-3 lg:py-4 space-y-3 lg:space-y-4 chat-scrollbar relative', className)}
      >
        {children}
      </div>
      {railRight}
    </div>
  );
}

/**
 * ChatEmptyState —— 聊天窗空态统一脸（居中安全对齐 + 头像/标题/描述槽）。
 * 快速上手格子等富内容走 children 插槽，壳样式一处实现。
 */
export function ChatEmptyState({
  avatar,
  title,
  desc,
  children,
}: {
  avatar?: React.ReactNode;
  title?: React.ReactNode;
  desc?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center [justify-content:safe_center] min-h-full px-4 text-center">
      {avatar}
      {title && <h2 className="text-xl font-semibold text-foreground mt-3">{title}</h2>}
      {desc && <p className="text-sm text-muted-foreground mt-1.5 max-w-[320px]">{desc}</p>}
      {children}
    </div>
  );
}
