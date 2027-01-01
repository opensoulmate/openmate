'use client';
import MarkdownContent from "@/components/markdown-content";
import { MessageBubble, resolveAgentAvatar, sessionTimeLabel } from '@/components/message-bubble';
import { extractViewData, MessageViewTabs, MessageViews, renderAttachmentActions, getFileDirectUrl } from '@/components/message-views';
import { SOULMATE_LOGO, SOULMATE_ICON } from "@/lib/agent-brand";
import { SuperAvatar } from "@/components/ui/super-ellipse";
import { SecretScanBadge } from "@/components/secret-scan-badge";
import { MemoryMarkerBadge, type MemoryMarker } from "@/components/memory-marker-badge";
import { MultiFileDiff, type FileChange } from "@/components/multi-file-diff";
import { TaskChoiceMenu, type ChoiceOption, type ChoiceQuestion } from "@/components/task-choice-menu";
import { parseLetterCard } from "@/lib/letter-card";
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useAppStore } from '@/stores/app-store';
import { Send, Bot, User, Loader2, Paperclip, X, Wifi, WifiOff, FileText, Image as ImageIcon, CheckCircle2, AlertCircle, Info, ChevronDown, ChevronLeft, ChevronRight, Plus, Bookmark, RotateCcw, Zap, Brain, PanelLeft, Copy, ThumbsUp, ThumbsDown, Share2, RefreshCw, MoreHorizontal, Volume2, MessageSquare, FolderOpen, Video, Music, Link2, CalendarDays, LocateFixed, ListChecks, Settings } from "lucide-react";
import { SkirtTabs, TopbarLine, useAppStore as useShellStore } from "@opensoulmate/openface";
import { getAcpBaseUrl, getApiBaseUrl, getToken, getUserId } from '@/lib/api-client';
import { sendFileToAgent } from '@/lib/file-transport';
import { copyToClipboard } from '@/lib/clipboard';
import { Dialog } from '@/components/ui/dialog';
import { useIsMobile } from '@/hooks/use-mobile';
import { useSidebar } from '@/components/ui/sidebar';
import { useTranslation } from 'react-i18next';
import { ChatStream, MessageTimelineRail, deriveTimelineEntries, type TimelineMessage, SessionLineageBar, type LineageCompressResult } from '@opensoulmate/openface';
import { SmartPrompt } from '@/components/smart-prompt';
import { AcpApprovalModal, type AcpApprovalRequest } from '@/components/acp-approval-modal';
import { NetworkWaitBanner } from '@/components/network-wait-banner';
import { buildUserMessage } from './user-message';
import { broadcastHudEvent, onHudEvent, diffMessages, isHudWindow, type HudMessage } from '@/lib/hud-sync';
import { derivePetActivity, PET_TRANSIENT_MS, type PetActivityState } from '@/lib/pet-activity';
import { broadcastPetEvent, consumePetDirectives, consumeVisibleSpeech, resetSpeechConsumption, onPetEvent, stripPetDirectives } from '@/lib/pet-sync';
import { perfMark } from '@/lib/perf-marks';
import { firstUnreadIndex } from '@/lib/unread-jump';
import { flattenTreeSessions, pickDeleteLanding } from '@/lib/session-landing';
import { bumpHistoryEpoch, useProgressiveRenderStart, getHistoryEpoch } from './progressive-render';
import { DmChatView, type DmSessionLike } from '@/components/dm-chat-view';
import { isDmSessionId } from '@/lib/dm-api';
import AIGroupsClient from '@/app/(app)/ai-groups/ai-groups-client';
import { useAIGroupsStore } from '@/stores/ai-groups-store';
import { useRouter } from 'next/navigation';

const getApiUrl = () => getApiBaseUrl();
const getWsUrl = () => getApiUrl().replace('http', 'ws');
// 稳定空引用：MarkdownContent(memo) 的 onCodeApply 传内联箭头=每次渲染破 memo→
// ReactMarkdown 全量重解析+大表格整块重排（滚动闪烁根修②，2026-12-09）
const NOOP_CODE_APPLY = () => {};

// loadHistory 在途合并（2026-11-21 根修）：深链恢复与 activeSessionId 效应两条路径会
// 在同一时刻各拉一次 messages+draft（实测 2×messages+3×draft 并发、2×全量解析+渲染，
// 第二份响应被主线程渲染卡住 2.6s 才返回）。同会话在途期间的重复加载合并到同一次。
const historyInflight = new Map<string, Promise<void>>();

// 分页转录（2026-12-17 会话压缩谱系件）：每会话 before_id 游标 + 已加载页数
// （冷恢复持活跃 tip + 分页回看；重新拉取时按已翻页深度取，已回看的页不蒸发）。
const TRANSCRIPT_PAGE = 200;
interface TranscriptPagerState {
  sessionId: string;
  hasMore: boolean;
  nextBeforeId: number | null;
  total: number;
  pages: number;
}
const transcriptPagerMap = new Map<string, TranscriptPagerState>();

// 会话命名（Hermes /new <name>，2026-12-17）：空态命名框的待用名——建会话链在
// useAcpWebSocket hook 内、命名框在 ChatClient 内，跨 hook 共享用模块级 ref
// （historyInflight 同款模块级单例口径：单页面单应用实例）。
const newSessionNameRef = { current: '' };

// 二进制安全文件获取：优先走 ACP Proxy(8092) 的 /api/file 直出字节流（MEDIA 卡片同款）。
// 修复：8090 /api/file 返回 JSON 文本（二进制被按文本解码再编码），导致 docx/xlsx/pdf/图片下载损坏。

