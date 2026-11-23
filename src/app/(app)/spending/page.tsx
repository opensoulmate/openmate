'use client';

import { Fragment, useCallback, useMemo, useState, useEffect } from 'react';
import { useAppStore, type SessionSpending } from '@/stores/app-store';
import { DollarSign, TrendingUp, MessageSquare, Zap, Trash2, Wallet, ChevronRight } from 'lucide-react';
import { PageLayout } from '@/components/page-layout';
import { SuperAvatar } from '@/components/ui/super-ellipse';
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { LeftPanel } from '@/components/left-panel';
import { RightPanel } from '@opensoulmate/openface';

export default function SpendingPage() {
  const sessionSpending = useAppStore((s) => s.sessionSpending);
  const sidebarAgents = useAppStore((s) => s.sidebarAgents);
  const setPageSidebar = useAppStore((s) => s.setPageSidebar);
  const [selectedSession, setSelectedSession] = useState<SessionSpending | null>(null);
  const [agentFilter, setAgentFilter] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // 图表维度（2026-11-23 用户令：用户/Agent/模型多维统计）
  const [dimension, setDimension] = useState<'agent' | 'user' | 'model'>('agent');
  const [serverStats, setServerStats] = useState<{ key: string; cost: number }[]>([]);
  // 真源优先（2026-11-23）：服务端 usage_records 聚合成会话行（用户/agent 归属真值），本地记录仅兜底
  const [serverRows, setServerRows] = useState<(SessionSpending & { credits: number })[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(`${getApiBaseUrl()}/api/usage/records?limit=500&scope=all`, {
      headers: { Authorization: `Bearer ${getToken() || ''}` },
    })
      .then(r => r.json())
      .then(d => {
        if (!alive) return;
        const agg = new Map<string, SessionSpending & { credits: number }>();
        for (const x of (d.items || []) as any[]) {
          const k = x.session_id || x.request_id;
          const t = agg.get(k) ?? (agg.set(k, {
            sessionId: k, sessionName: x.session_name || k, userId: x.user_id || '',
            agentName: x.agent_name || '', agentLogo: x.agent_logo || '', model: x.model_name || '',
            messageCount: 0, totalInputTokens: 0, totalOutputTokens: 0,
            totalCost: 0, credits: 0, lastUpdated: (x.request_time || 0) * 1000,
          } as SessionSpending & { credits: number }), agg.get(k)!);
          t.messageCount += 1;
          t.totalInputTokens += x.prompt_tokens || 0;
          t.totalOutputTokens += x.completion_tokens || 0;
          t.totalCost += x.total_cost || 0;
          t.credits += x.credits || 0;
          t.lastUpdated = Math.max(t.lastUpdated, (x.request_time || 0) * 1000);
        }
        setServerRows([...agg.values()]);
      })
      .catch(() => { if (alive) setServerRows([]); });
    return () => { alive = false; };
  }, []);
  // 从稳定的 sessionSpending 引用派生排序列表；不能在选择器里调 getAllSpending()——
  // 它每次返回新数组，zustand v5 下会让 useSyncExternalStore 无限重渲染（Maximum update depth exceeded）
  const allSpending = useMemo(() => {
    const server = new Map(serverRows.map(r => [r.sessionId, r]));
    const local = Object.values(sessionSpending).filter(s => !server.has(s.sessionId));
    return [...server.values(), ...local].sort((a, b) => b.lastUpdated - a.lastUpdated);
  }, [sessionSpending, serverRows]);

  /* 杂会话收敛（2026-11-23 用户令"按对话里 AI 分组"）：对话外 CLI 直用同 agent 收一行汇总，
     散 UUID 不配当会话行；对话会话（agent_sessions 同源）逐行保留 */
  const mergedSpending = useMemo(() => {
    const misc = new Map<string, SessionSpending & { credits: number }>();
    const named: (SessionSpending & { credits: number })[] = [];
    for (const s of allSpending as (SessionSpending & { credits: number })[]) {
      if (s.sessionName === 'CLI 直用') {
        const k = s.agentName || s.sessionId;
        const t = misc.get(k);
        if (t) {
          t.messageCount += s.messageCount;
          t.totalInputTokens += s.totalInputTokens;
          t.totalOutputTokens += s.totalOutputTokens;
          t.totalCost += s.totalCost;
          t.credits += s.credits || 0;
          t.lastUpdated = Math.max(t.lastUpdated, s.lastUpdated);
        } else {
          misc.set(k, { ...s, sessionId: `misc-${k}`, sessionName: `CLI 直用 ×`, agentName: s.agentName });
        }
      } else {
        named.push(s);
      }
    }
    for (const t of misc.values()) {
      t.sessionName = `CLI 直用 ×${t.messageCount}`;
      named.push(t);
    }
    return named.sort((a, b) => b.lastUpdated - a.lastUpdated);
  }, [allSpending]);

  /* 会话→Agent 归属：①记账时落定的 agentName（真源）②侧栏树反查（旧数据）③会话名兜底 */
  const lookup = useMemo(() => {
    const m = new Map<string, { name: string; logo?: string | null; icon?: string | null; title?: string }>();
    const byName = new Map<string, { logo?: string | null; icon?: string | null }>();
    for (const a of sidebarAgents) {
      byName.set(a.name, { logo: (a as any).logo || null, icon: (a as any).icon || null });
      for (const s of a.sessions || []) {
        m.set(s.id, { name: a.name, logo: (a as any).logo || null, icon: (a as any).icon || null, title: s.title });
      }
    }
    return { m, byName };
  }, [sidebarAgents]);
  // useCallback 稳引用：agentGroups/侧栏 effect 依赖它，不稳定会无限重渲染
  const agentOf = useCallback((s: SessionSpending) => {
    if (s.agentName) {
      const a = lookup.byName.get(s.agentName);
      return { name: s.agentName, logo: s.agentLogo || a?.logo || null, icon: a?.icon || null };
    }
    return lookup.m.get(s.sessionId) || { name: s.sessionName || s.sessionId, logo: null, icon: null };
  }, [lookup]);
  const titleOf = (s: SessionSpending) => s.sessionName || lookup.m.get(s.sessionId)?.title || s.sessionId;

  const agentGroups = useMemo(() => {
    const g = new Map<string, { name: string; logo?: string | null; icon?: string | null; rows: SessionSpending[] }>();
    for (const s of mergedSpending) {
      const a = agentOf(s);
      if (!g.has(a.name)) g.set(a.name, { ...a, rows: [] });
      g.get(a.name)!.rows.push(s);
    }
    return [...g.values()]
      .map(x => ({ ...x, cost: x.rows.reduce((n, r) => n + r.totalCost, 0) }))
      .sort((a, b) => b.cost - a.cost);
  }, [mergedSpending, agentOf]);

  useEffect(() => {
    if (dimension === 'agent') return;
    let alive = true;
    fetch(`${getApiBaseUrl()}/api/usage/stats?group_by=${dimension}&scope=all`, {
      headers: { Authorization: `Bearer ${getToken() || ''}` },
    })
      .then(r => r.json())
      .then(d => { if (alive) setServerStats((d.items || []).map((x: any) => ({ key: x.key, cost: x.cost }))); })
      .catch(() => { if (alive) setServerStats([]); });
    return () => { alive = false; };
  }, [dimension]);

  const chartData = dimension === 'agent'
    ? agentGroups.map(g => ({ key: g.name, cost: g.cost, logo: g.logo, icon: g.icon }))
    : serverStats.map(x => ({ key: x.key, cost: x.cost, logo: null, icon: null }));

  const totalCost = allSpending.reduce((sum, s) => sum + s.totalCost, 0);
  const totalCredits = allSpending.reduce((sum, s) => sum + ((s as any).credits || 0), 0);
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
          <span className="text-xs font-medium truncate flex-1">{titleOf(s)}</span>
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
                      <SuperAvatar src={g.logo || g.icon || null} alt={g.name} size={20} fallback={<span className="text-sm">{g.icon || '·'}</span>} />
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

  /* ── 右列（workspace prop）：选中会话详情 ── */
  const pageDetail = selectedSession ? (
    <RightPanel
      title={selectedSession ? titleOf(selectedSession) : ''}
      subtitle="会话花销详情"
      icon={<Wallet className="w-4 h-4 text-primary" />}
      onClose={() => setSelectedSession(null)}
    >
      {true && (
        <div className="space-y-2 p-3 border-t border-border/50">
          {[
            { label: 'Agent', value: agentOf(selectedSession).name },
            { label: '用户', value: selectedSession.userId || '-' },
            { label: '模型', value: (selectedSession as any).model || '-' },
            { label: 'Credits', value: (selectedSession as any).credits ? Math.round((selectedSession as any).credits).toLocaleString() : '-' },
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
      )}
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
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <SummaryCard icon={<DollarSign className="w-5 h-5 text-yellow-500" />} label="总花费" value={`$${totalCost.toFixed(4)}`} />
        <SummaryCard icon={<Wallet className="w-5 h-5 text-orange-500" />} label="Credits 消耗" value={formatTokens(totalCredits)} />
        <SummaryCard icon={<MessageSquare className="w-5 h-5 text-blue-500" />} label="AI回复数" value={totalMessages.toLocaleString()} />
        <SummaryCard icon={<TrendingUp className="w-5 h-5 text-green-500" />} label="输入Token" value={formatTokens(totalInput)} />
        <SummaryCard icon={<Zap className="w-5 h-5 text-purple-500" />} label="输出Token" value={formatTokens(totalOutput)} />
      </div>

      {/* 花费柱状图（主区域大幅；维度可切 Agent/用户/模型，2026-11-23 用户令） */}
      {chartData.length > 0 && (
        <div className="rounded-xl border border-border p-5">
          <div className="flex items-center gap-3 mb-4">
            <div className="text-sm font-semibold">花费统计</div>
            <div className="flex items-center gap-1 rounded-lg bg-muted/50 p-0.5">
              {([['agent', '按 Agent'], ['user', '按用户'], ['model', '按模型']] as const).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setDimension(k)}
                  className={`px-2.5 py-1 rounded-md text-xs transition-colors ${dimension === k ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted'}`}
                >{label}</button>
              ))}
            </div>
          </div>
          <div className="flex items-end gap-4 h-64">
            {chartData.map(g => {
              const max = Math.max(...chartData.map(x => x.cost), 0.0001);
              const hpx = Math.max(8, Math.round(g.cost / max * 200));
              return (
                <div key={g.key} className="flex flex-col items-center justify-end gap-2 flex-1 min-w-0 h-full" title={`${g.key} $${g.cost.toFixed(4)}`}>
                  <span className="text-xs text-yellow-500 font-semibold">${g.cost.toFixed(2)}</span>
                  <div className="w-full bg-yellow-500/70 rounded-t" style={{ height: `${hpx}px` }} />
                  {dimension === 'agent' && (
                    <SuperAvatar src={g.logo || g.icon || null} alt={g.key} size={20} fallback={<span className="text-sm">{g.icon || '·'}</span>} />
                  )}
                  <span className="text-xs text-muted-foreground truncate w-full text-center">{g.key}</span>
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
              <th className="px-4 py-2.5 font-medium text-muted-foreground">用户</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground">Agent</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">回复数</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">输入Token</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">输出Token</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">Credits</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">花费</th>
              <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">最后更新</th>
            </tr>
          </thead>
          <tbody>
            {mergedSpending.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground text-sm">
                  暂无花销记录，开始聊天后自动统计
                </td>
              </tr>
            ) : (
              mergedSpending.map((s) => (
                <tr key={s.sessionId} onClick={() => setSelectedSession(s)} className={`border-t border-border/50 transition-colors cursor-pointer ${selectedSession?.sessionId === s.sessionId ? 'bg-primary/10' : 'hover:bg-muted/20'}`}>
                  <td className="px-4 py-2.5 font-mono text-xs truncate max-w-48">{titleOf(s)}</td>
                  <td className="px-4 py-2.5 text-xs text-cyan-400 truncate max-w-28">{s.userId || '-'}</td>
                  <td className="px-4 py-2.5">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <SuperAvatar src={agentOf(s).logo || agentOf(s).icon || null} alt={agentOf(s).name} size={18} fallback={<span className="text-xs">·</span>} />
                      <span className="text-xs truncate">{agentOf(s).name}</span>
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">{s.messageCount}</td>
                  <td className="px-4 py-2.5 text-right text-green-400">{s.totalInputTokens.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right text-purple-400">{s.totalOutputTokens.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right text-orange-400 text-xs">{(s as any).credits ? Math.round((s as any).credits).toLocaleString() : '-'}</td>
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
