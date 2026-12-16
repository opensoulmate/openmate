'use client';

/**
 * TitleTips —— 原生 title 提示整类归一（全局唯一实例，挂应用根布局）。
 *
 * 用户拍板 2026-12-17：「旁边清空输入的 tips 样式是最难看的」——原生 title=OS 黄条/
 * 系统灰泡，全站最难看的一族。本适配器把一切 [title] 元素的悬停/聚焦提示整类拔到
 * .om-tip 标准气泡（与 Tip 组件同款壳/箭头/动效），原生提示不再出现；以后改
 * globals.css 的 .om-tip 一处=全站 title 提示同步变。
 *
 * 手法：悬停时把 title 属性挪进 data-om-title-tip（原生提示即灭），气泡展示同文案；
 * 离开/按下/滚动时归还 title 属性。组件零侵入——存量 700+ 处 title 调用点无需逐个改。
 */
import * as React from 'react';
import { TipBubble, placeTip, type TipPlacement } from './tip';

const DELAY = 250; // 与 Tip 组件同节拍（悬停延迟）
const TOUCH_HIDE = 3000; // 触屏点按展示时长
const SIDE = 'top' as const;

interface ActiveTip {
  el: Element;
  title: string;
  placement: TipPlacement;
}

export function TitleTips() {
  const [tip, setTip] = React.useState<ActiveTip | null>(null);
  const stateRef = React.useRef<{ el: Element | null; title: string | null }>({ el: null, title: null });
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const restore = React.useCallback(() => {
    const s = stateRef.current;
    if (s.el && s.title !== null && s.el.isConnected) {
      s.el.setAttribute('title', s.title);
      s.el.removeAttribute('data-om-title-tip');
    }
    stateRef.current = { el: null, title: null };
  }, []);

  const hide = React.useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setTip(null);
    restore();
  }, [restore]);

  React.useEffect(() => {
    const adopt = (el: Element, immediate: boolean) => {
      if (stateRef.current.el === el) return;
      restore();
      const title = el.getAttribute('title');
      if (!title) return;
      el.removeAttribute('title');
      el.setAttribute('data-om-title-tip', '');
      stateRef.current = { el, title };
      if (timerRef.current) clearTimeout(timerRef.current);
      const show = () => {
        if (!el.isConnected) return;
        setTip({ el, title, placement: placeTip(el.getBoundingClientRect(), SIDE) });
      };
      if (immediate) show();
      else timerRef.current = setTimeout(show, DELAY);
    };

    const findTipTarget = (target: EventTarget | null): Element | null => {
      const el = target instanceof Element ? target : null;
      return el?.closest?.('[title]') ?? null;
    };

    const onPointerOver = (e: PointerEvent) => {
      const el = findTipTarget(e.target);
      if (!el) return;
      adopt(el, e.pointerType !== 'mouse');
      if (e.pointerType !== 'mouse') {
        // 触屏：点按即显，固定时长后自收
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(hide, TOUCH_HIDE);
      }
    };

    const onPointerOut = (e: PointerEvent) => {
      const s = stateRef.current;
      if (!s.el) return;
      const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (to && s.el.contains(to)) return;
      hide();
    };

    const onFocusIn = (e: FocusEvent) => {
      const el = findTipTarget(e.target);
      if (el) adopt(el, true);
    };

    const onFocusOut = () => hide();

    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('pointerout', onPointerOut);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('pointerdown', hide);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('pointerout', onPointerOut);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('pointerdown', hide);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [hide, restore]);

  // 组件卸载（登出/切根布局）归还全部 title
  React.useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    restore();
  }, [restore]);

  if (!tip) return null;
  return <TipBubble placement={tip.placement} content={tip.title} />;
}
