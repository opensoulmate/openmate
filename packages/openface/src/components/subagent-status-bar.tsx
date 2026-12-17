'use client';
/**
 * SubagentStatusBar —— 输入框上方子智能体状态条（Hermes Desktop 同款形态）：
 * 「N 个子智能体」活跃数（+任务摘要，无则隐）+「以往任务 N/M」完成度。
 *
 * 「以往任务」点击行=打开右面板任务列表（onOpenTasks 回调，产品桥开 rightpanel
 * 切任务视图；2026-12-17 用户令：子智能体「以往任务」列表挪进右面板与任务看板
 * 归一——一个任务列表一个家，禁两个任务列表并存，替代原就地展开）。右面板内
 * 任务列表=SubagentTaskTable 表格形态（右面板铁则：表格永远保持表格、值行
 * whitespace-pre-wrap 禁 truncate、禁挂关闭钮）。
 *
 * 标准件契约（与 GitStatusBar 同款缝）：注入缝 fetchStatus（缺省=真源
 * GET {apiBase}/api/agent/subagent-status?session_id=...）；i18n t() 同签名透传，
 * 缺省=zh 默认文案。真源=acp-proxy subagent_runs 落库行（running 行起跑落、
 * 收尾改终态），禁假数据禁写死。样式只吃设计令牌（bg-card/border-border/
 * rounded/text-xs 12 + text-success|warning|destructive 语义色），禁自造浮层样式。
 *
 * 会话隔离铁律（压缩线 144% 血训）：只按 sessionId 取数，切会话立即清零重取，
 * 禁全局态；无子智能体任务（active=0 且 total=0）不渲染不占
 * 空间，禁常驻空条。
 */
import { useState, useEffect, useRef, type ReactNode } from 'react';
import { Bot, CheckCircle2, ChevronRight, Clock, ListChecks, Loader2, XCircle } from 'lucide-react';
import { cn } from '../lib/utils';

export interface SubagentActiveItem {
  subtask_id: string;
  goal: string;
  started_at: string;
}

/** 「以往任务」展开面板一行（真源=subagent_runs 落库行，禁假数据） */
export interface SubagentTaskItem {
  subtask_id: string;
  /** 任务目标摘要 */
  goal: string;
  /** 原始终态：ok/failed/timeout/running */
  status: string;
  /** 起跑时间（本地时间串 YYYY-MM-DDTHH:MM:SS） */
  created_at: string;
  elapsed_ms?: number | null;
  /** running 行超活跃窗=进程中断遗留（前端按超时展示，不冒充活跃） */
  stale?: boolean;
}

export interface SubagentSessionStatus {
  session_id: string;
  active_count: number;
  active: SubagentActiveItem[];
  /** 逐任务明细（新→旧），行数恒=tasks_total；老后端/注入缝可缺=不可展开 */
  tasks?: SubagentTaskItem[];
  tasks_total: number;
  tasks_done: number;
  tasks_failed: number;
  stale_active: number;
  /** 读失败自报（禁假 0 冒充真源）；无=正常 */
  error?: string;
}

const ZH: Record<string, string> = {
  'subagent.active': '{count} 个子智能体',
  'subagent.tasks': '以往任务 {done}/{total}',
  'subagent.failed': '· 失败 {count}',
  'subagent.openTasks': '打开以往任务列表',
  'subagent.status.ok': '成功',
  'subagent.status.failed': '失败',
  'subagent.status.timeout': '超时',
  'subagent.status.running': '运行中',
};

function defaultT(key: string, opts?: Record<string, unknown>): string {
  let s = ZH[key] ?? key;
  if (opts) {
    for (const [k, v] of Object.entries(opts)) s = s.replace(`{${k}}`, String(v));
  }
  return s;
}

/** 页面可见性感知轮询（GitStatusBar useVisibilityPoll 同语义：隐藏暂停、回显立即跑） */
function useVisibilityPoll(fn: () => void, intervalMs: number, deps: unknown[]) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    fnRef.current();
    const tick = () => { if (!document.hidden) fnRef.current(); };
    const id = setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** created_at（本地时间串）→ 「MM-DD HH:MM」紧凑展示（纯串切片，零时区漂移） */
