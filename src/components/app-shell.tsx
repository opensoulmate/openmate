"use client";
import { Plus, Trash2, AtSign, Users, Mail, User } from "lucide-react";
import {
  Bell, Search, Download, Settings,
  BarChart3, Gauge, Shield, Plug, Dna,
  MessageSquare, BookOpen, Workflow, Brain, Activity,
  LayoutDashboard, Server, GraduationCap, Network, Share2,
  FileText, Clock, Puzzle, FolderKanban,
  Camera, Tag, Bot, Droplets, Eye, Bone,
  Volume2, Layers, Link2, Home, MousePointer, Mic, ImageIcon, Smile,
  Stethoscope, Cpu, Bolt, Heart, Package,
  ScrollText, History, Store, Pill, LogOut, DollarSign, Terminal, GitMerge,
  GitBranch, Zap, Sparkles, Briefcase,
  Inbox, LayoutPanelLeft,
} from "lucide-react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { SOULMATE_LOGO, SOULMATE_ICON } from "@/lib/agent-brand";
import { chatEntryAllowed } from "@/lib/chat-entry-filter";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { TerminalPanel } from "@/components/terminal-panel";
import { AgentScreen } from "@/components/agent-screen";
// 自绘标题条已删（2026-12-24 用户裁定「用原生的，不许任何自绘行」）：Electron/Tauri 两壳
// 分支一律系统原生标题栏（frame/decorations 默认值），chromeTop 槽不再放任何行。
// 壳真源=openface AppShell 标准件（slots 接现有内容；top-bar/bottom-nav 手搓壳已删，内容归位为下方槽位组件）
import { AppShell as OpenFaceAppShell, WorkspaceButton, WorkspaceFamily, useAppStore as useShellStore, type WorkspaceFamilyView } from "@opensoulmate/openface";
import { HealthWidget } from "@/components/health-widget";
import { SuperEllipse, SuperAvatar } from "@/components/ui/super-ellipse";
import { initTauriDesktopBridge } from "@/lib/tauri-desktop-bridge";
import { startBrowserTaskRunner } from "@/lib/browser-task-runner";
import { installCredentialVaultPort } from "@/lib/credential-vault";
import { installBehaviorSensor } from "@/lib/behavior-sensor";
import { RightPanelFamily } from "@/components/right-panel-family";
import { getFileDirectUrl } from "@/components/message-views";
import { ArtifactsList } from "@/app/(app)/artifacts/artifacts-client";
import { CleanupSessionsPanel } from "@/components/cleanup-sessions-panel";
import { ContactsTabs, ContactListFriends, ContactListGroups, useGroupsUnreadIds, type ContactsTab } from "@/components/contacts-panel";
import { OrganNavSidebar, isOrganRoute } from "@/components/organ-nav-sidebar";

import { useAIGroupsStore } from "@/stores/ai-groups-store";

import { useVisibilityPoll } from "@/hooks/use-visibility-poll";
import { GlobalWebSocket } from "@/components/global-websocket";
import { DmWebSocket } from "@/components/dm-websocket";
import { CHAT_FILTER_ITEMS, type ChatFilterKey } from "@/components/chat-search-row";
import { listDmConversations, createDmConversation, dmConversationToSession, isDmSessionId, type DmUser, type DmConversation } from "@/lib/dm-api";
import { EChartsThemeProvider } from "@/components/echarts-theme-provider";


import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAppStore } from "@/stores/app-store";
import { useTranslation } from "react-i18next";
import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { cn } from "@/lib/utils";
import { getUserId, getUserName, getApiBaseUrl, getSoulmateBaseUrl, getAcpBaseUrl, getToken, clearUser, getUserRole } from "@/lib/api-client";
import { clearAutoLogin } from "@/lib/login-accounts";
import { fetchPluginMenus, getCachedPluginMenus, type PluginMenu } from "@/lib/plugin-nav";
import { baseNavItems, ICON_MAP, DEFAULT_ICON, type BottomNavItem } from "@/components/bottom-nav-items";
import { type ThemeId, persistTheme } from "@/lib/theme";
import {
  SidebarProvider,
  SidebarInset,
} from "@/components/ui/sidebar";
import { ConversationTree, type AgentInfo } from "@/components/conversation-tree";
import { flattenTreeSessions, pickDeleteLanding } from "@/lib/session-landing";
import { LeftPanel } from "@/components/left-panel";
import { SwipeablePanels, getPanelIndex } from "@/components/swipeable-panels";
import { useIsMobile, useMediaQuery } from "@/hooks/use-mobile";

// ── Types ────────────────────────────────────────────────────────

interface Session {
  id: string;
  name?: string;
  title?: string;
  platform?: string;
  chat_id?: string;
  last_message?: string;
  unread?: number;
  workspace?: string;
  last_active?: string;
  updated_at?: string;
  created_at?: string;
  message_count?: number;
  source?: string;
  tags?: string[];
}
interface SourceGroup {
  source: string;
  label: string;
  icon: string;
  sessions: Session[];
  expanded: boolean;
}

// AgentInfo imported from conversation-tree.tsx

// Source metadata (i18n keys)
const SOURCE_META: Record<string, { labelKey: string; icon: string }> = {
  cli:      { labelKey: 'sessions.sourceCli',  icon: '⌨️' },
  weixin:   { labelKey: 'sessions.sourceWeixin', icon: '💬' },
  cron:     { labelKey: 'sessions.sourceCron', icon: '⏰' },
  acp:      { labelKey: 'sessions.sourceAcp', icon: '🔗' },
  tui:      { labelKey: 'sessions.sourceTui', icon: '🖥️' },
  tool:     { labelKey: 'sessions.sourceTool', icon: '🔧' },
  subagent: { labelKey: 'sessions.sourceSubagent', icon: '🤖' },
};

const PLATFORM_SOURCES = new Set(['cli', 'weixin', 'acp', 'tui']);
const SKIP_AGENT_IDS = new Set(['cron', 'unknown', 'tool', 'subagent']);

const AGENT_ICONS: Record<string, string> = {
  hermes: '🏛️', claude: '🟣', codex: '🟢', gemini: '🔵', mimo: '📱',
  opencode: '⚡', aider: '🤝', copilot: '🐙', cursor: '▶️', windsurf: '🏄',
  cline: '🔧', continue: '🔄', deepseek: '🐋', qwen: '🟠',
  'amazon-q': '☁️', openclaw: '🐾', 'pi-agent': 'π', ollama: '🦙',
};



