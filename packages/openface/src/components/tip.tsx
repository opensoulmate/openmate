'use client';

/**
 * Tip —— 全站唯一 tooltip 组件（2026-12-17 用户拍板：视觉基准=ContextRing 压缩线
 * tooltip 那款；「统一一个样式，以后改一次性全部调整」）。
 *
 * 唯一视觉定义处=openmate src/app/globals.css 的 .om-tip / .om-tip-arrow / --tip-*
 * 令牌块——本组件只负责触发与定位，不带任何自造样式（禁再给浮层手写 bg/border/
 * radius/shadow）。原生 title 提示的整类归一走 TitleTips（同款气泡）。
 *
 * 定位：fixed 定位壳 + transform 锚定触发件（ContextRing 同款手法，不被 overflow
 * 裁剪），空间不足自动翻面；动效=design-spec §五 standard 线（~200ms 微滑入）。
 */
import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/utils';

export type TipSide = 'top' | 'bottom' | 'left' | 'right';

export interface TipPlacement {
  side: TipSide;
  left: number;
  top: number;
  transform: string;
}

const GAP = 8;
/** 各方向翻面阈值（气泡预估占位：横 320px / 纵 72px，见 .om-tip max-width） */
const FLIP_H = 340;
const FLIP_V = 72;

/** 触发件矩形 → 定位壳 left/top/transform（含空间不足自动翻面）。纯函数，TitleTips 同用。 */
export function placeTip(rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'>, side: TipSide): TipPlacement {
  let s = side;
  if (s === 'top' && rect.top < FLIP_V) s = 'bottom';
  else if (s === 'bottom' && rect.bottom > (typeof window !== 'undefined' ? window.innerHeight : 0) - FLIP_V) s = 'top';
  else if (s === 'left' && rect.left < FLIP_H) s = 'right';
  else if (s === 'right' && rect.right > (typeof window !== 'undefined' ? window.innerWidth : 0) - FLIP_H) s = 'left';

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  switch (s) {
    case 'top':
      return { side: s, left: cx, top: rect.top, transform: `translate(-50%, calc(-100% - ${GAP}px))` };
    case 'bottom':
      return { side: s, left: cx, top: rect.bottom, transform: `translate(-50%, ${GAP}px)` };
    case 'left':
      return { side: s, left: rect.left, top: cy, transform: `translate(calc(-100% - ${GAP}px), -50%)` };
    case 'right':
      return { side: s, left: rect.right, top: cy, transform: `translate(${GAP}px, -50%)` };
  }
}

/** 标准气泡本体（唯一 .om-tip 消费点之一）：定位壳 + 气泡 + 菱形箭头 */
export function TipBubble({
  placement,
  content,
  withArrow = true,
  role = 'tooltip',
}: {
  placement: TipPlacement;
  content: React.ReactNode;
  withArrow?: boolean;
  role?: string;
}) {
  return createPortal(
    <div style={{ position: 'fixed', left: placement.left, top: placement.top, transform: placement.transform }}>
      <div className="om-tip" data-side={placement.side} role={role}>
        {withArrow && <div className="om-tip-arrow" />}
        {content}
      </div>
    </div>,
    document.body
  );
}

export interface TipProps {
  /** 提示内容（文本或富内容，均走 .om-tip 同一壳） */
  content: React.ReactNode;
  /** 期望方位（空间不足自动翻面），缺省 top */
  side?: TipSide;
  /** 悬停延迟 ms，缺省 250 */
  delay?: number;
  /** 点按切换开合（触屏），缺省开 */
  clickToggle?: boolean;
  /** 禁用提示（触发件原样渲染） */
  disabled?: boolean;
  /** 受控开合 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 触发件包裹层附加类 */
  className?: string;
  /** 不带箭头（锚定整块区域时用，如时间线悬停预览） */
  withArrow?: boolean;
  /** 触发器不加包裹层：把触发事件/引用直接注入唯一子元素（保布局原样） */
  asChild?: boolean;
  children: React.ReactNode;
}

