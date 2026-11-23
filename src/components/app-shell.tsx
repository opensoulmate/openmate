"use client";
import { Plus, Trash2, AtSign, Users, Mail, User } from "lucide-react";
import { SOULMATE_LOGO, SOULMATE_ICON } from "@/lib/agent-brand";
import { chatEntryAllowed } from "@/lib/chat-entry-filter";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { TerminalPanel } from "@/components/terminal-panel";
import { BottomNav } from "@/components/bottom-nav";
import { TopBar } from "@/components/top-bar";
import { ShellTitleBar } from "@/components/shell-title-bar";
import { initTauriDesktopBridge } from "@/lib/tauri-desktop-bridge";
import { startBrowserTaskRunner } from "@/lib/browser-task-runner";
import { installBehaviorSensor } from "@/lib/behavior-sensor";
import { RightPanelFamily } from "@/components/right-panel-family";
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
import { getUserId, getUserName, getApiBaseUrl, getToken } from "@/lib/api-client";
import { type ThemeId, persistTheme } from "@/lib/theme";
import {
  SidebarProvider,
  Sidebar,
  SidebarContent,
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
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  // 桌面壳桥：外链/新窗口 → workspace 新 web-browser 标签页 + 展开右栏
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
      setRightPanelOpen(true);
    };
    installBehaviorSensor();
    startBrowserTaskRunner();
    // 毛玻璃：桌面壳挂 om-glass（CSS 端磨砂生效；网页版不挂=实底）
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
        setRightPanelOpen(true);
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
          setRightPanelOpen(true);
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
  const [rightPanelWidth, setRightPanelWidth] = useState(0);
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
  const [chatFilter, setChatFilter] = useState<string>('all'); // 全部/未读/提及 | agent:<id>（2026-11-23 用户令：更多菜单按 agent 分组）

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
  const onChatFilter = useCallback((k: string) => {
    if (k === 'agent') { setContactsTab('ai'); return; }
    if (k === 'personal') { setContactsTab('friends'); return; }
    if (k === 'group') { setContactsTab('groups'); return; }
    if (k.startsWith('agent:')) { setContactsTab('ai'); setChatFilter(k); return; } // 按 Agent 分组筛选（2026-11-23 用户令）
    setChatFilter(k); // all / unread / mention（当前列收窄）
  }, []);

  // AI 列=真 agent 会话（DM 会话归好友列；未读收窄=只留有未读的会话）
  const aiAgents = useMemo(() => {
    let list = agents.filter(a => a.kind !== 'dm');
    // 按 Agent 分组筛选（2026-11-23 用户令）：agent:<id> = 只看该 agent 的分组块（树分组保持）
    if (chatFilter.startsWith('agent:')) {
      const aid = chatFilter.slice('agent:'.length);
      if (aid !== 'all') list = list.filter(a => a.id === aid);
    }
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
        const r = await fetch(`${apiBase}/api/agents/detect`, { headers });
        if (r.ok) { const d = await r.json(); detectedAgents = d.agents || []; } else { console.error("agents/detect failed:", r.status); }
        useAppStore.getState().setCachedAgents(detectedAgents as any);
      } catch (e) { console.error("agents/detect error:", e); }
    }

    // 1b. Registry（探测即注册=已安装+连接成功+必能开会话）——列表的"谁出现"只认它，
    // detect 目录只提供图标/描述元数据。未注册不进列表（agent 铁律）。
    let registeredIds = new Set<string>();
    let registryOk = false;
    try {
      const r = await fetch(`${apiBase}/api/agents/registry`, { headers });
      if (r.ok) { const d = await r.json(); (d.agents || []).forEach((a: any) => { if (a.agent_id && a.registered) registeredIds.add(a.agent_id); }); registryOk = true; }
      else { console.error("agents/registry failed:", r.status); }
    } catch (e) { console.error("agents/registry error:", e); }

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
    // 无最近会话：只设 agentId，绝不清空当前会话（activeSessionId 保持）
    st.setActiveAgentId(agentId === 'soulmate' ? null : agentId);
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

  // Track right panel width — desktop: 50vw, mobile: 75vw (capped at 384px)
  useEffect(() => {
    const update = () => setRightPanelWidth(isMobile ? 256 : Math.round(window.innerWidth / 2)); // 工作区滑动=原版 50vw（用户令「原来工作区滑动的宽度」）
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [isMobile]);

  useEffect(() => { setMenuOpen(false); setRightPanelOpen(false); setMobileSidebarOpen(false); }, [pathname]);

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

  return (
    // h-[var(--app-height,...)]：键盘弹出时 VisualViewportSync 钉 --app-height=可视高度，
    // 底部 shrink-0 输入栏（对话页/群组页共用）整体顶到键盘上方；无 var=100svh 与原 h-svh 一致
    <div className="flex flex-col h-[var(--app-height,100svh)] overflow-hidden">
      <GlobalWebSocket />
      <DmWebSocket />
      <EChartsThemeProvider>
      {/* Top utility bar — full screen width */}
      <ShellTitleBar />
      {/* shrink-0：整行永不被 flex 压矮，防止图标溢出后被下方内容区背景盖住 */}
      <div className="om-chrome flex shrink-0 items-center">
        <div className="flex-1 min-w-0">
          <TopBar
            eventCount={eventCount}
          />
        </div>
      </div>

      {/* Middle: sidebar + content + right panel */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        <SidebarProvider open={!effectiveCollapsed} onOpenChange={(open) => {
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
        }} className="flex-1 min-h-0 overflow-hidden h-full">
          {/* Sidebar — unified mobile/desktop；叶子页无二级清单=不显示侧栏（整栏不渲染，内容全宽） */}
          {hasSidebar && (
          <Sidebar collapsible="offcanvas">

              <SidebarContent>
                {isChatRoute ? (
                  <>
                    <LeftPanel
                      placeholder={t("sidebar.searchPlaceholder", "搜索会话...")}
                      moreItems={[
                        // 筛选项（真过滤器）
                        ...CHAT_FILTER_ITEMS.filter(f => ['all', 'unread', 'mention'].includes(f.key)).map(f => ({
                          key: f.key, label: f.label, selected: chatFilter === f.key, onClick: () => onChatFilter(f.key),
                        })),
                        // 按 Agent 分组（2026-11-23 用户令：更多菜单按 agent 分组，会话按 agent 分块显示）
                        {
                          key: 'sep-agent',
                          label: <span className="text-[10px] uppercase tracking-wide text-muted-foreground">按 Agent 分组</span>,
                          onClick: () => {},
                        },
                        {
                          key: 'agent:all', label: '全部智能体',
                          selected: chatFilter === 'agent:all',
                          onClick: () => onChatFilter('agent:all'),
                        },
                        ...agents.filter(a => (a.kind || 'agent') === 'agent').map(a => ({
                          key: `agent:${a.id}`,
                          label: `${a.icon || ''} ${a.name}`,
                          selected: chatFilter === `agent:${a.id}`,
                          onClick: () => onChatFilter(`agent:${a.id}`),
                        })),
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
                  // 形态①：器官二级菜单（25 器官一个不多一个不少）——仅器官上下文
                  <OrganNavSidebar />
                ) : pageSidebar ? (
                  // 形态②：该域原生子功能（页面自注册二级/紧凑导航，原样）——容器拍平（2026-11-21 用户令）：
                  // 原 L2_SHELL 包装层与 SidebarContent 滚动容器重复嵌套，删除；整栏单滚动区由 SidebarContent 承担
                  pageSidebar
                ) : null}
              </SidebarContent>
            </Sidebar>
            )}

      {/* Main content area */}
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

      {/* Terminal Panel */}
      <TerminalPanel apiBase="" token={typeof window !== 'undefined' ? localStorage.getItem('openmate-token') || '' : ''} />
        </SidebarProvider>

      {/* Right Panel — sidebar-style sliding, unified mobile/desktop */}
      {/* Gap: reserves space on desktop, zero on mobile (overlay mode) */}
      <div
        className="shrink-0 transition-[width] duration-300 ease-[var(--ease-emphasized)] max-lg:!w-0"
        style={{ width: rightPanelOpen ? rightPanelWidth : 0 }}
      />
      {/* Mobile backdrop — tap to close right panel */}
      {isMobile && rightPanelOpen && (
        <div
          className="fixed inset-0 z-9 bg-black/40 animate-in fade-in-0"
          onClick={() => setRightPanelOpen(false)}
          aria-hidden="true"
        />
      )}
      {/* 桌面壳：更新就绪提示（主题化） */}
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
      {/* Container: absolute positioned, slides with right property */}
      <div
        className="absolute inset-y-0 top-0 z-10 h-full min-w-0 border-l border-border transition-[opacity,transform] duration-300 ease-[var(--ease-emphasized)] flex flex-col overflow-hidden"
        style={{
          width: rightPanelWidth,
          right: 0,
          // 收起=透明停靠（绝不滑出视口）：滑出/裁剪会让 <webview> 丢 VizSurface，
          // capturePage 挂死或抛 UnknownVizError（五态实测：opacity:0 是唯一保表面的隐藏态）
          opacity: rightPanelOpen ? 1 : 0,
          // 开=必须 transform:none（transform≠none 会让面板内 position:fixed 全屏动画失效）
          transform: rightPanelOpen ? 'none' : 'translateX(24px)',
          pointerEvents: rightPanelOpen ? 'auto' : 'none',
        }}
      >
        <RightPanelFamily
          sessionId={activeSessionIdFromStore || '__default__'}
          pendingFilePreview={pendingFilePreview}
          pendingWebUrl={pendingWebUrl}
        />
      </div>
      </div>

      {/* Bottom navigation bar — full screen width */}
      <BottomNav totalUnread={totalUnread} onOpenConversations={() => { if (isMobile) { setMobileSidebarOpen(true); } else { toggle(); } setRightPanelOpen(false); }} />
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
    </div>
  );
}

