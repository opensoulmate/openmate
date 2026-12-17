'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Clock, Play, Pause, Trash2, Loader2, Plus, X, Zap, CheckCircle, XCircle, Pencil, Copy } from 'lucide-react';
import { getApiBaseUrl } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';
import { useRouter } from 'next/navigation';
import { PageLayout } from '@/components/page-layout';
import { LeftPanel } from '@/components/left-panel';
import { MenuRow, RightPanel } from '@opensoulmate/openface';
import { useAppStore } from '@/stores/app-store';
import { ClockFace } from './clock-face';
import { CronCalendar, filterJobsByDate } from './cron-calendar';
import { WeekSchedule } from './week-schedule';
import { YearView, MonthView } from './calendar-views';
import { BlueprintStrip, initialBlueprintValues, type CronBlueprint } from './blueprints';
import { DeliverCheckboxes, type DeliverChannel } from './deliver-checkboxes';
import { CatchUpField, catchUpChoice, catchUpValue, type CatchUpChoice } from './catch-up-field';

const getApiUrl = () => getApiBaseUrl();

interface CronJob {
  id: string;
  job_id: string;
  name: string;
  schedule: string;
  status: 'active' | 'paused';
  next_run?: string;
  last_run?: string;
  deliver?: string;
  prompt?: string;
  agent?: string;
  // 详情接口 /api/cron/{id} 附加字段（rightpanel 详情面板用）
  created_at?: string;
  run_count?: number;
  last_error?: string;
  model?: string;
  provider?: string;
  // 漏跑补发（借鉴清单第 7 件②）：true=补发一次 / false=跳过 / null=跟随默认
  catch_up?: boolean | null;
}