// ── Main component ────────────────────────────────────────────────

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeSessionId = searchParams.get('session');
  const activeSessionIdFromStore = useAppStore((s) => s.activeSessionId);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggle = useAppStore((s) => s.toggleSidebar);
  const storeTheme = useAppStore((s) => s.theme);
  const setStoreTheme = useAppStore((s) => s.setTheme);
  const [menuOpen, setMenuOpen] = useState(false);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const pendingFilePreview = useAppStore((s) => s.pendingFilePreview);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  // 桌面壳桥：外链/新窗口 → workspace 新 web-browser 标签页 + 弹出工作台预览流（P 契约）
  const [pendingWebUrl, setPendingWebUrl] = useState<string | null>(null);
  // 桌面壳：更新就绪 → 主题化弹窗（替代原生对话框，与 app 风格一致）
  const [updateInfo, setUpdateInfo] = useState<{ version: string } | null>(null);
  // 全局吞掉拖放默认导航（2026-11-22 灰屏根修其二）：拖文件到窗口任意页=浏览器
  // 默认把整个页面导航到文件（灰屏空白）；应用壳必须消费 drop，页面内各面板自己的
  // drop 处理器照常工作（此处只 preventDefault 不拦传播）
  useEffect(() => {
    const prevent = (e: DragEvent) => { e.preventDefault(); };
    document.addEventListener('dragover', prevent);
    document.addEventListener('drop', prevent);
    return () => {
      document.removeEventListener('dragover', prevent);
      document.removeEventListener('drop', prevent);
    };
  }, []);
  useEffect(() => {
    // Tauri 壳补同款桥（Electron 走自己的 preload 桥，此处只在 Tauri 生效）
    initTauriDesktopBridge();
    const bridge = (window as any).openmateDesktop;
    if (!bridge?.onUpdateReady) return;
    const off = bridge.onUpdateReady((data: { version: string }) => setUpdateInfo(data));
    return typeof off === 'function' ? off : undefined;
  }, []);
  // 内置浏览器自动化：SoulMate 的 browser 工具经 acp-proxy 通道驱动本窗口的 webview
  useEffect(() => {
    const g = window as any;
    g.__omOpenWebTab = (url: string) => {
      setPendingWebUrl(url);
      useAppStore.getState().openWorkspacePreview();
    };
    installBehaviorSensor();
    startBrowserTaskRunner();
    // 凭据保险柜控制口（借鉴清单第 10 件）：CRUD 缝（UI/自动化验收同口，无值回读）
    installCredentialVaultPort();
    // 毛玻璃：桌面壳挂 om-glass（CSS 端磨砂生效；网页版不挂=实底）
    // 原生标题栏随主题联动（2026-12-24 用户修正④）：首帧同步在 layout 主题引导脚本尾部
    // （全页面覆盖），换主题时 applyTheme（真源 theme-core）已同步 openmateDesktop.setTheme。
    if ((window as any).openmateDesktop || (window as any).__TAURI_INTERNALS__) {
      document.documentElement.classList.add('om-glass');
    }
    return () => {
      delete g.__omOpenWebTab;
    };
  }, [setRightPanelOpen]);

  useEffect(() => {
    const bridge = (window as any).openmateDesktop;
    if (bridge?.onOpenWebTab) {
      const off = bridge.onOpenWebTab((url: string) => {
        setPendingWebUrl(url);
        useAppStore.getState().openWorkspacePreview();
      });
      return typeof off === 'function' ? off : undefined;
    }
    // Tauri 壳：Rust 侧 on_new_window 拦截 target=_blank → open-web-tab 事件
    //（Electron 拦 new-window 同款语义：新窗请求落成 workspace 新 web-browser 标签）
    if ((window as any).__TAURI_INTERNALS__) {
      let unlisten: (() => void) | undefined;
      let cancelled = false;
      import('@tauri-apps/api/event').then(({ listen }) => {
        listen<string>('open-web-tab', (e) => {
          console.error('[newwin] 事件到达前端:', e.payload);
          setPendingWebUrl(e.payload);
          useAppStore.getState().openWorkspacePreview();
        }).then((f) => {
          if (cancelled) f();
          else unlisten = f;
        });
      });
      return () => {
        cancelled = true;
        unlisten?.();
      };
    }
  }, [setRightPanelOpen]);
  const pageSidebar = useAppStore((s) => s.pageSidebar);
  const isMobile = useIsMobile();
  // Auto-collapse sidebar on mid-sized screens (lg but not xl)
  // User can override by clicking the toggle button
  const isMidScreen = useMediaQuery("(min-width: 1024px) and (max-width: 1279px)");
  const [midScreenExpanded, setMidScreenExpanded] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const effectiveCollapsed = isMobile ? !mobileSidebarOpen : (collapsed || (isMidScreen && !midScreenExpanded));
  // ── 全屏↔左栏互斥（openface 工作台全屏经 CustomEvent 协调）──
  // 进全屏：左栏自动折叠（记住原状态）；退出全屏：恢复；全屏中手动展开左栏=退出全屏
  const [fsActive, setFsActive] = useState(false);
  const fsWasCollapsed = useState<{ v: boolean | null }>({ v: null })[0];
  useEffect(() => {
    const onFs = (e: Event) => {
      const on = (e as CustomEvent).detail?.on;
      if (on) {
        fsWasCollapsed.v = effectiveCollapsed;
        setFsActive(true);
        if (isMobile) { if (mobileSidebarOpen) setMobileSidebarOpen(false); }
        else if (isMidScreen) { if (midScreenExpanded) setMidScreenExpanded(false); }
        else if (!collapsed) toggle();
      } else {
        const was = fsWasCollapsed.v;
        fsWasCollapsed.v = null;
        setFsActive(false);
        if (was === false) {
          if (isMobile) { if (!mobileSidebarOpen) setMobileSidebarOpen(true); }
          else if (isMidScreen) { if (!midScreenExpanded) setMidScreenExpanded(true); }
          else if (collapsed) toggle();
        }
      }
    };
    window.addEventListener('om-fullscreen-state', onFs);
    return () => window.removeEventListener('om-fullscreen-state', onFs);
  }, [effectiveCollapsed, isMobile, isMidScreen, mobileSidebarOpen, midScreenExpanded, collapsed, toggle, fsWasCollapsed]);
  const currentPanel = useAppStore((s) => s.currentPanel);
  const setCurrentPanel = useAppStore((s) => s.setCurrentPanel);
  const { t } = useTranslation();
  const [eventCount, setEventCount] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  // 会话恢复只试一次/冷启动（2026-11-20）：登录/启动后落回上次关闭时的会话详情页
  const sessionRestoreDoneRef = useRef(false);

  // ── Conversation list state ──────────────────────────────────────
  const agents = useAppStore((s) => s.sidebarAgents) as AgentInfo[];
  const setSidebarAgents = useAppStore((s) => s.setSidebarAgents);
  const [clearedUnreads, setClearedUnreads] = useState<Set<string>>(new Set());
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null); // 删除确认弹框目标
  // ── /chat 左栏 Teamily 搜索行（2026-11-21 用户令）：[更多按钮][搜索框][加号] ──
  // 更多=筛选六项（只上真数据过滤器）；加号=功能菜单（只上有真功能的，添加联系人不上）
  const [chatFilter, setChatFilter] = useState<ChatFilterKey>('all');

  // Clear unread for a session (called on click)
  const clearSessionUnread = useCallback((sessionId: string) => {
    setClearedUnreads((prev) => {
      const next = new Set(prev);
      next.add(sessionId);
      return next;
    });
    // Also clear store unread
    useAppStore.getState().clearUnread(sessionId);
    // Also call API to clear server-side（DM 会话走 /api/dm 已读位——跨端归零+对端已读回执）
    const apiBase = getApiBaseUrl();
    const token = getToken();
    if (apiBase && token) {
      const readUrl = isDmSessionId(sessionId)
        ? `${apiBase}/api/dm/conversations/${sessionId}/read`
        : `${apiBase}/api/sessions/${sessionId}/read`;
      fetch(readUrl, {
        method: 'POST',
        headers: { [['Autho', 'rization'].join('')]: ['Be', 'arer'].join('') + ' ' + token },
      }).catch(() => {});
    }
  }, []);

  // Get effective unread count — combine API unread + WS real-time unread
  const unreadBySession = useAppStore((s) => s.unreadBySession);
  const getUnread = useCallback((session: Session): number => {
    if (clearedUnreads.has(session.id)) return 0;
    // WS real-time unread takes priority (more accurate)
    const wsUnread = unreadBySession[session.id] || 0;
    const apiUnread = session.unread ?? 0;
    return Math.max(wsUnread, apiUnread);
  }, [clearedUnreads, unreadBySession]);

  // 徽标再点亮（2026-11-21 根修「点开过的会话永不复红」）：clear 只压掉点开时的存量，
  // WS 实时来信=真实未读必须重新亮徽标（微信语义；DM/agent 会话同一徽标体系同一行为）
  useEffect(() => {
    setClearedUnreads((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const [sid, n] of Object.entries(unreadBySession)) {
        if (n > 0 && next.has(sid)) { next.delete(sid); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [unreadBySession]);

  // Total unread across all sessions
  const totalUnread = agents.reduce((sum, a) =>
    sum + a.sessions.reduce((s, session) => s + getUnread(session), 0), 0
  );

  /* ── 对话页左栏·QQ 通讯录三切换列（2026-11-21 二页合一用户令）：好友 | AI | 群组 ──
   * 筛选六项·诚实映射（只上真数据过滤器，禁发明）：
   * 全部=当前列原样；智能体/个人/群组=跳到对应列（列内容即该类会话）；
   * 未读=当前列只显未读（真实水位：服务端未读∪WS 实时未读；群组=最近消息 vs 本机已读水位）；
   * 提及=无 @提及数据源（会话/消息无 mention 字段）——诚实空态不假转。
   */
  const [contactsTab, setContactsTab] = useState<ContactsTab>('ai');
  // ?view=groups 深链（/ai-groups 重定向防死链落点）
  useEffect(() => {
    if (searchParams.get('view') === 'groups') setContactsTab('groups');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onContactsTabChange = useCallback((t: ContactsTab) => {
    setContactsTab(t);
    setChatFilter('all'); // 列切换=收窄复位（未读/提及只作用于当前列）
  }, []);
  const onChatFilter = useCallback((k: ChatFilterKey) => {
    if (k === 'agent') { setContactsTab('ai'); return; }
    if (k === 'personal') { setContactsTab('friends'); return; }
    if (k === 'group') { setContactsTab('groups'); return; }
    setChatFilter(k); // all / unread / mention（当前列收窄）
  }, []);

  // AI 列=真 agent 会话（DM 会话归好友列；未读收窄=只留有未读的会话）
  const aiAgents = useMemo(() => {
    let list = agents.filter(a => a.kind !== 'dm');
    if (chatFilter === 'unread') {
      list = list
        .map(a => ({ ...a, sessions: a.sessions.filter(s => getUnread(s) > 0) }))
        .filter(a => a.sessions.length > 0);
    }
    return list;
  }, [agents, chatFilter, getUnread]);
  // 好友列=DM 会话行（peer 昵称+头像+未读；你正接的 DM 线）
  const dmSessions = useMemo(() => (agents.find(a => a.kind === 'dm')?.sessions || []) as unknown as Array<{ id: string; name?: string; title?: string; avatar?: string; peer_id?: string; last_message?: string; updated_at?: string; last_active?: string }>, [agents]);
  // 三列未读汇总（2026-11-22 用户令「QQ 消息那种闪动」）：好友=DM 会话未读合计、AI=agent 会话树
  //（含 sourceGroups）未读合计、群组=未读群数（useGroupsUnreadIds 与列表过滤同一真源）
  const groupsList = useAIGroupsStore((s) => s.groups);
  const groupsUnreadIds = useGroupsUnreadIds(groupsList || []);
  const tabUnread = useMemo(() => {
    const countSessions = (node: { sessions?: Session[]; sourceGroups?: { sessions?: Session[] }[] }): number =>
      (node.sessions || []).reduce((b, s) => b + getUnread(s), 0) +
      (node.sourceGroups || []).reduce((b, g) => b + (g.sessions || []).reduce((c, s) => c + getUnread(s), 0), 0);
    return {
      friends: dmSessions.reduce((a, s) => a + getUnread(s as unknown as Session), 0),
      ai: aiAgents.reduce((a, ag) => a + countSessions(ag), 0),
      groups: groupsUnreadIds.size,
    };
  }, [dmSessions, aiAgents, getUnread, groupsUnreadIds]);
  const dmAgent = useMemo(() => agents.find(a => a.kind === 'dm'), [agents]);
  const selectedGroupId = useAIGroupsStore((s) => s.selectedGroup?.id || null);

  const mentionEmptyState = useMemo(() => (
    <div className="flex flex-col items-center justify-center h-40 text-muted-foreground px-4 text-center">
      <AtSign className="w-8 h-8 mb-2 opacity-40" />
      <p className="text-xs">无 @提及数据源（会话/消息无提及字段），未提供假筛选</p>
    </div>
  ), []);
  const unreadEmptyState = useMemo(() => (
    <div className="flex flex-col items-center justify-center h-40 text-muted-foreground px-4 text-center">
      <Mail className="w-8 h-8 mb-2 opacity-40" />
      <p className="text-xs">暂无未读（按真实未读水位判据）</p>
    </div>
  ), []);

  // 发起私聊（用户目录选人）：get-or-create 会话→刷新树→打开 DM 聊天窗
  const startDm = useCallback(async (user: DmUser) => {
    try {
      const r = await createDmConversation(user.id);
      useAppStore.getState().refreshSidebar();
      clearSessionUnread(r.conversation_id);
      setActiveSession(r.conversation_id, 'dm', {
        agentIcon: '💬', agentName: '私聊', agentDescription: '用户私聊',
        sessionName: r.peer.nickname,
      });
      if (window.location.pathname !== '/chat') router.push('/chat');
    } catch (e) {
      console.error('start dm failed:', e);
    }
  }, [clearSessionUnread, setActiveSession, router]);

  // Fetch sessions + build agent tree (like chat page)
  const fetchSessions = useCallback(async () => {
    const apiBase = getApiBaseUrl();
    const token = getToken();
    if (!apiBase) return;
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    // 1. Detect agents
    let detectedAgents: Array<{ id: string; name: string; icon: string; description: string; available: boolean; logo?: string; acp_id?: string; support_tier?: string; kind?: string }> = [];
    // Check store cache first
    const cachedAgents = useAppStore.getState().cachedAgents;
    if (cachedAgents && cachedAgents.length > 0) {
      detectedAgents = cachedAgents as any;
    } else {
      try {
        const r = await fetch(`${getSoulmateBaseUrl()}/api/agents/detect`, { headers });
        if (r.ok) { const d = await r.json(); detectedAgents = d.agents || []; } else { console.error("agents/detect failed:", r.status); }
        useAppStore.getState().setCachedAgents(detectedAgents as any);
      } catch (e) { console.error("agents/detect error:", e); }
    }

    // 1b. Registry（探测即注册=已安装+连接成功+必能开会话）——列表的"谁出现"只认它，
    // detect 目录只提供图标/描述元数据。未注册不进列表（agent 铁律）。
    let registeredIds = new Set<string>();
    let registryOk = false;
    try {
      const r = await fetch(`${getSoulmateBaseUrl()}/api/agents/registry`, { headers });
      if (r.ok) { const d = await r.json(); (d.agents || []).forEach((a: any) => { if (a.agent_id && a.registered) registeredIds.add(a.agent_id); }); registryOk = true; }
      else { console.error("agents/registry failed:", r.status); }
    } catch (e) { console.error("agents/registry error:", e); }

    // 1c. 连接来源（本机/远程）真源=acp-proxy GET /agents 的 connection_* 字段——
    // 会话树 agent 行徽标数据（同组件复用 agent 管理页同款徽标）。拉不到=徽标回落
    // 本机缺省，不阻断列表。
    const agentConn: Record<string, { connection_origin?: string; connection_addr?: string }> = {};
    try {
      const r = await fetch(`${getAcpBaseUrl()}/agents`);
      if (r.ok) {
        const d = await r.json();
        (d.agents || []).forEach((a: { id?: string; connection_origin?: string; connection_addr?: string }) => {
          if (a.id) agentConn[a.id] = { connection_origin: a.connection_origin, connection_addr: a.connection_addr };
        });
        Object.assign(agentConn, d.connections || {});
      }
    } catch (e) { console.error("acp-proxy /agents error:", e); }

    // 2. Fetch sessions
    let sessions: Session[] = [];
    try {
      const r = await fetch(`${apiBase}/api/sessions?limit=500`, { headers });
      if (r.ok) { const d = await r.json(); sessions = d.sessions || []; } else { console.error("sessions failed:", r.status); }
    } catch (e) { console.error("sessions error:", e); }

    // 2a. DM 会话（用户私聊，/api/dm 面）——与 agent 会话同列表共存的会话行真源。
    // 拉不到（未登录/库不可用）=列表照常出 agent 会话，DM 块空，不阻断。
    let dmConvs: DmConversation[] = [];
    try {
      const d = await listDmConversations(200);
      dmConvs = d.conversations || [];
    } catch (e) { console.error('dm conversations error:', e); }

    // 2b. 未读以服务端为真源（账号分区 session_reads，2026-11-17）：本地未读缓存
    // 覆盖归正——任一端读过，同一账号所有端未读归零，不再各设备各一份。
    try {
      const serverUnread: Record<string, number> = {};
      for (const s of sessions) {
        if (typeof s.unread === 'number') serverUnread[s.id] = s.unread;
      }
      // DM 未读并入同一徽标体系（树行红点/底栏总数同一真源）
      for (const c of dmConvs) {
        if (typeof c.unread === 'number' && c.unread > 0) serverUnread[c.id] = c.unread;
      }
      useAppStore.getState().syncUnreadFromServer(serverUnread);
    } catch { /* 缓存归正失败不影响列表 */ }

    // 2c. 会话身份归组（归组必须诚实，2026-11-21 冒名归组根修）：会话只认自己的 agent。
    // 会话真源 id=ws_acp 路由 id（注册表键=acp_id=建会话 agent_id）；detect 目录 id→acp_id
    // 的映射（服务端 ACP_ROUTE_ID）只解决"目录安装元数据"的历史 id 不一致，且服务端注释
    // 明言"会话真源 id 独立不冒名"。目录 id 'deepseek' 现指 DeepSeek Harness 真货，但旧假
    // deepseek（已下架改名 deepseek-ollama）的存量会话键 'deepseek' 是死 agent 身份——绝不
    // 借目录映射/名字前缀冒名挂到 DeepSeek Harness 名下（用户判死）。故目录映射仅限 3 个
    // 历史目录 id（claude/pi-agent/open-interpreter），其余未注册键=死 agent=孤儿会话，
    // 不进侧栏（用户令 2026-11-21：侧栏=纯 Agent 列表，禁一切自造分组/归档区；数据一条
    // 不删不改，原地保留）。
    const LEGACY_DIR_IDS = new Set(['claude', 'pi-agent', 'open-interpreter']);
    const canon = (k: string): string => {
      if (registeredIds.has(k) || !LEGACY_DIR_IDS.has(k)) return k;
      const hit = detectedAgents.find((a) => a.id === k);
      return (hit?.acp_id || hit?.id || k) as string;
    };

    // 3. Group sessions by agent (check session tags first, then fallback to platform)
    const agentSessionMap: Record<string, Session[]> = {};
    for (const s of sessions) {
      if (!s.platform && s.source) s.platform = s.source;
      const src = s.platform || s.source || '';
      if (src === 'cron') continue; // filter cron sessions
      const HERMES_SOURCES = new Set(['cli', 'weixin', 'acp', 'tui']);
      // Check server-side tags first (e.g. "agent:soulmate"), then platform detection
      const agentTag = (s.tags || []).find((t: string) => t.startsWith('agent:'));
      const rawKey = agentTag ? agentTag.replace('agent:', '') : (HERMES_SOURCES.has(src) ? 'hermes' : (s.platform || src || 'unknown'));
      const agentKey = canon(rawKey);
      // 孤儿判定（零默认零顶替）：会话自己的身份键认不出注册表里的活 agent=死 agent 孤儿，
      // 不挂任何活 agent 名下（目录映射/名字前缀=冒名，一律禁止），也不进侧栏（用户令
      // 2026-11-21：侧栏=纯 Agent 列表）。SKIP 类（tool/subagent/
      // unknown）保持原行为不进树；注册表拉取失败时不误判（孤儿判定以注册表为准为前提）。
      if (registryOk && !SKIP_AGENT_IDS.has(agentKey) && !registeredIds.has(agentKey)) {
        continue;
      }
      if (!agentSessionMap[agentKey]) agentSessionMap[agentKey] = [];
      agentSessionMap[agentKey].push(s);
    }

    console.log('[app-shell-debug] agentSessionMap keys:', Object.keys(agentSessionMap), 'cron sessions filtered:', sessions.filter(s => (s.platform || s.source) === 'cron').length);

    // 4. Build source groups
    const buildSourceGroups = (agentSessions: Session[], agentId: string): SourceGroup[] | undefined => {
      const sourceMap: Record<string, Session[]> = {};
      for (const s of agentSessions) {
        const src = (s.platform || s.source || agentId);
        if (!sourceMap[src]) sourceMap[src] = [];
        sourceMap[src].push(s);
      }
      const sources = Object.keys(sourceMap);
      if (sources.length <= 1) return undefined;
      return sources.map(src => {
        const meta = SOURCE_META[src] || { labelKey: src, icon: '💬' };
        return {
          source: src, label: t(meta.labelKey), icon: meta.icon,
          sessions: sourceMap[src], expanded: false,
        };
      });
    };

    // 5. Build agent list
    const agentMap = new Map<string, AgentInfo>();

    // SoulMate (OpenMate platform) ALWAYS shows first
    const soulmateSessions = agentSessionMap['soulmate'] || [];
    agentMap.set('soulmate', {
      id: 'soulmate', name: 'SoulMate', icon: SOULMATE_ICON, logo: SOULMATE_LOGO, description: 'OpenMate Platform',
      installed: true, available: true, sessions: soulmateSessions,
      expanded: false, sourceGroups: buildSourceGroups(soulmateSessions, 'soulmate'),
      kind: 'agent',
    });

    // Only add REGISTERED (installed+connected) agents — 未注册不进列表
    // 概念归位终版（2026-11-20）：会话树只留真 agent——裸模型/运行框架等非 agent
    // 整个不进列表（撤入口）；acp 路由保留（路由在、入口无，不删能力）
    for (const [key, sessions] of Object.entries(agentSessionMap)) {
      if (SKIP_AGENT_IDS.has(key) || agentMap.has(key)) continue;
      if (!registeredIds.has(key)) continue;
      const detected = detectedAgents.find(a => (a.acp_id || a.id) === key);
      if (!chatEntryAllowed(key, detected)) continue; // 对话入口准入：真能收发消息（装+凭据+可用）才进
      agentMap.set(key, {
        id: key, name: detected?.name || key,
        icon: detected?.icon || AGENT_ICONS[key] || '🤖',
        logo: detected?.logo, description: detected?.description || key,
        installed: detected?.available || false, available: detected?.available || false,
        sessions, expanded: false, sourceGroups: buildSourceGroups(sessions, key),
        // 概念归位：非 agent（裸模型/运行框架）→ 会话树"模型直连"独立分节
        kind: detected?.kind || 'agent',
      });
    }

    // Add registered agents (connected, can open sessions) that have no sessions yet
    for (const detected of detectedAgents) {
      const did = detected.acp_id || detected.id; // 会话真源 id（一条真源）
      if (SKIP_AGENT_IDS.has(did) || agentMap.has(did)) continue;
      if (!registeredIds.has(did)) continue; // 未注册不进列表
      if (!chatEntryAllowed(did, detected)) continue; // 对话入口准入：真能收发消息才进
      agentMap.set(did, {
        id: did, name: detected.name || did,
        icon: detected.icon || AGENT_ICONS[did] || AGENT_ICONS[detected.id] || '🤖',
        logo: detected.logo, description: detected.description || did,
        installed: detected.available || false, available: detected.available || false,
        sessions: [], expanded: false, sourceGroups: undefined,
        kind: detected.kind || 'agent',
      });
    }

    // 兜底：已注册但不在检测目录/无会话的 agent 也必须出现（连接成功即可发起会话）
    for (const rid of registeredIds) {
      if (SKIP_AGENT_IDS.has(rid) || agentMap.has(rid)) continue;
      const ridDet = detectedAgents.find(a => (a.acp_id || a.id) === rid);
      if (!chatEntryAllowed(rid, ridDet)) continue; // 对话入口准入：真能收发消息才进
      const sessions = agentSessionMap[rid] || [];
      agentMap.set(rid, {
        id: rid, name: rid, icon: AGENT_ICONS[rid] || '🤖', description: rid,
        installed: true, available: true,
        sessions, expanded: false, sourceGroups: buildSourceGroups(sessions, rid),
        kind: 'agent',
      });
    }

    // （用户令 2026-11-21 拆除：「历史会话」归档分组=未授权结构，整组删除。死 agent
    // 孤儿会话不进侧栏；数据一条不删不改，原地保留。侧栏=纯 Agent 列表。）

    // 5b. 用户私聊块（kind='dm'）：DM 会话纳入会话树，与 agent 会话同列表共存
    // （peer 昵称+头像+未读徽标；发起私聊走搜索框下用户目录选人）。
    agentMap.set('dm', {
      id: 'dm', name: '私聊', icon: '💬', description: '用户私聊',
      installed: true, available: true,
      sessions: dmConvs.map(dmConversationToSession) as unknown as Session[],
      expanded: false, sourceGroups: undefined,
      kind: 'dm',
    });

    const agentList = Array.from(agentMap.values());
    // 连接来源（本机/远程）挂到会话树 agent 行（按 id 合并；无记录=后端缺省本机）
    for (const a of agentList) {
      const conn = agentConn[a.id];
      if (conn) {
        a.connection_origin = conn.connection_origin;
        a.connection_addr = conn.connection_addr;
      }
    }
    agentList.sort((a, b) => {
      if (a.id === 'soulmate') return -1;
      if (b.id === 'soulmate') return 1;
      if (a.id === 'dm') return -1;
      if (b.id === 'dm') return 1;
      return b.sessions.length - a.sessions.length;
    });

    // 7. Update state preserving expanded
    setSidebarAgents((prev: AgentInfo[]) => {
      const expandedIds = new Set(prev.filter(a => a.expanded).map(a => a.id));
      const expandedSrcs = new Map<string, Set<string>>();
      prev.forEach(a => a.sourceGroups?.forEach(g => {
        if (g.expanded) {
          if (!expandedSrcs.has(a.id)) expandedSrcs.set(a.id, new Set());
          expandedSrcs.get(a.id)!.add(g.source);
        }
      }));
      return agentList.map(a => ({
        ...a,
        expanded: expandedIds.has(a.id),
        sourceGroups: a.sourceGroups?.map(g => ({
          ...g,
          expanded: expandedSrcs.get(a.id)?.has(g.source) ?? false,
        })),
      }));
    });

    // ── 会话恢复（2026-11-20 用户诉求）：登录/启动后落回上次关闭时的会话详情页，不默认开新页 ──
    // 优先级：显式 ?session= 深链 > 恢复上次会话 > 默认新会话页。rememberLoginNext
    // 回跳由登录页整页导航天然优先（落非 /chat 页时本路径不执行——fetchSessions
    // 只在 /chat 跑）。真源=GET /api/sessions/last-active（session_reads 账号分区，
    // 登出不清=登出重登仍回上次会话）；会话已删/无解=保持默认新会话页。
    // 守卫=单次 /chat 驻留内只跑一次；离开 /chat 重置（2026-11-20 病灶类：切走
    // 切回后 activeSessionId 丢失→空态"消息不见了"，每次回 /chat 用 last-active
    // 兜底恢复=切页回来消息必在）。非空 activeSessionId 绝不顶替（守卫二）。
    if (!pathname.startsWith('/chat')) {
      sessionRestoreDoneRef.current = false;
      return;
    }
    if (!sessionRestoreDoneRef.current) {
      sessionRestoreDoneRef.current = true;
      try {
        const currentActive = useAppStore.getState().activeSessionId;
        const deepSession = new URLSearchParams(window.location.search).get('session');
        if (deepSession || !currentActive) {
          let restore = null as null | { id: string; agent_id: string; title: string };
          if (deepSession) {
            restore = { id: deepSession, agent_id: '', title: '' };
          } else {
            const lr = await fetch(`${apiBase}/api/sessions/last-active`, { headers });
            if (lr.ok) restore = (await lr.json())?.session || null;
          }
          if (restore && restore.id && restore.id !== currentActive) {
            // agent 身份从列表行取（一条真源：行=注册/检测归一后的会话真源 id）
            const hit = agentList.find(a => a.sessions.some(s => s.id === restore!.id));
            const agentId = hit?.id || restore.agent_id || '';
            const agentName = hit?.name || restore.agent_id || '';
            useAppStore.getState().setActiveSession(restore.id, !agentId || agentId === 'soulmate' ? null : agentId, {
              agentName: agentName || undefined,
              sessionName: restore.title || '',
            });
          }
        }
      } catch { /* 恢复失败=保持默认新会话页（不打断进入） */ }
    }
  }, [t, pathname]);

  // ── 旧 chunk 自动换血（2026-10-25）：部署会换 chunk 哈希，用户开着的旧会话引用失效 chunk
  // 后事件链静默失效（"按钮点了没反应"）。发现加载失败→自动换新一次（sessionStorage 防循环）。
  useEffect(() => {
    const handler = (e: ErrorEvent) => {
      const msg = String(e.message || '');
      const isChunk = /ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|error loading dynamically imported module/i.test(msg);
      if (!isChunk) return;
      if (sessionStorage.getItem('openmate-chunk-reloaded') === '1') return;
      sessionStorage.setItem('openmate-chunk-reloaded', '1');
      window.location.reload();
    };
    window.addEventListener('error', handler);
    window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => handler({ message: String(e.reason) } as ErrorEvent));
    return () => window.removeEventListener('error', handler);
  }, []);

  // Only fetch sessions on chat page — other pages don't need the session list
  const isChatRoute = pathname.startsWith('/chat');
  const sidebarRefreshKey = useAppStore((s) => s.sidebarRefreshKey);
  useEffect(() => {
    if (!isChatRoute) return;
    // 250ms 收敛：一次操作的多个刷新信号（注册/标题更新/迁移）合并为一次拉取。
    // 依赖去掉 fetchSessions/activeSessionId：切会话不再整表重拉（"老是自动刷新"的主因），
    // fetchSessions 引用波动也不再触发风暴。
    const timer = setTimeout(() => { fetchSessions(); }, 250);
    return () => clearTimeout(timer);
  }, [isChatRoute, sidebarRefreshKey]);

  // Toggle agent expand
  const toggleAgent = useCallback((agentId: string) => {
    setSidebarAgents((prev: AgentInfo[]) => prev.map(a =>
      a.id === agentId ? { ...a, expanded: !a.expanded } : a
    ));
    // 回来落点根修（2026-11-21 用户报障「切走再回来没回复只有未读」）：点 agent 行=
    // 回到该 agent 最近会话（lastSessionByAgent 恢复+树定位），刚聊的回复立刻可见。
    // 修前 setActiveSession(null,…) 清空 activeSessionId——切走再点回来必落空白页。
    const st = useAppStore.getState();
    const lastId = st.lastSessionByAgent[agentId] || (agentId === 'soulmate' ? st.lastSessionByAgent['soulmate'] : undefined);
    const agent = st.sidebarAgents.find((a: AgentInfo) => a.id === agentId);
    const last = lastId ? agent?.sessions.find((s: Session) => s.id === lastId) : undefined;
    if (agent && last) {
      clearSessionUnread(last.id);
      st.setActiveSession(last.id, agentId === 'soulmate' ? null : agentId, {
        agentIcon: agent.icon,
        agentName: agent.name,
        agentDescription: agent.description || '',
        sessionName: last.name || last.title || '',
      });
      if (typeof window !== 'undefined' && window.location.pathname !== '/chat') {
        router.push('/chat');
      }
      return;
    }
    // 无最近会话：点谁建谁（2026-12-26 用户报障根修：旧版只 setActiveAgentId 保旧会话，
    // 出现「头部 logo/名字换了、对话还是旧 agent 的」双态不同步）——落该 agent 空白新会话：
    // activeSessionId 清空 → chat 侧 SESSION_EFFECT 清 pane（SoulMate 走其新会话语义）。
    st.setActiveSession(null, agentId === 'soulmate' ? null : agentId, {
      agentIcon: agent?.icon || '',
      agentName: agent?.name || agentId,
      agentDescription: agent?.description || '',
      sessionName: '',
    });
  }, [setSidebarAgents, clearSessionUnread, router]);

  // Toggle source group expand
  const toggleSourceGroup = useCallback((agentId: string, source: string) => {
    setSidebarAgents((prev: AgentInfo[]) => prev.map(a =>
      a.id === agentId ? {
        ...a,
        sourceGroups: a.sourceGroups?.map(g =>
          g.source === source ? { ...g, expanded: !g.expanded } : g
        ),
      } : a
    ));
  }, []);

  // Fetch event count（首拉延后=统计数字后补：不与会话树/消息加载抢启动路径）
  useVisibilityPoll(() => {
    const apiBase = getApiBaseUrl();
    if (!apiBase) return;
    fetch(`${apiBase}/api/events/summary`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.total_events && data.total_events > 0) setEventCount(Math.min(data.total_events, 99));
      })
      .catch(() => {});
  }, 30000, [], 2500);

  const userId = getUserName() || getUserId() || "用户";

  // Close menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [menuOpen]);

  // Reset mid-screen override when screen size changes
  useEffect(() => {
    setMidScreenExpanded(false);
  }, [isMidScreen]);

  // Close mobile sidebar when switching to desktop (prevents stale state)
  useEffect(() => {
    if (!isMobile) setMobileSidebarOpen(false);
  }, [isMobile]);

  // ── 工作台家族（P/M 契约归位）：workspace 槽=WorkspaceFamily 双视图（2026-12-18
  //    紧急撤回：cwd 文件管理视图解绑退出工作台——历史上从未绑定进工作台舱，前两轮
  //    擅自「复原并当成本体」用户从未要过；workspaceViews 只绑 preview+artifacts=git 原样）——
  //    preview=文件/网页预览流（点开工作台的缺省落点=改动前 git 原样；新标签页
  //    「输入文件路径预览」入口=用户点过头的功能按原样保留，resolveFileUrl 真文件
  //    路径→真文件 URL（FileViewer 预览/下载/编辑保存/mermaid 全链））；
  //    artifacts=制品库板视图（用户点过头的功能按原样保留：聊天产出物自动沉淀清单，
  //    pendingFilePreview 到达即回 preview——点消息卡预览永远落在预览流）。
  //    弹出宽度/停靠动画由 openface AppShell 承担（50vw/整屏宽幅，舱内停靠）。
  const workspaceViewId = activeSessionIdFromStore || '__default__';
  const [workspaceViewOverride, setWorkspaceViewOverride] = useState<string | null>(null);
  useEffect(() => {
    if (pendingFilePreview) setWorkspaceViewOverride(null);
  }, [pendingFilePreview]);
  const workspaceViews: WorkspaceFamilyView[] = useMemo(() => ([
    {
      id: workspaceViewId,
      type: 'preview',
      title: '预览',
      pendingFilePreview,
      pendingWebUrl,
      resolveFileUrl: getFileDirectUrl,
    },
    {
      id: '__artifacts__',
      type: 'board',
      title: '制品库',
      icon: <Package className="w-3.5 h-3.5 text-primary" />,
      content: <ArtifactsList />,
    },
  ]), [workspaceViewId, pendingFilePreview, pendingWebUrl]);

  // 路由切换：收起工作台弹出面（旧「关右面板」语义归位）；右列检查点列=布局常驻（Q 默认弹出）不动
  useEffect(() => { setMenuOpen(false); useShellStore.getState().setWorkspaceOpen(false); setMobileSidebarOpen(false); }, [pathname]);

  // Sync swipeable panel index with current route
  useEffect(() => {
    const idx = getPanelIndex(pathname);
    if (idx >= 0 && idx !== currentPanel) {
      setCurrentPanel(idx);
    }
  }, [pathname, currentPanel, setCurrentPanel]);

  function toggleTheme() {
    const next: ThemeId = storeTheme === "dark" ? "light" : storeTheme === "light" ? "purple" : "dark";
    persistTheme(next);
    setStoreTheme(next);
  }

  function handleLogout() {
    localStorage.removeItem("openmate-token");
    localStorage.removeItem("openmate-user-id");
    localStorage.removeItem("openmate-username");
    // 服务器地址是用户配置不是会话状态：登出绝不抹掉（与 bottom-nav 同原则，2026-11-23 根修）
    window.location.href = "/login";
  }

  // Detect AI Groups route for conditional sidebar/workspace rendering
  const isAIGroupsRoute = pathname.startsWith('/ai-groups');

  // ── 左侧二级菜单只许三种形态（用户铁律 2026-11-20）────────────────────
  // ①器官页=25 器官（一个不多一个不少）②各域页=该域原生子功能（pageSidebar 原样）
  // ③叶子页=无侧栏。禁止发明拼接块/二级菜单块；绝不见谁都弹 25 器官。
  const organCtx = isOrganRoute(pathname);
  const hasSidebar = isAIGroupsRoute || isChatRoute || organCtx || !!pageSidebar;
  const fetchAIGroups = useAIGroupsStore((s) => s.fetchGroups);

  // Fetch AI groups when 群组列 active（二页合一后群组列表在对话页左栏）
  useEffect(() => {
    if (isChatRoute && contactsTab === 'groups') {
      fetchAIGroups();
    }
  }, [isChatRoute, contactsTab, fetchAIGroups]);

  // ── 左栏开合受控通道（一条真源）：openface AppShell 的 sidebarOpen/onToggleSidebar
  //    与页面 useSidebar 的 SidebarProvider 共用 effectiveCollapsed 开合语义
  const handleSidebarOpenChange = (open: boolean) => {
    // 互斥：全屏中手动展开左侧 = 退出全屏
    if (open && fsActive) window.dispatchEvent(new CustomEvent('om-fullscreen-exit'));
    if (open === effectiveCollapsed) {
      if (isMobile) {
        setMobileSidebarOpen(prev => !prev);
        if (!mobileSidebarOpen) setRightPanelOpen(false); // mutual exclusion: close right panel when sidebar opens
      } else if (isMidScreen) {
        setMidScreenExpanded(prev => !prev);
      } else {
        toggle();
      }
    }
  };

  return (
    // 根高在 openface AppShell（h-[var(--app-height,100svh)]）：键盘弹出时 VisualViewportSync
    // 钉 --app-height=可视高度，底部 shrink-0 输入栏（对话页/群组页共用）整体顶到键盘上方
    <>
      <GlobalWebSocket />
      <DmWebSocket />
      <EChartsThemeProvider>
      {/* 壳真源=openface AppShell 标准件：TopBar/左栏/主区/右栏/BottomBar 全走 slots */}
      <OpenFaceAppShell
        /* v3.7 面阶分区试点（2026-12-24 架构纠偏：样式落 openface 真源）：surfaceTier=
           openface 标准件开关（根挂 om-face-tier，样式唯一实现=packages/openface/
           styles/face-tier.css）；试点=对话页一页，全站铺开待用户过目试点后 */
        surfaceTier={isChatRoute}
        topBarClassName="om-chrome"
        sidebarOpen={!effectiveCollapsed}
        /* 壳=无参翻转通道：传「目标新状态」= !当前开合 = effectiveCollapsed
           （2026-12-04 移动端背板点外不收根因：此前传 !effectiveCollapsed=当前态，
           守卫 open===effectiveCollapsed 永假→翻转进死函数；SidebarProvider 约定
           onOpenChange 传的就是目标新态，两通道自此同约定） */
        onToggleSidebar={() => handleSidebarOpenChange(effectiveCollapsed)}
        leftPanel={hasSidebar ? (
          /* 左栏=slot 容器（折叠/移动端浮层由壳承担）；三形态内容原样：
             ①聊天 ②器官 ③页面自注册侧栏；叶子页无二级清单=整栏不渲染（内容全宽） */
          <div className="flex h-full flex-col">
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
              {isChatRoute ? (
                  <>
                    <LeftPanel
                      placeholder={t("sidebar.searchPlaceholder", "搜索会话...")}
                      moreItems={[
                        ...CHAT_FILTER_ITEMS.map(f => ({ key: f.key, label: f.label, selected: chatFilter === f.key, onClick: () => onChatFilter(f.key) })),
                        // 清理历史会话入口已归位 rightpanel 切换行按钮（2026-12-05 用户令
                        // 「把搜索按钮左侧更多里面的清理会话去掉」）：一份入口，禁两处
                      ]}
                      addItems={[
                        {
                          key: 'new-session', label: '新建会话',
                          onClick: () => {
                            // 新建会话（加号菜单真功能）：空白入口默认 SoulMate 新会话流（树行 + 同语义）
                            useAIGroupsStore.setState({ selectedGroup: null });
                            const tempSessionId = `temp-${Date.now()}`;
                            useAppStore.getState().setActiveSession(tempSessionId, null, { agentName: 'SoulMate', _isNewSessionFlow: true });
                            if (window.location.pathname !== '/chat') {
                              router.push('/chat');
                            }
                          },
                        },
                        {
                          key: 'new-group', label: '新建群组',
                          onClick: () => {
                            // 新建群组（加号菜单=入口层）：切群组列 + 展开建组表单（表单内创建/取消=确认层）
                            setContactsTab('groups');
                            setChatFilter('all');
                            useAIGroupsStore.getState().setShowCreate(true);
                            if (window.location.pathname !== '/chat') {
                              router.push('/chat');
                            }
                          },
                        },
                      ]}

                      renderContent={(query) => (
                        <div className="flex flex-col flex-1 min-h-0">
                          {/* QQ 通讯录三切换列：好友 | AI | 群组 */}
                          <ContactsTabs active={contactsTab} onChange={onContactsTabChange} unread={tabUnread} />
                          {chatFilter === 'mention' ? mentionEmptyState : (
                            <>
                          {contactsTab === 'friends' && (
                            <ContactListFriends
                              conversations={dmSessions}
                              getUnread={(s) => getUnread(s as unknown as Session)}
                              activeSessionId={activeSessionIdFromStore}
                              onSelectDm={(s) => {
                                if (!dmAgent) return;
                                clearSessionUnread(s.id);
                                useAIGroupsStore.setState({ selectedGroup: null }); // 群组/会话互斥单选
                                setActiveSession(s.id, 'dm', {
                                  agentIcon: '💬', agentName: '私聊', agentDescription: '用户私聊',
                                  sessionName: s.name || s.title || '',
                                });
                                router.push('/chat');
                              }}
                              onStartDm={startDm}
                              search={query}
                              unreadOnly={chatFilter === 'unread'}
                            />
                          )}
                          {contactsTab === 'ai' && (
                          <ConversationTree
                            agents={aiAgents}
                          activeSessionId={activeSessionIdFromStore}
                          getUnread={getUnread}
                          onToggleAgent={toggleAgent}
                          onToggleSourceGroup={toggleSourceGroup}
                          onSelectSession={(session, agent) => {
                            clearSessionUnread(session.id);
                            useAIGroupsStore.setState({ selectedGroup: null }); // 群组/会话互斥单选
                            setActiveSession(session.id, agent.id, {
                              agentIcon: agent.icon,
                              agentName: agent.name,
                              agentDescription: agent.description || '',
                              sessionName: session.name || session.title || '',
                            });
                            router.push('/chat');
                          }}
                          onUnreadJump={(session, agent, count) => {
                            // 未读徽标直达（2026-11-21 用户报障根修）：跳到该会话第一条未读消息
                            useAppStore.getState().setPendingUnreadJump({ sessionId: session.id, count });
                            clearSessionUnread(session.id);
                            useAIGroupsStore.setState({ selectedGroup: null });
                            setActiveSession(session.id, agent.id, {
                              agentIcon: agent.icon,
                              agentName: agent.name,
                              agentDescription: agent.description || '',
                              sessionName: session.name || session.title || '',
                            });
                            router.push('/chat');
                          }}
                          onNewSession={(agentId) => {
                            const agent = agents.find((a: AgentInfo) => a.id === agentId);
                            const tempSessionId = `temp-${Date.now()}`;
                            useAIGroupsStore.setState({ selectedGroup: null });
                            useAppStore.getState().setActiveSession(tempSessionId, agentId === 'soulmate' ? null : agentId, { agentName: agent?.name || agentId, _isNewSessionFlow: true });
                            // 不再用 ?new=时间戳强制重挂载：重挂载的清理逻辑会杀掉正在握手的新连接（"连接已断开"根因）。
                            // 会话切换由 _isNewSessionFlow 状态机制完成；仅跨页面时才导航。
                            if (window.location.pathname !== '/chat') {
                              router.push('/chat');
                            }
                          }}
                          onDeleteSession={async (sessionId) => {
                            setDeleteTargetId(sessionId);
                          }}
                          search={query}
                            emptyState={chatFilter === 'unread' ? unreadEmptyState : undefined}
                            className="group-data-[collapsible=icon]:hidden"
                          />
                          )}
                          {contactsTab === 'groups' && (
                            <ContactListGroups
                              search={query}
                              unreadOnly={chatFilter === 'unread'}
                              activeGroupId={selectedGroupId}
                              onSelectGroup={(g) => {
                                // 群组/会话互斥单选：开会话清群组、开群组清会话
                                useAppStore.getState().setActiveSession(null, useAppStore.getState().activeAgentId, {});
                                useAIGroupsStore.getState().selectGroup(g);
                                if (window.location.pathname !== '/chat') router.push('/chat');
                              }}
                            />
                          )}
                            </>
                          )}
                        </div>
                      )}
                    />
                  </>
                ) : organCtx ? (
                  // 形态①：器官二级菜单（25 器官一个不多一个不少）——仅器官上下文。
                  // 2026-12-05 标准布局整改：器官页自注册分组（setPageSidebar）与器官菜单
                  // 同栏共存（菜单在上=跨器官导航、分组在下=本页分组选择）——器官路由上
                  // pageSidebar 单独排后被 organCtx 整个盖掉=10 个器官页分组无家可归实锤。
                  <>
                    <OrganNavSidebar />
                    {pageSidebar}
                  </>
                ) : pageSidebar ? (
                  // 形态②：该域原生子功能（页面自注册二级/紧凑导航，原样）——容器拍平（2026-11-21 用户令）：
                  // 原 L2_SHELL 包装层与 SidebarContent 滚动容器重复嵌套，删除；整栏单滚动区由 SidebarContent 承担
                  pageSidebar
                ) : null}
            </div>
          </div>
        ) : null}
        mainPanelProps={{ header: null }}
        rightPanel={<>
          {/* M：rightpanel=检查点列（O 四钮切换行在列内，Q 默认弹出）——openface
              RightPanelColumn 标准件装配（旧滑出面板已拆，内容逐面归位：检查点/任务看板/
              群组管理/工作区目录→列内四视图，预览流→workspace 槽工作区家族） */}
          <RightPanelFamily />
          {/* 桌面壳：更新就绪提示（主题化弹窗）——原右列内容不删减，归位本缝（rightPanel 槽） */}
          {updateInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="mx-4 w-full max-w-sm rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-foreground">新版本 v{updateInfo.version} 已就绪</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              已在后台下载完成，<span className="text-foreground">不打断正在跑的任务</span>。
              {(window as any).__TAURI_INTERNALS__
                ? '选"稍后"则下次启动时再提醒。'
                : '下次退出应用时自动安装，下次打开即新版本。'}
              要现在更新点"立即更新"（会重启应用）。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => (window as any).openmateDesktop?.updateAction?.('install')}
                className="rounded-lg px-3.5 py-1.5 text-sm text-muted-foreground hover:bg-muted/60 transition-colors"
              >
                立即更新
              </button>
              <button
                onClick={() => setUpdateInfo(null)}
                className="rounded-lg bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 transition-opacity"
              >
                稍后（推荐）
              </button>
            </div>
          </div>
        </div>
          )}
        </>}
        // M：workspace=共享功能弹出（P 契约：右下工作台圆形钮，50vw 舱内停靠）——
        // 工作区家族 preview 形态（文件/网页预览流+终端标签，WorkspacePanel 标准件）；
        // 缺省落点=preview=改动前 git 原样（2026-12-18 紧急撤回 cwd 落点）
        workspace={(
          <WorkspaceFamily
            views={workspaceViews}
            activeViewId={workspaceViewOverride ?? workspaceViewId}
            onViewChange={(id) => setWorkspaceViewOverride(id === workspaceViewId ? null : id)}
            onClose={() => useShellStore.getState().setWorkspaceOpen(false)}
          />
        )}
        topLeft={<TopBarLeft />}
        topMiddle={<TopBarMiddle eventCount={eventCount} />}
        topRight={<TopBarRight />}
        bottomLeft={<BottomNavLeft />}
        bottomMiddle={<BottomNavMiddle totalUnread={totalUnread} onOpenConversations={() => { if (isMobile) { setMobileSidebarOpen(true); } else { toggle(); } setRightPanelOpen(false); }} />}
        // 右下=工作台弹出钮（P/N1 + L 终约：终端唯一实现=工作台终端，禁独立终端钮），
        // openface WorkspaceButton 标准件，禁产品侧复刻——弹出/收起 workspace 工作区家族
        bottomRight={<WorkspaceButton />}
      >
        {/* Main content area — 页面 useSidebar（chat/群组页折叠钮）由受控 SidebarProvider 提供 */}
        <SidebarProvider open={!effectiveCollapsed} onOpenChange={handleSidebarOpenChange} className="flex-1 min-h-0 overflow-hidden h-full">
          <SidebarInset className="min-h-0 overflow-hidden" onClick={() => {
            if (isMobile) {
              if (mobileSidebarOpen) setMobileSidebarOpen(false);
              if (rightPanelOpen) setRightPanelOpen(false);
            }
          }}>
            <SwipeablePanels isHomePage={getPanelIndex(pathname) >= 0}>
              {children}
            </SwipeablePanels>
          </SidebarInset>
        </SidebarProvider>
      </OpenFaceAppShell>

      {/* Terminal Panel（fixed 弹层，不占布局） */}
      <TerminalPanel apiBase="" token={typeof window !== 'undefined' ? localStorage.getItem('openmate-token') || '' : ''} />
      {/* Agent Screen（可视远程屏+接管交还，Hermes 借鉴清单第 9 件）：fixed 弹层 */}
      <AgentScreen />
      </EChartsThemeProvider>

      {/* 删除会话确认弹框 */}
      <AlertDialog open={!!deleteTargetId} onOpenChange={(open) => { if (!open) setDeleteTargetId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('chat.deleteSessionConfirm', '确定删除此会话？')}</AlertDialogTitle>
            <AlertDialogDescription>删除后不可恢复</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={async () => {
              if (!deleteTargetId) return;
              // 删除落点（2026-11-21 用户报障）：删的是当前打开的会话→主窗自动落到
              // 下一个/上一个会话，没有了就落"新建会话"空态；已删=不可达，绝不留窗上。
              const flat = flattenTreeSessions(agents as unknown as Array<{ id: string; sessions: Array<{ id: string }> }>);
              const landing = pickDeleteLanding(flat, deleteTargetId);
              const st = useAppStore.getState();
              const deletedActive = st.activeSessionId === deleteTargetId;
              try {
                const r = await fetch(`${getApiBaseUrl()}/api/sessions/${deleteTargetId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${getToken()}` } });
                if (r.ok) {
                  setSidebarAgents((prev: AgentInfo[]) => prev.map(a => ({
                    ...a,
                    sessions: a.sessions.filter(s => s.id !== deleteTargetId),
                    sourceGroups: a.sourceGroups?.map(g => ({ ...g, sessions: g.sessions.filter(s => s.id !== deleteTargetId) })).filter(g => g.sessions.length > 0),
                  })));
                  if (deletedActive) {
                    if (landing) {
                      const agent = agents.find((a: AgentInfo) => a.id === landing.agentId);
                      const sess = agent?.sessions.find(s => s.id === landing.sessionId);
                      clearSessionUnread(landing.sessionId);
                      st.setActiveSession(landing.sessionId, landing.agentId === 'soulmate' ? null : landing.agentId, {
                        agentIcon: agent?.icon,
                        agentName: agent?.name,
                        agentDescription: agent?.description || '',
                        sessionName: sess?.name || sess?.title || '',
                      });
                    } else {
                      // 树里没有别的会话了→新建会话空态（清空主窗，不许留已删内容）
                      st.setActiveSession(null, st.activeAgentId, {});
                    }
                  }
                }
              } catch (e) { console.error('Delete session failed:', e); }
              setDeleteTargetId(null);
            }}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// ── 壳槽位内容（原 top-bar.tsx / bottom-nav.tsx 手搓壳拆除后内容归位；
//    命名跟视觉位置一致：TopBar 三区 + BottomBar 三区，openface AppShell slots 直喂）──

/** TopBar 左区：logo + 名称（左上 logo 与右侧设置按钮同尺寸铁律：36×36 超椭圆 + px-3） */
function TopBarLeft() {
  return (
    <Link href="/chat" data-topbar-brand className="flex items-center gap-1.5 shrink-0 px-3 hover:opacity-80 transition-opacity">
      <SuperAvatar src="/app-icon-512.png" alt="OpenMate" size={36} bg="bg-muted" />
      <span className="text-sm font-semibold text-foreground hidden sm:inline">OpenMate</span>
    </Link>
  );
}

/** TopBar 中区：健康组件 + 状态项 + 系统运维项 + ⌘K 搜索（原 top-bar.tsx middle 原样） */
function TopBarMiddle({ eventCount = 0 }: { eventCount?: number }) {
  const { t } = useTranslation();
  const pathname = usePathname();

  const statusItems = [
    { id: "metrics", icon: BarChart3, label: t("nav.metrics", "指标"), href: "/metrics" },
  ];

  const navItems = [
    { id: "notifications", icon: Bell, label: t("nav.notifications", "通知"), href: "/notifications", ...(eventCount > 0 ? { badge: eventCount } : {}) },
    { id: "dashboard", icon: Gauge, label: t("nav.dashboard", "仪表盘"), href: "/dashboard" },
    { id: "download", icon: Download, label: t("nav.download", "下载"), href: "/download" },
    { id: "evolution", icon: Dna, label: t("nav.evolution", "进化"), href: "/evolution" },
    { id: "plugins", icon: Plug, label: t("nav.plugins", "插件"), href: "/plugins" },
    { id: "system", icon: Shield, label: t("nav.system", "系统"), href: "/system" },
  ];

  type TopNavItem = { id: string; icon: React.ElementType; label: string; href: string; badge?: number };

  const renderItem = (item: TopNavItem) => {
    const Icon = item.icon;
    const active = item.href && pathname.startsWith(item.href);

    return (
      <Link
        key={item.id}
        href={item.href}
        className={cn(
          "relative flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-[10px] font-medium transition-colors",
          active
            ? "text-primary bg-primary/10"
            : "text-muted-foreground hover:text-foreground hover:bg-accent"
        )}
        title={item.label}
      >
        <div className="relative">
          <Icon size={14} />
          {item.badge && item.badge > 0 && (
            <span className="absolute -top-1 -right-1.5 flex items-center justify-center min-w-[12px] h-3 px-0.5 rounded-full bg-red-500 text-white text-[6px] font-bold leading-none">
              {item.badge > 99 ? '99+' : item.badge}
            </span>
          )}
        </div>
        <span className="hidden lg:inline truncate">{item.label}</span>
      </Link>
    );
  };

  return (
    <>
      <HealthWidget />
      {statusItems.map(renderItem)}
      <div className="w-px h-4 bg-border shrink-0 mx-1" />
      {navItems.map(renderItem)}
      <button
        onClick={() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true }))}
        className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-[10px] font-medium transition-colors text-muted-foreground hover:text-foreground hover:bg-accent"
        title={t("nav.search", "搜索")}
      >
        <Search size={14} />
        <span className="hidden lg:inline truncate">{t("nav.search", "搜索")}</span>
        <kbd className="hidden lg:inline pointer-events-none select-none rounded border border-border bg-muted px-1 text-[9px] font-mono text-muted-foreground">⌘K</kbd>
      </button>
    </>
  );
}

