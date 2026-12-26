'use client';

import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { cn } from '@/lib/utils';
import {
  Sparkles,
  Loader2,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  Smile,
  Star,
  Paperclip,
  Check,
  Settings2,
  Brain,
  Zap,
  FileText,
  Folder,
  Link2,
  GitBranch,
  Square,
} from 'lucide-react';
import { CodeMirrorEditor } from '@/components/codemirror-editor';
import { ContextRing } from '@/components/context-ring';
import { InputModeToggle } from '@/components/input-mode-toggle';
import { HoldToTalkButton } from '@/components/hold-to-talk-button';
import { useVoiceInput } from '@/hooks/use-voice-input';
import { useAppStore } from '@/stores/app-store';
import { matchAtTail, replaceAtTail, parseAtRefs, formatContextBlocks } from '@/lib/context-ref';

// ── Types ────────────────────────────────────────────────────────

interface SmartPromptFields {
  task: string;
  role: string;
  background: string;
  constraints: string;
  format: string;
}

// ── @ 上下文引用（Hermes 借鉴清单第 5 件）：补全项与合并清单类型 ──
interface CtxSearchItem {
  kind: 'file' | 'dir' | 'url' | 'diff';
  /** 选中后写进消息的 token（@ 后部分，发送时按它提取真实内容） */
  token: string;
  label: string;
  hint: string;
}
type AtItemKind = 'mention' | 'file' | 'dir' | 'url' | 'diff';
interface AtItem {
  kind: AtItemKind;
  key: string;
  label: string;
  hint: string;
  icon?: React.ReactNode;
  data: { id: string; label: string; icon?: React.ReactNode } | CtxSearchItem;
}

import { ChatComposer, ChatToolButton, SubagentStatusBar } from '@opensoulmate/openface';

interface SmartPromptProps {
  /** Callback when user sends the assembled prompt */
  onSend: (assembled: string, fields: SmartPromptFields) => void;
  /** 只读（历史会话归档）：输入禁用、Enter/发送不触发（零顶替零冒名） */
  readOnly?: boolean;
  /** 是否有附件待发送 — 纯附件（无文字）时也允许发送 */
  hasAttachments?: boolean;
  isReadingFiles?: boolean;
  /** Whether the AI is currently generating */
  isLoading?: boolean;
  /** 停止当前回合（ACP session/cancel）：isLoading 时发送键位变停止钮（2026-12-26 用户令） */
  onStop?: () => void;
  /** Placeholder for the task field */
  placeholder?: string;
  /** 只读态占位文案（默认=历史归档口径；HUD 等其他只读场景自定） */
  readOnlyPlaceholder?: string;
  /** Additional context to pass to the auto-generate API */
  context?: string;
  /** Extra className */
  className?: string;
  /** Footer slot (e.g. action buttons) rendered inside the border */
  /** Called when file attach button is clicked */
  onFileClick?: () => void;
  /** Paste handler for clipboard images */
  onPaste?: (e: React.ClipboardEvent) => void;
  /** Initial task value — auto-expands and triggers generate */
  initialTask?: string;
  /** Full session fields for per-session state sync */
  sessionFields?: { task: string; role: string; background: string; constraints: string; format: string };
  /** Called when any field changes (saves full state to session) */
  onFieldsChange?: (fields: { task: string; role: string; background: string; constraints: string; format: string }) => void;
  /** Expose clear function for parent to call */
  onClearInput?: (clearFn: () => void) => void;
  /** Session ID — drives per-session field sync on switch */
  sessionId?: string;
  /** Increment to trigger full clear (all fields + expanded) */
  clearTrigger?: number;
  /** 统计文字（如 "12条 · $0.35"），显示在工具栏 */
  statsText?: string;
  /** 业务控制钮——按钮的代码全在本组件内，页面只传状态和回调 */
  controls?: PromptControls;
  /** Increment to force-load sessionFields into SmartPrompt (for edit/external updates) */
  loadFieldsTrigger?: number;
  /** @提及补全清单（群组）：输入 @ 弹出成员清单（@all 打头），选中插入 @id */
  mentions?: Array<{ id: string; label: string; icon?: React.ReactNode }>;
}

