// 渐进渲染窗口（2026-11-21 根修「历史大时点开肉」）：大会话（400+ 条）一次性同步渲染
// markdown+代码高亮会把主线程占死 2.5s+（实测 profile：remark/micromark 解析+Prism
// 高亮+GC 是大头），树/消息/统计全部排队=「加载历史消息慢」。口径=渐进渲染：
// 先渲染尾部窗口（用户进会话看的就是最新消息），旧头部在 idle 分片里补齐；
// 全部消息最终都进 DOM（时间轴跳转/未读直达语义不变）。
//
// 重置时机（确定性，非启发式）：会话切换 或 loadHistory 整表替换（bumpHistoryEpoch）
// ——流式追加（每 chunk +1 条）只夹紧窗口不重置。
import { useEffect, useRef, useState } from 'react';

const INITIAL_WINDOW = 60; // 首屏直接渲染的尾部条数
const CHUNK = 60;          // 每个 idle 分片补渲染的头部条数

let historyEpoch = 0;
/** loadHistory 整表替换前调用：让渐进窗口重置到新尾部 */
export function bumpHistoryEpoch(): void {
  historyEpoch += 1;
}
export function getHistoryEpoch(): number {
  return historyEpoch;
}

/**
 * 返回当前应渲染的起始下标（隐藏最旧的 hidden 条）：messages.slice(renderStart)。
 * resetKey 变化（换会话/整表替换）→ 窗口重置为尾部 INITIAL_WINDOW 条；
 * 之后每个 idle 分片补 CHUNK 条头部，直到全量渲染。
 */
export function useProgressiveRenderStart(resetKey: string, total: number): number {
  const [hidden, setHidden] = useState(0);
  const keyRef = useRef<string | null>(null);
  const totalRef = useRef(total);

  useEffect(() => {
    if (keyRef.current !== resetKey) {
      keyRef.current = resetKey;
      totalRef.current = total;
      setHidden(Math.max(0, total - INITIAL_WINDOW));
      return;
    }
    const delta = total - totalRef.current;
    totalRef.current = total;
    if (delta > 0) {
      // 尾部追加（流式/新消息）：已渲染的头部保持，窗口上限夹紧
      setHidden(h => Math.min(h, Math.max(0, total - INITIAL_WINDOW)));
    } else if (delta < 0) {
      setHidden(h => Math.max(0, Math.min(h, Math.max(0, total - INITIAL_WINDOW))));
    }
  }, [resetKey, total]);

  // idle 分片补头部（每次 CHUNK 条），到 0 为止
  useEffect(() => {
    if (hidden <= 0) return;
    const step = () => setHidden(h => Math.max(0, h - CHUNK));
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void });
    if (typeof ric.requestIdleCallback === 'function') {
      const id = ric.requestIdleCallback(step, { timeout: 150 });
      return () => ric.cancelIdleCallback?.(id);
    }
    const t = setTimeout(step, 30);
    return () => clearTimeout(t);
  }, [hidden]);

  return hidden;
}