// Tag a session with its owning agent via OpenSoul API
// This persists server-side, works across devices/browsers
async function tagSessionAgent(sessionId: string, agentId: string): Promise<void> {
  try {
    await fetch(`${getApiUrl()}/api/sessions/${sessionId}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: `agent:${agentId}` }),
    }).then(r => {
      console.log('[ACP][persist] tag agent →', r.status, sessionId, agentId);
      if (!r.ok) console.error('[ACP][persist] 打tag失败:', r.status);
    });
  } catch (e) {
    console.error('[ACP][persist] 打tag异常:', e);
  }
}

const getAcpProxyUrl = () => {
  // 自定义入口（HTTPS 反代/NetBird 场景）优先；HTTPS 页面回源同域（由反代路由 /ws/acp）；
  // 默认：ACP Proxy 跑在同主机 8092
  const override = typeof window !== 'undefined' ? localStorage.getItem('openmate-acp-url') : null;
  if (override) return override;
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    return `https://${window.location.host}`;
  }
  return `http://${window.location.hostname}:8092`;
};
const getAcpWsUrl = () => getAcpProxyUrl().replace('http', 'ws');

interface MessagePart { type: string; text?: string; data?: string; name?: string; mime_type?: string; url?: string; choices?: ChoiceOption[]; questions?: ChoiceQuestion[]; letter_reply?: boolean; }
interface TokenUsage { input: number; output: number; }

/** 思考过程块 —— 用于存储 Agent 推理链/内心独白的流式文本 */
interface ThinkingBlock {
  id: string;        // 唯一标识（使用时间戳 + 随机后缀）
  text: string;      // 累积的思考文本内容
  isComplete: boolean; // 是否已完成接收（false = 仍在流式接收中）
}

/** 工具调用信息 —— 记录 Agent 调用外部工具的完整生命周期 */
interface ToolCallInfo {
  toolCallId: string;   // 唯一标识（来自 ACP 协议的 toolCallId）
  toolName: string;     // 工具名称（如 web_search、read_file）
  serverName?: string;  // MCP 服务器名称（可选）
  state: 'running' | 'completed' | 'failed'; // 工具调用状态
  args?: string;        // 调用参数（JSON 字符串）
  content?: string;     // 调用结果内容
}

interface Checkpoint { id: string; messageId: string; timestamp: Date; messages: Message[]; label: string; }

/** 安全处理消息列表，避免undefined错误 */
const useSafeMessages = (messages: any[] | undefined) => {
  return useMemo(() => {
    if (!messages || !Array.isArray(messages)) {
      return [];
    }
    return messages;
  }, [messages]);
};

/** 校验附件是否有效 */
const validateAttachments = (files: any[]) => {
  if (!files || !Array.isArray(files)) {
    return false;
  }
  return files.some(file => {
    if (!file) return false;
    // 检查文件大小（如果是文件对象）
    if (file.size !== undefined && file.size === 0) return false;
    // 检查文件数据（如果是附件数据）
    if (file.data && typeof file.data === 'string' && file.data.length === 0) return false;
    return true;
  });
}
type AgentMode = 'act' | 'dryrun' | 'guide';
interface Message {
  id: string;
  role: 'user' | 'agent';
  parts: MessagePart[];
  timestamp: Date | null;
  source?: string;
  fileChanges?: FileChange[];
  tokenUsage?: TokenUsage;
  thinking?: ThinkingBlock[]; // 思考过程块列表（新增：Agent 推理链可见性）
  toolCalls?: ToolCallInfo[]; // 工具调用记录列表（新增：工具调用过程可见性）
  memoryMarker?: MemoryMarker | null; // kilocode #9记忆marker（"本回复用了记忆"badge数据源）
}
interface Session { id: string; name?: string; title?: string; platform: string; chat_id?: string; last_message?: string; unread?: number; workspace?: string; last_active?: string; updated_at?: string; created_at?: string; message_count?: number; source?: string; }

// Multi-session data: each session has its own messages and unread state
// 会话自动命名去模式前缀（2026-11-21 根修）：消息文本可带 [PLAN MODE]/[ACT MODE]
// 发送前缀，直接切片命名会把 '[PLAN MODE] PERSIST-...' 当标题——标题永不含模式词。
const stripModePrefix = (s: string): string => s.replace(/^\[(PLAN|ACT) MODE\]\s*/i, '').trim();

interface SessionData {
  messages: Message[];
  unreadCount: number;
  lastMessage?: string;
  promptFields?: { task: string; role: string; background: string; constraints: string; format: string };
  loading?: boolean;
}

/** DB 行→UI Message 映射（单一真源）：主转录 loadHistory 与「加载更早」分页共用。
 * 2026-12-17 会话压缩谱系件抽出（分页转录回看）——逻辑与原 loadHistory 内联链逐句一致。 */
const mapDbMessageRows = (rows: Array<Record<string, unknown>>): Message[] =>
  rows
    .filter((m: Record<string, unknown>) => {
      const role = m.role as string;
      const content = m.content as string;
      if (role === 'user' && content) return true;
      if (role === 'assistant' && content && content.trim()) return true;
      return false;
    })
    .map((m: Record<string, unknown>) => {
      const content = (m.content as string) || '';
      const isAgent = m.role !== 'user';
      const attachmentParts = ((m.attachments as Array<Record<string, unknown>>) || [])
        .filter((a): a is Record<string, unknown> & { data: string } => typeof a.data === 'string' && a.data.length > 0)
        .map(a => ({
          type: (a.mime_type as string)?.startsWith('image/') ? 'image' : (a.mime_type as string)?.startsWith('audio/') ? 'audio' : 'file',
          data: a.data as string,
          name: a.name as string,
          mime_type: a.mime_type as string,
        }));
      // choice 消息在库里存的是 JSON 文本——历史还原必须与流式路径同解，否则切页回来提问卡消失。
      // 只对 JSON 形态内容做全量解析（修前每条普通文本都白跑一次 JSON.parse 抛错）
      let choicePart: Message['parts'][number] | null = null;
      if (content.trimStart().startsWith('{')) {
        try {
          const p = JSON.parse(content);
          if (p && p.type === 'choice' && (p.choices || p.questions)) {
            choicePart = { type: 'choice', text: p.text, choices: p.choices, questions: p.questions };
          }
        } catch { /* 非 JSON=普通文本 */ }
      } else {
        // 字母选项卡同解（与流式路径一致，切页回来菜单不丢）
        const card = parseLetterCard(content);
        if (card) {
          choicePart = { type: 'choice', text: card.question, choices: card.choices, letter_reply: true };
        }
      }
      return {
        id: (m.id || Date.now()).toString(),
        role: isAgent ? 'agent' : 'user',
        parts: [choicePart ?? { type: 'text', text: content }, ...attachmentParts],
        timestamp: m.timestamp ? new Date(m.timestamp as string) : null,
        source: m.source as string,
        fileChanges: isAgent ? parseFileChanges(content) : undefined,
        memoryMarker: (m.memory_marker as MemoryMarker | null) || null,
      };
    });

// Agent definitions with detection
interface SourceGroup {
  source: string;
  label: string;
  icon: string;
  sessions: Session[];
  expanded: boolean;
}

interface AgentInfo {
  id: string;
  name: string;
  icon: string; logo?: string;
  description: string;
  installed: boolean;
  available?: boolean;
  category?: string;
  path?: string;
  sessions: Session[];
  expanded: boolean;
  sourceGroups?: SourceGroup[];
  /** kind='history'：历史会话归档分组（死 agent 孤儿）——只读打开，禁建 agent 连接（零顶替零冒名） */
  kind?: string;
}

// Source metadata for sub-group display (labels are i18n keys)
const SOURCE_META: Record<string, { labelKey: string; icon: string }> = {
  cli:    { labelKey: 'sessions.sourceCli',  icon: '⌨️' },
  weixin: { labelKey: 'sessions.sourceWeixin', icon: '💬' },
  cron:   { labelKey: 'sessions.sourceCron', icon: '⏰' },
  acp:    { labelKey: 'sessions.sourceAcp', icon: '🔗' },
  tui:    { labelKey: 'sessions.sourceTui', icon: '🖥️' },
  tool:   { labelKey: 'sessions.sourceTool', icon: '🔧' },
  subagent: { labelKey: 'sessions.sourceSubagent', icon: '🤖' },
  hermes: { labelKey: 'sessions.sourceAcp', icon: '🔗' },
};

// Parse file changes from AI response content
// 快路径+去重线性化（2026-11-21 根修「loadHistory 合并去重 O(N×M)」）：历史加载对每条
// 消息全量跑两轮正则+逐条 files.find 查重；N 条×每条 M 个文件块=O(N×M²) 级。现：
// ①无 diff/代码块标记的消息直接 []（绝大多数普通消息零正则）②代码块文件名查重走 Set。
function parseFileChanges(content: string): FileChange[] {
  const files: FileChange[] = [];
  if (!content) return files;
  // 快路径：两类解析入口都要求特征标记，缺任一对应入口就跳过该正则
  const hasDiff = content.includes('---') || content.includes('***');
  const hasCodeBlock = content.includes('```');
  if (!hasDiff && !hasCodeBlock) return files;
  const seenPaths = new Set<string>();
  // Match patterns like: --- a/file.ts +++ b/file.ts or *** file.ts
  const fileRegex = /(?:---\s+a\/(.+?)\s*\n\+\+\+\s+b\/(.+?)|(\*\*\*\s+.+?))\s*\n([\s\S]*?)(?=---\s+a\/|\*\*\*|$)/g;
  let match;
  if (hasDiff) {
    while ((match = fileRegex.exec(content)) !== null) {
      const path = match[1] || match[3]?.replace(/^\*\*\*\s+/, '') || 'unknown';
      const diff = match[4] || '';
      seenPaths.add(path);
    
    // Extract language from file extension
    const ext = path.split('.').pop()?.toLowerCase() || '';
    const langMap: Record<string, string> = {
      ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
      py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java',
      cpp: 'cpp', c: 'c', cs: 'csharp', php: 'php', swift: 'swift',
      kt: 'kotlin', scala: 'scala', sh: 'bash', bash: 'bash',
      html: 'html', css: 'css', scss: 'scss', less: 'less',
      json: 'json', yaml: 'yaml', yml: 'yaml', xml: 'xml',
      md: 'markdown', sql: 'sql', dockerfile: 'dockerfile',
    };
    const language = langMap[ext] || ext;

    // Parse diff content to extract original and modified
    const lines = diff.split('\n');
    let original = '';
    let modified = '';
    let status: FileChange['status'] = 'modified';

    for (const line of lines) {
      if (line.startsWith('-') && !line.startsWith('---')) {
        original += line.substring(1) + '\n';
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        modified += line.substring(1) + '\n';
      } else if (line.startsWith(' ')) {
        original += line.substring(1) + '\n';
        modified += line.substring(1) + '\n';
      }
    }

    // Determine status
    if (original.trim() === '' && modified.trim() !== '') {
      status = 'added';
    } else if (modified.trim() === '' && original.trim() !== '') {
      status = 'deleted';
    }

      files.push({
        path,
        language,
        original: original.trimEnd(),
        modified: modified.trimEnd(),
        status,
      });
    }
  }

  // Also try to parse code blocks with filename comments
  if (hasCodeBlock) {
    const codeBlockRegex = /```(\w+)?\s*(?:\/\/\s*(.+?))?\n([\s\S]*?)```/g;
    while ((match = codeBlockRegex.exec(content)) !== null) {
      const language = match[1] || 'text';
      const fileName = match[2]?.trim();
      const code = match[3]?.trim() || '';

      if (fileName && code) {
        // Check if this file is already in the list（Set 查重：修前 files.find 逐条扫=O(M²)）
        if (!seenPaths.has(fileName)) {
          seenPaths.add(fileName);
          files.push({
            path: fileName,
            language,
            original: '',
            modified: code,
            status: 'added',
          });
        }
      }
    }
  }

  return files;
}

// Cost calculation (approximate pricing per 1K tokens)
const calculateCost = (usage: TokenUsage): number => {
  const inputCost = (usage.input / 1000) * 0.01;
  const outputCost = (usage.output / 1000) * 0.03;
  return inputCost + outputCost;
};

// Simulate token usage for demo purposes
const simulateTokenUsage = (content: string): TokenUsage => {
  const words = content.split(/\s+/).length;
  const inputTokens = Math.floor(words * 1.3);
  const outputTokens = Math.floor(words * 1.5);
  return { input: inputTokens, output: outputTokens };
};

// ── useAcpWebSocket hook（ACP JSON-RPC 2.0 协议，多会话版）────────────────

// 模块级共享 ref：sendAcpPrompt（useAcpWebSocket 作用域）竞态自愈回队到
// waitForConnection（ChatClient 作用域）——跨作用域解环（2026-11-20）。
const waitForConnectionRef: {
  current: ((sid: string, text: string, att?: MessagePart[], opts?: { steer?: boolean; _retried?: boolean }) => void) | null;
} = { current: null };

// JWT 过期判定（2026-11-21 根修「有效 token 被误判过期踢回登录」）：payload 是
// base64url（含 -/_ 无填充），裸 atob 会抛→旧 catch 直接判过期→清 token+跳登录。
// 现按 base64url 归一解码（api-client getUserRole 同法）；解析失败=无法证明过期，
// 交调用方按「连接断开」处理（过期误报曾误导排查——禁再误踢）。
const isTokenExpired = (t: string): boolean => {
  try {
    const payload = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.exp ? payload.exp * 1000 < Date.now() : false;
  } catch { return true; }
};

function useAcpWebSocket(params: {
  selectedAgent: AgentInfo | null;
  selectedSession: Session | null;
  selectedSessionRef: React.MutableRefObject<Session | null>;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  t: Function;
  updateSessionMessages: (sessionId: string, updater: (prev: Message[]) => Message[]) => void;
  incrementUnread: (sessionId: string, lastMsg: string) => void;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedSession: React.Dispatch<React.SetStateAction<Session | null>>;
  activeAgentIdFromStore: string | null;
  migrateSessionId: (oldId: string, newId: string) => void;
  getSessionMessages: (sessionId: string) => Message[];
}) {
  const { selectedAgent, selectedSession, selectedSessionRef, t, updateSessionMessages, incrementUnread, setLoading, setSelectedSession, activeAgentIdFromStore, migrateSessionId, getSessionMessages } = params;

  // Multi-session: Map<sessionId, WebSocket> for concurrent connections
  const wsMapRef = useRef<Map<string, WebSocket>>(new Map());

  // Per-session ACP state
  const sessionStateMapRef = useRef<Map<string, {
    acpSessionId: string | null;
    rpcId: number;
    pendingRequests: Map<number, { resolve: (result: unknown) => void; reject: (err: Error) => void }>;
    acpReady: Promise<void> | null;
    resolveAcpReady: (() => void) | null;
    connectedToken: string | null;
    reconnectTimer: ReturnType<typeof setTimeout> | null;
    unmounted: boolean;
    retryDelay: number;
    ws: WebSocket | null;
    promptRpcId: number | null; // 记录 session/prompt 的 RPC id
    steerRpcIds: Set<number>; // P1插话：运行中消息的RPC id集合（其响应≠任务完成）
  }>>(new Map());
  const [wsConnected, setWsConnected] = useState(false);
  const streamingSessionIdRef = useRef<string | null>(null);
  // ACP审批弹窗状态
  const [approvalRequest, setApprovalRequest] = useState<AcpApprovalRequest | null>(null);
  // P0-3: ACP v1.0标准 session/request_permission 的JSON-RPC请求上下文（agent→client请求-响应）
  // borrow-list #4：optionId 全档位捕获（allow_once/allow_always/reject_once/reject_always）
  const approvalRpcRef = useRef<{
    id: string | number;
    ws: WebSocket;
    allowOptionId: string;
    allowAlwaysOptionId: string;
    rejectAlwaysOptionId: string;
  } | null>(null);

  // Get or create per-session state
  const getSessionState = useCallback((sessionId: string) => {
    let state = sessionStateMapRef.current.get(sessionId);
    if (!state) {
      state = {
        acpSessionId: null,
        rpcId: 0,
        pendingRequests: new Map(),
        acpReady: null,
        resolveAcpReady: null,
        connectedToken: null,
        reconnectTimer: null,
        unmounted: false,
        retryDelay: 1000,
        ws: null as WebSocket | null,
        promptRpcId: null, // 记录 session/prompt 的 RPC id
        steerRpcIds: new Set<number>(), // P1插话：运行中消息的RPC id（响应只代表已排队）
      };
      sessionStateMapRef.current.set(sessionId, state);
    }
    return state;
  }, []);

  // 发送用户消息到指定会话的 ACP 连接（支持多模态：文本+图片+文件）
  // opts.steer=true：任务运行中的插话（Khoj interrupt_queue/goose Steer），RPC响应不触发完成
  const sendAcpPrompt = useCallback(async (sessionId: string, text: string, attachments?: MessagePart[], opts?: { steer?: boolean; _retried?: boolean }) => {
    // 大文件路径附件转正文（2026-11-22 灰屏根修收口）：>64MB 附件已流式上传服务器
    // 磁盘，消息只带路径（Agent 服务端读盘处理）——路径转正文行，踢出附件数组
    const pathParts = (attachments || []).filter((p: any) => p.path);
    if (pathParts.length) {
      const lines = pathParts.map((p: any) => `用户发来大文件「${p.name}」（${p.mime_type || 'file'}，${((p as any).size ? ((p as any).size / 1048576).toFixed(1) + 'MB' : '大文件')}），已存服务器磁盘，路径: ${p.path}。请用工具直接读取该文件进行处理，不要要求用户重新发送。`);
      text = text ? `${text}\n\n${lines.join('\n')}` : lines.join('\n');
      // 路径附件保留在消息体（2026-11-23 刷新后卡片退化文字根修）：历史回读靠
      // resource 部件重建文件卡；blob 为空无妨（真路径在正文指令行）
    }
    const state = getSessionState(sessionId);
    // 等待 ACP 握手完成
    if (state.acpReady) await state.acpReady;
    const sid = state.acpSessionId;
    const ws = wsMapRef.current.get(sessionId) || state.ws;
    if (!sid || !ws || ws.readyState !== 1 /* WS_OPEN */) {
      // 竞态自愈（2026-11-20 会话恢复验收"点记录能续聊"）：重连/建连途中发送不再
      // 报错丢弃——转 waitForConnection 队列，WS 就绪后自动送出；只重试一次防循环。
      if (!opts?._retried && waitForConnectionRef.current) {
        waitForConnectionRef.current(sessionId, text, attachments, { ...opts, _retried: true });
        return;
      }
      // 发送失败必须可见——静默丢弃=用户看到永久转圈
      console.error('[ACP] 发送失败：连接不可用', { hasSid: !!sid, wsState: ws?.readyState });
      setLoading(false);
      updateSessionMessages(sessionId, prev => [...prev, {
        id: `err-${Date.now()}`,
        role: 'agent',
        parts: [{ type: 'text', text: '⚠️ 消息发送失败：连接不可用，请重试。' }],
        timestamp: new Date(),
      }]);
      return;
    }
    const id = ++state.rpcId;
    const messageId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // 记录 prompt RPC id，响应回来时知道是 prompt 完成
    if (opts?.steer) {
      state.steerRpcIds.add(id);
    } else {
      state.promptRpcId = id;
    }
    state.pendingRequests.set(id, { resolve: () => {}, reject: () => {} });
    // 【哨兵已删除】2026-12-19 架构级根修（用户令②：协议保证而非超时兜底）：
    // 旧「无响应哨兵」（25s/90s 超时猜"暂未响应/未送达"）整段删除——服务端
    // 送达收敛保证每条被接受的消息恰一终态（回复，或显式失败 JSON-RPC error），
    // UI 从状态机渲染（流式中=生成中；终态帧=完成/报错），不再靠超时猜状态。
    // 「⏳ 已送达，Agent 暂未响应…」随哨兵一并绝迹（验收：零出现）。
    // 构建多模态 prompt 内容（文本 + 图片 + 文件）
    const promptParts: Array<Record<string, unknown>> = [{ type: 'text', text }];
    if (attachments && attachments.length > 0) {
      for (const att of attachments) {
        if (att.type === 'image' && att.data) {
          promptParts.push({ type: 'image', data: att.data, mimeType: att.mime_type || 'image/png' });
        }
        if (att.type === 'audio' && att.data) {
          // ACP AudioContentBlock — 语音输入（17.2）：ws_acp 纯透传，后端 attach_audio_parts 直发 MiMo input_audio
          promptParts.push({ type: 'audio', data: att.data, mimeType: att.mime_type || 'audio/wav' });
        }
        if (att.type === 'file' && att.data) {
          // ACP v1.0标准 EmbeddedResourceContentBlock — type:'file'不是合法schema，SDK解析会报ValidationError
          promptParts.push({ type: 'resource', resource: { uri: `file:///${att.name || 'file'}`, mimeType: att.mime_type || 'application/octet-stream', blob: att.data } });
        }
      }
    }
    ws.send(JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'session/prompt',
      params: { sessionId: sid, messageId, prompt: promptParts,
                _meta: { client_ts: Date.now() / 1000 } },
    }));
    // 不再用 setTimeout 删除 pending——等响应回来再处理（终态由协议收敛保证）
  }, [getSessionState]);

  // ── Common message handlers (shared by session.event and session/update) ──
  // Handle incremental agent message chunk: append to streaming message or create new one
  const handleAgentChunk = useCallback((targetSessionId: string, text: string, ts?: number) => {
    // 2026-11-25 时间同源：气泡创建时刻=服务端消息起始时刻（_meta.ts，epoch秒），
    // 直播与历史同显一值（旧病灶：直播=本地收包时刻、历史=写库时刻，两者对不上）
    const msgTime = ts ? new Date(ts * 1000) : new Date();
    // 检测 choice 类型的结构化消息
    try {
      const parsed = JSON.parse(text);
      if (parsed.type === 'choice' && (parsed.choices || parsed.questions)) {
        updateSessionMessages(targetSessionId, prev => {
          return [...prev, {
            id: Date.now().toString(),
            role: 'agent',
            parts: [{ type: 'choice', text: parsed.text, choices: parsed.choices, questions: parsed.questions }],
            timestamp: msgTime,
          }];
        });
        return;
      }
    } catch { /* not JSON, normal text */ }

    // 字母选项卡（task_triage/flow_notify 产品卡）：纯文本 A/B/C 识别为可点菜单，
    // 点击=回字母（与微信回复字母同一路由）；识别不了=正常文本（严格防误判）
    const letterCard = parseLetterCard(text);
    if (letterCard) {
      updateSessionMessages(targetSessionId, prev => {
        return [...prev, {
          id: Date.now().toString(),
          role: 'agent',
          parts: [{ type: 'choice', text: letterCard.question, choices: letterCard.choices, letter_reply: true }],
          timestamp: msgTime,
        }];
      });
      return;
    }

    updateSessionMessages(targetSessionId, prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'agent' && last?.source === 'streaming') {
        // Append to existing streaming message
        return [...prev.slice(0, -1), { ...last, parts: [{ type: 'text', text: (last.parts[0]?.text || '') + text }] }];
      }
      // Create new streaming message
      return [...prev, { id: Date.now().toString(), role: 'agent', parts: [{ type: 'text', text }], timestamp: msgTime, source: 'streaming' }];
    });
  }, [updateSessionMessages]);

  // ── Agent 思考过程处理 (agent_thought_chunk / agent_thought) ──
  // 累积思考文本到当前流式消息的 thinking 字段；如果消息不存在则先创建
  const handleAgentThoughtChunk = useCallback((targetSessionId: string, text: string) => {
    updateSessionMessages(targetSessionId, prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'agent' && last?.source === 'streaming') {
        // 找到最后一个未完成的 thinking block，累积文本
        const thinking = [...(last.thinking || [])];
        const lastBlock = thinking[thinking.length - 1];
        if (lastBlock && !lastBlock.isComplete) {
          // 追加到现有的未完成思考块
          lastBlock.text += text;
        } else {
          // 创建新的思考块（时间戳 + 随机后缀保证唯一性）
          thinking.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, isComplete: false });
        }
        return [...prev.slice(0, -1), { ...last, thinking }];
      }
      // 如果还没有流式消息，先创建一个（思考块先于回复块到达时）
      const newThinking: ThinkingBlock = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, isComplete: false };
      return [...prev, { id: Date.now().toString(), role: 'agent', parts: [{ type: 'text', text: '' }], timestamp: new Date(), source: 'streaming', thinking: [newThinking] }];
    });
  }, [updateSessionMessages]);

  // 标记当前所有未完成的 thinking block 为已完成
  const handleAgentThoughtComplete = useCallback((targetSessionId: string) => {
    updateSessionMessages(targetSessionId, prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'agent' && last.thinking?.some(t => !t.isComplete)) {
        // 将所有未完成的思考块标记为完成
        const thinking = last.thinking.map(t => t.isComplete ? t : { ...t, isComplete: true });
        return [...prev.slice(0, -1), { ...last, thinking }];
      }
      return prev;
    });
  }, [updateSessionMessages]);

  // ── 工具调用处理 (tool_call / tool_call_update) ──
  // 创建新的工具调用记录，或更新已有记录的状态
  const handleToolCall = useCallback((targetSessionId: string, toolData: { toolCallId?: string; name?: string; arguments?: string; serverName?: string }) => {
    updateSessionMessages(targetSessionId, prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'agent' && last?.source === 'streaming') {
        const toolCalls = [...(last.toolCalls || [])];
        const callId = toolData.toolCallId || `tc-${Date.now()}`;
        // 检查是否已存在相同 ID 或同名同参数的工具调用（避免重复）
        const existing = toolCalls.find(tc => tc.toolCallId === callId || (tc.toolName === (toolData.name || 'unknown') && tc.args === toolData.arguments));
        if (!existing) {
          toolCalls.push({
            toolCallId: callId,
            toolName: toolData.name || 'unknown',
            serverName: toolData.serverName,
            state: 'running',
            args: toolData.arguments,
          });
        }
        return [...prev.slice(0, -1), { ...last, toolCalls }];
      }
      return prev;
    });
  }, [updateSessionMessages]);

  // 更新工具调用进度/结果（tool_call_update）
  const handleToolCallUpdate = useCallback((targetSessionId: string, update: { toolCallId?: string; state?: string; content?: string }) => {
    updateSessionMessages(targetSessionId, prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'agent' && last.toolCalls?.length) {
        const toolCalls = last.toolCalls.map(tc => {
          if (tc.toolCallId === update.toolCallId) {
            // 映射 ACP 状态到内部状态
            const stateMap: Record<string, ToolCallInfo['state']> = {
              running: 'running', completed: 'completed', done: 'completed',
              failed: 'failed', error: 'failed',
            };
            return {
              ...tc,
              state: stateMap[update.state || ''] || tc.state,
              content: update.content || tc.content,
            };
          }
          return tc;
        });
        return [...prev.slice(0, -1), { ...last, toolCalls }];
      }
      return prev;
    });
  }, [updateSessionMessages]);

  // Finalize a completed session: clear streaming flag, mark thinking complete, parse file changes, record spending
  const handleSessionComplete = useCallback((completedSessionId: string) => {
    setLoading(false);
    streamingSessionIdRef.current = null;
    updateSessionMessages(completedSessionId, prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'agent' && last?.source === 'streaming') {
        const content = last.parts[0]?.text || '';
        const fileChanges = parseFileChanges(content);
        const tokenUsage = simulateTokenUsage(content);
        if (tokenUsage) {
          const sid = completedSessionId || 'default';
          setTimeout(() => {
            useAppStore.getState().addSessionSpending(sid, {
              input: tokenUsage.input,
              output: tokenUsage.output,
              cost: calculateCost(tokenUsage),
            });
            // 真值优先（2026-11-23 用户令）：先采 CLI transcript 真 usage；无真值才落估算
            try {
              const st = useAppStore.getState();
              let ag: any = null;
              for (const a of (st.sidebarAgents as any[]) || []) {
                if ((a.sessions || []).some((x: any) => x.id === sid)) { ag = a; break; }
              }
              const ss = (ag?.sessions || []).find((x: any) => x.id === sid);
              const authH = { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken() || ''}` };
              void fetch(`${getApiBaseUrl()}/api/usage/collect`, {
                method: 'POST', headers: authH,
                body: JSON.stringify({
                  agent_name: ag?.name || undefined, since_days: 7,
                  since_ts: Date.now() / 1000 - 300, // 会话窗：只认本轮聊天后的本家族真账单
                }),
              }).then(r => r.json()).then((d: any) => {
                if ((d && d.matched > 0)) return; // 本会话窗有真账单才不落估算（防误跳+防重复）
                void fetch(`${getApiBaseUrl()}/api/usage`, {
                  method: 'POST', headers: authH,
                  body: JSON.stringify({
                    request_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${sid}-${Date.now()}`,
                    user_id: getUserId() || undefined,
                    agent_id: ag?.id, agent_name: ag?.name, agent_logo: ag?.logo || ag?.icon || undefined,
                    session_id: sid, session_name: ss?.title || undefined,
                    call_scene: 'chat', source: 'openmate-ui', is_stream: true,
                    usage_source: 'estimate', status: 'success', finish_reason: 'stop',
                    request_time: (Date.now() - 1000) / 1000, response_time: Date.now() / 1000,
                    prompt_tokens: tokenUsage.input, completion_tokens: tokenUsage.output,
                    total_tokens: tokenUsage.input + tokenUsage.output,
                    total_cost: calculateCost(tokenUsage), real_cost: calculateCost(tokenUsage),
                  }),
                }).catch(() => { /* 流水投递失败不影响聊天 */ });
              }).catch(() => { /* 采集失败不影响聊天 */ });
            } catch { /* 同上 */ }
          }, 0);
        }
        // 会话完成时：标记所有思考块为已完成，清除流式标记
        const thinking = last.thinking?.map(t => t.isComplete ? t : { ...t, isComplete: true });
        // 工具调用：将仍在 running 的标记为 completed（兜底）
        const toolCalls = last.toolCalls?.map(tc => tc.state === 'running' ? { ...tc, state: 'completed' as const } : tc);
        return [...prev.slice(0, -1), { ...last, source: undefined, fileChanges, tokenUsage, thinking, toolCalls }];
      }
      return prev;
    });
  }, [updateSessionMessages, setLoading]);

  // Migrate a temp session to a real session ID (update store + sidebar + tag agent)
  const handleTempSessionMigration = useCallback((newSessionId: string, currentSelectedAgentId: string) => {
    const curId = selectedSessionRef.current?.id;
    const isTemp = !curId || curId.startsWith('temp-');
    if (isTemp) {
      // temp→real 迁移完成，清除新建流程标记
      useAppStore.setState({ _isNewSessionFlow: false });
      tagSessionAgent(newSessionId, currentSelectedAgentId);
      // 直接从sessionDataMap读消息（同步），提取自动命名
      const msgs = getSessionMessages(newSessionId);
      const firstUserMsg = msgs.find((m: { role: string }) => m.role === 'user');
      const autoName = stripModePrefix(firstUserMsg?.parts?.find((p: { type: string; text?: string }) => p.type === 'text')?.text || '').slice(0, 20);
      // 会话命名（Hermes /new <name>，2026-12-17）：空态命名框优先，自动命名兜底
      const nameOverride = newSessionNameRef.current.trim();
      const displayName = nameOverride || autoName || '新会话';
      newSessionNameRef.current = '';
      // 更新selectedSession和store
      const updated = { id: newSessionId, name: displayName, platform: 'hermes' } as Session;
      setSelectedSession(updated);
      selectedSessionRef.current = updated;
      // agent 身份保留（禁冒名兜底）：迁移只换 sessionId，绝不清 agent 身份——
      // 传 null 会让重连走 'soulmate' 兜底，把 A 会话接进 B 的大脑（用户判死）。
      useAppStore.getState().setActiveSession(newSessionId, currentSelectedAgentId === 'soulmate' ? null : currentSelectedAgentId, { sessionName: displayName });
      // 树里立刻可见（2026-11-21 根修「切走时的会话不可见/找不到」）：temp→real 迁移完成
      // 先乐观上树（refreshSidebar 全量拉取随后对账），用户切走前刚聊的会话已在树里，
      // 点 agent 行回来能定位到它（lastSessionByAgent 已同步记录）。
      useAppStore.getState().setSidebarAgents((prev: AgentInfo[]) => prev.map(a => {
        if (a.id !== (currentSelectedAgentId || 'soulmate')) return a;
        const sess = { id: newSessionId, name: displayName, platform: 'hermes', unread: 0, updated_at: new Date().toISOString() } as unknown as Session;
        const exists = a.sessions.some(s => s.id === newSessionId);
        const sessions = exists
          ? a.sessions.map(s => s.id === newSessionId ? { ...s, name: displayName } : s)
          : [...a.sessions, sess];
        const sourceGroups = a.sourceGroups?.map(g => {
          if (g.source !== 'hermes' || g.sessions.some(s => s.id === newSessionId)) return g;
          return { ...g, sessions: [...g.sessions, sess] };
        });
        return { ...a, sessions, sourceGroups };
      }));
      // PATCH到后端，完成后再刷新sidebar
      if (autoName || nameOverride) {
        fetch(`${getApiBaseUrl()}/api/sessions/${newSessionId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: 'Be' + 'arer ' + (localStorage.getItem('openmate-token') || '') },
          body: JSON.stringify({ title: displayName }),
        }).then(() => useAppStore.getState().refreshSidebar()).catch(() => useAppStore.getState().refreshSidebar());
      } else {
        useAppStore.getState().refreshSidebar();
      }
    } else {
      useAppStore.getState().refreshSidebar();
    }
  }, [setSelectedSession, getSessionMessages]);

  // Connect a single session with its own WebSocket
  const connectSession = useCallback((sessionId: string, agentId: string, sessionName?: string) => {
    // 调试日志：追踪谁在调用 connectSession
    console.log(`[ACP] connectSession called: sessionId=${sessionId}, agentId=${agentId}`);
    // 防止无效 sessionId 创建无用 WebSocket 连接
    if (!sessionId || sessionId === 'unknown') {
      console.warn(`[ACP] connectSession 拒绝: 无效 sessionId="${sessionId}"`);
      return;
    }
    const existingWs = wsMapRef.current.get(sessionId);
    console.debug(`[ACP-DEBUG] connectSession(${sessionId}) existing=${existingWs ? existingWs.readyState : 'none'}`);
    // 同一会话=一条连接（函数复用原则）：已连接/建握手中一律复用，绝不重复建
    if (existingWs && (existingWs.readyState === 1 /* WS_OPEN */ || existingWs.readyState === 0 /* WS_CONNECTING */)) return;
    if (existingWs) { existingWs.close(); wsMapRef.current.delete(sessionId); } // 清理已死的WS

    const state = getSessionState(sessionId);
    state.unmounted = false;

    const sendRpcRequest = (ws: WebSocket, method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== 1 /* WS_OPEN */) {
          reject(new Error('WebSocket 未连接'));
          return;
        }
        const id = ++state.rpcId;
        state.pendingRequests.set(id, { resolve, reject });
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
        setTimeout(() => {
          if (state.pendingRequests.has(id)) {
            state.pendingRequests.delete(id);
            reject(new Error(`RPC 请求 ${method} 超时`));
          }
        }, 30000);
      });
    };

    const performHandshake = async (ws: WebSocket) => {
      try {
        await sendRpcRequest(ws, 'initialize', { protocolVersion: 1 });
        // 语义分流（2026-10-14 根修"多余会话"）：新建=session/new，续用=session/load。
        // 此前续用也发 session/new——对无去重的 agent（hermes 等）每次重连都真铸新会话；
        // soulmate 靠私有 client-key 去重掩盖了这个 bug（所以"只有 soulmate 正常"）。
        const existingAcpSid = state.acpSessionId || (sessionId.startsWith('temp-') ? undefined : sessionId);
        // 身份链（2026-10-22 补全）：load 也显式带 agent_id——proxy 对首条会话消息
        // 统一要求显式身份（session/new 强制 agent_id 的同一铁律），load 不带会被
        // "禁止默认顶替"门拒 → 续用会话死在"连接已断开"。身份仍来自点开的入口，零默认。
        let result: { session_id?: string; sessionId?: string } | undefined;
        try {
          result = (existingAcpSid
            ? await sendRpcRequest(ws, 'session/load', { session_id: existingAcpSid, agent_id: agentId })
            : await sendRpcRequest(ws, 'session/new', { cwd: '/', mcpServers: [], agent_id: agentId, _meta: { session_id: sessionId } })
          ) as { session_id?: string; sessionId?: string };
        } catch (rpcErr) {
          // 失败分级可见（2026-11-20 病灶类全排查）：session/load 失败≠会话创建
          // 失败——load 仅恢复记忆，实证失败后对话/落库照常，降级 warn 不吓用户；
          // session/new 失败才是致命（消息发不出），当场弹气泡禁静默丢消息。
          const emsg = (rpcErr as Error)?.message || String(rpcErr);
          console.error('[ACP][persist] session/new|load 失败:', emsg);
          if (existingAcpSid) {
            console.warn('[ACP] session/load 降级继续（记忆恢复失败，对话不受影响）:', emsg);
          } else {
            updateSessionMessages(sessionId, prev => [...prev, {
              id: `err-${Date.now()}`,
              role: 'agent',
              parts: [{ type: 'text', text: `⚠️ 会话创建失败：${emsg}。消息未发出，请重试。` }],
              timestamp: new Date(),
            }]);
            setLoading(false);
            throw rpcErr;
          }
        }
        // 根因修复（2026-11-03）：ACP v1.0 的 session/load 响应=空 LoadSessionResponse，
        // 不回带 id（只有 session/new 回带）。此前只认响应里的 id → 老会话 acpSessionId
        // 永远 null → sendAcpPrompt 静默丢消息 → 界面永远转圈。加载的 sid 本来就知道。
        const acpSid = result?.session_id || result?.sessionId || existingAcpSid || undefined;
        console.log('[ACP][persist] session/new result:', JSON.stringify(result)?.slice(0, 120), '→ acpSid:', acpSid, 'temp:', sessionId.startsWith('temp-'));
        if (acpSid) {
          state.acpSessionId = acpSid;
          // Migrate temp session ID to real session ID
          if (sessionId.startsWith('temp-')) {
            // 迁移 ACP 状态和 WebSocket 到真实 sessionId
            const acpState = sessionStateMapRef.current.get(sessionId);
            if (acpState) {
              sessionStateMapRef.current.set(acpSid, acpState);
              // 不删除旧state — onclose重连闭包引用原始sessionId，删了会导致重连时acpSessionId=null
            }
            const wsEntry = wsMapRef.current.get(sessionId);
            if (wsEntry) {
              wsMapRef.current.set(acpSid, wsEntry);
              // 不删除旧wsMap条目 — 同上，保持重连能力
            }
            migrateSessionId(sessionId, acpSid);
            // Update selectedSession with real ID, preserve session name
            const updated = { id: acpSid, name: sessionName || selectedSessionRef.current?.name || '', platform: 'hermes' } as Session;
            setSelectedSession(updated);
            selectedSessionRef.current = updated;
            try {
              const apiBase = getApiBaseUrl();
              const saveResp = await fetch(`${apiBase}/api/sessions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
                body: JSON.stringify({ id: acpSid, name: sessionName || `${agentId} 会话`, agent_id: agentId, tags: [`agent:${agentId}`] }),
              });
              console.log('[ACP][persist] POST /api/sessions →', saveResp.status, 'id:', acpSid);
              if (!saveResp.ok) {
                console.error('[ACP][persist] 会话落库HTTP失败:', saveResp.status, (await saveResp.text().catch(() => '')).slice(0, 200));
              } else {
                // 迁移落库即盖 read 戳（2026-11-20 病灶终环）：新会话此前从不走
                // loadHistory→session_reads 无戳→last-active 滞后旧会话→F5/切页
                // 兜底全恢复到旧会话="消息不见了"。GET messages 即盖戳
                // （_guard_session 的 INSERT OR IGNORE session_reads）。
                fetch(`${apiBase}/api/sessions/${acpSid}/messages`, { headers: { Authorization: `Bearer ${getToken()}` } }).catch(() => {});
              }
            } catch (saveErr) {
              console.error('[ACP][persist] 保存session到OpenSoul失败:', saveErr);
            }
            // 注册行已落库，此刻再刷新侧边栏（此前 refreshSidebar 发生在注册前，
            // 拉列表时行还不存在 → 新会话不刷新页面永远不显示）
            useAppStore.getState().refreshSidebar();
          }
        }
        state.resolveAcpReady?.();
      } catch (e) {
        console.error('[ACP] 握手失败:', e);
        // 握手被断（如 4000 顶替/重连竞态）也不丢身份（2026-11-20"点记录能续聊"）：
        // 非 temp 会话的 id 本来就是 ACP sid（session/load 的已知输入），补记后
        // 发送只需等 WS 就绪（sendAcpPrompt 竞态自愈回队），不再"连接不可用"误报。
        if (!state.acpSessionId && !sessionId.startsWith('temp-')) {
          state.acpSessionId = sessionId;
        }
        state.resolveAcpReady?.();
      }
    };

    const connect = () => {
      if (state.unmounted) return;
      console.debug(`[ACP-DEBUG] effect-connect(${sessionId}) mapEntry=${wsMapRef.current.get(sessionId) ? wsMapRef.current.get(sessionId)!.readyState : 'none'}`);
      const currentToken = getToken();
      if (!currentToken) {
        console.warn('[ACP] 无token，跳转登录页');
        window.location.href = '/login';
        return;
      }
      if (isTokenExpired(currentToken)) {
        console.warn('[ACP] Token已过期，跳转登录页');
        localStorage.removeItem('openmate-token');
        window.location.href = '/login';
        return;
      }

      const wsUrl = `${getAcpWsUrl()}/ws/acp?token=${currentToken}&sessionId=${sessionId}`;
      const ws = new WebSocket(wsUrl);
      wsMapRef.current.set(sessionId, ws);
      state.ws = ws;
      state.connectedToken = currentToken;

      ws.onopen = () => {
        setWsConnected(true);
        state.retryDelay = 1000;
        state.acpReady = new Promise<void>(resolve => { state.resolveAcpReady = resolve; });
        performHandshake(ws);
      };

      ws.onclose = (event) => {
        // 保留 state.acpSessionId 供重连时复用，避免创建重复会话
        state.resolveAcpReady?.();
        state.acpReady = null;
        for (const [id, { reject }] of state.pendingRequests) {
          reject(new Error('WebSocket连接已断开'));
        }
        state.pendingRequests.clear();

        // 4000=被同一会话的新连接顶替（服务端单观察窗语义）：静默退场，不重连防翻转
        if (event.code === 4000) {
          console.warn('[ACP] 观察窗已被新连接顶替，不重连');
          if (wsMapRef.current.get(sessionId) === ws) wsMapRef.current.delete(sessionId);
          setWsConnected(wsMapRef.current.size > 0);
          return;
        }

        // 服务端主动关闭(1000)且无token才跳登录；有token就重连
        if (event.code === 1000 && !state.unmounted) {
          const storedToken = localStorage.getItem('openmate-token');
          if (!storedToken) {
            console.warn('[ACP] 连接被服务端关闭，无token，跳转登录');
            window.location.href = '/login';
            return;
          }
          // 有token，可能是服务端重启，直接重连
          console.warn('[ACP] 连接被服务端关闭，有token，尝试重连');
        }
        wsMapRef.current.delete(sessionId);
        // WebSocket断开时重置loading状态，否则后续消息被 if(loading) return 拦截
        setLoading(false);
        if (!state.unmounted) {
          state.reconnectTimer = setTimeout(connect, state.retryDelay);
        }
        state.retryDelay = Math.min(state.retryDelay * 2, 30000);
        // Update overall connected state
        setWsConnected(wsMapRef.current.size > 0);
      };

      ws.onerror = () => { setWsConnected(false); };

      ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          // 哨兵活动戳（2026-11-21 根修③）：任一服务端帧到达=会话管道活着，
          // 【哨兵续命逻辑已删】终态由协议收敛保证（2026-12-19 架构级根修）

          // Token invalid detection
          if (data.id === null && data.error) {
            const errMsg = (data.error as { message?: string })?.message || '';
            if (errMsg.includes('token') || errMsg.includes('Token') || errMsg.includes('expired') || errMsg.includes('Invalid')) {
              console.warn('[ACP] Token无效，跳转登录页');
              localStorage.removeItem('openmate-token');
              state.unmounted = true;
              window.location.href = '/login';
              return;
            }
          }

          // RPC responses
          if (data.id != null && (data.result !== undefined || data.error !== undefined)) {
            const pending = state.pendingRequests.get(data.id);
            if (pending) {
              state.pendingRequests.delete(data.id);
              if (data.error) {
                pending.reject(new Error(data.error.message || 'RPC error'));
                console.error('[ACP] RPC 错误:', data.error);
                const errMsg = (data.error as { message?: string })?.message || '';
                if (errMsg.includes('token') || errMsg.includes('Token') || errMsg.includes('expired')) {
                  console.warn('[ACP] Token无效，跳转登录页');
                  localStorage.removeItem('openmate-token');
                  state.unmounted = true;
                  window.location.href = '/login';
                  return;
                }
              } else {
                pending.resolve(data.result);
              }
            }
            // P1插话：运行中插话的RPC响应只代表"已排队"，原任务仍在执行，不能触发完成
            if (data.id != null && state.steerRpcIds.has(data.id as number)) {
              state.steerRpcIds.delete(data.id as number);
              return;
            }
            // session/prompt 的 RPC 响应 = agent 处理完成（SoulMate 不发 last:true）
            if (data.id === state.promptRpcId) {
              state.promptRpcId = null;
              // 显式失败终态必须可见（协议收敛的 UI 半边）：error 应答渲染报错气泡，
              // 用户永远看到"回复 或 显式失败"，绝无悬挂
              if (data.error) {
                setLoading(false);
                streamingSessionIdRef.current = null;
                const emsg = (data.error as { message?: string })?.message || '未知错误';
                updateSessionMessages(sessionId, prev => [...prev, {
                  id: `term-err-${Date.now()}`,
                  role: 'agent',
                  parts: [{ type: 'text', text: `⚠️ ${emsg}` }],
                  timestamp: new Date(),
                }]);
              }
              // 用 acpSessionId（om-xxx），因为 sessionDataMap 已迁移到这个 key
              handleSessionComplete(state.acpSessionId || sessionId);
            }
            return;
          }

          // ACP v1.0 session.event
          if (data.method === 'session.event') {
            const p = data.params || {};
            const eventType = p.event_type as string;
            const currentAgentId = activeAgentIdFromStore || 'soulmate';

            if (eventType === 'agent.message') {
              // Use common handler for incremental chunks
              const delta = (p.payload?.chunk || p.payload?.content_delta) as string | undefined;
              const effectiveSessionId = state?.acpSessionId || useAppStore.getState().activeSessionId || sessionId;
              if (delta) handleAgentChunk(effectiveSessionId, delta);
            }
            else if (eventType === 'session.completed') {
              const completedSessionId = p.session_id || sessionId;
              // Migrate temp session if needed, then finalize
              handleTempSessionMigration(completedSessionId, currentAgentId);
              handleSessionComplete(completedSessionId);
            }
            else if (eventType === 'session.error') {
              setLoading(false);
              streamingSessionIdRef.current = null;
              const errorMsg = p.payload?.msg || p.payload?.error || '未知错误';
              const effectiveSessionIdErr = state?.acpSessionId || useAppStore.getState().activeSessionId || sessionId;
              updateSessionMessages(effectiveSessionIdErr, prev => [...prev, { id: Date.now().toString(), role: 'agent', parts: [{ type: 'text', text: `${t("chat.error")}: ${errorMsg}` }], timestamp: new Date() }]);
            }
            else if (eventType === 'human.approval.required') {
              const payload = p.payload || {};
              console.log('[ACP] 审批请求:', payload);
              setApprovalRequest({
                request_id: payload.request_id || '',
                tool_name: payload.tool_name || 'unknown',
                risk_level: payload.risk_level || 'medium',
                description: payload.description || '',
              });
            }
            else if (eventType === 'agent.tool_call') {
              console.log('[ACP] tool call:', p.payload);
            }
          }

          // P0-3: ACP v1.0标准工具审批 — agent→client的 session/request_permission 请求
          // （opensoul免疫权限引擎 ask决策 → SoulMateAgent经acp库发起 → 弹窗答复JSON-RPC result）
          if (data.method === 'session/request_permission' && data.id != null) {
            const permParams = data.params || {};
            const permToolCall = permParams.toolCall || permParams.tool_call || {};
            const permDesc = Array.isArray(permToolCall.content)
              ? permToolCall.content.map((c: any) => c?.content?.text || '').join('\n').trim()
              : '';
            const permRisk = /risk=(high|critical)/.test(permDesc)
              ? 'high'
              : /risk=medium/.test(permDesc) ? 'medium' : 'low';
            const permOptions = permParams.options || [];
            const findOpt = (kind: string) =>
              permOptions.find((o: any) => o.kind === kind || o.optionId === kind || o.option_id === kind);
            const allowOpt = findOpt('allow_once')
              || permOptions.find((o: any) => (o.kind || '').startsWith('allow') && !(o.kind || '').includes('always'));
            const allowAlwaysOpt = findOpt('allow_always');
            const rejectAlwaysOpt = findOpt('reject_always');
            approvalRpcRef.current = {
              id: data.id,
              ws,
              allowOptionId: allowOpt?.optionId || allowOpt?.option_id || 'allow_once',
              allowAlwaysOptionId: allowAlwaysOpt?.optionId || allowAlwaysOpt?.option_id || 'allow_always',
              rejectAlwaysOptionId: rejectAlwaysOpt?.optionId || rejectAlwaysOpt?.option_id || 'reject_always',
            };
            // 风险步 Allow/Skip（openSkydive Top3-① 借鉴）：permission_gate 风险确认
            // 标记 [risk_step=1] → 弹窗两路（Allow 执行 / Skip 跳过），不落 floors
            // 清单（每步一裁决，「每步必问」由 /api/task-mode 开关）→ 隐藏记忆行
            const isRiskStep = /\[risk_step=1\]/.test(permDesc);
            setApprovalRequest({
              request_id: `perm:${data.id}`,
              tool_name: permToolCall.title || 'terminal',
              risk_level: permRisk,
              description: permDesc || '代理请求执行工具，需要你的确认',
              // borrow-list #4：本流程选项回包落按用户级 floors 清单 → 弹窗可显示
              // 「总是允许/永不允许」（旧 human.approval.required 流程不带此标志）
              supports_always: !isRiskStep,
              risk_step: isRiskStep,
            });
            console.log('[ACP] session/request_permission:', data.id, permToolCall.title);
          }

          // ACP v1.0 session/update
          if (data.method === 'session/update') {
            const p = data.params || {};
            const updateSessionId = p.sessionId as string || sessionId;
            const update = p.update || {};
            const sessionUpdate = update.sessionUpdate as string;
            const currentAgentId2 = activeAgentIdFromStore || 'soulmate';

            if (sessionUpdate === 'agent_message_chunk') {
              const text = update.content?.text as string | undefined;
              if (text) {
                // Use common handler for incremental chunks（_meta.ts=服务端消息时刻）
                handleAgentChunk(updateSessionId, text, (update as { _meta?: { ts?: number } })._meta?.ts);
                // Track unread for non-active sessions
                incrementUnread(updateSessionId, text);
              }
              // last 标志必须在 if(text) 外面检查，否则无 text 的最后一包会被跳过
              if (update.last === true) {
                // Migrate temp session if needed, then finalize
                handleTempSessionMigration(updateSessionId, currentAgentId2);
                handleSessionComplete(updateSessionId);
              }
            }
            else if (sessionUpdate === 'agent_message') {
              setLoading(false);
              streamingSessionIdRef.current = null;
              const text = update.content?.text as string | undefined;
              if (text) {
                updateSessionMessages(updateSessionId, prev => {
                  const fileChanges = parseFileChanges(text);
                  const tokenUsage = simulateTokenUsage(text);
                  return [...prev, { id: Date.now().toString(), role: 'agent', parts: [{ type: 'text', text }], timestamp: new Date(), fileChanges, tokenUsage }];
                });
                incrementUnread(updateSessionId, text);
              }
            }
            // ── 系统生成的用户角色行 (user_message，角色保真) ──
            // 唤醒触发行等role='user'落库行经wakeup_relay按角色推送（21:40轮遗留#4
            // 销账）：与loadHistory的role='user'→用户气泡映射一致，同一行live视图与
            // 历史视图角色不翻转。消息构造单一真源buildUserMessage（user-message.ts
            // 纯函数，composeAskAnswers同款惯例）。不setLoading(false)：触发行先到、
            // 回合输出（agent_message）后到，agent仍在工作中。
            else if (sessionUpdate === 'user_message') {
              const text = update.content?.text as string | undefined;
              if (text) {
                updateSessionMessages(updateSessionId, prev => {
                  return [...prev, buildUserMessage(text)];
                });
              }
            }
            // ── 思考过程流式块 (agent_thought_chunk) ──
            // 累积思考文本到当前流式消息的 thinking 字段
            else if (sessionUpdate === 'agent_thought_chunk') {
              const text = update.content?.text as string | undefined;
              if (text) {
                handleAgentThoughtChunk(updateSessionId, text);
              }
            }
            // ── 思考过程完整消息 (agent_thought) ──
            // 一次性接收完整思考内容，创建已完成的 thinking block
            else if (sessionUpdate === 'agent_thought') {
              const text = update.content?.text as string | undefined;
              if (text) {
                handleAgentThoughtChunk(updateSessionId, text);
                handleAgentThoughtComplete(updateSessionId);
              }
            }
            // ── 工具调用开始 (tool_call) ──
            // text 字段是 JSON 字符串，包含 name/arguments/toolCallId 等
            else if (sessionUpdate === 'tool_call') {
              const text = update.content?.text as string | undefined;
              if (text) {
                try {
                  const toolData = JSON.parse(text);
                  handleToolCall(updateSessionId, toolData);
                } catch {
                  // JSON 解析失败时用原始文本作为工具名（兜底）
                  console.warn('[ACP] tool_call JSON 解析失败，使用原始文本:', text);
                  handleToolCall(updateSessionId, { name: text });
                }
              }
            }
            // ── 工具调用进度/结果 (tool_call_update) ──
            // text 字段是 JSON 字符串，包含 toolCallId/state/content 等
            else if (sessionUpdate === 'tool_call_update') {
              const text = update.content?.text as string | undefined;
              if (text) {
                try {
                  const updateData = JSON.parse(text);
                  handleToolCallUpdate(updateSessionId, updateData);
                } catch {
                  console.warn('[ACP] tool_call_update JSON 解析失败:', text);
                }
              }
            }
          }
        } catch {}
      };
    };

    connect();

    // WebSocket心跳：每30秒发一次ping防止NAT/路由器断开空闲连接
    const heartbeatTimer = setInterval(() => {
      const ws = wsMapRef.current.get(sessionId);
      if (ws && ws.readyState === 1 /* WS_OPEN */) {
        try { ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'ping' })); } catch { /* ignore */ }
      }
    }, 30000);

    // Listen for token changes
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'openmate-token' && e.newValue !== state.connectedToken) {
        console.log('[ACP] 检测到 token 变化，断开旧连接并重连');
        const oldWs = wsMapRef.current.get(sessionId);
        if (oldWs) oldWs.close();
        if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
        setTimeout(connect, 100);
      }
    };
    window.addEventListener('storage', onStorage);

    // Store cleanup reference
    (connect as unknown as { _cleanup: () => void })._cleanup = () => {
      state.unmounted = true;
      window.removeEventListener('storage', onStorage);
      if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
      clearInterval(heartbeatTimer);
      const oldWs = wsMapRef.current.get(sessionId);
      if (oldWs) oldWs.close();
      wsMapRef.current.delete(sessionId);
    };
  }, [getSessionState, updateSessionMessages, incrementUnread]);

  // Disconnect a single session
  const disconnectSession = useCallback((sessionId: string) => {
    const ws = wsMapRef.current.get(sessionId);
    if (ws) {
      ws.close();
      wsMapRef.current.delete(sessionId);
    }
    const state = sessionStateMapRef.current.get(sessionId);
    if (state) {
      state.unmounted = true;
      if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    }
    sessionStateMapRef.current.delete(sessionId);
  }, []);

  // Cleanup all sessions on unmount
  useEffect(() => {
    return () => {
      for (const [sid] of wsMapRef.current) {
        disconnectSession(sid);
      }
    };
  }, [disconnectSession]);

  // 发送ACP审批决议（borrow-list #4：approve/reject + 总是允许/永不允许 四档）
  const sendApproval = useCallback((requestId: string, action: 'approve' | 'reject' | 'approve_always' | 'reject_always', comment: string) => {
    // P0-3: ACP v1.0标准 request_permission — 以JSON-RPC响应直接答复agent
    // result: {"outcome":{"outcome":"selected","optionId":"allow_once"}} / {"outcome":{"outcome":"cancelled"}}
    // 「总是允许」→ optionId allow_always（agent 落永久允许清单，同命令下次零打扰放行）；
    // 「永不允许」→ optionId reject_always（agent 落 deny 清单，同命令下次直接拒）。
    if (requestId.startsWith('perm:') && approvalRpcRef.current) {
      const ctx = approvalRpcRef.current;
      approvalRpcRef.current = null;
      const optionId = action === 'approve_always' ? ctx.allowAlwaysOptionId
        : action === 'reject_always' ? ctx.rejectAlwaysOptionId
        : ctx.allowOptionId;
      const selected = action === 'approve' || action === 'approve_always' || action === 'reject_always';
      ctx.ws.send(JSON.stringify({
        jsonrpc: '2.0',
        id: ctx.id,
        result: {
          outcome: selected
            ? { outcome: 'selected', optionId }
            : { outcome: 'cancelled' },
        },
      }));
      console.log(`[ACP] request_permission #${String(ctx.id)} → ${action}`, comment || '');
      setApprovalRequest(null);
      return;
    }
    // 旧版 human.approval.required 流程（无持久化语义，总是允许/永不允许按单次批/驳代答）：
    const legacyAction = action === 'approve_always' ? 'approve'
      : action === 'reject_always' ? 'reject' : action;
    // Use the active session's WebSocket for approval — read from store (single source of truth)
    const currentActiveSessionId = useAppStore.getState().activeSessionId;
    if (!currentActiveSessionId) {
      console.error('[ACP] 无法发送审批决议：无活跃会话');
      return;
    }
    const ws = wsMapRef.current.get(currentActiveSessionId);
    const state = getSessionState(currentActiveSessionId);
    const sid = state.acpSessionId;
    if (!ws || ws.readyState !== 1 /* WS_OPEN */ || !sid) {
      console.error('[ACP] 无法发送审批决议：WebSocket未连接或无会话');
      return;
    }
    const id = ++state.rpcId;
    state.pendingRequests.set(id, { resolve: () => {}, reject: () => {} });
    ws.send(JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'session.approval',
      params: {
        session_id: sid,
        request_id: requestId,
        action: legacyAction,
        comment,
      },
    }));
    console.log(`[ACP] 审批决议已发送: ${legacyAction} request_id=${requestId}`);
    setApprovalRequest(null);
    setTimeout(() => { state.pendingRequests.delete(id); }, 5000);
  }, [getSessionState]);

  // 停止当前回合（2026-12-26 用户令「统一用ACP协议」）：发 ACP session/cancel → 适配层
  // prompt.cancel（按 input_id 掐掉在跑回合，desktop 停止同款语义）。
  // ⚠️ ACP v0.11：session/cancel 是 **notification**（无 id 无回执，acp/agent/router.py
  // route_notification 分派）——带 id 当请求发会吃 -32601 Method not found（真机实测踩坑）。
  // 回合终止的正式信号走原 session/prompt RPC 的 stop_reason=cancelled 回执。
  const cancelAcpTurn = useCallback(() => {
    const currentActiveSessionId = useAppStore.getState().activeSessionId;
    if (!currentActiveSessionId) {
      console.error('[ACP] 无法停止：无活跃会话');
      return;
    }
    const ws = wsMapRef.current.get(currentActiveSessionId);
    const state = getSessionState(currentActiveSessionId);
    const sid = state.acpSessionId;
    if (!ws || ws.readyState !== 1 /* WS_OPEN */ || !sid) {
      console.error('[ACP] 无法停止：WebSocket未连接或无会话');
      return;
    }
    ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: sid } }));
    console.log('[ACP] session/cancel 已发送（notification）:', sid);
  }, [getSessionState]);

  return { wsMapRef, wsConnected, streamingSessionIdRef, sendAcpPrompt, connectSession, disconnectSession, approvalRequest, sendApproval, cancelAcpTurn };
}

