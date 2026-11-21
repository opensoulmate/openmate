'use client';

import { useMemo, useState, useEffect } from 'react';
import { useAppStore, type SessionSpending } from '@/stores/app-store';
import { DollarSign, TrendingUp, MessageSquare, Zap, Trash2, Wallet } from 'lucide-react';
import { PageLayout } from '@/components/page-layout';
import { LeftPanel } from '@/components/left-panel';
import { RightPanel } from '@opensoulmate/openface';

export default function SpendingPage() {
  const sessionSpending = useAppStore((s) => s.sessionSpending);
  const setPageSidebar = useAppStore((s) => s.setPageSidebar);
  const [selectedSession, setSelectedSession] = useState<SessionSpending | null>(null);
  // 从稳定的 sessionSpending 引用派生排序列表；不能在选择器里调 getAllSpending()——
  // 它每次返回新数组，zustand v5 下会让 useSyncExternalStore 无限重渲染（Maximum update depth exceeded）
  const allSpending = useMemo(
    () => Object.values(sessionSpending).sort((a, b) => b.lastUpdated - a.lastUpdated),
    [sessionSpending]
  );

  const totalCost = allSpending.reduce((sum, s) => sum + s.totalCost, 0);
  const totalMessages = allSpending.reduce((sum, s) => sum + s.messageCount, 0);
  const totalInput = allSpending.reduce((sum, s) => sum + s.totalInputTokens, 0);
  const totalOutput = allSpending.reduce((sum, s) => sum + s.totalOutputTokens, 0);

  const handleClear = () => {
    if (confirm('确定清空所有花销记录？')) {
      localStorage.removeItem('openmate-session-spending');
      useAppStore.setState({ sessionSpending: {} });
    }
  };

  /* ── 注册左侧sidebar（LeftPanel）：会话清单（标准三区·左栏） ── */
  useEffect(() => {
    setPageSidebar(
      <LeftPanel
        items={allSpending}
        filter={(s: SessionSpending, q: string) =>
          (s.sessionName || s.sessionId).toLowerCase().includes(q)
        }
        placeholder="搜索会话..."
        renderItem={(s: SessionSpending) => (
          <button
            key={s.sessionId}
            onClick={() => setSelectedSession(s)}
            className={`w-full text-left px-3 py-2 rounded-md transition-colors ${
              selectedSession?.sessionId === s.sessionId
                ? 'bg-primary/10 text-primary'
                : 'hover:bg-muted/50'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Wallet className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
              <span className="text-xs font-medium truncate flex-1">{s.sessionName || s.sessionId}</span>
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-[10px] text-muted-foreground">{s.messageCount} 条</span>
              <span className="text-[10px] text-yellow-500">${s.totalCost.toFixed(4)}</span>
            </div>
          </button>
        )}
        emptyState={<div className="flex flex-col items-center justify-center h-24 text-muted-foreground"><Wallet className="w-6 h-6 mb-2 opacity-40" /><p className="text-xs">暂无花销记录</p></div>}
      />
    );
    return () => setPageSidebar(null);
  }, [allSpending, selectedSession, setPageSidebar]);

  /* ── 页内 detail 右列（workspace prop）：选中会话详情 ── */
  const pageDetail = selectedSession ? (
    <RightPanel
      title={selectedSession.sessionName || selectedSession.sessionId}
      subtitle="会话花销详情"
      icon={<Wallet className="w-4 h-4 text-primary" />}
      onClose={() => setSelectedSession(null)}
    >
      <div className="space-y-2 p-3">
        {[
          { label: '会话ID', value: selectedSession.sessionId },
          { label: 'AI回复数', value: selectedSession.messageCount },
          { label: '输入Token', value: selectedSession.totalInputTokens.toLocaleString() },
          { label: '输出Token', value: selectedSession.totalOutputTokens.toLocaleString() },
          { label: '花费', value: `$${selectedSession.totalCost.toFixed(4)}` },
          { label: '最后更新', value: new Date(selectedSession.lastUpdated).toLocaleString('zh-CN', { fractionalSecondDigits: 3 }) },
        ].map((item, i) => (
          <div key={i} className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">{item.label}</span>
            <span className="font-medium">{item.value}</span>
          </div>
        ))}
      </div>
    </RightPanel>
  ) : null;

  return (
    <PageLayout
      title="花销统计"
      icon={<DollarSign className="w-5 h-5" />}
      workspace={pageDetail}
      headerActions={
        <button onClick={handleClear} className="flex items-center gap-1 px-3 py-1.5 text-xs rounded-md bg-muted hover:bg-muted/80 text-muted-foreground transition-colors">
          <Trash2 className="w-3.5 h-3.5" />
          清空记录
        </button>
      }
    >
      <div className="px-3 lg:px-6 py-4 lg:py-6 h-full overflow-y-auto space-y-6">

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <SummaryCard icon={<DollarSign className="w-5 h-5 text-yellow-500" />} label="总花费" value={`$${totalCost.toFixed(4)}`} />
        <SummaryCard icon={<MessageSquare className="w-5 h-5 text-blue-500" />} label="AI回复数" value={totalMessages.toLocaleString()} />
        <SummaryCard icon={<TrendingUp className="w-5 h-5 text-green-500" />} label="输入Token" value={formatTokens(totalInput)} />
        <SummaryCard icon={<Zap className="w-5 h-5 text-purple-500" />} label="输出Token" value={formatTokens(totalOutput)} />
      </div>

      {/* Per-session table */}
      <div className="rounded-xl border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/50 text-left">
              <th className="px-4 py-2.5 font-medium text-muted-foreground">会话</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">回复数</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">输入Token</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">输出Token</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">花费</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">最后更新</th>
            </tr>
          </thead>
          <tbody>
            {allSpending.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground text-sm">
                  暂无花销记录，开始聊天后自动统计
                </td>
              </tr>
            ) : (
              allSpending.map((s) => (
                <tr key={s.sessionId} onClick={() => setSelectedSession(s)} className={`border-t border-border/50 transition-colors cursor-pointer ${selectedSession?.sessionId === s.sessionId ? 'bg-primary/10' : 'hover:bg-muted/20'}`}>
                  <td className="px-4 py-2.5 font-mono text-xs truncate max-w-48">{s.sessionName || s.sessionId}</td>
                  <td className="px-4 py-2.5 text-right">{s.messageCount}</td>
                  <td className="px-4 py-2.5 text-right text-green-400">{s.totalInputTokens.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right text-purple-400">{s.totalOutputTokens.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right text-yellow-500 font-medium">${s.totalCost.toFixed(4)}</td>
                  <td className="px-4 py-2.5 text-right text-muted-foreground text-xs">{new Date(s.lastUpdated).toLocaleString('zh-CN', { fractionalSecondDigits: 3 })}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      </div>
    </PageLayout>
  );
}

function SummaryCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 p-4 rounded-xl bg-muted/30 border border-border/50">
      {icon}
      <div>
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-lg font-bold">{value}</div>
      </div>
    </div>
  );
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}
