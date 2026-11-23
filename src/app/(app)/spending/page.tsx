'use client';

import { Fragment, useMemo, useState, useEffect } from 'react';
import { useAppStore, type SessionSpending } from '@/stores/app-store';
import { DollarSign, TrendingUp, MessageSquare, Zap, Trash2, Wallet, ChevronRight } from 'lucide-react';
import { PageLayout } from '@/components/page-layout';
import { LeftPanel } from '@/components/left-panel';
import { RightPanel } from '@opensoulmate/openface';

export default function SpendingPage() {
  const sessionSpending = useAppStore((s) => s.sessionSpending);
  const sidebarAgents = useAppStore((s) => s.sidebarAgents);
  const setPageSidebar = useAppStore((s) => s.setPageSidebar);
  const [selectedSession, setSelectedSession] = useState<SessionSpending | null>(null);
  const [agentFilter, setAgentFilter] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // 从稳定的 sessionSpending 引用派生排序列表；不能在选择器里调 getAllSpending()——
  // 它每次返回新数组，zustand v5 下会让 useSyncExternalStore 无限重渲染（Maximum update depth exceeded）
  const allSpending = useMemo(
    () => Object.values(sessionSpending).sort((a, b) => b.lastUpdated - a.lastUpdated),
    [sessionSpending]
  );

  /* 会话→Agent 归属（2026-11-23 用户令：开销按 agent 分组）：侧栏会话树反查 */
  const agentOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of sidebarAgents) for (const s of a.sessions || []) m.set(s.id, a.name);
    return (s: SessionSpending) => m.get(s.sessionId) || '未归类';
  }, [sidebarAgents]);

  const agentGroups = useMemo(() => {
    const g = new Map<string, SessionSpending[]>();
    for (const s of allSpending) {
      const k = agentOf(s);
      if (!g.has(k)) g.set(k, []);
      g.get(k)!.push(s);
    }
    return [...g.entries()]
      .map(([name, rows]) => ({ name, rows, cost: rows.reduce((n, r) => n + r.totalCost, 0) }))
      .sort((a, b) => b.cost - a.cost);
  }, [allSpending, agentOf]);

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

  /* ── 注册左侧sidebar（LeftPanel）：会话清单按 Agent 分组（2026-11-23 用户令） ── */
  useEffect(() => {
    const q = '';
    const visible = agentFilter
      ? agentGroups.filter(g => g.name === agentFilter)
      : agentGroups;
    const renderRow = (s: SessionSpending) => (
      <button
        key={s.sessionId}
        onClick={() => setSelectedSession(s)}
        className={`w-full text-left px-3 h-12 overflow-hidden rounded-lg transition-colors ${
          selectedSession?.sessionId === s.sessionId
            ? 'bg-primary/10 text-primary'
            : 'hover:bg-muted/50'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 h-full">
          <Wallet className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
          <span className="text-xs font-medium truncate flex-1">{s.sessionName || s.sessionId}</span>
          <span className="text-[10px] text-yellow-500 shrink-0">${s.totalCost.toFixed(4)}</span>
        </div>
      </button>
    );
    setPageSidebar(
      <LeftPanel
        placeholder="搜索会话..."
        moreItems={[
          { key: '__all__', label: '全部智能体', selected: !agentFilter, onClick: () => setAgentFilter('') },
          ...agentGroups.map(g => ({ key: g.name, label: g.name, selected: agentFilter === g.name, onClick: () => setAgentFilter(g.name) })),
        ]}
        renderContent={(query: string) => {
          const qq = (query || q).toLowerCase();
          const groups = visible
            .map(g => ({ ...g, rows: g.rows.filter(s => (s.sessionName || s.sessionId).toLowerCase().includes(qq)) }))
            .filter(g => g.rows.length > 0);
          if (groups.length === 0) {
            return <div className="flex flex-col items-center justify-center h-24 text-muted-foreground"><Wallet className="w-6 h-6 mb-2 opacity-40" /><p className="text-xs">暂无花销记录</p></div>;
          }
          return (
            <div>
              {groups.map(g => {
                const open = expanded[g.name] ?? true;
                return (
                  <div key={g.name}>
                    {/* 分组行=对话树同款：可折叠（chevron）+小计，h-12 全站同标 */}
                    <button
                      onClick={() => setExpanded(e => ({ ...e, [g.name]: !open }))}
                      className="flex items-center gap-1.5 h-12 px-3 w-full text-left hover:bg-muted/40 rounded-lg transition-colors"
                    >
                      <ChevronRight className={`w-3.5 h-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
                      <span className="text-xs font-semibold text-muted-foreground truncate flex-1">{g.name}</span>
                      <span className="text-[10px] text-muted-foreground shrink-0">{g.rows.length} 会话</span>
                      <span className="text-[10px] text-yellow-500 font-medium shrink-0 ml-1.5">${g.cost.toFixed(4)}</span>
                    </button>
                    {open && g.rows.map(renderRow)}
                  </div>
                );
              })}
            </div>
          );
        }}
      />
    );
    return () => setPageSidebar(null);
  }, [agentGroups, agentFilter, expanded, selectedSession, setPageSidebar]);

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
          { label: 'Agent', value: agentOf(selectedSession) },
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
        <button onClick={handleClear} className="flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg bg-muted hover:bg-muted/80 text-muted-foreground transition-colors">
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

      {/* 按 Agent 花费柱状图（2026-11-23 用户令） */}
      {agentGroups.length > 0 && (
        <div className="rounded-xl border border-border p-4">
          <div className="text-xs font-semibold text-muted-foreground mb-3">各 Agent 花费</div>
          <div className="flex items-end gap-2 h-40">
            {agentGroups.map(g => {
              const max = Math.max(...agentGroups.map(x => x.cost), 0.0001);
              // 像素定高（128px 画布）：百分比高度在 auto 父级会塌成 0（2026-11-23 根修）
              const hpx = Math.max(6, Math.round(g.cost / max * 128));
              return (
                <div key={g.name} className="flex flex-col items-center justify-end gap-1.5 flex-1 min-w-0 h-full" title={`${g.name} $${g.cost.toFixed(4)}`}>
                  <span className="text-[10px] text-yellow-500 font-medium">${g.cost.toFixed(2)}</span>
                  <div className="w-full bg-yellow-500/70 rounded-t" style={{ height: `${hpx}px` }} />
                  <span className="text-[10px] text-muted-foreground truncate w-full text-center">{g.name}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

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
              // 按 Agent 分组章节（2026-11-23 用户令）：对话树同款——组头可折叠，组内会话行
              (agentFilter ? agentGroups.filter(g => g.name === agentFilter) : agentGroups).map((g) => {
                const open = expanded[g.name] ?? true;
                return (
                  <Fragment key={g.name}>
                    <tr
                      onClick={() => setExpanded(e => ({ ...e, [g.name]: !open }))}
                      className="border-t border-border bg-muted/30 cursor-pointer hover:bg-muted/50 transition-colors"
                    >
                      <td colSpan={6} className="px-4 py-0 h-12">
                        <div className="flex items-center gap-1.5 h-full">
                          <ChevronRight className={`w-3.5 h-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
                          <span className="text-xs font-semibold truncate">{g.name}</span>
                          <span className="text-[10px] text-muted-foreground shrink-0">{g.rows.length} 会话</span>
                          <span className="flex-1" />
                          <span className="text-xs text-green-400 shrink-0">{g.rows.reduce((n, r) => n + r.totalInputTokens, 0).toLocaleString()} 入</span>
                          <span className="text-xs text-purple-400 shrink-0 ml-3">{g.rows.reduce((n, r) => n + r.totalOutputTokens, 0).toLocaleString()} 出</span>
                          <span className="text-xs text-yellow-500 font-semibold shrink-0 ml-3">${g.cost.toFixed(4)}</span>
                        </div>
                      </td>
                    </tr>
                    {open && g.rows.map((s) => (
                      <tr key={s.sessionId} onClick={() => setSelectedSession(s)} className={`border-t border-border/50 transition-colors cursor-pointer ${selectedSession?.sessionId === s.sessionId ? 'bg-primary/10' : 'hover:bg-muted/20'}`}>
                        <td className="px-4 py-2.5 font-mono text-xs truncate max-w-48">{s.sessionName || s.sessionId}</td>
                        <td className="px-4 py-2.5 text-right">{s.messageCount}</td>
                        <td className="px-4 py-2.5 text-right text-green-400">{s.totalInputTokens.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right text-purple-400">{s.totalOutputTokens.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right text-yellow-500 font-medium">${s.totalCost.toFixed(4)}</td>
                        <td className="px-4 py-2.5 text-right text-muted-foreground text-xs">{new Date(s.lastUpdated).toLocaleString('zh-CN', { fractionalSecondDigits: 3 })}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })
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
