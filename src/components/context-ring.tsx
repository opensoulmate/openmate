"use client";

import { useState, useEffect } from "react";
import { Tip } from "@opensoulmate/openface";

interface ContextRingProps {
  className?: string;
  /** 会话级隔离（2026-12-16 根修"新建会话不重置"）：只取本会话归因记录；切换会话立即清零重取 */
  sessionId?: string;
}

/**
 * 上下文用量环 — 真源=acp-proxy :8092 /api/agent/token-attribution（ws 聊天真实
 * 逐轮上下文记账账本：usage.total_tokens=当前上下文估算占用，context_window=模型
 * 窗口真源（token_manager.get_context_window，与真实消息路径同一取数），compaction_
 * tokens=压缩触发线（0.75×窗口））。修前打 /api/chat/context-usage（真机 404 静默吞）
 * 恒显 used=0/total=1,000,000 假默认值。2026-12-16 再修两点：①分母曾取记录里的
 * raw_max_tokens（旧写入口径=消息史裁剪预算 32000，固定开销即超→恒显 >100%，
 * 用户报"压缩线一直144%"）；②曾读全账本最新一条（无会话过滤→新建会话不重置）。
 */
export function ContextRing({ className, sessionId }: ContextRingProps) {
  const [used, setUsed] = useState(0);
  const [total, setTotal] = useState(0);
  const [compaction, setCompaction] = useState(0);
  const [hasRecord, setHasRecord] = useState(false);

  useEffect(() => {
    // 会话切换即清零——新会话 0% 起步，旧会话的值绝不串台残留
    setUsed(0);
    setTotal(0);
    setCompaction(0);
    setHasRecord(false);
    const poll = async () => {
      try {
        const acpBase =
          typeof window !== "undefined"
            ? `http://${window.location.hostname}:8092`
            : "http://127.0.0.1:8092";
        const qs = `limit=1${sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : ""}`;
        const res = await fetch(`${acpBase}/api/agent/token-attribution?${qs}`, {
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok) {
          const data = await res.json();
          const usage = data?.recent?.[0]?.usage;
          // 分母/压缩线=窗口真源口径（API 顶层字段，新旧记录同尺度显示）
          if (data?.context_window > 0) setTotal(data.context_window);
          if (data?.compaction_tokens > 0) setCompaction(data.compaction_tokens);
          if (usage) {
            setUsed(usage.total_tokens || 0);
            setHasRecord(true);
          }
        }
      } catch {}
    };
    poll();
    const interval = setInterval(poll, 30000);
    return () => clearInterval(interval);
  }, [sessionId]);

  // 悬停/点按提示=全站统一 Tip 组件（.om-tip 标准壳，2026-12-17 样式归一）

  const rawPct = total > 0 ? (used / total) * 100 : 0;
  // 溢出钳制：环/数字/提示一律 ≤100%（分母=模型窗口真源）；越过压缩线/窗口标"已超限"
  const pct = Math.min(rawPct, 100);
  const over = compaction > 0 && used > compaction;
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (pct / 100) * circumference;
  const strokeColor = rawPct > 80 ? "#f87171" : rawPct > 50 ? "#fbbf24" : "#34d399";

  const formatTokens = (n: number) => {
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
    return String(n);
  };

  const tip = hasRecord
    ? `${formatTokens(used)} / ${formatTokens(total)}（${pct.toFixed(0)}% · 压缩线 ${formatTokens(compaction)}${over ? " · 已超限" : ""}）`
    : "暂无上下文记账（等真实对话首轮落账）";

  return (
    <Tip content={tip} side="top" className="shrink-0">
      <div className="flex items-center gap-1 cursor-default touch-manipulation">
        <svg width="22" height="22" viewBox="0 0 22 22" className="shrink-0">
          <circle cx="11" cy="11" r={radius} fill="none" stroke="currentColor" className="text-border/50" strokeWidth="2.5" />
          <circle cx="11" cy="11" r={radius} fill="none" stroke={strokeColor} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={offset} transform="rotate(-90 11 11)" className="transition-[stroke-dashoffset] duration-500 ease-linear" />
        </svg>
      </div>
    </Tip>
  );
}