function compactTime(createdAt: string): string {
  const s = String(createdAt || '');
  return s.length >= 16 ? s.slice(5, 16).replace('T', ' ') : s;
}

/** 终态→语义展示（成功/失败/超时/运行中；stale running=中断遗留按超时展示） */
function taskStatusView(task: SubagentTaskItem, t: SubagentStatusBarProps['t']): {
  label: string;
  tone: string;
  glyph: ReactNode;
} {
  const tt = t ?? defaultT;
  const status = String(task.status || '');
  if (status === 'ok') {
    return {
      label: tt('subagent.status.ok'),
      tone: 'text-success',
      glyph: <CheckCircle2 className="w-3 h-3" aria-hidden />,
    };
  }
  if (status === 'failed') {
    return {
      label: tt('subagent.status.failed'),
      tone: 'text-destructive',
      glyph: <XCircle className="w-3 h-3" aria-hidden />,
    };
  }
  if (status === 'timeout' || (status === 'running' && task.stale)) {
    return {
      label: tt('subagent.status.timeout'),
      tone: 'text-warning',
      glyph: <Clock className="w-3 h-3" aria-hidden />,
    };
  }
  if (status === 'running') {
    return {
      label: tt('subagent.status.running'),
      tone: 'text-primary',
      glyph: <Loader2 className="w-3 h-3 animate-spin" aria-hidden />,
    };
  }
  // 未知原值不编造语义，如实展示落库值
  return {
    label: status,
    tone: 'text-muted-foreground',
    glyph: <Clock className="w-3 h-3" aria-hidden />,
  };
}

export interface SubagentStatusBarProps {
  /** acp-proxy 基址（如 http://host:8092） */
  apiBase: string;
  /** 会话隔离铁律：状态只按当前会话取数；不传=不渲染不取数（禁全局态） */
  sessionId?: string;
  /** 轮询间隔（默认 5s：任务起跑/收尾要「实时出现并计数」） */
  pollMs?: number;
  /** 注入缝：状态拉取（缺省=真源 GET {apiBase}/api/agent/subagent-status?session_id=...） */
  fetchStatus?: () => Promise<SubagentSessionStatus>;
  /** 「以往任务」点击行回调（缺省=不渲染可点击行，只显摘要计数）：产品桥开右面板任务列表 */
  onOpenTasks?: () => void;
  /** i18n 透传（useTranslation().t 同签名）；缺省=中文默认文案 */
  t?: (key: string, opts?: Record<string, unknown>) => string;
  className?: string;
}