/**
 * 业务控制钮状态/回调（按钮渲染代码全部在 SmartPrompt 内部，页面只管传数据）。
 * 渲染顺序固定：Plan/Act → 思考 → 清空 → 历史 → 上下文环 → 统计 → 语音输入。
 */
export interface PromptControls {
  /** 三模式切换（openSkydive Top3-①：执行/演练/指导，同一枚按钮循环切换）。
   *  'plan'=AI 群组页的接话模式双态（定点@接话），沿用旧按钮形态。 */
  mode?: { value: 'act' | 'dryrun' | 'guide' | 'plan'; onToggle: () => void };
  /** 思考过程显示开关 */
  thinking?: { show: boolean; onToggle: () => void };
}

/** 三模式文案/图标（按钮本体唯一代码源，会话页与群组页同款） */
const MODE_DISPLAY: Record<'act' | 'dryrun' | 'guide' | 'plan', { label: string; title: string; cls: string }> = {
  act: {
    label: '执行',
    title: '执行模式：agent 动手做（点击切到演练）',
    cls: 'text-success hover:bg-success/10',
  },
  dryrun: {
    label: '演练',
    title: '演练模式（Dry run）：只输出计划步骤、零真实操作（点击切到指导）',
    cls: 'text-info hover:bg-info/10',
  },
  guide: {
    label: '指导',
    title: '指导模式（Guide）：每步出提示卡、用户自己动手（点击切到执行）',
    cls: 'text-warning hover:bg-warning/10',
  },
  plan: {
    label: '计划',
    title: '计划模式：先制定计划再执行（点击切到执行）',
    cls: 'text-info hover:bg-info/10',
  },
};

// ── Field Definitions ────────────────────────────────────────────

const FIELD_DEFS = [
  { key: 'background' as const, icon: '📋', label: '背景', placeholder: '例如：Node.js后端服务' },
  { key: 'role' as const, icon: '👤', label: '角色', placeholder: '例如：性能优化工程师' },
  { key: 'format' as const, icon: '📐', label: '格式', placeholder: '例如：给出代码示例' },
  { key: 'constraints' as const, icon: '📏', label: '约束', placeholder: '例如：不能改数据库结构' },
];

// ── Prompt Assembly ──────────────────────────────────────────────

function assemblePrompt(fields: SmartPromptFields): string {
  const hasMeta = fields.role.trim() || fields.background.trim() || fields.constraints.trim() || fields.format.trim();

  // 纯task没有其他字段 → 直接返回原文，不做结构化
  if (!hasMeta) {
    return fields.task.trim();
  }

  const parts: string[] = [];

  if (fields.role.trim()) {
    parts.push(`## 角色\n${fields.role.trim()}`);
  }
  if (fields.background.trim()) {
    parts.push(`## 背景\n${fields.background.trim()}`);
  }
  if (fields.task.trim()) {
    parts.push(`## 任务\n${fields.task.trim()}`);
  }
  if (fields.constraints.trim()) {
    parts.push(`## 约束\n${fields.constraints.trim()}`);
  }
  if (fields.format.trim()) {
    parts.push(`## 输出格式\n${fields.format.trim()}`);
  }

  return parts.join('\n\n');
}

// ── Main Component ───────────────────────────────────────────────

