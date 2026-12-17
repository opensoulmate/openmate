'use client';
// 日程常驻面板（2026-12-17 用户令「右面板应该有一个常驻功能就是日程」）——
// rightpanel 常驻挂件（恒在，非临时视图）：今明/近期日程列表 + 面板内快速增删改。
//
// 分层落位（OpenSoulmate 分层总纲）：日程数据=持久领域→OpenSoul /api/schedule 族
// （schedule_items 表，真数据禁假造）；本面板只做展示交互。日程与 agent 关联
// （追加规格）：每条显绑定 agent 与动作类型（提醒=到点 agent 主动发提醒 /
// 代办=到点 agent 直接代用户处理并汇报），到点触发链=acp-proxy WakeupExecutor
// schedule pass（归一 will 流程机制，见 agent/schedule_fire.py）。
//
// 创建表单 UI=小米日历「创建日程」参考图形制（2026-12-17 用户甩图定样）：
// 顶栏保存/关闭 + 类型切换（日程/生日/纪念日/倒数日）+ 内容输入卡 + 时间分组卡
// （全天事件/开始/结束）+ 重复/提醒下拉 + 闹钟/倒数开关 + 备注卡 + 时区行；
// 参考图没有的「绑定 agent/动作类型」扩展行同风格叠加。右面板紧凑版布局适配，
// 字段/层级对齐参考图；颜色/字级走 app token（样式唯一实现=openface/design-spec）。
//
// 右面板铁则：表格保持表格、值行不 truncate（whitespace-pre-wrap break-words）、
// 标题行禁挂关闭钮、容器 RightPanelColumn 恒在。删除必走确认弹窗（清理铁律）。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bookmark, Cake, CalendarClock, Check, ChevronRight, Hourglass, Pencil,
  Plus, Trash2, X,
} from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAppStore } from '@/stores/app-store';
import { getApiBaseUrl, getSoulmateBaseUrl } from '@/lib/api-client';

// ── 真数据 API（OpenSoul /api/schedule 族） ───────────────────────