export function SubagentStatusBar({
  apiBase, sessionId, pollMs = 5000, fetchStatus: fetchProp, onOpenTasks, t: tProp, className,
}: SubagentStatusBarProps) {
  const t = tProp ?? defaultT;
  const [status, setStatus] = useState<SubagentSessionStatus | null>(null);

  // 会话隔离铁律：sessionId 变化=旧会话状态立即清零（禁串台残留），再按新会话重取
  useEffect(() => { setStatus(null); }, [sessionId]);

  useVisibilityPoll(() => {
    if (!sessionId) return;
    (async () => {
      try {
        let data: SubagentSessionStatus;
        if (fetchProp) {
          data = await fetchProp();
        } else {
          const res = await fetch(
            `${apiBase}/api/agent/subagent-status?session_id=${encodeURIComponent(sessionId)}`,
            { signal: AbortSignal.timeout(3000) },
          );
          if (!res.ok) return;
          data = await res.json();
        }
        if (!data || data.error) return;
        // 防串台：响应回来时会话可能已切换，只认当前会话的回包
        if (data.session_id && data.session_id !== sessionId) return;
        setStatus(data);
      } catch { /* 网络抖动静默，保留上次状态 */ }
    })();
  }, pollMs, [sessionId, apiBase]);

  // 无子智能体任务不占空间（禁常驻空条）；有运行中或本会话有任务记录才出现
  if (!sessionId || !status) return null;
  const hasActive = status.active_count > 0;
  const hasTasks = status.tasks_total > 0;
  if (!hasActive && !hasTasks) return null;

  const firstGoal = status.active?.[0]?.goal?.trim() || '';

  return (
    <div
      className={cn('rounded-xl border border-border bg-card px-3 py-1.5 space-y-1', className)}
      data-testid="subagent-status-bar"
    >
      {hasActive && (
        <div className="flex items-center gap-1.5 min-w-0">
          <Bot className="w-3.5 h-3.5 text-primary shrink-0" />
          <span className="text-xs leading-4 font-medium text-foreground shrink-0">
            {t('subagent.active', { count: status.active_count })}
          </span>
          {firstGoal && (
            <span className="text-xs leading-4 text-muted-foreground truncate min-w-0" title={firstGoal}>
              {firstGoal}
            </span>
          )}
          <Loader2 className="w-3 h-3 animate-spin text-primary/60 shrink-0" />
        </div>
      )}
      {hasTasks && (
        <div className="min-w-0">
          {onOpenTasks ? (
            <button
              aria-label={t('subagent.openTasks')}
              className="flex w-full items-center gap-1.5 min-w-0 rounded-md px-0.5 py-0.5 text-left hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring"
              data-testid="subagent-tasks-open"
              onClick={onOpenTasks}
              type="button"
            >
              {/* 打开右面板任务列表（ChevronRight 指右面板方向常驻，不再就地展开） */}
              <ChevronRight aria-hidden className="w-3 h-3 text-muted-foreground/70 shrink-0" />
              <ListChecks className="w-3.5 h-3.5 text-success shrink-0" />
              <span className="text-xs leading-4 text-muted-foreground shrink-0">
                {t('subagent.tasks', { done: status.tasks_done, total: status.tasks_total })}
              </span>
              {status.tasks_failed > 0 && (
                <span className="text-xs leading-4 text-warning shrink-0">
                  {t('subagent.failed', { count: status.tasks_failed })}
                </span>
              )}
            </button>
          ) : (
            <div
              className="flex w-full items-center gap-1.5 min-w-0 rounded-md px-0.5 py-0.5"
              data-testid="subagent-tasks-summary"
            >
              <ListChecks className="w-3.5 h-3.5 text-success shrink-0" />
              <span className="text-xs leading-4 text-muted-foreground shrink-0">
                {t('subagent.tasks', { done: status.tasks_done, total: status.tasks_total })}
              </span>
              {status.tasks_failed > 0 && (
                <span className="text-xs leading-4 text-warning shrink-0">
                  {t('subagent.failed', { count: status.tasks_failed })}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── SubagentTaskTable —— 右面板「以往任务」任务列表（表格形态标准件）────────
// 2026-12-17 用户令：子智能体「以往任务」列表挪进右面板与任务看板归一（一个任务
// 列表一个家，替代就地展开）。右面板铁则：表格永远保持表格（table-layout:auto +
// 值行 whitespace-pre-wrap 禁 truncate，断词 overflow-wrap:anywhere）、禁挂关闭钮
// （容器开合只走主区折叠钮）。数据同源=GET {apiBase}/api/agent/subagent-status
// tasks 明细（subagent_runs 落库真行），会话隔离铁律同状态条：只按 sessionId 取数、
// 切会话立即清零重取、无会话不渲染不取数，禁假数据禁写死。

export interface SubagentTaskTableProps {
  /** acp-proxy 基址（如 http://host:8092） */
  apiBase: string;
  /** 会话隔离铁律：只按当前会话取数；不传=不渲染不取数（禁全局态） */
  sessionId?: string;
  /** 轮询间隔（默认 5s，与状态条同拍） */
  pollMs?: number;
  /** 注入缝：状态拉取（缺省=真源 GET {apiBase}/api/agent/subagent-status?session_id=...） */
  fetchStatus?: () => Promise<SubagentSessionStatus>;
  /** i18n 透传；缺省=中文默认文案 */
  t?: (key: string, opts?: Record<string, unknown>) => string;
  /** 隐藏标题行（内容自带头时） */
  hideHeader?: boolean;
  className?: string;
}

const TABLE_ZH: Record<string, string> = {
  'subagent.table.title': '以往任务',
  'subagent.table.colGoal': '任务目标',
  'subagent.table.colStatus': '状态',
  'subagent.table.colTime': '时间',
  'subagent.table.empty': '暂无任务',
  'subagent.table.emptyHint': '子智能体执行的任务将显示在这里',
  'subagent.elapsed': '{seconds}s',
};

function tableT(t: SubagentTaskTableProps['t'], key: string, opts?: Record<string, unknown>): string {
  if (t) return t(key, opts);
  let s = TABLE_ZH[key] ?? key;
  if (opts) {
    for (const [k, v] of Object.entries(opts)) s = s.replace(`{${k}}`, String(v));
  }
  return s;
}

export function SubagentTaskTable({
  apiBase, sessionId, pollMs = 5000, fetchStatus: fetchProp, t: tProp, hideHeader, className,
}: SubagentTaskTableProps) {
  const [status, setStatus] = useState<SubagentSessionStatus | null>(null);

  // 会话隔离铁律：切会话立即清零重取（禁串台残留行）
  useEffect(() => { setStatus(null); }, [sessionId]);

  useVisibilityPoll(() => {
    if (!sessionId) return;
    (async () => {
      try {
        let data: SubagentSessionStatus;
        if (fetchProp) {
          data = await fetchProp();
        } else {
          const res = await fetch(
            `${apiBase}/api/agent/subagent-status?session_id=${encodeURIComponent(sessionId)}`,
            { signal: AbortSignal.timeout(3000) },
          );
          if (!res.ok) return;
          data = await res.json();
        }
        if (!data || data.error) return;
        // 防串台：响应回来时会话可能已切换，只认当前会话的回包
        if (data.session_id && data.session_id !== sessionId) return;
        setStatus(data);
      } catch { /* 网络抖动静默，保留上次状态 */ }
    })();
  }, pollMs, [sessionId, apiBase]);

  // 无会话不渲染不取数（禁全局态）
  if (!sessionId) return null;
  const tasks = Array.isArray(status?.tasks) ? status.tasks : [];

  return (
    <div className={cn('flex-1 min-h-0 flex flex-col', className)} data-testid="subagent-task-table">
      {!hideHeader && (
        <div className="px-4 pt-4 pb-2 flex items-center gap-1.5 shrink-0">
          <ListChecks className="w-3.5 h-3.5 text-primary" />
          <span className="text-sm font-semibold">{tableT(tProp, 'subagent.table.title')}</span>
        </div>
      )}
      {status && tasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
          <ListChecks className="w-8 h-8 mb-2 opacity-40" />
          <p className="text-xs">{tableT(tProp, 'subagent.table.empty')}</p>
          <p className="text-[10px] mt-1">{tableT(tProp, 'subagent.table.emptyHint')}</p>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3">
          <table className="w-full table-auto text-xs leading-4">
            <thead>
              <tr className="text-[10px] text-muted-foreground">
                <th className="text-left font-normal py-1 pr-2">{tableT(tProp, 'subagent.table.colGoal')}</th>
                <th className="text-left font-normal py-1 pr-2">{tableT(tProp, 'subagent.table.colStatus')}</th>
                <th className="text-left font-normal py-1">{tableT(tProp, 'subagent.table.colTime')}</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task, i) => {
                const view = taskStatusView(task, tProp);
                const goal = String(task.goal || '').trim();
                return (
                  <tr
                    className={i > 0 ? 'border-t border-border/60' : undefined}
                    data-testid="subagent-task-row"
                    key={task.subtask_id || `${task.created_at}-${i}`}
                  >
                    {/* 值行铁则：whitespace-pre-wrap 全量换行直出，禁 truncate；
                        断词用 anywhere（break-word 不缩 min-content，宽目标必撑爆） */}
                    <td
                      className="align-top py-1 pr-2 whitespace-pre-wrap text-foreground/92 [overflow-wrap:anywhere]"
                    >
                      {goal || task.subtask_id}
                    </td>
                    <td className={cn('align-top py-1 pr-2 whitespace-pre-wrap', view.tone)}>
                      <span className="inline-flex items-center gap-1">
                        {view.glyph}
                        {view.label}
                      </span>
                    </td>
                    <td className="align-top py-1 whitespace-pre-wrap tabular-nums text-muted-foreground/70">
                      {compactTime(task.created_at)}
                      {typeof task.elapsed_ms === 'number' && task.elapsed_ms > 0 && (
                        <>{' '}· {tableT(tProp, 'subagent.elapsed', { seconds: (task.elapsed_ms / 1000).toFixed(1) })}</>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