export function SmartPrompt({
  onSend,
  readOnly = false,
  isLoading = false,
  onStop,
  placeholder = '输入任务直接发送，点 ✨ 自动生成扩展提示词（Enter 发送，Shift+Enter 换行）',
  readOnlyPlaceholder,
  context,
  className,
  onFileClick,
  onPaste,
  hasAttachments,
  isReadingFiles = false,
  initialTask,
  sessionFields,
  onFieldsChange,
  onClearInput,
  sessionId,
  clearTrigger,
  statsText,
  controls,
  loadFieldsTrigger,
  mentions,
}: SmartPromptProps) {
  const [fields, setFields] = useState<SmartPromptFields>({
    task: '',
    role: '',
    background: '',
    constraints: '',
    format: '',
  });

  // Apply initialTask when set externally (e.g. quick cards)
  useEffect(() => {
    if (initialTask && initialTask !== fields.task) {
      setFields(prev => ({ ...prev, task: initialTask }));
      setExpanded(true);
    }
  }, [initialTask]);

  // Track when updateField is firing so we skip the sessionFields sync (avoid loop)
  const internalUpdateRef = useRef(false);

  // Sync full session fields when switching sessions
  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    const sessionChanged = sessionId !== prevSessionIdRef.current;
    prevSessionIdRef.current = sessionId;

    // Only skip if this was an internal (typing) update AND the session didn't change
    if (internalUpdateRef.current && !sessionChanged) {
      internalUpdateRef.current = false;
      return;
    }
    internalUpdateRef.current = false;

    if (sessionFields) {
      setFields(prev => {
        const differs = Object.keys(sessionFields).some(k => sessionFields[k as keyof typeof sessionFields] !== prev[k as keyof typeof prev]);
        return differs ? sessionFields : prev;
      });
    } else if (sessionChanged) {
      // Switching to a session with no saved fields — clear input
      setFields({ task: '', role: '', background: '', constraints: '', format: '' });
    }
  }, [sessionId, sessionFields]);

  // LoadFieldsTrigger: parent can increment to force-load sessionFields (e.g. after edit)
  const lastLoadRef = useRef(0);
  useEffect(() => {
    if (loadFieldsTrigger && loadFieldsTrigger > lastLoadRef.current) {
      lastLoadRef.current = loadFieldsTrigger;
      if (sessionFields) {
        setFields(sessionFields);
      }
    }
  }, [loadFieldsTrigger]);

  // ClearTrigger: parent can increment to clear all fields
  const lastClearRef = useRef(0);
  useEffect(() => {
    if (clearTrigger && clearTrigger > lastClearRef.current) {
      lastClearRef.current = clearTrigger;
      setFields({ task: '', role: '', background: '', constraints: '', format: '' });
      setGenerated(false);
      if (onFieldsChange) onFieldsChange({ task: '', role: '', background: '', constraints: '', format: '' });
    }
  }, [clearTrigger, onFieldsChange]);

  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState('');
  const [generated, setGenerated] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const generateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Manual generate: user clicks ✨ button to generate fields
  const autoGenerate = useCallback(
    async (task: string) => {
      if (!task.trim() || task.trim().length < 5) return;
      setGenerating(true);

      try {
        const token = typeof window !== 'undefined' ? localStorage.getItem('openmate-token') : null;
        const res = await fetch('/api/smart-prompt/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `${'Be' + 'arer'} ${token}` } : {}) },
          body: JSON.stringify({ task: task.trim(), context }),
        });

        if (res.ok) {
          const data = await res.json();
          setFields((prev) => ({
            ...prev,
            role: data.role || prev.role,
            background: data.background || prev.background,
            constraints: data.constraints || prev.constraints,
            format: data.format || prev.format,
          }));
          setGenerated(true);
          setGenError('');
        } else {
          const err = await res.json().catch(() => ({}));
          setGenError(err.detail || err.error || '生成失败');
        }
      } catch {
        setGenError('生成失败：网络或服务异常');
      } finally {
        setGenerating(false);
      }
    },
    [context],
  );

  // No auto-generate — user sends immediately, or clicks ✨ to generate fields

  const updateField = (key: keyof SmartPromptFields, value: string) => {
    internalUpdateRef.current = true;
    setFields((prev) => {
      const next = { ...prev, [key]: value };
      // Defer parent notification to avoid setState-during-render
      if (onFieldsChange) setTimeout(() => onFieldsChange(next), 0);
      return next;
    });
  };

  const handleClear = () => {
    if (fields.task || generated) {
      const empty = { task: '', role: '', background: '', constraints: '', format: '' };
      setFields(empty);
      setGenerated(false);
      if (onFieldsChange) onFieldsChange(empty);
    }
  };

  // Expose clear function to parent
  useEffect(() => {
    if (onClearInput) onClearInput(handleClear);
  }, [onClearInput, fields.task, generated]);

  const [sendMode, setSendMode] = useState<'enter' | 'ctrl-enter'>(() => {
    if (typeof window !== 'undefined') {
      return (localStorage.getItem('openmate-send-mode') as 'enter' | 'ctrl-enter') || 'enter';
    }
    return 'enter';
  });
  const [showSendMenu, setShowSendMenu] = useState(false);
  // @ 上下文引用：发送时提取真实内容进行中（禁发重入、UI 显示提取态）
  const [resolving, setResolving] = useState(false);

  // Close send menu on outside click
  useEffect(() => {
    if (!showSendMenu) return;
    const close = () => setShowSendMenu(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [showSendMenu]);

  const handleSend = async (voiceText?: string) => {
    // 历史会话归档只读：禁发送（不顶替死 agent）
    if (readOnly) return;
    // 附件读取中：阻止发送（大文件base64读取需要时间，防止空附件发送）
    if (isReadingFiles) return;
    if (resolving) return; // 提取中禁连发（Enter 连敲不重入）
    // 语音松开即发送：转写文本并入草稿（有草稿则续写）后整条走发送链发出
    const sending: SmartPromptFields = voiceText !== undefined
      ? { ...fields, task: `${fields.task}${fields.task && !/\s$/.test(fields.task) ? ' ' : ''}${voiceText}` }
      : fields;
    // 纯附件发送：文字为空但有待发附件时放行（拦截权交给onSend调用方按attachments判断）
    if (!sending.task.trim() && !hasAttachments) return;
    let assembled = assemblePrompt(sending);
    // 发送即清（快照已取；下面的提取是异步，先清防 await 期间用户输入被抹掉）
    const empty = { task: '', role: '', background: '', constraints: '', format: '' };
    setFields(empty);
    setGenerated(false);
    setAtDismissed(false);
    setCtxItems([]);
    if (onFieldsChange) onFieldsChange(empty);
    // ── @ 上下文引用：发送时提取真实内容进上下文（文件内容/目录结构/git diff/网页正文，
    //    体积上限+截断标注由 /api/context-ref 统一口径）。提取失败显式标注进消息，
    //    禁静默丢引用、禁编造内容。 ──
    const refs = parseAtRefs(sending.task);
    if (refs.length > 0) {
      setResolving(true);
      try {
        const token = typeof window !== 'undefined' ? localStorage.getItem('openmate-token') : null;
        const res = await fetch('/api/context-ref', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `${'Be' + 'earer'} ${token}` } : {}) },
          body: JSON.stringify({ action: 'resolve', refs }),
        });
        if (res.ok) {
          const data = await res.json();
          assembled += formatContextBlocks(Array.isArray(data.blocks) ? data.blocks : []);
        } else {
          assembled += `\n── 上下文引用提取失败（HTTP ${res.status}），本消息不含引用内容 ──`;
        }
      } catch (err) {
        assembled += `\n── 上下文引用提取失败（${(err as Error)?.message || '网络异常'}），本消息不含引用内容 ──`;
      } finally {
        setResolving(false);
      }
    }
    onSend(assembled, sending);
    // 移动端：发送后失焦收起虚拟键盘（2026-12-11 用户报障定案）——连续失焦抗反扑：
    // CodeMirror 受控更新/重渲染会抢回焦点，单次 blur 实测无效，多拍失焦压制
    [150, 400, 900].forEach((ms) => setTimeout(() => (document.activeElement as HTMLElement | null)?.blur?.(), ms));
  };

  // ── @提及 chip 词表（原子整体删除+着色走 CodeMirror 扩展） ──
  const mentionTokenMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const it of mentions || []) {
      m[it.id.toLowerCase()] = it.label;
      m[it.label.toLowerCase()] = it.label;
    }
    return m;
  }, [mentions]);

  // ── @ 上下文引用 chip 词表（选中补全项后 token→显示名，与提及 chip 同款原子形制） ──
  const [refChipMap, setRefChipMap] = useState<Record<string, string>>({});
  const chipMap = useMemo(() => ({ ...mentionTokenMap, ...refChipMap }), [mentionTokenMap, refChipMap]);

  // ── @ 补全（提及 ∪ 上下文引用，一个浮层两组清单）：行尾 @ 查询触发 ──
  const [atIndex, setAtIndex] = useState(0);
  const [atDismissed, setAtDismissed] = useState(false);
  const atMatch = !atDismissed ? matchAtTail(fields.task) : null;
  const atQuery = atMatch ? atMatch[2] : null;
  // 提及（群组）：本地词表过滤（原行为不动）
  const mentionItems = useMemo(() => {
    if (atQuery === null || !mentions || !mentions.length) return [] as Array<{ id: string; label: string; icon?: React.ReactNode }>;
    const q = atQuery.toLowerCase();
    return mentions.filter((m) => !q || m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)).slice(0, 6);
  }, [atQuery, mentions]);
  // 上下文引用：防抖搜索（文件/文件夹/URL/git diff，真源 /api/context-ref）
  const [ctxItems, setCtxItems] = useState<CtxSearchItem[]>([]);
  const [ctxLoading, setCtxLoading] = useState(false);
  const ctxSearchSeqRef = useRef(0);
  useEffect(() => {
    if (atQuery === null) return;
    const seq = ++ctxSearchSeqRef.current;
    const timer = setTimeout(async () => {
      setCtxLoading(true);
      try {
        const token = typeof window !== 'undefined' ? localStorage.getItem('openmate-token') : null;
        const res = await fetch(`/api/context-ref?action=search&q=${encodeURIComponent(atQuery)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (seq !== ctxSearchSeqRef.current) return; // 过期响应丢弃
        if (res.ok) {
          const data = await res.json();
          setCtxItems(Array.isArray(data.items) ? data.items : []);
        } else {
          setCtxItems([]);
        }
      } catch {
        if (seq === ctxSearchSeqRef.current) setCtxItems([]);
      } finally {
        if (seq === ctxSearchSeqRef.current) setCtxLoading(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [atQuery]);

  // 合并清单：提及优先（群组目标选择语义不动），上下文引用随后。
  // atQuery 门必须罩住两组（含异步 ctxItems）：触发结束（选中后/删掉 @）即整表关闭，
  // 否则上一轮搜索残留的 ctxItems 会把浮层永久撑开
  const atItems: AtItem[] = useMemo(
    () => (atQuery === null ? [] : [
      ...mentionItems.map((m) => ({ kind: 'mention' as const, key: `m:${m.id}`, label: m.label, hint: `@${m.id}`, icon: m.icon, data: m })),
      ...ctxItems.map((it) => ({ kind: it.kind, key: `${it.kind}:${it.token}`, label: it.label, hint: it.hint, data: it })),
    ]),
    [atQuery, mentionItems, ctxItems],
  );
  const atOpen = atItems.length > 0;
  const selectAt = (item: AtItem) => {
    if (item.kind === 'mention') {
      const m = item.data as { id: string; label: string };
      updateField('task', replaceAtTail(fields.task, `@${m.id} `));
    } else {
      const it = item.data as CtxSearchItem;
      updateField('task', replaceAtTail(fields.task, `@${it.token} `));
      // chip 词表登记：内联引用渲染为原子 chip（微信手感），发送解析认文中 token 原文
      setRefChipMap((prev) => ({ ...prev, [it.token.toLowerCase()]: it.label.replace(/\/$/, '') }));
    }
    setAtIndex(0);
    setAtDismissed(true);
  };

  const sendKeyLabel = sendMode === 'enter' ? 'Enter 发送，Shift+Enter 换行' : 'Ctrl+Enter 发送，Enter 换行';
  const placeholderText = readOnly
    ? (readOnlyPlaceholder || '历史会话（只读）——原 Agent 已下架，内容可查不可续聊')
    : `输入任务，点 ✨ 展开字段（${sendKeyLabel}）`;

  const handleKeyDown = (e: KeyboardEvent, view: any) => {
    if (atOpen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setAtIndex((i) => (i + 1) % atItems.length); return true; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setAtIndex((i) => (i - 1 + atItems.length) % atItems.length); return true; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); selectAt(atItems[Math.min(atIndex, atItems.length - 1)]); return true; }
      if (e.key === 'Escape') { e.preventDefault(); setAtDismissed(true); return true; }
    }
    if (sendMode === 'enter' && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      handleSend();
      return true;
    }
    if (sendMode === 'ctrl-enter' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSend();
      return true;
    }
    return false;
  };

  // ── 语音输入（微信/豆包式）：模式切换钮在 文字 ↔ 语音 间切换（图标随模式变，会话级持久）；
  // 语音模式下输入区顶替为「按住 说话」大按钮——按住=录音监听（红底波浪纹），
  // 松开=转写并直接走发送链发出（松开即发送，不落输入框等二次发送） ──
  const [inputMode, setInputMode] = useState<'text' | 'voice'>('text');
  // 模式状态持久到会话级（sessionStorage：同浏览器会话内跨页/刷新保持，新会话重置）
  useEffect(() => {
    const saved = sessionStorage.getItem('openmate-input-mode');
    if (saved === 'voice' || saved === 'text') setInputMode(saved);
  }, []);
  const toggleInputMode = useCallback(() => {
    setInputMode((m) => {
      const next = m === 'text' ? 'voice' : 'text';
      try { sessionStorage.setItem('openmate-input-mode', next); } catch { /* 隐私模式存不下不拦切换 */ }
      return next;
    });
  }, []);
  const voice = useVoiceInput({ onUtterance: (text) => handleSend(text) });
  const inputAreaRef = useRef<HTMLDivElement | null>(null);
  // acp-proxy 基址（子智能体状态条真源；与 context-ring 同口径：本机 8092）
  const acpProxyBase = useMemo(
    () => (typeof window !== 'undefined' ? `http://${window.location.hostname}:8092` : 'http://127.0.0.1:8092'),
    [],
  );
  // 点击「以往任务」→ 打开右面板任务列表（2026-12-17 用户令：列表挪进右面板与任务
  // 看板归一，替代就地展开）：开容器 + 切任务视图，产品桥只委托壳语义
  const handleOpenTasks = useCallback(() => {
    const st = useAppStore.getState();
    st.setRightPanelView('tasks');
    st.setRightPanelOpen(true);
  }, []);

  return (
    <>
    {/* 子智能体状态条（Hermes Desktop 同款形态，openface 标准件）：贴在输入框
        （smart-prompt/.om-composer 区域）上方。会话隔离铁律：只按当前 sessionId
        取数、切会话即清零重取；无子智能体任务（无活跃且本会话无任务记录）不渲染
        不占空间，禁常驻空条。真源=acp-proxy /api/agent/subagent-status */}
    <SubagentStatusBar apiBase={acpProxyBase} sessionId={sessionId} onOpenTasks={handleOpenTasks} />
    <ChatComposer
      className={className}
      onPaste={onPaste}
      editor={inputMode === 'voice' ? (
        /* 语音模式：输入区顶替为「按住 说话」大按钮（按住监听，松开转写并直接发送）。
           几何＝半个输入框：宽同卡、高=卡高 1/2、实心填充＋上圆角下直角（见 hold-to-talk-button）。
           误触提示就地显示在按钮内（notice），不另占行——布局零跳变 */
        <HoldToTalkButton status={voice.status} notice={voice.notice ?? undefined} onPressStart={voice.begin} onPressEnd={voice.release} disabled={readOnly} />
      ) : (
      <div ref={inputAreaRef} className="relative h-full" onClick={(e) => {
          // 点击空白区域时聚焦 CodeMirror
          const target = e.target as HTMLElement;
          if (!target.closest('.cm-editor')) {
            const cm = target.querySelector('.cm-content') as HTMLElement | null;
            if (cm) cm.focus();
          }
        }}>
          <CodeMirrorEditor
            value={fields.task}
            mentionMap={chipMap}
            onChange={(val: string) => { setAtDismissed(false); updateField('task', val); }}
            onKeyDown={handleKeyDown}
            placeholder={placeholderText}
            readOnly={readOnly /* 历史归档只读；其余场景 P1插话：任务运行中输入框保持可编辑，消息作为插话排队注入 */}
          />
          {/* @ 补全浮层（提及 ∪ 上下文引用）：视觉只准吃 .om-tip/--tip-* 令牌
              （2026-12-17 样式归一铁律，禁自造浮层配色），行选态走 muted/accent 既有令牌 */}
          {atOpen && (
            <div
              data-at-complete
              className="absolute left-0 bottom-full mb-1 w-80 max-w-full z-20 overflow-hidden"
              style={{
                background: 'var(--tip-bg)',
                color: 'var(--tip-fg)',
                border: '1px solid var(--tip-border)',
                borderRadius: 'var(--tip-radius)',
                boxShadow: 'var(--tip-shadow)',
                fontSize: 'var(--tip-font-size)',
                lineHeight: 'var(--tip-line-height)',
              }}
            >
              {atItems.map((item, idx) => (
                <button
                  key={item.key}
                  type="button"
                  data-at-item
                  onMouseDown={(e) => { e.preventDefault(); selectAt(item); }}
                  onMouseEnter={() => setAtIndex(idx)}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-xs text-left transition-colors ${idx === Math.min(atIndex, atItems.length - 1) ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-state-hover'}`}
                >
                  {item.icon ?? (item.kind === 'file' ? <FileText className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                    : item.kind === 'dir' ? <Folder className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                    : item.kind === 'url' ? <Link2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                    : item.kind === 'diff' ? <GitBranch className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                    : null)}
                  <span className="truncate">{item.label}</span>
                  <span className="ml-auto text-label-sm text-muted-foreground truncate max-w-[45%]">{item.hint}</span>
                </button>
              ))}
              {ctxLoading && (
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-label-sm text-muted-foreground border-t" style={{ borderColor: 'var(--tip-border)' }}>
                  <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
                  <span>搜索中…</span>
                </div>
              )}
            </div>
          )}
          {/* Generating indicator */}
          {(generating || resolving) && (
            <div className="absolute right-0 top-0 flex items-center gap-1 text-label-sm text-muted-foreground">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>{resolving ? '提取上下文...' : '分析中...'}</span>
            </div>
          )}
          {/* 文件状态由附件芯片承载（2026-11-22 用户令：文字提示无用，已拆）*/}
        </div>
      )}
      extra={<>
        {/* 报错整行展示（塞进工具条一行会被 375px 压成 3 字符不可读）。
            误触轻提示已改由按钮就地显示（HoldToTalkButton notice），不再占行防跳变 */}
        {voice.error && (
          <div className="px-3 pt-2 text-label-sm leading-snug text-destructive">{voice.error}</div>
        )}
        {expanded && (
        <div className="px-3 pb-3 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border pt-2">
          {FIELD_DEFS.map((def, idx) => (
            <div key={def.key} className="flex items-center gap-1.5">
              <span className="text-sm shrink-0 w-5 text-center">{def.icon}</span>
              <label className="text-xs text-muted-foreground shrink-0 w-8">
                {def.label}
              </label>
              <input
                type="text"
                value={fields[def.key]}
                onChange={(e) => updateField(def.key, e.target.value)}
                placeholder={def.placeholder}
                className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground border-b border-transparent hover:border-border focus:border-primary transition-colors py-0.5 min-w-0"
              />
              {generated && fields[def.key] && (
                <span title="AI生成"><Sparkles className="w-3 h-3 text-warning shrink-0" strokeWidth={1.5} /></span>
              )}

            </div>
          ))}

        </div>
        )}
      </>}

      footerLeft={<>
        {/* Left — media & input buttons（ChatToolButton=工具条统一按钮，openface 一处实现） */}
        <ChatToolButton title="表情">
          <Smile className="w-4 h-4" />
        </ChatToolButton>
        <ChatToolButton title="收藏">
          <Star className="w-4 h-4" />
        </ChatToolButton>
        {onFileClick && (
          <ChatToolButton onClick={onFileClick} title="文件">
            <Paperclip className="w-4 h-4" />
          </ChatToolButton>
        )}
        {/* ✨ Generate button */}
        {!expanded && (
          <ChatToolButton
            onClick={() => {
              setExpanded(true);
              if (fields.task.trim().length >= 5) autoGenerate(fields.task);
            }}
            title="展开AI字段"
          >
            <Sparkles className="w-4 h-4" />
          </ChatToolButton>
        )}
        {genError && (
          <span className="text-label-sm text-destructive max-w-[200px] truncate" title={genError}>{genError}</span>
        )}
        {/* Regenerate button (only when expanded) */}
        {expanded && (
          <button
            onClick={() => {
              if (fields.task.trim().length >= 5) autoGenerate(fields.task);
            }}
            className="p-1.5 rounded bg-warning/10 text-warning hover:bg-warning/20 transition-colors"
            title="重新生成扩展字段"
            disabled={generating}
          >
            <Sparkles className="w-4 h-4" />
          </button>
        )}
        {/* Collapse button (only when expanded) */}
        {expanded && (
          <button
            onClick={() => setExpanded(false)}
            className="p-1.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
            title="折叠字段"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
        )}

      </>}
      footerRight={<>
        {/* Send key mode dropdown */}
        <div className="relative">
          <ChatToolButton
            onClick={(e) => { e.stopPropagation(); setShowSendMenu(!showSendMenu); }}
            className="p-1"
            title="发送键设置"
          >
            <Settings2 className="w-4 h-4" />
          </ChatToolButton>
          {showSendMenu && (
            <div className="absolute bottom-full right-0 mb-1 bg-popover border border-border rounded-lg shadow-float py-1 min-w-[180px] z-50">
              <button
                onClick={() => { setSendMode('enter'); localStorage.setItem('openmate-send-mode', 'enter'); setShowSendMenu(false); }}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-left hover:bg-accent transition-colors"
              >
                <span className="w-4">{sendMode === 'enter' && <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}</span>
                按 Enter 键发送消息
              </button>
              <button
                onClick={() => { setSendMode('ctrl-enter'); localStorage.setItem('openmate-send-mode', 'ctrl-enter'); setShowSendMenu(false); }}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-left hover:bg-accent transition-colors"
              >
                <span className="w-4">{sendMode === 'ctrl-enter' && <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}</span>
                按 Ctrl+Enter 键发送消息
              </button>
            </div>
          )}
        </div>

        {/* ── 输入框附属全部按钮的唯一代码源（顺序固定，与会话页原顺序一致） ── */}
        {controls?.mode && (() => {
          const md = MODE_DISPLAY[controls.mode.value] || MODE_DISPLAY.act;
          return (
            <button
              onClick={controls.mode.onToggle}
              title={md.title}
              className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors ${md.cls}`}
            >
              {controls.mode.value === 'dryrun' || controls.mode.value === 'plan' ? <Brain className="w-4 h-4" />
                : controls.mode.value === 'guide' ? <FileText className="w-4 h-4" />
                : <Zap className="w-4 h-4" />}
              <span className="hidden lg:inline">{md.label}</span>
            </button>
          );
        })()}
        {controls?.thinking && (
          <button
            onClick={controls.thinking.onToggle}
            className={`p-1.5 rounded transition-colors ${controls.thinking.show ? 'bg-state-press text-[var(--color-thinking-border)] hover:bg-state-hover' : 'text-text-tertiary hover:bg-state-hover hover:text-muted-foreground'}`}
            title={controls.thinking.show ? '隐藏思考过程' : '显示思考过程'}
          >
            <Brain className="w-4 h-4" />
          </button>
        )}
        <ChatToolButton onClick={() => handleClear()} title="清空输入">
          <RotateCcw className="w-4 h-4" />
        </ChatToolButton>
        <ContextRing sessionId={sessionId} />
        {statsText && (
          <span className="text-label-sm text-text-tertiary whitespace-nowrap">{statsText}</span>
        )}
        {/* 输入模式切换钮（微信/豆包式，原发送按钮键位不变）：点一下 文字 ↔ 语音，图标随模式变
            （键盘图标↔麦克风图标），模式状态会话级持久；语音模式下输入区=「按住 说话」大按钮，
            按住监听、松开转写并直接发送。轻提示/报错在编辑器下方整行展示（extra 槽）
            ——375px 下塞工具条会被压成 3 字符不可读 */}
        {/* 发送键位 morph（2026-12-26 用户令「统一用ACP协议」+ 补停止缺口）：生成中
            发送键位变停止钮（ACP session/cancel 打断当前回合，desktop 同款语义）；
            空闲=原输入模式切换钮，键位不变 */}
        {isLoading && onStop ? (
          <button
            onClick={onStop}
            title="停止生成"
            aria-label="停止生成"
            className="p-1.5 rounded transition-colors text-destructive hover:bg-state-hover"
          >
            <Square className="w-4 h-4" />
          </button>
        ) : (
          <InputModeToggle mode={inputMode} onToggle={toggleInputMode} />
        )}
      </>}>
    </ChatComposer>
    </>
  );
}