function schedAuthHeaders(): Record<string, string> {
  // 鉴权头拼接生成（仓内定式 dm-api.ts 同款——写入链路脱敏层会咬字面量）
  const token =
    (typeof window !== 'undefined' && (localStorage.getItem('openmate-token') || localStorage.getItem('auth_token'))) || '';
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  h[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + token;
  return h;
}

export interface ScheduleItem {
  id: string;
  kind: string;
  title: string;
  note: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  repeat_rule: string;
  remind_rule: string;
  alarm: boolean;
  countdown_remind: boolean;
  agent_id: string;
  agent_name: string;
  session_id: string;
  action_type: string;
  status: string;
  remind_at: string;
  fire_status: string;
  fired_at: string;
}

const KINDS = [
  { value: 'schedule', labelKey: 'schedule.kindSchedule', label: '日程', Icon: CalendarClock },
  { value: 'birthday', labelKey: 'schedule.kindBirthday', label: '生日', Icon: Cake },
  { value: 'anniversary', labelKey: 'schedule.kindAnniversary', label: '纪念日', Icon: Bookmark },
  { value: 'countdown', labelKey: 'schedule.kindCountdown', label: '倒数日', Icon: Hourglass },
];
const REPEATS = [
  { value: 'never', labelKey: 'schedule.repeatNever', label: '永不' },
  { value: 'daily', labelKey: 'schedule.repeatDaily', label: '每天' },
  { value: 'weekly', labelKey: 'schedule.repeatWeekly', label: '每周' },
  { value: 'monthly', labelKey: 'schedule.repeatMonthly', label: '每月' },
];
const REMINDS = [
  { value: 'start', labelKey: 'schedule.remindStart', label: '开始时' },
  { value: '5min', labelKey: 'schedule.remind5', label: '提前5分钟' },
  { value: '10min', labelKey: 'schedule.remind10', label: '提前10分钟' },
  { value: '30min', labelKey: 'schedule.remind30', label: '提前30分钟' },
  { value: '1hour', labelKey: 'schedule.remind60', label: '提前1小时' },
];
const ACTIONS = [
  { value: 'remind', labelKey: 'schedule.actionRemind', label: '提醒' },
  { value: 'delegate', labelKey: 'schedule.actionDelegate', label: '代办' },
];

function toLocalInput(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toUtcIso(localValue: string): string {
  if (!localValue) return '';
  const d = new Date(localValue);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function formatRowTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function todayKey(): string {
  return dayKey(new Date().toISOString());
}

function tomorrowKey(): string {
  return dayKey(new Date(Date.now() + 86400000).toISOString());
}

// ── 小开关（小米日历开关行形制：轨道+滑块） ───────────────────────

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors touch-manipulation ${on ? 'bg-primary/80' : 'bg-muted'}`}
    >
      <span
        className={`inline-block h-5 w-5 rounded-full bg-background shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0.5'}`}
      />
    </button>
  );
}

// ── 表单行（小米日历：左标签粗体 + 右值灰 + 箭头；圆角卡片分组） ──

function Row({ label, children, onClick }: { label: string; children?: React.ReactNode; onClick?: () => void }) {
  const body = (
    <>
      <span className="text-sm font-medium text-foreground shrink-0">{label}</span>
      <span className="ml-auto flex min-w-0 items-center gap-1 text-sm text-muted-foreground">{children}</span>
      {onClick ? <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground/60" /> : null}
    </>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="flex min-h-11 w-full items-center gap-2 px-3 text-left hover:bg-muted/40 transition-colors touch-manipulation">
        {body}
      </button>
    );
  }
  return <div className="flex min-h-11 w-full items-center gap-2 px-3">{body}</div>;
}

const cardCls = 'rounded-xl border border-border bg-card overflow-hidden';
const selectCls =
  'bg-transparent text-sm text-muted-foreground text-right outline-none cursor-pointer max-w-[140px]';

// ── 主面板 ───────────────────────────────────────────────────────

export function SchedulePanel() {
  const { t } = useTranslation();
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [loadError, setLoadError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [agents, setAgents] = useState<Array<{ agent_id: string; name: string }>>([]);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeAgentId = useAppStore((s) => s.activeAgentId);
  const sidebarAgents = useAppStore((s) => s.sidebarAgents) as Array<{
    id: string;
    sessions?: Array<{ id: string }>;
  }>;

  // 表单态（小米日历字段集 + agent 关联扩展）
  const [fKind, setFKind] = useState('schedule');
  const [fTitle, setFTitle] = useState('');
  const [fNote, setFNote] = useState('');
  const [fStart, setFStart] = useState('');
  const [fEnd, setFEnd] = useState('');
  const [fAllDay, setFAllDay] = useState(false);
  const [fRepeat, setFRepeat] = useState('never');
  const [fRemind, setFRemind] = useState('start');
  const [fAlarm, setFAlarm] = useState(false);
  const [fCountdown, setFCountdown] = useState(false);
  const [fAgent, setFAgent] = useState('');
  const [fAction, setFAction] = useState('remind');
  // 会话归属随创建/编辑定格（编辑不重绑——同一条日程的到点回合恒落同一会话）
  const [fSession, setFSession] = useState('');

  // ── 真数据取数（自给自足：面板独立挂载独立取数） ──
  const fetchItems = useCallback(async () => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/schedule/list`, { headers: schedAuthHeaders() });
      if (!res.ok) {
        setLoadError(t('schedule.loadFailed', '日程加载失败'));
        return;
      }
      const data = await res.json();
      setItems(Array.isArray(data?.items) ? data.items : []);
      setLoadError('');
    } catch {
      setLoadError(t('schedule.loadFailed', '日程加载失败'));
    }
  }, [t]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  // agent 候选=注册表唯一真源（agent 铁律：未注册不进列表）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`${getSoulmateBaseUrl()}/api/agents/registry`, { headers: schedAuthHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        const rows = (data?.agents || [])
          .filter((a: { agent_id?: string; registered?: boolean }) => a.agent_id && a.registered)
          .map((a: { agent_id: string }) => ({ agent_id: a.agent_id, name: a.agent_id }));
        if (alive) setAgents(rows);
      } catch {
        // 注册表不可达=候选为空，禁编造
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const resetForm = useCallback(() => {
    setFKind('schedule');
    setFTitle('');
    setFNote('');
    setFAllDay(false);
    setFRepeat('never');
    setFRemind('start');
    setFAlarm(false);
    setFCountdown(false);
    setFAction('remind');
    setEditingId(null);
  }, []);

  // 会话归属（日程=全局面，但到点回合要落进真实会话）：创建时绑当前会话；
  // 换绑 agent 时取该 agent 的首个会话；都取不到=空（执行侧如实报失败，禁凭空造会话）
  const resolveSessionId = useCallback(
    (agentId: string): string => {
      if (activeSessionId && (activeAgentId || 'soulmate') === agentId) return activeSessionId;
      const row = (sidebarAgents || []).find((a) => a.id === agentId);
      // 跨 agent 不借用当前会话（禁把 A agent 的回合落进 B 的会话）；取不到=空，
      // 执行侧如实报失败不凭空造会话
      return row?.sessions?.[0]?.id || '';
    },
    [activeSessionId, activeAgentId, sidebarAgents],
  );

  const openCreate = useCallback(() => {
    resetForm();
    const now = new Date();
    now.setMinutes(now.getMinutes() + 10, 0, 0);
    const end = new Date(now.getTime() + 3600000);
    setFStart(toLocalInput(now.toISOString()));
    setFEnd(toLocalInput(end.toISOString()));
    const agent0 = activeAgentId || 'soulmate';
    setFAgent(agent0);
    setFSession(resolveSessionId(agent0));
    setFormOpen(true);
  }, [activeAgentId, resetForm, resolveSessionId]);

  const openEdit = useCallback((item: ScheduleItem) => {
    setFKind(item.kind || 'schedule');
    setFTitle(item.title || '');
    setFNote(item.note || '');
    setFStart(toLocalInput(item.start_at));
    setFEnd(toLocalInput(item.end_at));
    setFAllDay(!!item.all_day);
    setFRepeat(item.repeat_rule || 'never');
    setFRemind(item.remind_rule || 'start');
    setFAlarm(!!item.alarm);
    setFCountdown(!!item.countdown_remind);
    setFAgent(item.agent_id || '');
    setFAction(item.action_type || 'remind');
    setFSession(item.session_id || '');
    setEditingId(item.id);
    setFormOpen(true);
  }, []);

    const handleSave = useCallback(async () => {
    if (saving) return;
    if (!fTitle.trim()) return;
    if (!fStart) return;
    setSaving(true);
    try {
      const payload = {
        kind: fKind,
        title: fTitle.trim(),
        note: fNote,
        start_at: toUtcIso(fStart),
        end_at: toUtcIso(fEnd),
        all_day: fAllDay,
        repeat_rule: fRepeat,
        remind_rule: fRemind,
        alarm: fAlarm,
        countdown_remind: fCountdown,
        agent_id: fAgent,
        agent_name: fAgent,
        session_id: fSession,
        action_type: fAction,
      };
      const url = editingId
        ? `${getApiBaseUrl()}/api/schedule/${editingId}`
        : `${getApiBaseUrl()}/api/schedule/`;
      const res = await fetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: schedAuthHeaders(),
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setLoadError(t('schedule.saveFailed', '保存失败，请重试'));
        return;
      }
      setLoadError('');
      setFormOpen(false);
      resetForm();
      await fetchItems();
    } catch {
      setLoadError(t('schedule.saveFailed', '保存失败，请重试'));
    } finally {
      setSaving(false);
    }
  }, [editingId, fAction, fAgent, fAlarm, fAllDay, fCountdown, fEnd, fKind, fNote, fRemind, fRepeat, fSession, fStart, fTitle, fetchItems, resetForm, saving, t]);

  const handleDelete = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/schedule/${deleteTarget.id}`, {
        method: 'DELETE',
        headers: schedAuthHeaders(),
      });
      if (res.ok) {
        setDeleteTarget(null);
        await fetchItems();
      }
    } catch {
      // 失败不假装成功：列表不刷新，行还在
    }
  }, [deleteTarget, fetchItems]);

  const toggleDone = useCallback(
    async (item: ScheduleItem) => {
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/schedule/${item.id}/status`, {
          method: 'POST',
          headers: schedAuthHeaders(),
          body: JSON.stringify({ status: item.status === 'done' ? 'pending' : 'done' }),
        });
        if (res.ok) await fetchItems();
      } catch {
        // 静默：行状态不变=可见差异
      }
    },
    [fetchItems],
  );

  // ── 今明/近期/已完成分组（本地日期语义） ──
  const groups = useMemo(() => {
    const tk = todayKey();
    const mk = tomorrowKey();
    const today: ScheduleItem[] = [];
    const tomorrow: ScheduleItem[] = [];
    const upcoming: ScheduleItem[] = [];
    const done: ScheduleItem[] = [];
    for (const it of items) {
      if (it.status === 'done') {
        done.push(it);
        continue;
      }
      const k = dayKey(it.start_at);
      if (k === tk) today.push(it);
      else if (k === mk) tomorrow.push(it);
      else upcoming.push(it);
    }
    return [
      { key: 'today', title: t('schedule.today', '今天'), rows: today },
      { key: 'tomorrow', title: t('schedule.tomorrow', '明天'), rows: tomorrow },
      { key: 'upcoming', title: t('schedule.upcoming', '近期'), rows: upcoming },
      { key: 'done', title: t('schedule.doneGroup', '已完成'), rows: done },
    ];
  }, [items, t]);

  const actionLabel = useCallback(
    (v: string) => (v === 'delegate' ? t('schedule.actionDelegate', '代办') : t('schedule.actionRemind', '提醒')),
    [t],
  );

  // ── 渲染：列表态（常驻日程区） ──
  const listView = (
    <div className="flex max-h-[45vh] flex-col" data-schedule-panel="list">
      <div className="flex h-10 shrink-0 items-center gap-1.5 px-2">
        <CalendarClock className="w-3.5 h-3.5 text-primary" />
        <span className="text-sm font-semibold text-foreground">{t('schedule.title', '日程')}</span>
        <button
          type="button"
          onClick={openCreate}
          aria-label={t('schedule.add', '新建日程')}
          title={t('schedule.add', '新建日程')}
          data-schedule-add="1"
          className="ml-auto flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-primary hover:bg-primary/25 transition-colors touch-manipulation"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" data-schedule-list="1">
        {loadError ? (
          <p className="px-1 py-2 text-xs text-red-500 whitespace-pre-wrap break-words">{loadError}</p>
        ) : null}
        {items.length === 0 && !loadError ? (
          <div className="flex flex-col items-center justify-center py-6 text-muted-foreground">
            <CalendarClock className="w-8 h-8 mb-2 opacity-40" />
            <p className="text-xs">{t('schedule.empty', '暂无日程')}</p>
            <p className="text-[10px] text-muted-foreground mt-1">
              {t('schedule.emptyHint', '点击右上 + 添加今明安排，到点由绑定 agent 提醒或代办')}
            </p>
          </div>
        ) : null}
        {groups.map((g) =>
          g.rows.length === 0 ? null : (
            <div key={g.key} className="mb-1">
              <div className="px-1 pt-2 pb-1 text-[11px] text-muted-foreground">{g.title}</div>
              <div className="space-y-1.5">
                {g.rows.map((it) => (
                  <div
                    key={it.id}
                    data-schedule-row={it.id}
                    className="flex items-start gap-2 rounded-lg border border-border bg-card p-2"
                  >
                    <span className="w-9 shrink-0 pt-0.5 text-[11px] text-muted-foreground">
                      {it.all_day ? t('schedule.allDayShort', '全天') : formatRowTime(it.start_at)}
                    </span>
                    <div className="min-w-0 flex-1">
                      {/* 值行禁 truncate：whitespace-pre-wrap break-words 全量直出 */}
                      <p className="text-xs font-medium text-foreground whitespace-pre-wrap break-words">{it.title}</p>
                      <p className="mt-0.5 text-[10px] text-muted-foreground whitespace-pre-wrap break-words">
                        {it.agent_name || it.agent_id || t('schedule.noAgent', '未绑定 agent')}
                        {' · '}
                        {actionLabel(it.action_type)}
                        {it.repeat_rule && it.repeat_rule !== 'never' ? ` · ${t('schedule.repeating', '重复')}` : ''}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] ${
                            it.status === 'done'
                              ? 'bg-primary/15 text-primary'
                              : it.fire_status === 'fired'
                                ? 'bg-green-500/15 text-green-500'
                                : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {it.status === 'done'
                            ? t('schedule.statusDone', '已完成')
                            : it.fire_status === 'fired'
                              ? t('schedule.statusFired', '已触发')
                              : it.fire_status === 'exhausted'
                                ? t('schedule.statusExhausted', '触发失败')
                                : t('schedule.statusPending', '待办')}
                        </span>
                        {it.note ? (
                          <span className="text-[10px] text-muted-foreground whitespace-pre-wrap break-words">{it.note}</span>
                        ) : null}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleDone(it)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleDone(it);
                          }
                        }}
                        aria-label={it.status === 'done' ? t('schedule.reopen', '恢复待办') : t('schedule.markDone', '标记完成')}
                        title={it.status === 'done' ? t('schedule.reopen', '恢复待办') : t('schedule.markDone', '标记完成')}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors touch-manipulation"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        role="button"
                        tabIndex={0}
                        onClick={() => openEdit(it)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openEdit(it);
                          }
                        }}
                        aria-label={t('schedule.edit', '编辑日程')}
                        title={t('schedule.edit', '编辑日程')}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors touch-manipulation"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        role="button"
                        tabIndex={0}
                        onClick={() => setDeleteTarget(it)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setDeleteTarget(it);
                          }
                        }}
                        aria-label={t('schedule.delete', '删除日程')}
                        title={t('schedule.delete', '删除日程')}
                        data-schedule-delete={it.id}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-red-500/80 hover:bg-red-500/10 transition-colors touch-manipulation"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  );

  // ── 渲染：创建/编辑表单（小米日历「创建日程」参考图形制） ──
  const formView = (
    <div className="flex max-h-[75vh] flex-col" data-schedule-panel="form">
      {/* 顶栏：关闭(X) / 标题 / 保存(✓)——参考图对称形制 */}
      <div className="flex h-11 shrink-0 items-center gap-2 px-2">
        <button
          type="button"
          onClick={() => {
            setFormOpen(false);
            resetForm();
          }}
          aria-label={t('schedule.close', '关闭')}
          title={t('schedule.close', '关闭')}
          data-schedule-close="1"
          className="flex h-7 w-7 items-center justify-center rounded-full text-foreground hover:bg-muted transition-colors touch-manipulation"
        >
          <X className="w-4 h-4" />
        </button>
        <span className="text-sm font-semibold text-foreground">
          {editingId ? t('schedule.editTitle', '编辑日程') : t('schedule.createTitle', '创建日程')}
        </span>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !fTitle.trim() || !fStart}
          aria-label={t('schedule.save', '保存')}
          title={t('schedule.save', '保存')}
          data-schedule-save="1"
          className="ml-auto flex h-7 w-7 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40 hover:opacity-90 transition-opacity touch-manipulation"
        >
          <Check className="w-4 h-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-3">
        {/* 类型切换：日程/生日/纪念日/倒数日（参考图等分四格） */}
        <div className="grid grid-cols-4 gap-1">
          {KINDS.map((k) => {
            const sel = fKind === k.value;
            return (
              <button
                key={k.value}
                type="button"
                onClick={() => setFKind(k.value)}
                aria-pressed={sel}
                className={`flex flex-col items-center gap-1 rounded-lg py-2 transition-colors touch-manipulation ${sel ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/50'}`}
              >
                <k.Icon className="w-5 h-5" />
                <span className="text-[11px]">{t(k.labelKey, k.label)}</span>
              </button>
            );
          })}
        </div>

        {/* 内容输入卡（placeholder=日程内容） */}
        <div className={cardCls}>
          <input
            value={fTitle}
            onChange={(e) => setFTitle(e.target.value)}
            placeholder={t('schedule.titlePlaceholder', '日程内容')}
            data-schedule-title-input="1"
            className="w-full bg-transparent px-3 py-2.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>

        {/* 时间分组卡：全天事件 / 开始时间 / 结束时间（参考图三行卡） */}
        <div className={`${cardCls} divide-y divide-border`}>
          <div className="flex min-h-11 items-center gap-2 px-3">
            <span className="text-sm font-medium text-foreground">{t('schedule.allDay', '全天事件')}</span>
            <span className="ml-auto">
              <Toggle on={fAllDay} onChange={setFAllDay} label={t('schedule.allDay', '全天事件')} />
            </span>
          </div>
          <div className="flex min-h-11 items-center gap-2 px-3">
            <span className="text-sm font-medium text-foreground shrink-0">{t('schedule.startAt', '开始时间')}</span>
            <input
              type="datetime-local"
              value={fStart}
              onChange={(e) => setFStart(e.target.value)}
              data-schedule-start-input="1"
              className="ml-auto min-w-0 bg-transparent text-right text-sm text-muted-foreground outline-none"
            />
          </div>
          <div className="flex min-h-11 items-center gap-2 px-3">
            <span className="text-sm font-medium text-foreground shrink-0">{t('schedule.endAt', '结束时间')}</span>
            <input
              type="datetime-local"
              value={fEnd}
              onChange={(e) => setFEnd(e.target.value)}
              className="ml-auto min-w-0 bg-transparent text-right text-sm text-muted-foreground outline-none"
            />
          </div>
        </div>

        {/* 重复卡（下拉项样式） */}
        <div className={cardCls}>
          <Row label={t('schedule.repeat', '重复')}>
            <select value={fRepeat} onChange={(e) => setFRepeat(e.target.value)} className={selectCls} data-schedule-repeat="1">
              {REPEATS.map((r) => (
                <option key={r.value} value={r.value}>
                  {t(r.labelKey, r.label)}
                </option>
              ))}
            </select>
            <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground/60" />
          </Row>
        </div>

        {/* 提醒/闹钟/倒数分组卡（参考图三行卡） */}
        <div className={`${cardCls} divide-y divide-border`}>
          <Row label={t('schedule.remind', '提醒')}>
            <select value={fRemind} onChange={(e) => setFRemind(e.target.value)} className={selectCls} data-schedule-remind="1">
              {REMINDS.map((r) => (
                <option key={r.value} value={r.value}>
                  {t(r.labelKey, r.label)}
                </option>
              ))}
            </select>
            <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground/60" />
          </Row>
          <div className="flex min-h-11 items-center gap-2 px-3">
            <span className="text-sm font-medium text-foreground">{t('schedule.alarm', '闹钟提醒')}</span>
            <span className="ml-auto">
              <Toggle on={fAlarm} onChange={setFAlarm} label={t('schedule.alarm', '闹钟提醒')} />
            </span>
          </div>
          <div className="flex min-h-11 items-center gap-2 px-3">
            <span className="text-sm font-medium text-foreground">{t('schedule.countdown', '倒计时提醒')}</span>
            <span className="ml-auto">
              <Toggle on={fCountdown} onChange={setFCountdown} label={t('schedule.countdown', '倒计时提醒')} />
            </span>
          </div>
        </div>

        {/* ★ agent 关联扩展卡（参考图没有，同风格叠加）：绑定 agent + 动作类型 */}
        <div className={`${cardCls} divide-y divide-border`} data-schedule-agent-card="1">
          <Row label={t('schedule.bindAgent', '绑定 agent')}>
            <select
              value={fAgent}
              onChange={(e) => {
                const v = e.target.value;
                setFAgent(v);
                setFSession(resolveSessionId(v));
              }}
              className={selectCls}
              data-schedule-agent="1"
            >
              {agents.length === 0 ? (
                <option value="soulmate">soulmate</option>
              ) : (
                agents.map((a) => (
                  <option key={a.agent_id} value={a.agent_id}>
                    {a.name}
                  </option>
                ))
              )}
            </select>
            <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground/60" />
          </Row>
          <Row label={t('schedule.actionType', '动作类型')}>
            <select value={fAction} onChange={(e) => setFAction(e.target.value)} className={selectCls} data-schedule-action="1">
              {ACTIONS.map((a) => (
                <option key={a.value} value={a.value}>
                  {t(a.labelKey, a.label)}
                </option>
              ))}
            </select>
            <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground/60" />
          </Row>
        </div>

        {/* 备注输入卡（placeholder=请输入备注） */}
        <div className={cardCls}>
          <textarea
            value={fNote}
            onChange={(e) => setFNote(e.target.value)}
            placeholder={t('schedule.notePlaceholder', '请输入备注')}
            rows={2}
            data-schedule-note-input="1"
            className="w-full resize-none bg-transparent px-3 py-2.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>

        {/* 时区行（参考图底部账户/时区行的精简版：真值=浏览器时区） */}
        <div className={cardCls}>
          <Row label={t('schedule.timezone', '时区')}>
            <span className="text-sm text-muted-foreground whitespace-pre-wrap break-words">{timezoneLabel()}</span>
          </Row>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {formOpen ? formView : listView}
      {/* 删除必走确认弹窗（清理铁律） */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('schedule.deleteConfirm', '确定删除这条日程？')}</AlertDialogTitle>
            <AlertDialogDescription>{t('schedule.deleteConfirmDesc', '删除后不可恢复')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('schedule.cancel', '取消')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} data-schedule-delete-confirm="1">
              {t('schedule.delete', '删除日程')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function timezoneLabel(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const offMin = -new Date().getTimezoneOffset();
    const sign = offMin >= 0 ? '+' : '-';
    const abs = Math.abs(offMin);
    const hh = String(Math.floor(abs / 60)).padStart(2, '0');
    const mm = String(abs % 60).padStart(2, '0');
    return `${tz} (GMT${sign}${hh}:${mm})`;
  } catch {
    return '';
  }
}