async function apiRequest(path: string, method = 'GET', body?: unknown) {
  const token = localStorage.getItem('openmate-token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${getApiUrl()}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json();
}

function formatDuration(ms?: number): string {
  if (!ms) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function formatTime(iso?: string): string {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('zh-CN', { fractionalSecondDigits: 3 });
}

export function CronClient() {
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createSchedule, setCreateSchedule] = useState('30m');
  const [createPrompt, setCreatePrompt] = useState('');
  const [createDeliver, setCreateDeliver] = useState('');
  const [createCatchUp, setCreateCatchUp] = useState<CatchUpChoice>('default');
  const [createSkills, setCreateSkills] = useState<string[]>([]);
  const [activeBlueprint, setActiveBlueprint] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  // 蓝图目录 + 投递渠道（后端真源，借鉴清单第 7 件①③）：挂载各拉一次
  const [blueprints, setBlueprints] = useState<CronBlueprint[]>([]);
  const [channels, setChannels] = useState<DeliverChannel[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const d = await apiRequest('/api/cron/blueprints');
        setBlueprints(d.blueprints || []);
      } catch (e) { console.error('Failed to load cron blueprints:', e); }
      try {
        const d = await apiRequest('/api/cron/deliver-targets');
        setChannels(d.channels || []);
      } catch (e) { console.error('Failed to load deliver targets:', e); }
    })();
  }, []);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  // 「更多」=任务周期筛选（全部/按年/按月/按周/按日，用户令 2026-11-22）：按 schedule 粒度过滤左侧任务列表
  const [periodFilter, setPeriodFilter] = useState<'all' | 'year' | 'month' | 'week' | 'day'>('all');
  const schedulePeriod = (s: string): 'year' | 'month' | 'week' | 'day' => {
    const t = (s || '').trim().toLowerCase();
    if (t.startsWith('@year') || t.startsWith('@annu')) return 'year';
    if (t.startsWith('@month')) return 'month';
    if (t.startsWith('@week')) return 'week';
    const parts = t.split(/\s+/);
    if (parts.length >= 5) {
      const [, , dom, mon, dow] = parts;
      if (mon !== '*') return 'year';   // 指定月份=年周期（如 0 0 1 1 *）
      if (dom !== '*') return 'month';  // 指定日=月周期（如 0 0 1 * *）
      if (dow !== '*') return 'week';   // 指定周几=周周期（如 0 0 * * 1）
    }
    return 'day';
  };
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [viewMode, setViewMode] = useState<'year' | 'month' | 'week' | 'day'>('week');
  const { t } = useTranslation();
  const router = useRouter();
  const setPageSidebar = useAppStore((s) => s.setPageSidebar);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest('/api/cron/list');
      setJobs(data.jobs || []);
    } catch (e) { console.error('Failed to load cron jobs:', e); }
    setLoading(false);
  }, []);

  useEffect(() => { loadJobs(); }, [loadJobs]);

  const [actionNote, setActionNote] = useState<string>('');
  // 编辑态（2026-12-05 用户令「应该有编辑按钮」）：面板内表单，保存走 PATCH
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editSchedule, setEditSchedule] = useState('');
  const [editPrompt, setEditPrompt] = useState('');
  const [editDeliver, setEditDeliver] = useState('');
  const [editCatchUp, setEditCatchUp] = useState<CatchUpChoice>('default');
  const [saving, setSaving] = useState(false);
  const handleAction = async (jobId: string, action: 'pause' | 'resume' | 'run' | 'delete') => {
    setActionLoading(jobId + action);
    setActionNote('');
    try {
      if (action === 'delete') {
        await apiRequest(`/api/cron/${jobId}`, 'DELETE');
        if (selectedJobId === jobId) setSelectedJobId(null);
      } else {
        const resp = await apiRequest(`/api/cron/${jobId}/${action}`, 'POST');
        // 可见反馈=回显服务端真话（如「任务已暂停，继续后才能运行」），禁静默吞
        const note = resp && (resp.output || resp.message)
          ? String(resp.output || resp.message)
          : (action === 'run' ? '已触发运行' : action === 'pause' ? '已暂停' : '已继续');
        setActionNote(note);
      }
      await loadJobs();
      // 动作后刷新运行历史与详情（面板数据自给自足）
      try {
        const h = await apiRequest(`/api/cron/${jobId}/history`);
        setRunHistory((prev) => ({ ...prev, [jobId]: (h.runs || h.history || []) }));
      } catch { /* 历史端点缺省不阻塞 */ }
      try {
        const d = await apiRequest(`/api/cron/${jobId}`);
        setJobDetails((prev) => ({ ...prev, [jobId]: d }));
      } catch { /* 详情刷新失败不阻塞 */ }
    } catch (e) {
      console.error(`Failed to ${action} job:`, e);
      setActionNote('操作失败：' + (e instanceof Error ? e.message : String(e)));
    }
    setActionLoading(null);
  };

  // 编辑保存（hermes cron edit 校验内置）：只传改了的字段
  const handleSaveEdit = async () => {
    if (!selectedJobId) return;
    setSaving(true);
    setActionNote('');
    try {
      const body: Record<string, unknown> = {};
      if (editName.trim() && editName.trim() !== (selectedJob?.name || '')) body.name = editName.trim();
      if (editSchedule.trim() && editSchedule.trim() !== selectedJob?.schedule) body.schedule = editSchedule.trim();
      if (editPrompt !== (selectedJob?.prompt || '')) body.prompt = editPrompt;
      if (editDeliver !== (selectedJob?.deliver || '')) body.deliver = editDeliver;
      // 漏跑补发：只传 true/false（null=跟随默认不可经 CLI 清除，选项已置灰）
      const origCatchUp = catchUpChoice(
        jobDetail?.catch_up !== undefined ? jobDetail?.catch_up : selectedJob?.catch_up,
      );
      if (editCatchUp !== origCatchUp && editCatchUp !== 'default') body.catch_up = catchUpValue(editCatchUp);
      if (!Object.keys(body).length) {
        setActionNote('没有改动');
        setSaving(false);
        return;
      }
      const resp = await apiRequest(`/api/cron/${selectedJobId}`, 'PATCH', body);
      setActionNote(resp?.output ? String(resp.output) : '已保存');
      await loadJobs();
      try {
        const d = await apiRequest(`/api/cron/${selectedJobId}`);
        setJobDetails((prev) => ({ ...prev, [selectedJobId]: d }));
      } catch { /* 刷新失败不阻塞 */ }
      setEditing(false);
    } catch (e) {
      setActionNote('保存失败：' + (e instanceof Error ? e.message : String(e)));
    }
    setSaving(false);
  };

  const handleCreate = async () => {
    if (!createSchedule.trim()) return;
    setCreating(true);
    setCreateError('');
    try {
      await apiRequest('/api/cron/create', 'POST', {
        schedule: createSchedule.trim(),
        prompt: createPrompt.trim(),
        name: createName.trim(),
        deliver: createDeliver.trim(),
        catch_up: catchUpValue(createCatchUp),
        skill: createSkills,
      });
      setShowCreate(false);
      setCreateName(''); setCreateSchedule('30m'); setCreatePrompt(''); setCreateDeliver('');
      setCreateCatchUp('default'); setCreateSkills([]); setActiveBlueprint(null);
      await loadJobs();
    } catch (e: unknown) {
      setCreateError(e instanceof Error ? e.message : 'Failed to create job');
    }
    setCreating(false);
  };

  // 蓝图预填（借鉴清单第 7 件①）：点选模板填表单（可继续改），空白=从头填
  const applyBlueprint = (bp: CronBlueprint) => {
    const v = initialBlueprintValues(bp);
    if (v.name !== undefined) setCreateName(v.name);
    if (v.schedule !== undefined) setCreateSchedule(v.schedule);
    if (v.prompt !== undefined) setCreatePrompt(v.prompt);
    if (v.deliver !== undefined) setCreateDeliver(v.deliver);
    setCreateCatchUp(catchUpChoice(v.catch_up));
    setCreateSkills(v.skills ? [...v.skills] : []);
    setActiveBlueprint(bp.key);
    setCreateError('');
  };
  const applyBlankBlueprint = () => {
    setCreateName(''); setCreateSchedule('30m'); setCreatePrompt(''); setCreateDeliver('');
    setCreateCatchUp('default'); setCreateSkills([]); setActiveBlueprint(null);
    setCreateError('');
  };

  const activeCount = useMemo(() => jobs.filter(j => j.status === 'active').length, [jobs]);
  const pausedCount = useMemo(() => jobs.filter(j => j.status === 'paused').length, [jobs]);

  // Group jobs by status for sidebar
  const groupedJobs = useMemo(() => {
    const active = jobs.filter(j => j.status === 'active');
    const paused = jobs.filter(j => j.status === 'paused');
    return { active, paused };
  }, [jobs]);

  // Register sidebar content
  useEffect(() => {
    setPageSidebar(
      <LeftPanel
        items={periodFilter === 'all' ? jobs : jobs.filter(j => schedulePeriod(j.schedule) === periodFilter)}
        moreItems={[
          { key: 'p-all', label: '全部', selected: periodFilter === 'all', onClick: () => setPeriodFilter('all') },
          { key: 'p-year', label: '按年', selected: periodFilter === 'year', onClick: () => setPeriodFilter('year') },
          { key: 'p-month', label: '按月', selected: periodFilter === 'month', onClick: () => setPeriodFilter('month') },
          { key: 'p-week', label: '按周', selected: periodFilter === 'week', onClick: () => setPeriodFilter('week') },
          { key: 'p-day', label: '按日', selected: periodFilter === 'day', onClick: () => setPeriodFilter('day') },
        ]}
        filter={(job, q) => {
          const jobId = job.job_id || job.id;
          const name = job.name || jobId;
          return name.toLowerCase().includes(q) || job.schedule.toLowerCase().includes(q);
        }}
        renderItem={(job) => {
          const jobId = job.job_id || job.id;
          const isActive = job.status === 'active';
          return (
            <MenuRow
              key={jobId}
              label={<span>{job.name || jobId}</span>}
              sub={<span className="font-mono">{job.schedule}</span>}
              selected={selectedJobId === jobId}
              onClick={() => setSelectedJobId(jobId)}
              actions={
                <>
                  <span className={cn('h-2 w-2 rounded-full shrink-0', isActive ? 'bg-green-500' : 'bg-amber-500')} />
                  {/* 行动作钮=span[role=button]（MenuRow 行本体是 button，禁嵌套 button） */}
                  <span
                    role="button"
                    tabIndex={0}
                    title={isActive ? '暂停' : '继续'}
                    onClick={(e) => { e.stopPropagation(); handleAction(jobId, isActive ? 'pause' : 'resume'); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleAction(jobId, isActive ? 'pause' : 'resume'); } }}
                    className={cn('cursor-pointer rounded p-1 hover:bg-muted shrink-0', isActive ? 'text-amber-500' : 'text-green-500')}
                  >
                    {isActive ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    title="立即运行"
                    onClick={(e) => { e.stopPropagation(); handleAction(jobId, 'run'); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleAction(jobId, 'run'); } }}
                    className="cursor-pointer rounded p-1 hover:bg-muted text-primary shrink-0"
                  >
                    <Zap className="w-3 h-3" />
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    title="删除"
                    onClick={(e) => { e.stopPropagation(); handleAction(jobId, 'delete'); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleAction(jobId, 'delete'); } }}
                    className="cursor-pointer rounded p-1 hover:bg-muted text-destructive shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </span>
                </>
              }
            />
          );
        }}
        addItems={[{ key: 'new-job', label: t('cron.newJob', '新建任务'), icon: <Plus className="w-3.5 h-3.5" />, onClick: () => setShowCreate(true) }]}
        placeholder={t('cron.searchPlaceholder', '搜索任务...')}
        emptyState={
          <div className="px-2 py-8 text-center text-muted-foreground/50">
            <Clock className="w-8 h-8 mx-auto mb-1.5" />
            <p className="text-xs">{t('cron.noJobs', 'No cron jobs found')}</p>
          </div>
        }
      />
    );
    return () => setPageSidebar(null);
  }, [jobs, selectedJobId, t, setPageSidebar, periodFilter]);

  // 任务详情=整页 /cron/[id]（入口点击 router.push 路由，2026-11-19 根修）保留；
  // 2026-11-21 标准三区归位：selectedJobId 同时驱动页内 detail 右列（workspace prop=页面自身右列，
  // 非旧全局 workspace 通道）摘要展示，整页详情入口不变。

  // 详情+运行历史自拉（容器自给自足铁律）：选中即取，换选中随动；类型=历史 API 真形状
  type RunEntry = { id: string; started_at: string; finished_at?: string; status: string; error?: string; output?: string; duration_ms?: number };
  const [jobDetails, setJobDetails] = useState<Record<string, CronJob>>({});
  const [runHistory, setRunHistory] = useState<Record<string, RunEntry[]>>({});
  useEffect(() => {
    if (!selectedJobId) return;
    let alive = true;
    (async () => {
      try {
        const d = await apiRequest(`/api/cron/${selectedJobId}`);
        if (alive) setJobDetails((prev) => ({ ...prev, [selectedJobId]: d }));
      } catch { /* 详情接口异常不阻面板（列表字段已可显示） */ }
      try {
        const h = await apiRequest(`/api/cron/${selectedJobId}/history`);
        if (alive) setRunHistory((prev) => ({ ...prev, [selectedJobId]: (h.runs || h.history || []) }));
      } catch { /* 历史端点缺省=空态「暂无运行记录」 */ }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJobId]);

  /* ── rightpanel 详情面板（2026-12-05 用户令：原整页详情的全部内容都进面板
     + 编辑按钮）——id+复制/计划规则+人话/全字段/提示词/上次错误/操作/编辑表单/
     运行历史（含 run id 与输出），一个不落 ── */
  const selectedJob = jobs.find(j => (j.job_id || j.id) === selectedJobId) || null;
  const jobDetail = selectedJobId ? jobDetails[selectedJobId] : null;
  const runs = selectedJobId ? (runHistory[selectedJobId] || []) : [];
  const actId = selectedJob ? (selectedJob.job_id || selectedJob.id) : '';
  const actBtnCls = "flex items-center gap-1.5 min-h-8 rounded-lg border border-border bg-transparent px-3 text-sm font-medium text-foreground hover:bg-muted transition-colors whitespace-nowrap shrink-0 touch-manipulation disabled:opacity-50";
  const fieldRow = (label: string, value: string) => (
    <div key={label} className="flex items-start justify-between text-xs gap-2">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-right break-all">{value}</span>
    </div>
  );
  // 计划规则人话（整页详情 formatSchedule 同款语义）
  const scheduleHuman = (sch: string): string => {
    const t = (sch || '').trim().toLowerCase();
    if (t.startsWith('every ')) return '每 ' + sch.trim().slice(6);
    if (t.startsWith('once at')) return '一次性：' + sch.trim().slice(7).trim();
    if (sch.includes(' * * *')) return 'cron 表达式';
    return '';
  };
  // 投递渠道产品语言（渠道清单=后端真源；清单外 token 如实显示原值）
  const deliverLabel = (d?: string): string => {
    if (!d) return '—';
    return d.split(',').map((tok) => {
      const id = tok.trim();
      if (!id) return '';
      const ch = channels.find((c) => c.id === id);
      return ch ? ch.label : id;
    }).filter(Boolean).join(' + ');
  };
  const catchUpLabel = (v: boolean | null | undefined): string =>
    v === true ? '开启（错过自动补发一次）' : v === false ? '跳过（错过记 missed）' : '跟随默认';
  const pageDetail = selectedJob ? (
    <RightPanel
      title={selectedJob.name || (selectedJob.job_id || selectedJob.id)}
      subtitle={selectedJob.schedule}
      icon={<Clock className="w-4 h-4 text-primary" />}
      badge={selectedJob.status === 'active' ? '启用' : '已暂停'}
      
    >
      <div className="space-y-3 p-3">
        {/* ID 行 + 复制（整页详情同款） */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-muted-foreground font-mono truncate">{actId}</span>
          <button
            onClick={() => navigator.clipboard.writeText(actId)}
            className="flex items-center justify-center rounded-lg p-2 min-h-8 min-w-8 shrink-0 touch-manipulation transition-colors hover:bg-muted text-muted-foreground"
            title="复制 ID"
          >
            <Copy className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        </div>

        {/* 详情字段（整页 Info Cards 全量） */}
        <div className="space-y-1.5">
          {fieldRow('计划规则', selectedJob.schedule)}
          {scheduleHuman(selectedJob.schedule) ? fieldRow('周期', scheduleHuman(selectedJob.schedule)) : null}
          {(selectedJob.agent || jobDetail?.model) ? fieldRow('执行 Agent', [selectedJob.agent || jobDetail?.model, jobDetail?.provider].filter(Boolean).join(' · ')) : null}
          {selectedJob.deliver ? fieldRow('交付', deliverLabel(selectedJob.deliver || jobDetail?.deliver)) : null}
          {fieldRow('漏跑补发', catchUpLabel(jobDetail?.catch_up !== undefined ? jobDetail?.catch_up : selectedJob?.catch_up))}
          {fieldRow('下次运行', selectedJob.next_run ? new Date(selectedJob.next_run).toLocaleString('zh-CN') : '—')}
          {fieldRow('上次运行', selectedJob.last_run ? new Date(selectedJob.last_run).toLocaleString('zh-CN') : '—')}
          {jobDetail?.created_at ? fieldRow('创建于', new Date(jobDetail.created_at).toLocaleString('zh-CN')) : null}
          {jobDetail?.run_count != null ? fieldRow('累计运行', String(jobDetail.run_count)) : null}
        </div>

        {/* 提示词（整页 pre 块同款内容） */}
        {(selectedJob.prompt || jobDetail?.prompt) && (
          <div>
            <div className="text-[10px] text-muted-foreground mb-1">提示词</div>
            <pre className="text-xs whitespace-pre-wrap bg-muted/50 rounded-lg px-2 py-1.5 font-mono max-h-60 overflow-y-auto">{selectedJob.prompt || jobDetail?.prompt}</pre>
          </div>
        )}

        {/* 上次错误（整页同款） */}
        {jobDetail?.last_error && (
          <div>
            <div className="text-[10px] text-destructive mb-1">上次错误</div>
            <pre className="text-xs whitespace-pre-wrap text-destructive/80 font-mono bg-destructive/5 rounded-lg px-2 py-1.5 max-h-40 overflow-y-auto">{jobDetail.last_error}</pre>
          </div>
        )}

        {/* 操作 + 编辑（2026-12-05 用户令「应该有编辑按钮」） */}
        <div>
          <div className="text-[10px] text-muted-foreground mb-1">操作</div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                if (!editing) {
                  setEditName(selectedJob.name || '');
                  setEditSchedule(selectedJob.schedule || '');
                  setEditPrompt(selectedJob.prompt || jobDetail?.prompt || '');
                  setEditDeliver(selectedJob.deliver || jobDetail?.deliver || '');
                  setEditCatchUp(catchUpChoice(
                    jobDetail?.catch_up !== undefined ? jobDetail?.catch_up : selectedJob?.catch_up,
                  ));
                }
                setEditing(!editing);
              }}
              className={actBtnCls}
            >
              <Pencil className="w-3.5 h-3.5" /> 编辑
            </button>
            {selectedJob.status === 'active' ? (
              <button
                onClick={() => handleAction(actId, 'pause')}
                disabled={!!actionLoading}
                className={actBtnCls}
              >
                {actionLoading === actId + 'pause'
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Pause className="w-3.5 h-3.5" />}
                暂停
              </button>
            ) : (
              <button
                onClick={() => handleAction(actId, 'resume')}
                disabled={!!actionLoading}
                className={actBtnCls}
              >
                {actionLoading === actId + 'resume'
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                继续
              </button>
            )}
            <button
              onClick={() => handleAction(actId, 'run')}
              disabled={!!actionLoading}
              className={actBtnCls}
            >
              {actionLoading === actId + 'run'
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
              运行
            </button>
            <button
              onClick={() => handleAction(actId, 'delete')}
              disabled={!!actionLoading}
              className={actBtnCls}
            >
              {actionLoading === actId + 'delete'
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              删除
            </button>
          </div>
          {actionNote && (
            <div className="mt-1.5 text-[10px] text-muted-foreground whitespace-pre-wrap">{actionNote}</div>
          )}
        </div>

        {/* 编辑表单（点「编辑」展开；保存=PATCH /api/cron/{id} → hermes cron edit） */}
        {editing && (
          <div className="space-y-2 rounded-lg border border-border p-2" data-edit-form>
            <div>
              <div className="text-[10px] text-muted-foreground mb-1">名称</div>
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-md border border-border bg-muted/50 px-2 py-1 text-xs focus:border-primary/50 outline-none"
              />
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground mb-1">计划（cron 表达式 / every 30m / once at …）</div>
              <input
                value={editSchedule}
                onChange={(e) => setEditSchedule(e.target.value)}
                className="w-full rounded-md border border-border bg-muted/50 px-2 py-1 text-xs font-mono focus:border-primary/50 outline-none"
              />
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground mb-1">提示词</div>
              <textarea
                value={editPrompt}
                onChange={(e) => setEditPrompt(e.target.value)}
                rows={5}
                className="w-full rounded-md border border-border bg-muted/50 px-2 py-1 text-xs font-mono focus:border-primary/50 outline-none resize-y"
              />
            </div>
            <DeliverCheckboxes
              channels={channels}
              value={editDeliver}
              onChange={setEditDeliver}
              disabled={saving}
            />
            <CatchUpField
              value={editCatchUp}
              onChange={setEditCatchUp}
              defaultDisabled={catchUpChoice(
                jobDetail?.catch_up !== undefined ? jobDetail?.catch_up : selectedJob?.catch_up,
              ) !== 'default'}
            />
            <div className="flex items-center gap-2">
              <button
                onClick={handleSaveEdit}
                disabled={saving}
                className={actBtnCls}
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle className="w-3.5 h-3.5" />}
                保存
              </button>
              <button
                onClick={() => setEditing(false)}
                disabled={saving}
                className={actBtnCls}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* 运行历史（整页同款字段：状态+run id+耗时+时间+错误+输出） */}
        <div>
          <div className="text-[10px] text-muted-foreground mb-1">运行历史</div>
          {runs.length === 0 ? (
            <div className="text-xs text-muted-foreground/50">
              暂无运行记录
              <div className="text-[10px] mt-0.5">可点上方「运行」立即执行一次</div>
            </div>
          ) : (
            <div className="space-y-1.5">
              {runs.slice(0, 20).map((r) => (
                <div key={r.id} className="rounded-md border border-border/60 p-1.5">
                  <div className="flex items-center justify-between text-[11px] gap-2">
                    <span className="truncate">{formatTime(r.started_at)}</span>
                    <span className={cn(
                      'shrink-0 flex items-center gap-1',
                      r.status === 'success' ? 'text-green-500' : r.status === 'failed' ? 'text-destructive' : 'text-amber-500'
                    )}>
                      {r.status === 'success' ? <CheckCircle className="w-3 h-3" /> : r.status === 'failed' ? <XCircle className="w-3 h-3" /> : <Loader2 className="w-3 h-3 animate-spin" />}
                      {r.status === 'success' ? '成功' : r.status === 'failed' ? '失败' : '运行中'}
                    </span>
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    <span className="font-mono">{r.id.slice(0, 8)}</span> · 耗时 {formatDuration(r.duration_ms)}{r.finished_at ? ` · 结束 ${formatTime(r.finished_at)}` : ''}
                  </div>
                  {r.error && <div className="text-[10px] text-destructive mt-0.5 whitespace-pre-wrap">{r.error}</div>}
                  {r.output && <div className="text-[10px] text-muted-foreground mt-0.5 whitespace-pre-wrap line-clamp-3">{r.output}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </RightPanel>
  ) : null;

  // 页内右格搬进 rightpanel（2026-12-03 用户令「把那个移动进入 rightpanel」）：
  // 任务摘要=右列上下文面板（内容随主区显示），卸载即清
  useEffect(() => {
    useAppStore.getState().setPageRightPanel(pageDetail);
    return () => useAppStore.getState().setPageRightPanel(null);
  }, [pageDetail]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
      <PageLayout title="定时任务" icon={<Clock className="w-5 h-5" />}>
        
    <div className="h-full flex flex-col overflow-hidden">
      {/* View tabs + Legend */}
      <div className="flex items-center justify-between px-3 lg:px-6 pt-3 pb-2 shrink-0">
        <div className="flex items-center gap-0.5 bg-muted/50 rounded-lg p-0.5">
          {(['year', 'month', 'week', 'day'] as const).map(mode => (
            <button
              key={mode}
              onClick={() => setViewMode(mode)}
              className={cn(
                'px-3 py-1.5 rounded-md text-xs font-medium transition-colors',
                viewMode === mode
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {mode === 'year' ? '年' : mode === 'month' ? '月' : mode === 'week' ? '周' : '日'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-green-500" />
            <span className="text-[10px] text-muted-foreground">启用</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500" />
            <span className="text-[10px] text-muted-foreground">已暂停</span>
          </div>
        </div>
      </div>

      {/* View content */}
      {jobs.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
          <Clock className="w-12 h-12 mb-3 opacity-30" />
          <p className="text-sm">{t('cron.noJobs', '暂无定时任务')}</p>
        </div>
      ) : viewMode === 'week' ? (
        <div className="flex-1 min-h-0">
          <WeekSchedule jobs={jobs} selectedJobId={selectedJobId} onSelectJob={setSelectedJobId} />
        </div>
      ) : viewMode === 'month' ? (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 lg:px-6">
          <MonthView jobs={jobs} selectedJobId={selectedJobId} onSelectJob={setSelectedJobId} />
        </div>
      ) : viewMode === 'year' ? (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 lg:px-6">
          <YearView jobs={jobs} />
        </div>
      ) : (
        <div className="flex-1 min-h-0 w-full flex flex-col">
          <ClockFace jobs={jobs} selectedJobId={selectedJobId} onSelectJob={setSelectedJobId} />
        </div>
      )}

      {/* Create Dialog */}
      {showCreate && (
        <div className="mt-4 p-3 lg:p-4 rounded-xl border bg-card" data-create-dialog>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-medium flex items-center gap-2">
              <Zap className="w-4 h-4 text-primary" /> {t('cron.createNew', 'Create New Job')}
            </h3>
            <button onClick={() => { setShowCreate(false); setCreateError(''); }} className="p-1 rounded hover:bg-muted">
              <X className="w-4 h-4" />
            </button>
          </div>
          {/* 蓝图模板（借鉴清单第 7 件①）：点选预填，开箱即用 */}
          <div className="mb-3">
            <BlueprintStrip
              blueprints={blueprints}
              onPick={applyBlueprint}
              onBlank={applyBlankBlueprint}
              activeKey={activeBlueprint}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t('cron.taskNameLabel', 'Job Name')}</label>
              <input value={createName} onChange={e => setCreateName(e.target.value)}
                placeholder={t('cron.taskNamePlaceholder', 'My scheduled task')}
                className="w-full px-3 py-2 rounded-lg border bg-background text-sm outline-none focus:border-primary" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t('cron.scheduleRule', 'Schedule')} <span className="text-destructive">*</span></label>
              <input value={createSchedule} onChange={e => setCreateSchedule(e.target.value)}
                placeholder="30m / every 2h / 0 9 * * *"
                className="w-full px-3 py-2 rounded-lg border bg-background text-sm outline-none focus:border-primary" />
            </div>
          </div>
          <div className="mb-3">
            <label className="text-xs text-muted-foreground mb-1 block">{t('cron.executePrompt', 'Prompt')}</label>
            <textarea value={createPrompt} onChange={e => setCreatePrompt(e.target.value)} rows={2}
              placeholder={t('cron.promptPlaceholder', 'What should the agent do?')}
              className="w-full px-3 py-2 rounded-lg border bg-background text-sm outline-none focus:border-primary resize-none" />
          </div>
          {/* 投递渠道勾选 + 漏跑补发（借鉴清单第 7 件②③） */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
            <DeliverCheckboxes
              channels={channels}
              value={createDeliver}
              onChange={setCreateDeliver}
              disabled={creating}
            />
            <CatchUpField value={createCatchUp} onChange={setCreateCatchUp} />
          </div>
          {createSkills.length > 0 && (
            <div className="mb-3 text-[10px] text-muted-foreground" data-create-skills>
              附带技能：{createSkills.join('、')}
            </div>
          )}
          {createError && <p className="text-xs text-destructive mb-2">{createError}</p>}
          <div className="flex gap-2">
            <button onClick={handleCreate} disabled={creating || !createSchedule.trim()}
              className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1">
              {creating ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
              {t('cron.createBtn', 'Create')}
            </button>
            <button onClick={() => { setShowCreate(false); setCreateError(''); }}
              className="px-4 py-2 rounded-lg border text-sm hover:bg-muted">
              {t('cron.cancel', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  
      </PageLayout>
    );
}