/** TopBar 右区：设置钮（36×36 超椭圆，路由 /settings；原 top-bar.tsx right 原样） */
function TopBarRight() {
  const { t } = useTranslation();
  const pathname = usePathname();
  return (
    <Link
      href="/settings"
      className={cn(
        "flex shrink-0 items-center justify-center h-full px-3 transition-colors",
        pathname.startsWith("/settings")
          ? "text-primary"
          : "text-muted-foreground hover:text-foreground"
      )}
      title={t("nav.settings", "设置")}
    >
      <SuperEllipse
        size={36}
        fill={pathname.startsWith("/settings") ? "var(--color-primary)" : "var(--color-muted)"}
      >
        <Settings size={18} className={pathname.startsWith("/settings") ? "text-primary-foreground" : "text-muted-foreground"} />
      </SuperEllipse>
    </Link>
  );
}

/** BottomBar 左区：用户头像 + 弹出菜单（原 bottom-nav.tsx left 原样） */
function BottomNavLeft() {
  const router = useRouter();
  const { t } = useTranslation();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ bottom: number; left: number } | null>(null);
  const userId = getUserName() || getUserId() || "用户";
  // 客户端真实版本（桌面壳 bridge 送上来；浏览器=无壳显示「—」）——替代写死假号 v0.1.0
  const [clientVersion, setClientVersion] = useState<string | null>(null);
  useEffect(() => {
    const g = (window as unknown as { openmateDesktop?: { getVersion?: () => Promise<string> } }).openmateDesktop?.getVersion;
    if (g) g().then((v) => setClientVersion(v)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!userMenuOpen) return;
    const handler = (e: MouseEvent) => {
      const inBtn = userMenuRef.current && userMenuRef.current.contains(e.target as Node);
      const inPopup = popupRef.current && popupRef.current.contains(e.target as Node);
      if (!inBtn && !inPopup) setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [userMenuOpen]);

  function handleLogout() {
    clearUser();
    clearAutoLogin(); // 显式登出=关自动登录（401 过期接管不走这里，自动登录仍可救过期）
    // 服务器地址是用户配置不是会话状态：登出绝不抹掉（LAN/手机端自定义地址被抹
    // → 下次登录串回默认服务器）；要换服务器走登录页底部服务器设置。
    window.location.href = "/login";
  }

  return (
    <div className="relative w-12 h-full flex items-center justify-center" ref={userMenuRef}>
      <button
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenuPos({ bottom: window.innerHeight - r.top + 8, left: Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - 232)) });
          setUserMenuOpen(!userMenuOpen);
        }}
        className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground transition-transform hover:scale-105"
      >
        {userId[0].toUpperCase()}
      </button>

      {/* User popup menu */}
      {userMenuOpen && menuPos && createPortal(
        <div ref={popupRef} style={{ position: 'fixed', bottom: menuPos.bottom, left: menuPos.left }} className="w-56 rounded-xl border border-border bg-card shadow-lg overflow-hidden z-[100]">
          <div className="p-3 border-b border-border">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center squircle bg-primary text-sm font-medium text-primary-foreground">
                {userId[0].toUpperCase()}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-medium truncate">{userId}</div>
                <div className="text-[10px] text-muted-foreground">{clientVersion ? `v${clientVersion}` : "—"}</div>
              </div>
            </div>
          </div>
          <div className="py-1">
            <button onClick={() => { router.push('/settings#account'); setUserMenuOpen(false); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors">
              <User size={14} className="text-muted-foreground" />
              {t("account.viewProfile", "个人资料")}
            </button>
            <button onClick={() => { router.push('/settings'); setUserMenuOpen(false); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors">
              <Settings size={14} className="text-muted-foreground" />
              {t("nav.settings", "设置")}
            </button>
          </div>
          <div className="border-t border-border py-1">
            <button onClick={handleLogout}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors text-red-500">
              <LogOut size={14} />
              {t("account.logout", "退出登录")}
            </button>
          </div>
        </div>, document.body
      )}
    </div>
  );
}

/** BottomBar 中区：一级直挂导航（基础项+插件动态项，未读徽标/当前项高亮/激活项滚动居中；原 bottom-nav.tsx middle 原样） */
function BottomNavMiddle({ totalUnread = 0, onOpenConversations }: { totalUnread?: number; onOpenConversations?: () => void }) {
  const pathname = usePathname();
  const { t, i18n } = useTranslation();
  const activeRef = useRef<HTMLAnchorElement>(null);

  // 插件菜单贡献（L1 动态生成：安装长出/卸载收走，docs/plugin-spec.md §生命周期）
  const [pluginMenus, setPluginMenus] = useState<PluginMenu[]>([]);

  useEffect(() => {
    const refetch = () => {
      fetchPluginMenus(i18n.language).then(setPluginMenus).catch(() => {
        setPluginMenus(getCachedPluginMenus());
      });
    };
    refetch();
    window.addEventListener("openmate-plugins-changed", refetch);
    return () => window.removeEventListener("openmate-plugins-changed", refetch);
  }, [i18n.language]);

  // 合并基础导航项和插件一级位（插件二级面已废除，全部落底栏动态一级项）
  const role = getUserRole();
  const navItems: BottomNavItem[] = [
    ...baseNavItems.filter(item => !item.adminOnly || role === 'admin'),
    ...pluginMenus.map(menu => ({
      href: menu.entries.length === 1 ? menu.entries[0].href : menu.home,
      label: menu.label,
      icon: ICON_MAP[menu.icon] || DEFAULT_ICON,
    })),
  ];

  // Auto-scroll to active item
  useEffect(() => {
    if (activeRef.current) {
      activeRef.current.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }, [pathname]);

  return (
    <>
      {navItems.map((item) => {
        const active = pathname.startsWith(item.href);
        const Icon = item.icon;
        const isChat = item.href === '/chat';
        const isChatActive = isChat && active;
        return isChatActive ? (
          <button
            key={item.href}
            onClick={() => onOpenConversations?.()}
            className={cn(
              "relative flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2.5 py-1.5 text-[9px] font-medium transition-colors min-w-[48px]",
              "text-primary bg-primary/10"
            )}
          >
            <div className="relative">
              <Icon size={16} strokeWidth={2.2} />
              {totalUnread > 0 && (
                <span className="absolute -top-1.5 -right-2 flex items-center justify-center min-w-[14px] h-3.5 px-0.5 rounded-full bg-red-500 text-white text-[7px] font-bold leading-none">
                  {totalUnread > 99 ? '99+' : totalUnread}
                </span>
              )}
            </div>
            <span className="truncate max-w-[56px] leading-tight">{t(item.label, item.label)}</span>
          </button>
        ) : (
          <Link
            key={item.href}
            href={item.href}
            ref={active ? activeRef : undefined}
            className={cn(
              "relative flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2.5 py-1.5 text-[9px] font-medium transition-colors min-w-[48px]",
              active
                ? "text-primary bg-primary/10"
                : "text-muted-foreground hover:text-foreground hover:bg-accent"
            )}
          >
            <div className="relative">
              <Icon size={16} strokeWidth={active ? 2.2 : 1.5} />
              {isChat && totalUnread > 0 && (
                <span className="absolute -top-1.5 -right-2 flex items-center justify-center min-w-[14px] h-3.5 px-0.5 rounded-full bg-red-500 text-white text-[7px] font-bold leading-none">
                  {totalUnread > 99 ? '99+' : totalUnread}
                </span>
              )}
            </div>
            <span className="truncate max-w-[56px] leading-tight">{t(item.label, item.label)}</span>
          </Link>
        );
      })}
    </>
  );
}

/** BottomBar 右区：终端弹出钮（原 bottom-nav.tsx right 原样） */
// BottomNavRight（独立终端钮）已拆：L 终约=终端唯一实现=工作台终端，右下角只留工作台钮（2026-12-03 用户令）

