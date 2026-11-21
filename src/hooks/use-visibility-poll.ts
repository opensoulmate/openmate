"use client";

import { useEffect, useRef, useCallback } from "react";

/**
 * Visibility-aware polling hook.
 * - Pauses polling when the tab is hidden
 * - Resumes with an immediate fetch when the tab becomes visible
 * - Reduces unnecessary API calls on background tabs
 */
export function useVisibilityPoll(
  callback: () => void | Promise<void>,
  intervalMs: number,
  deps: unknown[] = [],
  initialDelayMs = 0
) {
  const savedCallback = useRef(callback);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const initialRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Update callback ref
  useEffect(() => {
    savedCallback.current = callback;
  }, [callback]);

  const startPolling = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    intervalRef.current = setInterval(() => savedCallback.current(), intervalMs);
  }, [intervalMs]);

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  useEffect(() => {
    // Initial fetch——统计数字后补（2026-11-21 根修）：首拉不再与启动/会话树/消息抢
    // 带宽和事件循环（health/all+events/summary 各 700ms 级），延到首屏内容之后。
    if (initialDelayMs > 0) {
      initialRef.current = setTimeout(() => savedCallback.current(), initialDelayMs);
    } else {
      savedCallback.current();
    }

    // Start polling
    startPolling();

    // Visibility change handler
    const handleVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        // Immediate fetch on tab focus + restart polling
        savedCallback.current();
        startPolling();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      stopPolling();
      if (initialRef.current) clearTimeout(initialRef.current);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, startPolling, stopPolling, ...deps]);
}