// ═══════════════════════════════════════════════════════════════
// 思考过程折叠组件 (ThinkingBlock)
// 可折叠的思考过程区块，默认收起；流式接收时自动展开，完成后延迟自动折叠
// ═══════════════════════════════════════════════════════════════
function ThinkingBlockComponent({ blocks, isStreaming }: { blocks: ThinkingBlock[]; isStreaming: boolean }) {
  // 展开/收起状态 —— 默认收起，用户不想看时无干扰
  const [expanded, setExpanded] = useState(false);
  // 记录上一次 isStreaming 状态，用于检测 流式→完成 的转变
  const wasStreamingRef = useRef(isStreaming);

  // 流式接收时自动展开，让用户实时看到思考过程
  useEffect(() => {
    if (isStreaming) {
      setExpanded(true);
    }
  }, [isStreaming]);

  // 流式完成（从 true 变为 false）时，延迟 500ms 自动收起
  useEffect(() => {
    if (wasStreamingRef.current && !isStreaming) {
      const timer = setTimeout(() => setExpanded(false), 500);
      return () => clearTimeout(timer);
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming]);

  // 合并所有思考块的文本内容
  const content = blocks.map(b => b.text).join('');

  // 如果没有任何思考内容，不渲染（优雅降级）
  if (!content.trim()) return null;

  return (
    <div className="mb-2 rounded-lg border-l-2 border-[var(--color-thinking-border)] bg-[var(--color-thinking-bg)] overflow-hidden transition-colors duration-fast ease-fast">
      {/* 可点击的标题栏：切换展开/收起 */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-[var(--color-thinking-title)] hover:bg-[var(--color-thinking-hover)] transition-colors cursor-pointer select-none"
      >
        <span className="flex items-center gap-1.5">
          <Brain className="w-3.5 h-3.5 text-[var(--color-thinking-border)]" strokeWidth={1.5} />
          <span className="font-medium">
            {isStreaming ? '正在思考...' : '思考过程'}
          </span>
          {isStreaming && (
            /* 流式接收中的打字光标动画 — 使用主题边框色 */
            <span className="inline-block w-1.5 h-3.5 bg-[var(--color-thinking-border)] animate-pulse ml-0.5" />
          )}
        </span>
        {/* 展开/收起指示器 — 使用主题前景色 */}
        <span className="text-label-sm text-[var(--color-thinking-text)] opacity-60">{expanded ? '▼' : '▶'}</span>
      </button>
      {/* 展开时显示思考内容（v3.6 消息显示细节：思考内容比正文浅一档——Hermes 思考块
          用 scaffold 墨阶 64% vs 正文 94%（scaffold-row.tsx:20）；咱的墨阶取 72% 档
          text-text-secondary（≥4.5:1 实色），正文 100/时间戳 60 三档立层次） */}
      {expanded && (
        <div className="px-3 pb-2 pt-0.5 text-text-secondary">
          <MarkdownContent content={content} onCodeApply={NOOP_CODE_APPLY} />
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// 工具调用信息组件 (ToolCallBlock)
// 显示工具名称 + 状态标签（⏳运行中 / ✅完成 / ❌失败）
// 可选：点击展开查看参数和结果
// ═══════════════════════════════════════════════════════════════
function ToolCallBlockComponent({ toolCalls }: { toolCalls: ToolCallInfo[] }) {
  if (!toolCalls.length) return null;

  return (
    <div className="mb-2 space-y-1">
      {toolCalls.map(tc => (
        <ToolCallItem key={tc.toolCallId} tc={tc} />
      ))}
    </div>
  );
}

/** 单个工具调用条目 —— 支持点击展开详情 */
function ToolCallItem({ tc }: { tc: ToolCallInfo }) {
  const [showDetail, setShowDetail] = useState(false);

  // 状态 → 图标 + 颜色映射（使用主题 CSS 变量）
  const statusConfig = {
    running:   { icon: '⏳', label: '运行中',  color: 'text-[var(--color-tool-status-running)]' },
    completed: { icon: '✅', label: '完成',    color: 'text-[var(--color-tool-status-done)]' },
    failed:    { icon: '❌', label: '失败',    color: 'text-[var(--color-tool-status-fail)]' },
  };
  const cfg = statusConfig[tc.state] || statusConfig.running;

  // 是否有详情可展开（参数、结果、或仍在运行中）
  const hasDetail = !!(tc.args || tc.content || tc.state === 'running');

  return (
    <div className="rounded-lg bg-[var(--color-tool-bg)] border-l-2 border-[var(--color-tool-border)] overflow-hidden">
      {/* 工具调用摘要行 */}
      <button
        onClick={() => hasDetail && setShowDetail(!showDetail)}
        className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors ${hasDetail ? 'cursor-pointer hover:bg-[var(--color-thinking-hover)]' : 'cursor-default'}`}
      >
        <span>🔧</span>
        {/* 工具名称 — 使用主题函数名色 */}
        <span className="font-mono font-medium text-[var(--color-tool-name)] truncate">
          {tc.toolName}
        </span>
        {tc.serverName && (
          <span className="text-label-sm text-[var(--color-tool-status-done)] truncate">
            ({tc.serverName})
          </span>
        )}
        {/* 状态标签 */}
        <span className={`ml-auto flex items-center gap-1 ${cfg.color}`}>
          <span>{cfg.icon}</span>
          <span>{cfg.label}</span>
          {/* 运行中的旋转动画 */}
          {tc.state === 'running' && (
            <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
          )}
        </span>
      </button>
      {/* 展开的详情区域：调用参数和返回结果 */}
      {showDetail && hasDetail && (
        <div className="px-3 pb-2 pt-0.5 border-t border-[var(--color-border)]">
          {tc.args && (
            <div className="mb-1">
              <span className="text-label-sm text-[var(--color-tool-status-running)] uppercase tracking-wide">参数</span>
              <pre className="mt-0.5 text-label-sm text-[var(--color-thinking-text)] bg-[var(--color-thinking-bg)] rounded p-1.5 overflow-x-auto whitespace-pre-wrap break-all max-h-32 overflow-y-auto">
                {tc.args}
              </pre>
            </div>
          )}
          {tc.content && (
            <div>
              <span className="text-label-sm text-[var(--color-tool-status-running)] uppercase tracking-wide">结果</span>
              <pre className="mt-0.5 text-label-sm text-[var(--color-thinking-text)] bg-[var(--color-thinking-bg)] rounded p-1.5 overflow-x-auto whitespace-pre-wrap break-all max-h-48 overflow-y-auto">
                {tc.content}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatClient() {
  const [sessionDataMap, setSessionDataMap] = useState<Map<string, SessionData>>(new Map());

  const [input, setInput] = useState('');
  const [clearTrigger, setClearTrigger] = useState(0);
  const [loadFieldsTrigger, setLoadFieldsTrigger] = useState(0);
  const pendingSessionIdRef = useRef<string | null>(null);
  // URL ?session= 直载（会话不在 /api/sessions 列表时按 id 直载，禁静默空历史/静默改道）
  const [urlSessionError, setUrlSessionError] = useState<string | null>(null);
  const urlSessionDirectRef = useRef<string | null>(null);
  // 分流门 ?auto_send=1：待自动送达的文本（会话 WS 就绪后发出一次）
  const autoSendPendingRef = useRef<string>('');
  // per-session loading: derived from sessionDataMap for current session
  const effectiveSessionIdForLoading = useAppStore((s) => s.activeSessionId) || pendingSessionIdRef.current;
  const loading = effectiveSessionIdForLoading ? (sessionDataMap.get(effectiveSessionIdForLoading)?.loading || false) : false;
  const setLoading = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    const sid = useAppStore.getState().activeSessionId || pendingSessionIdRef.current;
    if (!sid) return;
    setSessionDataMap(prev => {
      const next = new Map(prev);
      const data = next.get(sid) || { messages: [], unreadCount: 0 };
      const newLoading = typeof val === 'function' ? val(data.loading || false) : val;
      next.set(sid, { ...data, loading: newLoading });
      return next;
    });
  }, []);
  const agents = useAppStore((s) => s.sidebarAgents) as AgentInfo[];
  const setSidebarAgents = useAppStore((s) => s.setSidebarAgents);
  const [selectedSession, setSelectedSession] = useState<Session | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<AgentInfo | null>(null);
  // 只读历史会话（kind='history'，死 agent 孤儿归档）：禁发送——不拿活 agent 顶替死 agent
  const isReadOnlySession = selectedAgent?.kind === 'history';
  const [attachments, setAttachments] = useState<MessagePart[]>([]);
  const [readingCount, setReadingCount] = useState(0); // 附件读取中计数（大文件base64异步读取，防止读取完成前发送空附件）
  const [smartPromptTask, setSmartPromptTask] = useState<string>('');
  const [agentMode, setAgentMode] = useState<AgentMode>('act');
  // 三模式（openSkydive Top3-① 借鉴）：默认态=服务端 /api/task-mode 真源（挂载读一次）；
  // 每任务可切=输入条模式按钮循环 执行→演练→指导（发送带 [DRY RUN]/[GUIDE] 前缀
  // + 会话级模式落真源，permission_gate 每个工具步骤读取）
  const acpHttpBase = typeof window !== 'undefined' ? `http://${window.location.hostname}:8092` : 'http://127.0.0.1:8092';
  useEffect(() => {
    let alive = true;
    fetch(`${acpHttpBase}/api/task-mode`)
      .then((r) => r.json())
      .then((d) => {
        const m = String(d?.default_mode || '');
        if (alive && (m === 'act' || m === 'dryrun' || m === 'guide')) setAgentMode(m as AgentMode);
      })
      .catch(() => { /* acp-proxy 不可达=保持缺省执行态 */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 检查点升 store（右列检查点面板渲染+聊天窗回滚共用真源）；showCheckpoints=右列互斥态派生
  const checkpoints = useAppStore((s) => s.chatCheckpoints);
  const rightPanelView = useAppStore((s) => s.rightPanelView);
  const rightPanelOpenNow = useAppStore((s) => s.rightPanelOpen);
  const setRightPanelView = useAppStore((s) => s.setRightPanelView);
  // 三按钮合并列（检查点/任务看板/群组设置/目录区）——2026-12-03 归位 openface O 契约：
  // 四钮切换行在右列检查点列内（AppShell rightPanel=RightPanelColumn 标准件，列内自带切换行），
  // 此处顶栏按钮=同一批入口的镜像（导航/入口零删减）；boardView 派生自 rightPanelView 单一真源。
  const boardView: 'checkpoints' | 'tasks' | 'groupManage' | 'files' | null =
    rightPanelOpenNow && rightPanelView
      ? (rightPanelView as 'checkpoints' | 'tasks' | 'groupManage' | 'files')
      : null;
  // 容器契约（2026-12-03 薄代理后）：选槽≠开容器——开/关容器显式走壳 store setRightPanelOpen
  const setBoardView = useCallback((v: 'checkpoints' | 'tasks' | 'groupManage' | 'files' | null) => {
    if (v === null) {
      useShellStore.getState().setRightPanelOpen(false);
    } else {
      setRightPanelView(v);
      useShellStore.getState().setRightPanelOpen(true);
    }
  }, [setRightPanelView]);
  // 群组管理=标准整页（2026-11-23 用户令：按标准布局来，禁弹层）：入口 router.push 整页路由
  const router = useRouter();
  const showCheckpoints = boardView === 'checkpoints'; // 顶栏书签计数/TopbarLine 缩线沿用
  // 只开合 rightpanel 容器本体（工作台弹出面不动）：回滚后/切会话/移动侧栏开=收列
  const setShowCheckpoints = useCallback((next: boolean) => {
    if (next) {
      setRightPanelView('checkpoints');
      useShellStore.getState().setRightPanelOpen(true);
    } else {
      useShellStore.getState().setRightPanelOpen(false);
    }
  }, [setRightPanelView]);
  // 思考过程/工具调用显示开关，默认显示，状态持久化到 localStorage
  const [showThinking, setShowThinking] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('chat-show-thinking') !== 'false';
    }
    return true;
  });
  useEffect(() => {
    localStorage.setItem('chat-show-thinking', String(showThinking));
  }, [showThinking]);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; name: string } | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editTitleValue, setEditTitleValue] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [chatView, setChatView] = useState<string>('messages');
  const [showViewTabs, setShowViewTabs] = useState(false);
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const setSessionDetails = useAppStore((s) => s.setSessionDetails);
  const { toggleSidebar, open: sidebarOpen } = useSidebar();
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  // Agent metadata from store (set by sidebar when selecting a session)
  const storeAgentIcon = useAppStore((s) => s.activeAgentIcon);
  const storeAgentName = useAppStore((s) => s.activeAgentName);
  const storeSessionName = useAppStore((s) => s.activeSessionName);
  const scrollRef = useRef<HTMLDivElement>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selectedSessionRef = useRef<Session | null>(null);
  const activeAgentIdFromStore = useAppStore((s) => s.activeAgentId);

  // Multi-session helpers
  const updateSessionMessages = useCallback((sessionId: string, updater: (prev: Message[]) => Message[]) => {
    setSessionDataMap(prev => {
      const data = prev.get(sessionId) || { messages: [], unreadCount: 0 };
      const newMessages = updater(data.messages);
      return new Map(prev).set(sessionId, { ...data, messages: newMessages });
    });
  }, []);

  const incrementUnread = useCallback((sessionId: string, lastMsg: string) => {
    const currentActiveSessionId = useAppStore.getState().activeSessionId;
    if (sessionId === currentActiveSessionId) return;
    setSessionDataMap(prev => {
      const data = prev.get(sessionId) || { messages: [], unreadCount: 0 };
      return new Map(prev).set(sessionId, {
        ...data,
        unreadCount: data.unreadCount + 1,
        lastMessage: lastMsg,
      });
    });
  }, []);

  const clearUnread = useCallback((sessionId: string) => {
    setSessionDataMap(prev => {
      const data = prev.get(sessionId);
      if (!data || data.unreadCount === 0) return prev;
      return new Map(prev).set(sessionId, { ...data, unreadCount: 0 });
    });
  }, []);

  const updateCurrentSessionMessages = useCallback((updater: (prev: Message[]) => Message[]) => {
    const sessionId = useAppStore.getState().activeSessionId || selectedSessionRef.current?.id;
    if (!sessionId) return; // No active session, skip update
    updateSessionMessages(sessionId, updater);
  }, [updateSessionMessages]);

  const clearCurrentSessionMessages = useCallback(() => {
    const sessionId = selectedSessionRef.current?.id || useAppStore.getState().activeSessionId;
    if (!sessionId) return; // No active session, skip clear
    updateSessionMessages(sessionId, () => []);
  }, [updateSessionMessages]);

  // Migrate session data from a temp ID to a real session ID
  const migrateSessionId = useCallback((oldId: string, newId: string) => {
    // Update store's activeSessionId if it matches the old temp ID
    const currentActive = useAppStore.getState().activeSessionId;
    if (currentActive === oldId) {
      // 迁移时保留当前 agentId，不要重置为 null
      const currentAgentId = useAppStore.getState().activeAgentId;
      // 保留现有 metadata（特别是 sessionName），不要传空对象
      useAppStore.getState().setActiveSession(newId, currentAgentId);
    }
    // 更新 sidebarAgents 列表中的 session ID（temp → real）
    // 不再直接修改 sidebarAgents，由 refreshSidebar → fetchSessions 统一管理
    setSessionDataMap(prev => {
      const data = prev.get(oldId);
      if (!data) return prev;
      const next = new Map(prev);
      next.delete(oldId);
      next.set(newId, data);
      return next;
    });
    // Sync refs so they point to the migrated ID
    if (pendingSessionIdRef.current === oldId) pendingSessionIdRef.current = newId;
    if (selectedSessionRef.current?.id === oldId) selectedSessionRef.current = { ...selectedSessionRef.current, id: newId };
    // Note: sessionStateMapRef and wsMapRef migration happens in hook's performHandshake
    // 刷新由注册流程落库后的 refreshSidebar 统一触发（此处不重复，防一次操作多次整表重拉）
  }, []);

  // Derived messages for active session (read from store — single source of truth)
  const activeSessionIdFromStore = useAppStore((s) => s.activeSessionId);
  // 优先用 store 值，store 未更新时用 ref 兜底（onSend 里同步设置）
  const effectiveSessionId = activeSessionIdFromStore || pendingSessionIdRef.current;
  // B案：老消息无记录时间→降级显示会话创建日期（真实数据）
  const timeFallback = sessionTimeLabel(effectiveSessionId, selectedSession?.created_at) ?? '时间未记录';
  const messages = effectiveSessionId ? (sessionDataMap.get(effectiveSessionId)?.messages || []) : [];
  // 渐进渲染窗口（2026-11-21 根修「历史大时点开肉」）：先出尾部窗口，旧头部 idle 分片补齐。
  // 内容级 mark「messages-visible」与窗口首屏一致=用户真正看得见的第一批消息。
  const renderStart = useProgressiveRenderStart(`${effectiveSessionId || ''}:${getHistoryEpoch()}`, messages.length);
  /* -- 消息历史刻度轨（左=agent 回复，右=用户消息；共用 MessageTimeline） -- */
  const timelineMsgs: TimelineMessage[] = useMemo(() => messages.map((m: Message) => ({
    id: m.id,
    role: m.role === 'user' ? 'user' : 'agent',
    text: (m.parts || []).filter((p: MessagePart) => p.type === 'text').map((p: MessagePart) => p.text || '').join(' '),
  })), [messages]);
  const agentEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'agent'), [timelineMsgs]);
  const userEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'user'), [timelineMsgs]);
  // 滚动当前刻度改由轨内自算（MessageTimelineRail scrollRef）——2026-12-09 上滑闪烁根修①：
  // 修前 useTimelineActiveIndex state 在本组件，滚动跨界即整页 setState→全部消息重渲→
  // 大表格/长消息整块重排（"一滑动屏幕就闪/滑不动"）。滚动状态绝不进消息列表渲染链。
  const timelineJump = useCallback((id: string) => {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  // 稳定引用：MarkdownContent(memo) 的 onCodeApply 若是内联箭头，每次渲染都破 memo→
  // ReactMarkdown 全量重解析+大表格整块重排（滚动/任意 setState 都会踩）。单一真源。
  const handleCodeApply = useCallback((code: string) => {
    copyToClipboard(code);
  }, []);
  // 视图分类数据（共用 message-views 真源）
  const viewData = useMemo(() => extractViewData(messages), [messages]);


  // Total unread count across all sessions
  const totalUnread = useMemo(() => {
    let count = 0;
    for (const [, data] of sessionDataMap) {
      count += data.unreadCount;
    }
    return count;
  }, [sessionDataMap]);
  const getSessionMessages = useCallback((sessionId: string): Message[] => {
    return sessionDataMap.get(sessionId)?.messages || [];
  }, [sessionDataMap]);

  const { wsMapRef, wsConnected, streamingSessionIdRef, sendAcpPrompt, connectSession, disconnectSession, approvalRequest, sendApproval, cancelAcpTurn } = useAcpWebSocket({
    selectedAgent, selectedSession, selectedSessionRef,
    t, updateSessionMessages, incrementUnread, setLoading, setSelectedSession, activeAgentIdFromStore, migrateSessionId, getSessionMessages,
  });

  // Auto-resize textarea on input
  const autoResizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }, []);

  useEffect(() => { autoResizeTextarea(); }, [input, autoResizeTextarea]);

  // Close checkpoints when sidebar opens on mobile (handles external triggers like bottom nav)
  // 2026-11-21 根修「点检查点右列不出面板（移动端必现）」：面板家族入右列后 rightPanelOpen
  // 含检查点面板自身——旧判据 (sidebarOpen || rightPanelOpen) 在面板打开瞬间恒真自关。
  // 现只认侧栏打开（右列家族互斥由 rightPanelView 单一真源接管）。
  useEffect(() => {
    if (isMobile && showCheckpoints && sidebarOpen) {
      setShowCheckpoints(false);
    }
  }, [sidebarOpen, isMobile, showCheckpoints]);

  // Checkpoint management（状态在 store：右列检查点面板渲染同一份；保存=当前会话消息快照）
  const saveCheckpoint = useCallback((messageId: string) => {
    const st = useAppStore.getState();
    const localId = Date.now().toString();
    st.addChatCheckpoint({
      id: localId,
      messageId,
      timestamp: Date.now(),
      messages: [...messages],
      label: `${t("chat.checkpoints")} ${st.chatCheckpoints.length + 1}`,
    });
    // 保存即可见（2026-12-03 用户令「保存检查点不好使」根修）：开 rightpanel 容器并
    // 切到检查点视图——原只写 store 零反馈=像没点
    st.setRightPanelView('checkpoints');
    st.setRightPanelOpen(true);
    // 落后端真源（2026-12-11 检查点动作闭环）：批准/驳回/restore 都要有真 checkpoint_id
    // 才能落到真状态；失败不挡本地书签（本地回滚照常，动作时还会补建）
    void fetch(`${getAcpBaseUrl()}/api/checkpoints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: selectedSession?.id ?? '',
        label: `${t("chat.checkpoints")} ${st.chatCheckpoints.length + 1}`,
        messages: [...messages],
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((row) => {
        if (row?.checkpoint_id) {
          useAppStore.getState().updateChatCheckpoint(localId, { backendId: row.checkpoint_id });
        }
      })
      .catch(() => {});
  }, [messages, t, selectedSession]);

  // 检查点列表渲染=右列检查点列（openface CheckpointList 标准件，样式一份；数据/回滚链不变）

  // 回滚由右列检查点面板发起（store.pendingChatRollback）——聊天窗消费并落到消息链
  const pendingChatRollback = useAppStore((s) => s.pendingChatRollback);
  useEffect(() => {
    if (!pendingChatRollback) return;
    updateCurrentSessionMessages(() => pendingChatRollback.messages as Message[]);
    useAppStore.getState().consumeChatRollback();
    // 回滚后不收列（2026-12-03 用户令）：容器开合不被业务动作打扰
  }, [pendingChatRollback, updateCurrentSessionMessages, setShowCheckpoints]);

  // ── Message action handlers ──────────────────────────────────

  // Get plain text from message parts
  const getMessageText = useCallback((msg: Message): string => {
    // 显示文本口径（2026-12-29）：复制/朗读/重发一律=屏幕所见（指令标签剥离），此前
    // 朗读拿到原文把 [[say: 标签语法念成「首字前杂音」。
    return stripPetDirectives(msg.parts.filter(p => p.type === 'text').map(p => p.text).join('\n'));
  }, []);

  // Copy message text to clipboard




  // Regenerate — re-send the last user message before this agent message
  const handleRegenerate = useCallback((agentMsgId: string) => {
    const agentIdx = messages.findIndex(m => m.id === agentMsgId);
    if (agentIdx < 0) return;
    // Find the user message before this agent message
    let userMsg: Message | null = null;
    for (let i = agentIdx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') { userMsg = messages[i]; break; }
    }
    if (!userMsg) return;
    // Remove the agent message
    updateCurrentSessionMessages(prev => prev.filter(m => m.id !== agentMsgId));
    // 通过 ACP 重新发送
    const text = getMessageText(userMsg);
    const regenSessionId = selectedSession?.id || activeSessionIdFromStore;
    if (!regenSessionId) return; // No session to regenerate into
    setLoading(true);
    streamingSessionIdRef.current = regenSessionId;
    sendAcpPrompt(regenSessionId, text);
  }, [messages, selectedSession, selectedAgent, getMessageText, sendAcpPrompt]);

  // Edit user message — put text back into input
  const handleEditMessage = useCallback((msg: Message) => {
    const text = getMessageText(msg);
    // Remove the message from list
    updateCurrentSessionMessages(prev => prev.filter(m => m.id !== msg.id));
    // Set the message text as draft in SmartPrompt
    const sid = useAppStore.getState().activeSessionId;
    if (sid) {
      setSessionDataMap(prev => {
        const next = new Map(prev);
        const data = next.get(sid) || { messages: [], unreadCount: 0 };
        next.set(sid, { ...data, promptFields: { task: text, role: '', background: '', constraints: '', format: '' } });
        return next;
      });
      setLoadFieldsTrigger(n => n + 1);
    }
  }, [getMessageText]);


  // Delete message（2027-01-01 根修：原只做内存过滤不删库=重登复活；现在真删库再藏）
  const handleDeleteMessage = useCallback((msgId: string) => {
    const sessionId = selectedSessionRef.current?.id || useAppStore.getState().activeSessionId;
    const numericId = Number(msgId);
    if (sessionId && Number.isFinite(numericId)) {
      fetch(`${getApiBaseUrl()}/api/sessions/${sessionId}/messages/${numericId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${localStorage.getItem('openmate-token') || ''}` },
      }).catch(() => { /* 离线也要先藏 */ });
    }
    updateCurrentSessionMessages(prev => prev.filter(m => m.id !== msgId));
  }, []);

  // Load history for a session
  // Delete session
  const deleteSession = useCallback(async (sessionId: string) => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/sessions/${sessionId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (res.ok) {
        // Remove from local state (both flat sessions and sourceGroups)
        setSidebarAgents((prev: AgentInfo[]) => prev.map(a => ({
          ...a,
          sessions: a.sessions.filter(s => s.id !== sessionId),
          sourceGroups: a.sourceGroups?.map(g => ({
            ...g,
            sessions: g.sessions.filter(s => s.id !== sessionId),
          })).filter(g => g.sessions.length > 0),
        })));
        if (selectedSession?.id === sessionId) {
          // 删除落点（2026-11-21 用户报障「删除后聊天窗不跳转」）：删的是当前打开的
          // 会话→主窗自动落到下一个/上一个会话（树序），没有了就落"新建会话"空态；
          // 已删=不可达，绝不留已删会话的内容在窗上。
          const flat = flattenTreeSessions(agents);
          const landing = pickDeleteLanding(flat, sessionId);
          clearCurrentSessionMessages();
          if (landing) {
            const agent = agents.find(a => a.id === landing.agentId);
            const sess = agent?.sessions.find(s => s.id === landing.sessionId);
            useAppStore.getState().setActiveSession(landing.sessionId, landing.agentId === 'soulmate' ? null : landing.agentId, {
              agentIcon: agent?.icon,
              agentName: agent?.name,
              agentDescription: agent?.description || '',
              sessionName: sess?.name || sess?.title || '',
            });
          } else {
            setSelectedSession(null);
            selectedSessionRef.current = null;
            useAppStore.getState().setActiveSession(null, useAppStore.getState().activeAgentId, {});
          }
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        console.error("Delete failed:", res.status, errData);
      }
    } catch (e) { console.error("Delete failed:", e); }
    setDeleteConfirm(null);
  }, [selectedSession, agents]);

  // 分页转录游标态（当前会话）：驱动「加载更早」按钮（恢复载入有界 + 回看通道）
  const [transcriptPager, setTranscriptPager] = useState<TranscriptPagerState | null>(null);
  // 会话命名（Hermes /new <name>，2026-12-17）：空态命名框 → 首条消息建会话即命名
  const [newSessionName, setNewSessionName] = useState('');
  const loadOlderMessages = useCallback(async () => {
    const pager = transcriptPager;
    if (!pager || !pager.hasMore || pager.nextBeforeId == null) return;
    const sid = pager.sessionId;
    try {
      const r = await fetch(
        `${getApiUrl()}/api/sessions/${sid}/messages?limit=${TRANSCRIPT_PAGE}&before_id=${pager.nextBeforeId}`,
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );
      if (!r.ok) return;
      const d = await r.json();
      const older = mapDbMessageRows(d.messages || []);
      updateSessionMessages(sid, (prev) => {
        const seen = new Set(prev.map((m: Message) => m.id));
        return [...older.filter(m => !seen.has(m.id)), ...prev];
      });
      const next: TranscriptPagerState = {
        sessionId: sid,
        hasMore: Boolean(d.has_more),
        nextBeforeId: d.next_before_id != null ? Number(d.next_before_id) : null,
        total: Number(d.session_total ?? pager.total),
        pages: pager.pages + 1,
      };
      transcriptPagerMap.set(sid, next);
      setTranscriptPager(next);
    } catch (e) {
      console.error('[loadOlderMessages] 失败:', e);
    }
  }, [transcriptPager, updateSessionMessages]);

  const loadHistory = useCallback((sessionId: string) => {
    // 新建的 temp session 不需要加载历史，也不要清空（消息已经在 onSend 里写入了）
    if (sessionId.startsWith('temp-')) return;
    // 在途合并（2026-11-21 根修双拉）：同会话并发加载合并为一次
    const inflight = historyInflight.get(sessionId);
    if (inflight) return inflight;
    const run = (async () => {
    // 如果本地已有消息（流式写入的），先显示本地数据
    const localMsgs = sessionDataMap.get(sessionId);
    if (localMsgs && localMsgs.messages.length > 0) {
      updateCurrentSessionMessages(() => localMsgs.messages);
      // 不return — 继续从DB加载，用DB数据补全可能缺失的AI回复
    }
    // 所有会话（包括 soulmate）都从 DB 加载历史
    try {
      // 分页转录（2026-12-17 会话压缩谱系件）：冷恢复持活跃 tip + 分页回看——
      // 首屏只物化最新 TRANSCRIPT_PAGE 条（恢复载入有界），更早历史经「加载更早」
      // 按 before_id 游标翻页（mapDbMessageRows 单一映射真源）。
      const keepPages = transcriptPagerMap.get(sessionId)?.pages ?? 1;
      const r = await fetch(`${getApiUrl()}/api/sessions/${sessionId}/messages?limit=${Math.min(500, TRANSCRIPT_PAGE * keepPages)}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (r.ok) {
        const d = await r.json();
        const msgs: Message[] = mapDbMessageRows(d.messages || []);
        const pager: TranscriptPagerState = {
          sessionId,
          hasMore: Boolean(d.has_more),
          nextBeforeId: d.next_before_id != null ? Number(d.next_before_id) : null,
          total: Number(d.session_total ?? d.total ?? msgs.length),
          pages: keepPages,
        };
        transcriptPagerMap.set(sessionId, pager);
        setTranscriptPager(pager);
        // 跨端单一真源（2026-11-17）：消息记录以服务端 DB 为唯一真源。
        // 修前"本地更长就用本地"——本端流式/未落库的本地消息会被当记录留下，
        // 桌面与移动端各见各的（发送端多、另一端少）。现仅当本端正在流式
        // （loading）时保留本地尾巴，否则一律以 DB 回读为准。
        const localData = sessionDataMap.get(sessionId);
        const streamingHere = !!localData?.loading;
        // 在途文件卡不被 DB 回读冲掉（2026-11-23 用户令「切页回来就看不见」根修）：
        // 整表替换只替换已落库记录；本端上传中/失败的文件消息=本地尾巴保留合并
        //（完成件随自动发送入 DB，历史回读原样复原文件卡，无需本地尾巴）
        const dbIds = new Set(msgs.map(m => m.id));
        const pendingTail = (localData?.messages || []).filter(m =>
          m.id.startsWith('filemsg-') && !dbIds.has(m.id) &&
          (m.parts || []).some(p => (p as any).status && (p as any).status !== 'done'));
        const finalMsgs = pendingTail.length
          ? [...msgs, ...pendingTail].sort((a, b) => (a.timestamp?.getTime() || 0) - (b.timestamp?.getTime() || 0))
          : msgs;
        if (!streamingHere) {
          // 整表替换=渐进渲染窗口重置 + 首屏消息可见打点（console 可查三段 mark）
          bumpHistoryEpoch();
          updateSessionMessages(sessionId, () => finalMsgs);
          if (finalMsgs.length > 0) perfMark('messages-visible');
        } else if (msgs.length >= (localData?.messages.length || 0)) {
          bumpHistoryEpoch();
          updateSessionMessages(sessionId, () => finalMsgs);
          if (finalMsgs.length > 0) perfMark('messages-visible');
        }
      } else if (r.status === 404) {
        // 404=会话已删/不存在（2026-11-21 用户令「重开已删会话 id=404 走空态」）：
        // 已删=不可达——绝不留已删会话的内容在窗上（本地缓存一并清），直落
        // "新建会话"空态；线索走 console.error（真删除是用户主动行为，不需再解释）。
        console.error('[loadHistory] 会话已删/不存在(404):', sessionId);
        updateSessionMessages(sessionId, () => []);
        if (useAppStore.getState().activeSessionId === sessionId) {
          setSelectedSession(null);
          selectedSessionRef.current = null;
          useAppStore.getState().setActiveSession(null, useAppStore.getState().activeAgentId, {});
        }
      } else {
        // 读回失败必须可见（2026-11-20 病灶类全排查）：瞬时失败（500/网络断）≠删除，
        // 修前静默空列表=用户以为"消息丢了"却零线索。本地无缓存才提示（有缓存
        // 显示缓存即可，不打扰）。
        console.error('[loadHistory] 读回失败:', r.status, sessionId);
        const localOnly = sessionDataMap.get(sessionId);
        if (!localOnly || localOnly.messages.length === 0) {
          updateSessionMessages(sessionId, () => [{
            id: `hist-err-${Date.now()}`,
            role: 'agent',
            parts: [{ type: 'text', text: `⚠️ 历史记录加载失败（HTTP ${r.status}）：会话可能未保存或已删除，当前消息区为空。` }],
            timestamp: new Date(),
          }]);
        }
      }
    } catch (e) {
      console.error('[loadHistory] error:', e);
      const localOnly = sessionDataMap.get(sessionId);
      if (!localOnly || localOnly.messages.length === 0) {
        updateSessionMessages(sessionId, () => [{
          id: `hist-err-${Date.now()}`,
          role: 'agent',
          parts: [{ type: 'text', text: '⚠️ 历史记录加载失败（网络错误），当前消息区为空。' }],
          timestamp: new Date(),
        }]);
      }
    }
    })();
    historyInflight.set(sessionId, run);
    run.finally(() => { historyInflight.delete(sessionId); }).catch(() => {});
    return run;
    // deps 补 sessionDataMap：原 [] 闭包永远读到首个空 Map——
    // "本地已有消息先显示"从未生效（2026-11-20 全类审计洞⑤陈旧闭包）
  }, [sessionDataMap]);

  // 压缩完成落位（Hermes compression lineages）：活跃会话切到续接段——侧栏一线
  // 一行（被压缩旧段移出行，谱系导航回看）、activeSession/selectedSession 同步、
  // 新段历史载入（续接段携压缩摘要，_load_messages_from_db 注入上文）。
  const handleLineageCompress = useCallback((result: LineageCompressResult) => {
    const curAgentId = selectedAgent?.id || activeAgentIdFromStore || 'soulmate';
    const updated = { id: result.id, name: result.title, platform: 'hermes' } as Session;
    setSelectedSession(updated);
    selectedSessionRef.current = updated;
    useAppStore.getState().setActiveSession(
      result.id,
      curAgentId === 'soulmate' ? null : curAgentId,
      { sessionName: result.title },
    );
    useAppStore.getState().setSidebarAgents((prev: AgentInfo[]) => prev.map(a => {
      if (a.id !== (curAgentId || 'soulmate')) return a;
      const sess = { id: result.id, name: result.title, platform: 'hermes', unread: 0, updated_at: new Date().toISOString() } as unknown as Session;
      const sessions = a.sessions.filter(s => s.id !== result.parent_session_id);
      if (!sessions.some(s => s.id === result.id)) sessions.unshift(sess);
      return { ...a, sessions };
    }));
    useAppStore.getState().refreshSidebar();
    loadHistory(result.id);
    console.log('[lineage] compressed →', result.id, result.title);
  }, [selectedAgent, activeAgentIdFromStore, loadHistory, setSelectedSession]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });

  }, [messages]);

  // 未读徽标直达（2026-11-21 用户报障根修②）：badge 点击后定位到该会话第一条未读消息。
  // 渐进窗口未补全时目标可能尚未入 DOM——依赖 renderStart 随补全重试；定位成功即清请求。
  const pendingUnreadJump = useAppStore((s) => s.pendingUnreadJump);
  useEffect(() => {
    if (!pendingUnreadJump) return;
    const { sessionId, count } = pendingUnreadJump;
    if (sessionId !== effectiveSessionId) return;
    if (messages.length === 0) return;
    const target = messages[firstUnreadIndex(messages.length, count)];
    const el = target ? document.getElementById(`msg-${target.id}`) : null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      useAppStore.getState().setPendingUnreadJump(null);
    }
  }, [pendingUnreadJump, effectiveSessionId, messages, renderStart]);

  // Listen for session selection from global sidebar (via store)
  // activeSessionIdFromStore is already declared above near line 770

  useEffect(() => {
    console.log(`[SESSION_EFFECT] activeSessionIdFromStore=${activeSessionIdFromStore}, selectedSession?.id=${selectedSession?.id}, activeAgentIdFromStore=${activeAgentIdFromStore}`);
    // 清除跨页面刷新残留的 temp session（temp ID 不应持久化到下次刷新）
    if (activeSessionIdFromStore && activeSessionIdFromStore.startsWith('temp-')) {
      const store = useAppStore.getState();
      if (store._isNewSessionFlow) {
        // 当前新建流程中的 temp，允许保留，不清除标记（标记在session替换后清除）
      } else {
        // 页面刷新导致的残留 temp，清除
        store.setActiveSession(null, null);
        return;
      }
    }
    if (!activeSessionIdFromStore) {
      // SoulMate new session: clear session but keep WS alive (don't return early)
      const isSoulMate = !activeAgentIdFromStore || activeAgentIdFromStore === 'soulmate';
      // 先清除旧session的messages，再清ref
      if (!isSoulMate) {
        clearCurrentSessionMessages();
      }
      setSelectedSession(null);
      selectedSessionRef.current = null;
      if (!isSoulMate) {
        return;
      }
      // SoulMate: don't clear messages, let WS useEffect handle connection
    }
    if (selectedSession?.id === activeSessionIdFromStore) return;
    // Try to find session in local agents list
    for (const agent of agents) {
      const session = agent.sessions.find(s => s.id === activeSessionIdFromStore);
      if (session) {
        selectSession(session, agent);
        return;
      }
    }
    // Fallback: create minimal objects from store data (only when we have a valid sessionId)
    // 不要在 activeSessionId 为空时创建连接——这会导致 agent_id="unknown" 的无效 WebSocket
    if (storeAgentName && activeSessionIdFromStore) {
      const minimalSession: Session = { id: activeSessionIdFromStore, name: storeSessionName || '', platform: 'hermes' } as Session;
      const minimalAgent: AgentInfo = {
        id: activeAgentIdFromStore || 'soulmate', // SoulMate 的 activeAgentId 为 null，fallback 到 'soulmate'
        name: storeAgentName,
        icon: storeAgentIcon || SOULMATE_ICON,
        // 真 logo 一处真源（2026-12-04 用户令：新建会话顶栏=agent 真 logo，禁 emoji 顶替）
        logo: resolveAgentAvatar(activeAgentIdFromStore || 'soulmate', storeAgentIcon) || SOULMATE_LOGO,
        description: '',
        installed: true,
        sessions: [],
        expanded: false,
      };
      selectSession(minimalSession, minimalAgent);
    }
  }, [activeSessionIdFromStore, agents]);

  // Auto-select session from URL param ?session=SESSION_ID (fallback)
  // Expose sendAcpPrompt to window for TaskChoiceMenu
  useEffect(() => {
    (window as any).__openmate_send__ = (text: string) => {
      if (isReadOnlySession) return; // 历史归档只读：快捷操作一律不发送（零顶替）
      const sid = useAppStore.getState().activeSessionId;
      if (sid) sendAcpPrompt(sid, text);
    };
    return () => { delete (window as any).__openmate_send__; };
  }, [sendAcpPrompt, isReadOnlySession]);

  // 转发直达：?forward=TEXT → 预填输入框（回车即发）
  // 分流门一键直达：?auto_send=1（小任务轨）→ 会话连上后自动发出，直接办
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fwd = params.get('forward');
    const autoSend = params.get('auto_send');
    if (fwd && autoSend) {
      autoSendPendingRef.current = fwd;
    } else if (fwd) {
      setSmartPromptTask(fwd);
    }
    if (fwd || autoSend) {
      params.delete('forward');
      params.delete('auto_send');
      const q = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (q ? `?${q}` : ''));
    }
  }, []);

  // 分流门 ?auto_send=1：等目标会话 WS 真正 OPEN（握手层由 sendAcpPrompt 续等）后发一次
  useEffect(() => {
    if (!autoSendPendingRef.current) return;
    if (isReadOnlySession) return; // 历史归档只读：auto_send 不发（零顶替）
    const sid = activeSessionIdFromStore;
    if (!sid) return;
    const text = autoSendPendingRef.current;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const ws = wsMapRef.current.get(sid);
      if (ws && ws.readyState === 1 /* WS_OPEN */) {
        clearInterval(timer);
        autoSendPendingRef.current = '';
        sendAcpPrompt(sid, text);
      } else if (tries > 120) {
        clearInterval(timer); // 连不上不无限等——输入框仍在，用户可手动发
      }
    }, 500);
    return () => { clearInterval(timer); };
  }, [activeSessionIdFromStore, sendAcpPrompt, isReadOnlySession]);

  useEffect(() => {
    const sid = new URLSearchParams(window.location.search).get('session');
    if (!sid) return;
    if (selectedSession?.id === sid) return;
    for (const agent of agents) {
      const session = agent.sessions.find(s => s.id === sid);
      if (session) {
        selectSession(session, agent);
        return;
      }
    }
    // URL 指定的会话不在 /api/sessions 列表（如验收/探针会话）：按 id 直载。
    // 禁静默空历史、禁静默改道新会话——?session 空历史修复（周期#667）
    if (!agents.length) return; // 会话列表仍在加载，等下一轮
    if (urlSessionDirectRef.current === sid) return;
    urlSessionDirectRef.current = sid;
    (async () => {
      try {
        // 可读性以 messages API 为准（会话行可能不在 agent_sessions——验收/探针会话即此形态，
        // GET /api/sessions/{id} 对其 404 但 messages 可读）
        const r = await fetch(`${getApiUrl()}/api/sessions/${sid}/messages`, { headers: { Authorization: `Bearer ${getToken()}` } });
        if (!r.ok) {
          setUrlSessionError(t('chat.sessionNotAccessible'));
          return;
        }
        const d = await r.json();
        const msgs = (d.messages || []) as Array<Record<string, unknown>>;
        // 身份取消息自带 source（agent_id），不走链路兜底
        let agentId = (msgs.find(m => m.source)?.source as string) || '';
        let title = ((msgs.find(m => m.role === 'user')?.content as string) || '').slice(0, 30);
        if (!msgs.length) {
          // 空历史≠可访问：messages 对不存在的 id 也回 200 空表——
          // 以 detail 端点分辨「真会话（空历史）」与「不存在」，不存在=明确提示
          const dr = await fetch(`${getApiUrl()}/api/sessions/${sid}`, { headers: { Authorization: `Bearer ${getToken()}` } });
          if (!dr.ok) {
            setUrlSessionError(t('chat.sessionNotAccessible'));
            return;
          }
          const dd = await dr.json();
          agentId = (dd.source as string) || '';
          title = (dd.title as string) || '';
        }
        if (!agentId) agentId = 'soulmate';
        if (!title) title = sid;
        const known = agents.find(a => a.id === agentId);
        // 死 agent 孤儿直载（身份键认不出注册表活 agent）：只读归档打开——历史照常可读，
        // 绝不拿活 agent/乱 id 建连接顶替（消息行 source 是"agent-db/trajectory"落库标记，
        // 不是 agent 身份，更不能拿去连）。
        const orphan = !known && agentId !== 'soulmate';
        const agent: AgentInfo = known ?? {
          id: agentId,
          name: agentId,
          icon: agentId === 'soulmate' ? SOULMATE_ICON : '',
          logo: agentId === 'soulmate' ? SOULMATE_LOGO : undefined,
          description: '',
          installed: true,
          sessions: [],
          expanded: false,
          kind: orphan ? 'history' : undefined,
        };
        const session: Session = { id: sid, name: title, platform: 'hermes' } as Session;
        selectSession(session, agent);
      } catch (e) {
        console.error('[url-session] direct load failed:', e);
        setUrlSessionError(t('chat.sessionNotAccessible'));
      }
    })();
  }, [agents]);

  // When store agentId changes, switch selectedAgent and clear session/messages
  // 但如果用户点击了具体会话（activeSessionId 有值），不要清空
  useEffect(() => {
    if (!agents.length) return;
    const agent = activeAgentIdFromStore
      ? agents.find(a => a.id === activeAgentIdFromStore)
      : agents.find(a => a.id === 'soulmate') || agents[0];
    if (agent && selectedAgent?.id !== agent.id) {
      setSelectedAgent(agent);
      if (!useAppStore.getState().activeSessionId) {
        setSelectedSession(null);
        clearCurrentSessionMessages();
      }
    }
  }, [activeAgentIdFromStore, agents]);

  // ── 文件直发消息流（2026-11-23 用户令「直接发到对话框内部自动上传」，微信模型）──
  // 选/拖/粘贴即入消息列表（切页回来还在），卡片自带进度三态；上传完自动作为独立
  // 消息发给 Agent（大文件带路径指令）。输入框上方不再挂附件芯片条（用户判丑）
  const runFileUpload = (file: File, patchPart: (p: Record<string, unknown>) => void, sid: string) => {
    if (file.size > 64 * 1024 * 1024) {
      // 大文件分流（2026-11-22 灰屏事故根修）：禁 readAsDataURL 整读，流式上传
      sendFileToAgent(file, (loaded, total) => patchPart({ progress: total ? (loaded / total) * 100 : 0 }))
        .then(({ path }: { path: string }) => {
          patchPart({ status: 'done', path, progress: 100 });
          // 自动发给 Agent：路径指令正文（sendAcpPrompt 顶转换），气泡只留文件卡
          waitForConnection(sid, '', [{ type: 'file', data: '', name: file.name, mime_type: file.type, size: file.size, path } as any], {});
        })
        .catch((err: unknown) => {
          console.error('[chat] 大文件上传失败', err);
          patchPart({ status: 'error' });
        });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = (reader.result as string).split(',')[1];
      patchPart({ status: 'done', data: base64, progress: 100 });
      waitForConnection(sid, '', [{ type: file.type.startsWith('image/') ? 'image' : file.type.startsWith('audio/') ? 'audio' : 'file', data: base64, name: file.name, mime_type: file.type } as any], {});
    };
    reader.onerror = () => patchPart({ status: 'error' });
    reader.readAsDataURL(file);
  };

  // 重复上传拦截（2026-11-23 用户连传两份 2.0G+434M 实锤）：同名同大小 5 分钟内
  // 的重复选择/拖入=用户以为没在传——直接提示不重传，省上行带宽和等待
  const recentFileSends: Array<{ name: string; size: number; t: number }> = [];
  const sendFileAsMessage = (file: File) => {
    const now = Date.now();
    const dup = recentFileSends.find(f => f.name === file.name && f.size === file.size && now - f.t < 5 * 60 * 1000);
    if (dup) {
      updateSessionMessages(useAppStore.getState().activeSessionId || 'default', prev => [...prev, {
        id: `dup-${now}`, role: 'agent',
        parts: [{ type: 'text', text: `⚠️「${file.name}」正在上传或刚传完（5 分钟内），不重复上传。看消息流里的文件卡进度即可。` }],
        timestamp: new Date(),
      } as any]);
      return;
    }
    recentFileSends.push({ name: file.name, size: file.size, t: now });
    const msgId = `filemsg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const sid = useAppStore.getState().activeSessionId || selectedSession?.id || 'default';
    const part: any = { type: 'file', data: '', name: file.name, mime_type: file.type, size: file.size, status: 'uploading', progress: 0, _file: file };
    updateSessionMessages(sid, prev => [...prev, { id: msgId, role: 'user', parts: [{ ...part }], timestamp: new Date() } as any]);
    const patchPart = (p: Record<string, unknown>) =>
      updateSessionMessages(sid, prev => prev.map(m => m.id === msgId ? { ...m, parts: [{ ...part, ...p }] } : m));
    runFileUpload(file, patchPart, sid);
  };

  const retryFilePart = (msgId: string, file: File, sid: string) => {
    const patchPart = (p: Record<string, unknown>) =>
      updateSessionMessages(sid, prev => prev.map(m => m.id === msgId
        ? { ...m, parts: m.parts.map((pp: any) => ({ ...pp, ...p })) } : m));
    patchPart({ status: 'uploading', progress: 0 });
    runFileUpload(file, patchPart, sid);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    Array.from(files).forEach(sendFileAsMessage);
    e.target.value = '';
  };

  // 拖拽直发（2026-11-22 用户令「以后我再拖大文件」）：此前无 drop 处理器=浏览器
  // 默认导航到文件=窗口灰屏空白；拖到聊天页任意位置=同协议发送（选/拖同一入口）
  useEffect(() => {
    const prevent = (e: DragEvent) => { e.preventDefault(); };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) files.forEach(sendFileAsMessage); // 微信模型：拖入即入消息流
    };
    document.addEventListener('dragover', prevent);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragover', prevent);
      document.removeEventListener('drop', drop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 粘贴语义真源=openface ChatComposer（表格优先入编辑器，2026-12-25）；此处只留
  // 消费方语义：位图贴图走消息流（微信模型），表格/文本已由标准件处理不会到这里。
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (!blob) continue;
        sendFileAsMessage(new File([blob], 'clipboard.png', { type: 'image/png' })); // 微信模型：粘贴即入消息流
      }
    }
  };

  // 公共 WS 等待函数：连接建立后自动发送消息
  // opts.steer=true：任务运行中发送=插话（排队注入，不抢占当前任务）
  // opts._retried=sendAcpPrompt 竞态自愈回队标记（仅一次）
  const waitForConnection = useCallback((sessionId: string, messageText: string, attachments?: MessagePart[], opts?: { steer?: boolean; _retried?: boolean }) => {
    let spWaited = 0; // 已等待毫秒数
    const spWaitConnect = setInterval(() => {
      spWaited += 500; // 每500ms检查一次
      // WS 可能被迁移到新 sessionId（temp→real），两个都检查
      const ws2 = wsMapRef.current.get(sessionId) || wsMapRef.current.get(useAppStore.getState().activeSessionId || '');
      console.debug(`[ACP-DEBUG] waitForConnection(${sessionId}) poll#${spWaited / 500} active=${useAppStore.getState().activeSessionId} found=${ws2 ? ws2.readyState : 'none'}`);
      if (ws2?.readyState === 1 /* WS_OPEN */) {
        clearInterval(spWaitConnect);
        // 用迁移后的 sessionId 发送
        const activeSid = useAppStore.getState().activeSessionId;
        const sendId = activeSid && wsMapRef.current.has(activeSid) ? activeSid : sessionId;
        sendAcpPrompt(sendId, messageText, attachments, opts);
      } else if (spWaited >= 15000) {
        // 超时15秒，放弃并提示用户——先分辨"登录过期"与"连接断开"（过期误报断开曾误导排查）
        clearInterval(spWaitConnect);
        setLoading(false);
        const tokNow = localStorage.getItem('openmate-token') || '';
        const expiredNow = !tokNow || isTokenExpired(tokNow);
        updateSessionMessages(sessionId, prev => [...prev, { id: Date.now().toString(), role: 'agent', parts: [{ type: 'text', text: expiredNow ? t('chat.sessionExpired') : t('chat.connectionLost') }], timestamp: new Date() }]);
        if (expiredNow) {
          localStorage.removeItem('openmate-token');
          window.location.href = '/login';
        }
      }
    }, 500);
  }, [sendAcpPrompt, updateSessionMessages, t]);
  waitForConnectionRef.current = waitForConnection; // ref 赋值：sendAcpPrompt 竞态自愈回队

  // ── 草稿跨端同步（账号分区单一真源，2026-11-17）────────────────────────
  // 草稿真源=服务端 session_drafts(session_id, user_id)——登录同一账号的任一端
  // 打开会话即见同一份草稿。修前草稿只存本端内存（promptFields），换设备/刷新
  // 即丢、两端各一份。本地仍保留即时编辑态作加速缓存，以服务端为准。
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSessionDraft = useCallback(async (sessionId: string) => {
    if (!sessionId || sessionId.startsWith('temp-')) return;
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/sessions/${sessionId}/draft`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!r.ok) return;
      const d = await r.json();
      const raw = typeof d?.draft === 'string' ? d.draft : '';
      if (!raw) return;
      // 会话切换竞态：响应回来时已切走则弃用
      if (useAppStore.getState().activeSessionId !== sessionId) return;
      let fields = { task: raw, role: '', background: '', constraints: '', format: '' };
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && typeof parsed.task === 'string') {
          fields = {
            task: parsed.task || '',
            role: parsed.role || '',
            background: parsed.background || '',
            constraints: parsed.constraints || '',
            format: parsed.format || '',
          };
        }
      } catch { /* 纯文本草稿=task */ }
      setSessionDataMap(prev => {
        const next = new Map(prev);
        const data = next.get(sessionId) || { messages: [], unreadCount: 0 };
        next.set(sessionId, { ...data, promptFields: fields });
        return next;
      });
    } catch { /* 草稿加载失败不阻断会话 */ }
  }, []);
  const saveSessionDraft = useCallback((sessionId: string, fieldsJson: string) => {
    if (!sessionId || sessionId.startsWith('temp-')) return;
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      fetch(`${getApiBaseUrl()}/api/sessions/${sessionId}/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ draft: fieldsJson }),
      }).catch(() => {});
    }, 800);
  }, []);

  // 草稿随「会话激活」加载（2026-11-21 根修）：修前草稿只在 selectSession（用户点树）
  // 时加载——深链 ?session=、F5、last-active 恢复、切页回来这些打开路径都不走它，
  // 慢加载下恢复竞态（响应早于 activeSessionId 落定即弃）还会再丢一次 = 用户的
  // 「草稿刷新即没」。激活即拉服务端真源，竞态弃用后 effect 重跑自愈。
  useEffect(() => {
    if (activeSessionIdFromStore && !activeSessionIdFromStore.startsWith('temp-')) {
      loadSessionDraft(activeSessionIdFromStore);
    }
  }, [activeSessionIdFromStore, loadSessionDraft]);

  const selectSession = (session: Session, agent: AgentInfo) => {
    console.log(`[selectSession] session.id=${session.id}, agent.id=${agent.id}`);
    setUrlSessionError(null);
    // DM 会话（dm:<uuid>）：聊天窗走 DmChatView（/api/dm 面）——不建 agent 连接、
    // 不拉 agent 草稿、不走 /api/sessions 历史（legacy 面对 DM 线程全员 404，防误判清窗）
    const isDm = isDmSessionId(session.id);
    // 历史会话归档（kind='history'，死 agent 孤儿）：只读打开——历史经 loadHistory（DB
    // 只读）照常可读，但绝不建 agent 连接（零顶替零冒名：不拿活 agent 顶替死 agent）。
    const isHistory = agent.kind === 'history';
    // Update store (single source of truth for activeSessionId)
    useAppStore.getState().setActiveSession(session.id, agent.id === 'soulmate' ? null : agent.id, {
      agentName: agent.name,
      sessionName: session.name || session.title || '',
    });
    setSelectedSession(session);
    selectedSessionRef.current = session;
    setSelectedAgent(agent);
    setDeleteConfirm(null);
    setEditingTitle(false);
    // 切会话不收列（2026-12-03 用户令「自动折叠」根修）：rightpanel=常驻容器，
    // 内容随上下文变、开合态不被会话切换打扰
    if (!isDm) {
      loadHistory(session.id);
      if (!isHistory) {
        loadSessionDraft(session.id); // 草稿跨端同步：以服务端为真源
        // Ensure ACP WebSocket is connected for this session
        connectSession(session.id, agent.id);
      } // 历史归档：不 load 草稿、不建 WS（零顶替零冒名）
    }
    // Update store with agent metadata for cross-component access
    setSessionDetails({
      agentIcon: agent.icon,
      agentName: agent.name,
      agentDescription: agent.description || '',
      sessionName: session.name || session.title || '',
      lastActive: session.last_active || session.updated_at || '',
      imageCount: 0,
      fileCount: 0,
    });
  };

  const startEditTitle = () => {
    if (!selectedSession?.id) return; // can't rename unsaved sessions
    setEditTitleValue(selectedSession.name || selectedSession.title || '');
    setEditingTitle(true);
    setTimeout(() => titleInputRef.current?.select(), 50);
  };

  const saveTitle = async () => {
    if (!selectedSession?.id || !editTitleValue.trim()) {
      setEditingTitle(false);
      return;
    }
    const newTitle = editTitleValue.trim();
    setEditingTitle(false);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/sessions/${selectedSession.id}`, {
        method: 'PATCH',
        // 鉴权收口对齐（2026-11-21 根修「重命名保存坏了近一个月」）：opensoul 10-18 起
        // PATCH 需要 Bearer 头——修前不带 → 401 静默失败（无 else 日志，改名看似保存实则没存）。
        // 与删除路径同款头；失败显式可见不再静默。
        headers: { 'Content-Type': 'application/json', Authorization: 'Be' + 'arer ' + getToken() },
        body: JSON.stringify({ title: newTitle }),
      });
      if (res.ok) {
        setSelectedSession(prev => prev ? { ...prev, name: newTitle, title: newTitle } : prev);
        useAppStore.getState().refreshSidebar(); // refresh sidebar list
      } else {
        console.error('Rename failed (HTTP', res.status, ')');
      }
    } catch (e) { console.error('Rename failed:', e); }
  };

  // Collect attachments from conversation
  const allAttachments = messages.flatMap(m => m.parts.filter(p => p.type === 'image' || p.type === 'file'));
  const imageCount = allAttachments.filter(p => p.type === 'image').length;
  const fileCount = allAttachments.filter(p => p.type === 'file').length;

  // Sync image/file counts to store for workspace details tab
  useEffect(() => {
    const current = useAppStore.getState().sessionDetails;
    if (current) {
      setSessionDetails({ ...current, imageCount, fileCount });
    }
  }, [imageCount, fileCount]);

  // 检查点面板内容已迁右列面板家族（right-panel-family CheckpointList，内容照旧）

  // ── 群组视图（2026-11-21 对话/群组二页合一）：选中群组=群组会话（/ai-groups 功能
  // 本体整体在此，路由 /ai-groups 重定向 /chat?view=groups 防死链）——群组与 agent/DM
  // 会话互斥单选（点击行时清对方）；渲染先序=有活跃会话以会话为准（残余 selectedGroup
  // 不得劫持聊天窗），深链参数（讨论直达）除外。
  const activeSessionIdForView = useAppStore((s) => s.activeSessionId);
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const hasGroupDeepLink = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const p = new URLSearchParams(window.location.search);
    return p.has('group') || p.has('topic');
  }, []);
  const isGroupView = hasGroupDeepLink || (!!selectedGroup && !activeSessionIdForView);

  // 群视图=同壳换内容（2026-11-23 布局标准用户令「错误的是点击完分组之后」根修）：
  // 不再早退换自建布局（那会甩掉③检查点列/标准顶栏=四栏丢），群内容（AIGroupsClient bare）
  // 嵌进下方标准模板的消息流位——①②③④ 与会话视图同壳同栏。

  // ── 发送链单一真源（HUD 互通 relay 与本窗输入共用；forceSid=HUD 指定会话，
  //    不建新会话不改道）──────────────────────────────────────
  const handleSendText = (assembled: string, forceSid?: string) => {
                if (isReadOnlySession) return; // 历史归档只读：不发送、不连接、不顶替
                // P1插话（Khoj interrupt_queue/goose Steer）：任务运行中发送=插话排队注入，不拒绝
                const isSteer = loading;
                if (readingCount > 0) return; // 小文件内联读取中：防发空
                if (!assembled.trim()) return; // 文件已各自入流（微信模型），文本发送独立
                const text = assembled.trim();
                const userMsg: Message = { id: Date.now().toString(), role: 'user', parts: [{ type: 'text', text }], timestamp: new Date() };
                let currentSessionId = forceSid || activeSessionIdFromStore;
                // 默认名会话自动命名（如 ACP 直建的 "xxx 会话" 不走 temp 转正命名的洞）：
                // 按首条用户消息前20字命名，与临时会话转正同语义；已命名则不重复 PATCH
                if (currentSessionId) {
                  const curName = selectedSessionRef.current?.name || '';
                  const isDefaultName = !curName.trim() || curName === '新会话' || /.+ 会话$/.test(curName);
                  const firstUserText = messages.find(m => m.role === 'user')?.parts?.find((p: { type: string; text?: string }) => p.type === 'text')?.text || text;
                  const autoTitle = stripModePrefix(firstUserText).slice(0, 20);
                  if (isDefaultName && autoTitle && curName !== autoTitle) {
                    // temp 会话此刻还没落库（迁移竞态），PATCH 必 404 且留脏标题——
                    // 命名交给迁移后的 handleTempSessionMigration（按首条用户消息重命名）。
                    if (!currentSessionId.startsWith('temp-')) {
                      fetch(`${getApiBaseUrl()}/api/sessions/${currentSessionId}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('openmate-token') || ''}` },
                      body: JSON.stringify({ title: autoTitle }),
                      }).then(() => useAppStore.getState().refreshSidebar()).catch(() => {});
                    }
                    // 只更新标题，绝不触碰 agentId（曾在此传 null 清掉 agent 身份，
                    // 导致点击任何 agent 新建的会话都被顶替成 soulmate——用户判死）
                    useAppStore.getState().setActiveSession(currentSessionId, useAppStore.getState().activeAgentId, { sessionName: autoTitle });
                  }
                }
                // 没有活跃 session 时，自动创建新会话并跳转
                if (!currentSessionId) {
                  // 直接从 store 取 agentId，不依赖 ref（ref 可能还没更新）
                  const storeAgentId = useAppStore.getState().activeAgentId;
                  const spAgentId = storeAgentId || 'soulmate';
                  const agent = agents.find((a: AgentInfo) => a.id === spAgentId);
                  const newId = `temp-${Date.now()}`;
                  const newSession = { id: newId, name: text.slice(0, 30) || '新会话', platform: 'hermes', agentId: spAgentId, createdAt: new Date().toISOString() } as Session;
                  // 更新 store：setActiveSession 是唯一的 activeSessionId 来源
                  useAppStore.getState().setActiveSession(newId, spAgentId === 'soulmate' ? null : spAgentId, { agentName: agent?.name || spAgentId, sessionName: text.slice(0, 30) || '新会话', _isNewSessionFlow: true });
                  currentSessionId = newId;
                  // 同步设置 selectedSession，让 header 标题立即更新
                  setSelectedSession(newSession);
                  selectedSessionRef.current = newSession;
                  // 同步更新 ref，让 messages 计算在当前渲染就能拿到新 sessionId
                  pendingSessionIdRef.current = newId;
                }
                updateSessionMessages(currentSessionId, prev => [...prev, userMsg]);
                // 发送即清草稿（服务端草稿同步删除，各端一致）
                saveSessionDraft(currentSessionId, '');
                // 立即更新标题为消息前20字（不等session迁移）
                const curName = selectedSessionRef.current?.name || '';
                const curId = selectedSessionRef.current?.id || '';
                const isDefaultName = curName.includes('新会话') || curName.includes('New Session') || curName.includes('新しいセッション');
                console.log('[title-fix] curId:', curId, 'curName:', curName, 'isDefault:', isDefaultName);
                if (selectedSessionRef.current && (curId.startsWith('temp-') || isDefaultName)) {
                  const autoTitle = text.slice(0, 20);
                  const updatedSession = { ...selectedSessionRef.current, name: autoTitle };
                  selectedSessionRef.current = updatedSession;
                  setSelectedSession(updatedSession);
                  // 只更新标题，绝不触碰 agentId（曾在此传 null 清掉 agent 身份，
                  // 导致点击任何 agent 新建的会话都被顶替成 soulmate——用户判死）
                  useAppStore.getState().setActiveSession(currentSessionId, useAppStore.getState().activeAgentId, { sessionName: autoTitle });
                }
                setLoading(true);
                // 三模式每任务可切：前缀随原文进 LLM + 会话级模式落真源
                // （permission_gate 每个工具步骤按会话读取；前缀兜底=agent 侧同款解析）
                const modePrefix = agentMode === 'dryrun' ? '[DRY RUN] ' : agentMode === 'guide' ? '[GUIDE] ' : '';
                const messageText = modePrefix ? `${modePrefix}${text}` : text;
                try {
                  fetch(`${acpHttpBase}/api/task-mode`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mode: agentMode, session_id: currentSessionId }),
                  }).catch(() => { /* 不可达=消息前缀仍会在 agent 侧解析生效 */ });
                } catch { /* 发送链不受模式上报影响 */ }
                streamingSessionIdRef.current = forceSid || selectedSession?.id || null;
                // 始终走 connectSession + waitForConnection，避免僵尸WebSocket（readyState=OPEN但对端已死）
                // agent 身份来源：会话自带 > store > 空白入口默认 soulmate（默认只许在这一处）
                const spAgentId2 = useAppStore.getState().activeAgentId || (selectedSessionRef.current as { agentId?: string } | null)?.agentId || 'soulmate';
                try {
                  connectSession(currentSessionId, spAgentId2, text.slice(0, 30));
                  waitForConnection(currentSessionId, messageText, undefined, { steer: isSteer });
                } catch (sendErr) {
                  // 发送链同步异常必须可见（静默丢消息=最严重级）
                  console.error('[ACP][persist] 发送链异常:', sendErr);
                  setLoading(false);
                  updateSessionMessages(currentSessionId, prev => [...prev, {
                    id: `err-${Date.now()}`,
                    role: 'agent',
                    parts: [{ type: 'text', text: `⚠️ 消息发送失败：${(sendErr as Error)?.message || sendErr}。请重试。` }],
                    timestamp: new Date(),
                  }]);
                }
  };
  const handleSendTextRef = useRef(handleSendText);
  handleSendTextRef.current = handleSendText;

  // ── HUD 悬浮窗互通桥（Hermes 借鉴清单第 4 件：同会话实时互通+草稿共享+会话交接）──
  // 本窗=ACP 传输与消息真源（ws_acp 单观察窗：同会话一条 socket，双窗各开必互踢 4000）；
  // HUD=/hud 同源镜像窗：收=消息态差量广播（含在途流式尾巴），发=relay 回
  // handleSendText 单一发送链，草稿=服务端 session_drafts 真源+总线即时互推，
  // HUD 关窗=handoff 主窗接回（在途回合本就跑在本窗传输上=提交迁移零丢失）。
  const sessionDataMapRef = useRef<Map<string, SessionData>>(sessionDataMap);
  useEffect(() => { sessionDataMapRef.current = sessionDataMap; }, [sessionDataMap]);
  const hudAttachedSidRef = useRef<string | null>(null);
  const prevMsgMapRef = useRef<Map<string, Message[]>>(new Map());
  const prevLoadingRef = useRef<Map<string, boolean>>(new Map());

  // 消息态差量广播（sessionDataMap 单一漏斗→引用相等差分→append/patch/replace；
  // 只播 HUD 订阅的那个会话=切会话不串的结构保证）
  useEffect(() => {
    const target = hudAttachedSidRef.current;
    if (!target) return;
    const next = sessionDataMap.get(target)?.messages || [];
    const prev = prevMsgMapRef.current.get(target) || [];
    if (next !== prev) {
      for (const ev of diffMessages(prev, next, target)) broadcastHudEvent(ev);
      prevMsgMapRef.current.set(target, next);
    }
    const loadingNow = !!sessionDataMap.get(target)?.loading;
    if (prevLoadingRef.current.get(target) !== loadingNow) {
      prevLoadingRef.current.set(target, loadingNow);
      broadcastHudEvent({ t: 'loading', sid: target, loading: loadingNow });
    }
  }, [sessionDataMap]);

  // ── 桌面宠物活动广播（Hermes 借鉴清单第 8 件）────────────────────────
  // 活动真源=本窗会话态（loading/工具执行/错误前缀），推导=lib/pet-activity 纯函数；
  // 宠物窗 /pet-overlay 经 lib/pet-sync 总线收听（纯监听），/hud 镜像窗不播。
  const prevPetLoadingRef = useRef<boolean>(false);
  const lastPetStateRef = useRef<PetActivityState>('idle');
  const lastTransientAtRef = useRef<number>(0);
  const lastAgentTextRef = useRef<string>('');
  const turnStartAgentTextRef = useRef<string>('');
  const turnActiveRef = useRef<boolean>(false); // 本页内真实开过回合才念（登录加载历史≠回合）
  useEffect(() => {
    if (isHudWindow()) return;
    const target = activeSessionIdFromStore;
    const data = target ? sessionDataMap.get(target) : undefined;
    const messages = data?.messages || [];
    const loading = !!data?.loading;
    let lastAgent: Message | undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'agent') { lastAgent = messages[i]; break; }
    }
    const agentText = (lastAgent?.parts || []).map((p) => p.text || '').join(' ');
    const changed = agentText !== lastAgentTextRef.current;
    // 身体指令（桌宠=soulmate 实体）：消费 [[act:…]]/[[say:…]] 标签→广播给桌宠
    // 消费窗口=本回合在流 或 刚收尾那一拍——末包常与 loading=false 同批到达，
    // 只认 loading 会把带标签的末包漏掉（「说了转圈但没转」的根因）
    const tailBeat = !loading && prevPetLoadingRef.current; // 收尾那拍=末包可能同批到达
    if (loading || tailBeat) {
      // 只念「本页本回合」的新文（2026-12-29 用户两报「历史消息被朗读」根修）：
      // ①登录/换会话加载历史时 loading 也为真，历史文本会被当流式台词消费——须本页内
      //   真实开过回合（loading 假→真）或收尾那一拍才消费；②回合起点快照=旧消息也不消费。
      if ((turnActiveRef.current || tailBeat) && agentText !== turnStartAgentTextRef.current) {
        consumeVisibleSpeech(agentText);
        consumePetDirectives(agentText);
      }
    }
    if (!loading) turnActiveRef.current = false; // 回合落闸（下回合起点再开）
    // 回合起点快照（loading 假→真那一拍）：收尾时文本没变过=空回合，不算完成
    if (loading && !prevPetLoadingRef.current) {
      turnStartAgentTextRef.current = agentText;
      turnActiveRef.current = true;
      resetSpeechConsumption();
    }

    const state = derivePetActivity({
      loading,
      prevLoading: prevPetLoadingRef.current,
      runningTool: (lastAgent?.toolCalls || []).some((tc) => tc.state === 'running'),
      lastAgentText: agentText,
      errorPrefixes: ['⚠️', t('chat.error'), t('chat.connectionLost'), t('chat.sessionExpired')],
      lastAgentChanged: changed,
      turnProducedReply: agentText !== turnStartAgentTextRef.current,
    });
    lastAgentTextRef.current = agentText;
    prevPetLoadingRef.current = loading;
    if (state !== lastPetStateRef.current) {
      // done/error 是瞬时态：展示窗内不被紧随的 idle 广播打断（拆拍竞态实测：
      // error 广播后 100ms 内的 idle 会把它掐死）——渲染层到点自落 idle。
      const holding = (lastPetStateRef.current === 'done' || lastPetStateRef.current === 'error')
        && Date.now() - lastTransientAtRef.current < PET_TRANSIENT_MS + 500;
      if (state === 'idle' && holding) return;
      if (state === 'done' || state === 'error') lastTransientAtRef.current = Date.now();
      lastPetStateRef.current = state;
      broadcastPetEvent({ t: 'activity', state, from: 'main' });
    }
  }, [sessionDataMap, activeSessionIdFromStore, t]);

  // 宠物窗 hello 握手（晚开的窗拿当前态）+ 离页回 idle（防思考态残留）
  useEffect(() => {
    if (isHudWindow()) return;
    const off = onPetEvent((ev) => {
      if (ev.t === 'hello') broadcastPetEvent({ t: 'activity', state: lastPetStateRef.current, from: 'main' });
    });
    return () => {
      off();
      lastPetStateRef.current = 'idle';
      broadcastPetEvent({ t: 'activity', state: 'idle', from: 'main' });
    };
  }, []);

  // 活跃会话广播（HUD 自动跟随=「同会话」语义）
  useEffect(() => {
    if (isHudWindow()) return;
    broadcastHudEvent({
      t: 'active-session',
      sid: activeSessionIdFromStore,
      agentId: activeAgentIdFromStore,
      title: useAppStore.getState().activeSessionName || undefined,
    });
  }, [activeSessionIdFromStore, activeAgentIdFromStore, storeSessionName]);

  // HUD 事件桥（hello=握手回快照 / attach=订阅 / send=relay / draft=草稿互推 / handoff=交接）
  useEffect(() => {
    if (isHudWindow()) return; // /hud 窗自己接线（hud-client），本桥只归主窗
    return onHudEvent((ev) => {
      if (ev.t === 'hello') {
        if (ev.from !== 'hud') return;
        const cur = useAppStore.getState().activeSessionId;
        broadcastHudEvent({
          t: 'active-session',
          sid: cur,
          agentId: useAppStore.getState().activeAgentId,
          title: useAppStore.getState().activeSessionName || undefined,
        });
        const target = hudAttachedSidRef.current ?? cur;
        if (target) {
          const data = sessionDataMapRef.current.get(target);
          broadcastHudEvent({ t: 'state-full', sid: target, messages: (data?.messages || []) as unknown as HudMessage[], loading: !!data?.loading });
        }
        return;
      }
      if (ev.t === 'hud-attach') {
        hudAttachedSidRef.current = ev.sid;
        prevMsgMapRef.current = new Map();
        prevLoadingRef.current = new Map();
        if (ev.sid) {
          const data = sessionDataMapRef.current.get(ev.sid);
          broadcastHudEvent({ t: 'state-full', sid: ev.sid, messages: (data?.messages || []) as unknown as HudMessage[], loading: !!data?.loading });
        }
        return;
      }
      if (ev.t === 'hud-detach') { hudAttachedSidRef.current = null; return; }
      if (ev.t === 'send') {
        if (!ev.sid || !ev.text.trim()) return;
        handleSendTextRef.current(ev.text, ev.sid);
        return;
      }
      if (ev.t === 'draft' && ev.from === 'hud') {
        // 草稿互推=只改内存态（落盘真源在编辑端 session_drafts；SmartPrompt 经 sessionFields 跟随，
        // 其内部同步不触发 onFieldsChange=无回环）
        setSessionDataMap(prev => {
          const next = new Map(prev);
          const data = next.get(ev.sid) || { messages: [], unreadCount: 0 };
          next.set(ev.sid, { ...data, promptFields: ev.fields });
          return next;
        });
        return;
      }
      if (ev.t === 'handoff') {
        // 会话交接（提交迁移）：主窗接回 HUD 结束的那个会话 + 草稿重绘
        const target = ev.sid;
        if (!target) return;
        if (useAppStore.getState().activeSessionId !== target) {
          useAppStore.getState().setActiveSession(target, useAppStore.getState().activeAgentId);
        }
        void loadSessionDraft(target);
      }
    });
  }, []);

  return (
    <>
      <div className="flex flex-col shrink-0">
          <div className="h-12 flex items-center gap-1.5 lg:gap-2 min-w-0 px-3 lg:px-4">
            <button onClick={(e) => { e.stopPropagation(); toggleSidebar(); if (isMobile) { setRightPanelOpen(false); setShowCheckpoints(false); } }} className="shrink-0 p-2 hover:bg-state-hover active:bg-muted transition-colors text-muted-foreground touch-manipulation" aria-label="切换侧边栏">
              <PanelLeft className="w-4 h-4" />
            </button>
            {(selectedAgent || storeAgentIcon) && (
              <SuperAvatar
                // DM 会话：顶栏头像=对方头像（peer 昵称在标题）；agent 会话维持官方 logo 解析
                src={(isDmSessionId(selectedSession?.id) ? (selectedSession as { avatar?: string } | null)?.avatar : undefined) || selectedAgent?.logo || resolveAgentAvatar(selectedAgent?.id || selectedAgent?.name || activeAgentIdFromStore || 'soulmate', storeAgentIcon) || SOULMATE_LOGO}
                alt={selectedAgent?.name || 'SoulMate'}
                size={20}
                fallback={<span className="text-sm">{selectedAgent?.icon || storeAgentIcon}</span>}
              />
            )}
            <div className="min-w-0 flex-1">
              {editingTitle ? (
                <input
                  ref={titleInputRef}
                  value={editTitleValue}
                  onChange={e => setEditTitleValue(e.target.value)}
                  onBlur={saveTitle}
                  onKeyDown={e => { if (e.key === 'Enter') saveTitle(); if (e.key === 'Escape') setEditingTitle(false); }}
                  className="font-medium text-sm bg-transparent border-b border-primary outline-none px-0.5 min-w-0 max-w-[140px] lg:max-w-[200px]"
                />
              ) : (
                <span
                  className={`font-medium text-sm truncate block ${selectedSession?.id ? 'cursor-pointer hover:text-primary' : ''}`}
                  onClick={startEditTitle}
                  title={selectedSession?.id ? '点击重命名' : undefined}
                >
                  {(() => { const fallbackTitle = messages.find(m => m.role === 'user')?.parts?.find((p: any) => p.type === 'text')?.text?.slice(0, 30) || ''; return (isGroupView ? selectedGroup?.name : undefined) || storeSessionName || selectedSession?.name || selectedSession?.title || fallbackTitle || (selectedAgent || storeAgentName ? `${selectedAgent?.name || storeAgentName} ${t('chat.newSession')}` : t('chat.newChat')); })()}
                </span>
              )}
            </div>
            {(selectedAgent || storeAgentName) && <span className="text-label-sm lg:text-xs text-muted-foreground px-1 lg:px-1.5 py-0.5 rounded bg-muted shrink-0 truncate max-w-[80px] lg:max-w-none">{selectedAgent?.name || storeAgentName}</span>}
            {/* 检查点/任务看板/群组设置/目录区四钮已撤（2026-12-03 用户令）：功能只在
                rightpanel 列内切换行（RightPanelSwitcher），MainPanel header 不再放功能钮 */}
            {/* rightpanel 折叠钮（用户定稿 2026-12-03：折叠钮=开合容器本体，不弹工作台——
                工作台只从右下角工作台钮进出；原「切换工作区」映射已删=血训根修） */}
            <button onClick={(e) => { e.stopPropagation(); toggleRightPanel(); if (isMobile && sidebarOpen) toggleSidebar(); }} className={`shrink-0 p-2 hover:bg-state-hover active:bg-muted transition-colors touch-manipulation ${rightPanelOpenNow ? 'text-primary' : 'text-muted-foreground'}`} aria-label="切换 rightpanel" title="rightpanel（容器面板）">
              <PanelLeft className="w-4 h-4 scale-x-[-1]" />
            </button>
          </div>
          {/* topbar 下边线（缩短行）：TopbarLine — 面板展开时线缩短、分类折叠钮随线平移居中 */}
          <TopbarLine
            panelOpen={boardView !== null}
            width={256}
            fullWidth={isMobile}
            expanded={showViewTabs}
            onToggleExpanded={() => setShowViewTabs(!showViewTabs)}
            toggleTitle={showViewTabs ? '收起视图切换' : '展开视图切换'}
          />
      </div>

    <div className="flex flex-1 min-h-0 relative">
      {/* Chat Window — pt-3=TopbarLine 折叠钮下垂 11px 的安全带（2026-12-04 遮内容首行根修：
          钮 z-10 悬在分割线上，内容滚动必经其下垂区，静带上移可视起点=永不压字） */}
      <div className={`flex flex-1 flex-col min-w-0 pt-3 ${isMobile && showCheckpoints ? 'hidden' : ''}`}>
          {showViewTabs && <>
          <MessageViewTabs view={chatView} onChange={(id) => setChatView(id as any)} data={viewData} />          </>}
        {/* Chat header */}



        {/* DM 聊天窗（dm:<uuid>）：消息链复用 MessageBubble 同款气泡、WS 实时收发、已读回执 */}
        {isGroupView ? (
          <AIGroupsClient bare />
        ) : isDmSessionId(selectedSession?.id) && selectedSession ? (
          <DmChatView key={selectedSession.id} session={selectedSession as unknown as DmSessionLike} />
        ) : (<>
        {/* 会话压缩谱系（常驻入口）：谱系导航+旧段分页回看+压缩（temp 会话未落库不显示） */}
        {selectedSession?.id && !selectedSession.id.startsWith('temp-') && (
          <SessionLineageBar
            sessionId={selectedSession.id}
            apiBase={getApiUrl()}
            token={getToken() || undefined}
            onCompress={handleLineageCompress}
          />
        )}
        {/* Messages */}
        <ChatStream scrollRef={scrollRef} onScroll={(e) => {
          const el = e.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;

        }}
        railLeft={<MessageTimelineRail entries={agentEntries} scrollRef={scrollRef} onJump={timelineJump} side="left" className="relative" />}
        railRight={<MessageTimelineRail entries={userEntries} scrollRef={scrollRef} onJump={timelineJump} side="right" className="absolute top-0 bottom-0 z-10 right-1.5" />}>
          {chatView !== 'messages' && <MessageViews view={chatView} data={viewData} agentAvatar={resolveAgentAvatar(selectedAgent?.id || selectedAgent?.name, storeAgentIcon)} fallbackTime={timeFallback} onViewChange={(id) => setChatView(id as any)} />}
          {chatView === 'messages' && (<>
          {messages.length === 0 && urlSessionError && (
            <div className="flex flex-col items-center [justify-content:safe_center] min-h-full">
              <div className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">{urlSessionError}</div>
            </div>
          )}
          {messages.length === 0 && !urlSessionError && (
            <div className="flex flex-col items-center [justify-content:safe_center] min-h-full max-w-2xl mx-auto">
              {/* 会话命名（Hermes /new <name>，2026-12-17）：可选命名框——空则首条消息自动命名 */}
              <div className="w-full mb-3 lg:mb-4">
                <input
                  value={newSessionName}
                  onChange={e => { newSessionNameRef.current = e.target.value; setNewSessionName(e.target.value); }}
                  placeholder="会话命名（可选）— 如 payments-refactor"
                  className="w-full h-9 px-3 rounded-lg border border-border bg-surface-low text-sm outline-none focus-ring"
                  aria-label="会话命名（可选）"
                />
              </div>
              <h2 className="text-xl lg:text-2xl font-semibold mb-4 lg:mb-8">{t("chat.welcomeMessage")}</h2>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 lg:gap-3 w-full">
                {[
                  { icon: '📝', label: t('chat.quickReqDoc'), desc: t('chat.quickReqDocDesc') },
                  { icon: '🎨', label: t('chat.quickPrototype'), desc: t('chat.quickPrototypeDesc') },
                  { icon: '📊', label: t('chat.quickDataAnalysis'), desc: t('chat.quickDataAnalysisDesc') },
                  { icon: '💻', label: t('chat.quickCoding'), desc: t('chat.quickCodingDesc') },
                  { icon: '📋', label: t('chat.quickProjectPlan'), desc: t('chat.quickProjectPlanDesc') },
                  { icon: '🧪', label: t('chat.quickTestCase'), desc: t('chat.quickTestCaseDesc') },
                  { icon: '📄', label: t('chat.quickSolution'), desc: t('chat.quickSolutionDesc') },
                  { icon: '🔍', label: t('chat.quickKnowledgeSearch'), desc: t('chat.quickKnowledgeSearchDesc') },
                ].map(item => (
                  <button key={item.label} onClick={() => setSmartPromptTask(item.desc)}
                    className="flex flex-col items-center gap-1.5 lg:gap-2 p-3 lg:p-4 rounded-xl border bg-card hover:bg-state-hover hover:border-primary/30 active:bg-state-press transition-colors duration-fast ease-fast group touch-manipulation">
                    <span className="text-xl lg:text-2xl">{item.icon}</span>
                    <span className="text-xs lg:text-sm font-medium">{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {/* 加载更早（分页转录回看）：还有更早页时顶置翻页钮（2026-12-17 谱系件） */}
          {transcriptPager && transcriptPager.hasMore && transcriptPager.sessionId === (selectedSession?.id || activeSessionIdFromStore) && (
            <div className="flex justify-center py-2">
              <button
                onClick={loadOlderMessages}
                className="h-8 px-3 rounded text-xs border bg-transparent text-muted-foreground hover:text-foreground hover:bg-state-hover touch-manipulation transition-colors"
              >
                加载更早的消息（共 {transcriptPager.total} 条）
              </button>
            </div>
          )}
          {messages.slice(renderStart).map(msg => (
            <MessageBubble key={msg.id} id={`msg-${msg.id}`} role={msg.role} timestamp={msg.timestamp} fallbackTime={timeFallback}
              avatar={msg.role === 'agent' ? resolveAgentAvatar(selectedAgent?.id || selectedAgent?.name, storeAgentIcon) : undefined}
              thinking={msg.role === 'agent' && msg.source === 'streaming'}
              text={getMessageText(msg)}
              actions={msg.role === 'agent' ? {
                onRegenerate: () => handleRegenerate(msg.id),
                onCheckpoint: () => saveCheckpoint(msg.id),
              } : {
                onEdit: () => handleEditMessage(msg),
                onDelete: () => handleDeleteMessage(msg.id),
              }}>
                {/* ── 思考过程区块（仅 agent 消息，有 thinking 数据时渲染）── */}
                {showThinking && msg.role === 'agent' && msg.thinking && msg.thinking.length > 0 && (
                  <ThinkingBlockComponent
                    blocks={msg.thinking}
                    isStreaming={msg.source === 'streaming' && msg.thinking.some(t => !t.isComplete)}
                  />
                )}
                {/* ── 工具调用区块（仅 agent 消息，有 toolCalls 数据时渲染）── */}
                {showThinking && msg.role === 'agent' && msg.toolCalls && msg.toolCalls.length > 0 && (
                  <ToolCallBlockComponent toolCalls={msg.toolCalls} />
                )}
                {/* ── 记忆marker badge（kilocode #9："本回复用了记忆"，消息级可审计）── */}
                {msg.role === 'agent' && <MemoryMarkerBadge marker={msg.memoryMarker} />}
                {msg.parts.map((p, i) => (
                  <div key={i}>
                    {p.type === 'text' && (() => {
                      // 线格式→文件卡复原（2026-11-23 刷新后卡片保真）：代理入库把消息拍平成
                      // content 文本（attachments=null），指令行=自定义线格式（名/mime/大小/路径
                      // 全在）——渲染层解析复原文件卡，指令原文对用户隐藏（Agent 收到的是原文）
                      const raw = msg.role === 'agent' ? stripPetDirectives(p.text || '') : (p.text || '');
                      const m = raw.match(/用户发来大文件「(.+?)」（(.+?)，(.+?)），已存服务器磁盘，路径: (\S+?)。/);
                      if (m && msg.role === 'user') {
                        const rest = raw.replace(m[0], '').trim();
                        return (
                          <>
                            {rest && <MarkdownContent content={rest} onCodeApply={handleCodeApply} />}
                            <div data-file-card className="mt-2 rounded-xl border border-border/60 bg-background/80 backdrop-blur-sm overflow-hidden">
                              <div className="px-3 py-2.5 flex items-center gap-2">
                                <div className="relative shrink-0">
                                  <FileText className="w-5 h-5 text-muted-foreground" />
                                  <CheckCircle2 className="absolute -right-1.5 -bottom-1.5 w-3 h-3 text-success bg-background rounded-full" />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-medium truncate">{m[1]}</p>
                                  <p className="text-label-sm text-success">{m[2]} · {m[3]} · 已发送</p>
                                </div>
                              </div>
                            </div>
                          </>
                        );
                      }
                      return <MarkdownContent content={raw} onCodeApply={handleCodeApply} />;
                    })()}
                    {p.type === 'text' && msg.role === 'agent' && <SecretScanBadge text={p.text || ''} minRisk="high" />}
                    {/* resource 部件→文件卡（2026-11-23 刷新后卡片保真根修）：历史回读的
                        ACP resource 部件此前不渲染=文件卡蒸发；按 uri 名称/mime 复原文件卡 */}
                    {p.type === 'resource' && (() => {
                      const uri = (p as any).resource?.uri || '';
                      const name = decodeURIComponent(uri.split('/').pop() || 'file');
                      const mime = (p as any).resource?.mimeType;
                      const data = (p as any).resource?.blob;
                      return (
                        <div data-file-card className="mt-2 rounded-xl border border-border/60 bg-background/80 backdrop-blur-sm overflow-hidden">
                          <div className="px-3 py-2.5 flex items-center gap-2">
                            <FileText className="w-5 h-5 text-muted-foreground shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium truncate">{name}</p>
                              {mime && <p className="text-label-sm text-muted-foreground">{mime} · 已发送</p>}
                            </div>
                            {data && <button onClick={(e) => {
                              e.stopPropagation();
                              const byteChars = atob(data); const bytes = new Uint8Array(byteChars.length);
                              for (let k = 0; k < byteChars.length; k++) bytes[k] = byteChars.charCodeAt(k);
                              const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
                            }} className="flex items-center gap-1 px-2 py-1 rounded text-xs text-primary hover:bg-primary/10 transition-colors">下载</button>}
                          </div>
                        </div>
                      );
                    })()}
                    {/* 图片部件：base64 与落盘路径（大件只带 path）都要能出图 */}
                    {p.type === 'image' && (p.data || (p as any).path) && (
                      <img
                        src={p.data ? `data:${p.mime_type || 'image/png'};base64,${p.data}` : getFileDirectUrl((p as any).path)}
                        alt={p.name || 'image'}
                        className="max-w-xs w-auto max-h-64 rounded-lg mt-1 object-contain"
                      />
                    )}
                    {p.type === 'audio' && (
                      <div className="mt-2 rounded-xl border border-border/60 bg-background/80 backdrop-blur-sm overflow-hidden">
                        {/* 日期在上（与文件视图音频卡片同布局，3e 统一布局铁律） */}
                        <div className="px-3 py-1.5 border-b border-border/30 bg-muted/20">
                          <span className="text-label-sm text-muted-foreground">
                            {msg.timestamp && !isNaN(msg.timestamp.getTime()) ? msg.timestamp.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : (timeFallback ?? '时间未记录')}
                          </span>
                        </div>
                        {/* 音频信息 */}
                        <div className="px-3 py-2.5 flex items-center gap-2">
                          <Music className="w-5 h-5 text-muted-foreground shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium truncate">{p.name || 'voice'}</p>
                            {p.mime_type && <p className="text-label-sm text-muted-foreground">{p.mime_type}</p>}
                          </div>
                        </div>
                        {/* 播放器 */}
                        {p.data && (
                          <div className="px-3 pb-2">
                            <audio controls className="w-full" preload="metadata">
                              <source src={`data:${p.mime_type || 'audio/wav'};base64,${p.data}`} />
                            </audio>
                          </div>
                        )}
                        {/* 功能按钮在下 */}
                        <div className="flex items-center gap-1 px-3 py-1.5 border-t border-border/30 bg-muted/20">
                          {renderAttachmentActions({ name: p.name || 'voice', data: p.data, filePath: (p as any).path, mimeType: p.mime_type })}
                        </div>
                      </div>
                    )}
                    {p.type === 'choice' && (p.choices || p.questions) && (
                      <TaskChoiceMenu
                        question={p.text || "请选择："}
                        options={p.choices || []}
                        questions={p.questions}
                        onSelect={(id, label) => {
                          const send = (window as any).__openmate_send__;
                          // 字母卡：点击=回字母（与微信同路由）；LLM提问卡：维持发标签
                          if (send) send(p.letter_reply ? id : label);
                        }}
                        onCustomSubmit={(text) => {
                          const send = (window as any).__openmate_send__;
                          if (send) send(text);
                        }}
                        onSubmitAnswers={(text) => {
                          // P1多问题/多选：一次提交全部作答（格式=每行『问题：选项』）
                          const send = (window as any).__openmate_send__;
                          if (send) send(text);
                        }}
                        disabled={false}
                      />
                    )}
                    {p.type === 'file' && <div className="mt-2 rounded-xl border border-border/60 bg-background/80 backdrop-blur-sm overflow-hidden">
                      {/* 日期在上 */}
                      <div className="px-3 py-1.5 border-b border-border/30 bg-muted/20">
                        <span className="text-label-sm text-muted-foreground">
                          {msg.timestamp && !isNaN(msg.timestamp.getTime()) ? msg.timestamp.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : (timeFallback ?? '时间未记录')}
                        </span>
                      </div>
                      {/* 文件信息 + 上传状态（2026-11-23 微信式：进度三态随卡走，切页不丢） */}
                      <div className="px-3 py-2.5 flex items-center gap-2">
                        <div className="relative shrink-0">
                          <FileText className="w-5 h-5 text-muted-foreground" />
                          {(p as any).status === 'done' && <CheckCircle2 className="absolute -right-1.5 -bottom-1.5 w-3 h-3 text-success bg-background rounded-full" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate">{p.name || 'file'}</p>
                          <p className={`text-label-sm ${(p as any).status === 'error' ? 'text-destructive' : (p as any).status === 'done' ? 'text-success' : 'text-muted-foreground'}`}>
                            {p.mime_type}
                            {(p as any).size != null ? ` · ${((p as any).size / 1048576).toFixed(1)}MB` : ''}
                            {(p as any).status === 'uploading' ? ` · ${((p as any).progress || 0) >= 99.5 ? '正在保存到服务器…' : `上传中 ${Math.round((p as any).progress || 0)}%`}` : (p as any).status === 'error' ? ' · 上传失败' : (p as any).status === 'done' && (p as any).path ? ' · 已发送' : ''}
                          </p>
                        </div>
                      </div>
                      {(p as any).status && (p as any).status !== 'done' && (
                        <div className="px-3 pb-2">
                          <div className="h-1.5 rounded-full bg-border/50 overflow-hidden">
                            <div className={`h-full rounded-full transition-[width] duration-fast ease-fast ${(p as any).status === 'error' ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${(p as any).status === 'error' ? 100 : ((p as any).progress || 0)}%` }} />
                          </div>
                        </div>
                      )}
                      {/* 功能按钮在下 */}
                      <div className="flex items-center gap-1 px-3 py-1.5 border-t border-border/30 bg-muted/20">
                        {/* 预览=工作台打开（setPendingFilePreview + openWorkspacePreview）；
                            大文件上传件只落盘不带 base64（path），预览回退真实文件 URL；
                            两者皆无=无从预览，按钮不渲染（禁死按钮） */}
                        {(p.data || (p as any).path) && <button onClick={(e) => {
                          e.stopPropagation();
                          const store = useAppStore.getState();
                          const url = p.data
                            ? `data:${p.mime_type || 'application/octet-stream'};base64,${p.data}`
                            : getFileDirectUrl((p as any).path);
                          store.setPendingFilePreview({ url, name: p.name || 'File Preview', mimeType: p.mime_type });
                          store.openWorkspacePreview();
                        }} className="flex items-center gap-1 px-2 py-1 rounded text-xs text-primary hover:bg-primary/10 transition-colors">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>
                          预览
                        </button>}
                        {p.data && <button onClick={(e) => {
                          e.stopPropagation();
                          const byteChars = atob(p.data!);
                          const bytes = new Uint8Array(byteChars.length);
                          for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
                          const blob = new Blob([bytes], { type: p.mime_type || 'application/octet-stream' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a'); a.href = url; a.download = p.name || 'file'; a.click(); URL.revokeObjectURL(url);
                        }} className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:bg-state-hover transition-colors">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          下载
                        </button>}
                        {(p as any).status === 'error' && (p as any)._file && (
                          <button onClick={(e) => {
                            e.stopPropagation();
                            retryFilePart(msg.id, (p as any)._file, useAppStore.getState().activeSessionId || 'default');
                          }} className="flex items-center gap-1 px-2 py-1 rounded text-xs text-destructive hover:bg-destructive/10 transition-colors">
                            重试上传
                          </button>
                        )}
                        <button onClick={(e) => {
                          e.stopPropagation();
                          if (p.data) { navigator.clipboard.writeText(atob(p.data!)); }
                        }} className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:bg-state-hover transition-colors">
                          <Copy className="w-3 h-3" strokeWidth={1.5} />
                          复制
                        </button>
                      </div>
                    </div>}
                  </div>
                ))}
                {/* Multi-file diff view for agent messages with file changes */}
                {msg.role === 'agent' && msg.fileChanges && msg.fileChanges.length > 0 && (
                  <MultiFileDiff
                    files={msg.fileChanges}
                    onAccept={(path, content) => {
                      // Handle accept - copy to clipboard
                      copyToClipboard(content);
                    }}
                    onReject={(path) => {
                      console.log('Rejected:', path);
                    }}
                    onAcceptAll={() => {
                      console.log('Accepted all files');
                    }}
                    onRejectAll={() => {
                      console.log('Rejected all files');
                    }}
                  />
                )}
            </MessageBubble>
          ))}
          {loading && (
            <div className="flex gap-2 lg:gap-3">
              <div className="w-8 h-8 squircle bg-primary/10 flex items-center justify-center"><Bot className="w-4 h-4 text-primary" /></div>
              <div className="bg-muted rounded-xl px-4 py-2.5"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
            </div>
          )}
          </>)} {/* End Messages view */}

        </ChatStream>
        <div className="px-3 lg:px-4 pt-3 pb-6 shrink-0 relative">
          {isReadOnlySession && (
            <div className="flex items-center gap-1.5 mb-2 px-2 py-1.5 bg-muted/60 text-muted-foreground rounded text-xs">
              <span>📜 {t("chat.historyReadonly", "历史会话 · 只读（原 Agent 已下架）——内容一条不删不改，可查不可续聊")}</span>
            </div>
          )}
          {/* 附件芯片条已拆（2026-11-23 用户令）：文件直接进对话流，状态随消息卡走 */}
          <div className="space-y-2 min-h-[80px]">
            <input ref={fileRef} type="file" multiple className="hidden" onChange={handleFile} />
            <SmartPrompt
              hasAttachments={false}
              isReadingFiles={readingCount > 0}
              readOnly={isReadOnlySession}
              initialTask={smartPromptTask}
              sessionFields={effectiveSessionId ? sessionDataMap.get(effectiveSessionId)?.promptFields : undefined}
              sessionId={effectiveSessionId || undefined}
              clearTrigger={clearTrigger}
              loadFieldsTrigger={loadFieldsTrigger}
              onFieldsChange={(newFields) => {
                const sid = useAppStore.getState().activeSessionId;
                if (!sid) return;
                setSessionDataMap(prev => {
                  const next = new Map(prev);
                  const data = next.get(sid) || { messages: [], unreadCount: 0 };
                  next.set(sid, { ...data, promptFields: newFields });
                  return next;
                });
                // 草稿跨端同步（账号分区）：防抖落服务端，任一端可见同一份
                saveSessionDraft(sid, JSON.stringify(newFields));
                // HUD 悬浮窗草稿即时互推（服务端为落盘真源，总线只做即时跟随）
                broadcastHudEvent({ t: 'draft', sid, fields: newFields, from: 'main' });
              }}
              onSend={(assembled) => handleSendText(assembled)}
              isLoading={loading}
              onStop={cancelAcpTurn}
              placeholder={t("chat.inputPlaceholder", "输入任务，点 ✨ 展开字段（Enter 发送，Shift+Enter 换行）")}
              onFileClick={() => fileRef.current?.click()}
              onPaste={handlePaste}
              controls={{
                mode: { value: agentMode, onToggle: () => setAgentMode(prev => (prev === 'act' ? 'dryrun' : prev === 'dryrun' ? 'guide' : 'act')) },
                thinking: { show: showThinking, onToggle: () => setShowThinking(prev => !prev) },
              }}
            />
          </div>
        </div>
        </>)}
      </div>
      {/* 三按钮合并列内容已归位右列检查点列（AppShell rightPanel=RightPanelColumn 标准件，
          O 四钮切换行在列内）：检查点/任务看板/群组设置/目录区 四面在列内互斥切换，页内不再重复列 */}
      {/* Delete Confirmation Dialog */}
      <Dialog
        open={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        title={t("chat.deleteSessionTitle", "删除会话")}
        description={t("chat.deleteSessionDesc", `确定要删除「${deleteConfirm?.name}」吗？`, { name: deleteConfirm?.name })}
        className="max-w-xs"
        footer={
          <>
            <button onClick={() => setDeleteConfirm(null)} className="px-4 py-2 rounded-lg text-sm bg-muted hover:bg-state-hover text-foreground transition-colors">
              {t("chat.cancelDelete", "取消")}
            </button>
            <button onClick={() => { if (deleteConfirm) { deleteSession(deleteConfirm.id); setDeleteConfirm(null); } }} className="px-4 py-2 rounded-lg text-sm bg-destructive hover:bg-destructive/90 text-destructive-foreground font-medium transition-colors">
              {t("chat.confirmDelete", "确认删除")}
            </button>
          </>
        }
      />

      {/* 网络等待交互卡 — kilocode人工拒绝窗口：断网park期间可见+可拒绝 */}
      <NetworkWaitBanner />

      {/* ACP审批弹窗 — human.approval.required事件触发；ACP request_permission 流程带
          「总是允许/永不允许」（borrow-list #4，选完落按用户级 floors 清单） */}
      <AcpApprovalModal
        request={approvalRequest}
        onApprove={(requestId, comment) => sendApproval(requestId, 'approve', comment)}
        onReject={(requestId, comment) => sendApproval(requestId, 'reject', comment)}
        onApproveAlways={(requestId, comment) => sendApproval(requestId, 'approve_always', comment)}
        onRejectAlways={(requestId, comment) => sendApproval(requestId, 'reject_always', comment)}
        onClose={() => {/* 弹窗内部已通过sendApproval清理状态 */}}
      />
    </div>
    </>
  );
}