export function Tip({
  content,
  side = 'top',
  delay = 250,
  clickToggle = true,
  disabled = false,
  open: openProp,
  onOpenChange,
  className,
  withArrow = true,
  asChild = false,
  children,
}: TipProps) {
  const wrapRef = React.useRef<HTMLElement | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const [placement, setPlacement] = React.useState<TipPlacement | null>(null);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp && !disabled : uncontrolledOpen && !disabled;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (disabled) return;
      if (!controlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlled, disabled, onOpenChange]
  );

  const show = React.useCallback(
    (immediate = false) => {
      if (disabled) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      const run = () => {
        const rect = wrapRef.current?.getBoundingClientRect();
        if (!rect) return;
        setPlacement(placeTip(rect, side));
        setOpen(true);
      };
      if (immediate || delay <= 0) run();
      else timerRef.current = setTimeout(run, delay);
    },
    [delay, disabled, setOpen, side]
  );

  const hide = React.useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setOpen(false);
    if (!controlled) setPlacement(null);
  }, [controlled, setOpen]);

  // 滚动/改尺寸即收（fixed 坐标会漂）
  React.useEffect(() => {
    if (!open) return;
    const dismiss = () => hide();
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open, hide]);

  // 点按开合 + 点外关闭（触屏支持，ContextRing 同款语义）
  React.useEffect(() => {
    if (!open || !clickToggle) return;
    const dismiss = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) hide();
    };
    document.addEventListener('mousedown', dismiss);
    return () => document.removeEventListener('mousedown', dismiss);
  }, [open, clickToggle, hide]);

  React.useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const isOpen = open && placement !== null;

  const triggerProps: Record<string, unknown> = {
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse') show();
      else if (clickToggle) show(true); // 触屏：点按即显
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse') hide();
    },
    onFocus: () => show(true),
    onBlur: () => hide(),
    onClick: () => {
      if (!clickToggle) return;
      if (isOpen) hide();
      else show(true);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    },
    'data-om-tip': '',
  };

  let trigger: React.ReactNode;
  if (asChild) {
    // 触发事件/引用直接注入唯一子元素（原 DOM 原样，供布局敏感处用）；子元素原处理器先行
    const child = React.Children.only(children) as React.ReactElement<Record<string, unknown>>;
    const orig = child.props;
    const compose = (name: string) => {
      const mine = triggerProps[name] as (...a: unknown[]) => void;
      const theirs = orig[name] as ((...a: unknown[]) => void) | undefined;
      return (...args: unknown[]) => {
        theirs?.(...args);
        mine(...args);
      };
    };
    const origRef = (child as unknown as { ref?: React.Ref<HTMLElement> }).ref;
    trigger = React.cloneElement(child, {
      ...orig,
      ref: (node: HTMLElement | null) => {
        (wrapRef as React.MutableRefObject<HTMLElement | null>).current = node;
        if (typeof origRef === 'function') origRef(node);
        else if (origRef && typeof origRef === 'object') (origRef as React.MutableRefObject<HTMLElement | null>).current = node;
      },
      onPointerEnter: compose('onPointerEnter'),
      onPointerLeave: compose('onPointerLeave'),
      onFocus: compose('onFocus'),
      onBlur: compose('onBlur'),
      onClick: compose('onClick'),
      onKeyDown: compose('onKeyDown'),
      'data-om-tip': '',
    });
  } else {
    trigger = (
      <span
        ref={wrapRef as React.RefObject<HTMLSpanElement>}
        className={cn('om-tip-trigger inline-flex shrink-0 items-center', className)}
        {...(triggerProps as object)}
      >
        {children}
      </span>
    );
  }

  return (
    <>
      {trigger}
      {isOpen && (
        <TipBubble
          placement={placement}
          content={content}
          withArrow={withArrow}
        />
      )}
    </>
  );
}
