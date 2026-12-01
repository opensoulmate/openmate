import { create } from "zustand";

// ─── UI Layout State (subset of full app store) ─────────────────────────────

export type WorkspaceTabType = 'new-tab' | 'web-browser' | 'file-preview' | 'terminal' | 'details';

export interface WorkspaceTab {
  id: string;
  type: WorkspaceTabType;
  title: string;
  url?: string;
  filePath?: string;
  fileBuffer?: ArrayBuffer;
  fileMimeType?: string;
  history: string[];
  historyIndex: number;
}

export interface WorkspaceState {
  tabs: WorkspaceTab[];
  activeTabId: string;
}

interface AppLayoutState {
  // Sidebar
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;

  // workspace（P 契约：共享功能弹出，右下圆形钮开合，不是布局列）——
  // 原「rightPanelOpen」通道更名 workspaceOpen（M 命名统一）。
  workspaceOpen: boolean;
  toggleWorkspace: () => void;
  setWorkspaceOpen: (open: boolean) => void;

  // rightpanel（M 命名：检查点列=布局右列常驻区，O：四钮切换行在列内；
  // Q：默认弹出/在场，弹出钮可收起再弹出）——原「boardView 合并列」通道更名。
  rightPanelOpen: boolean;
  toggleRightPanel: () => void;
  setRightPanelOpen: (open: boolean) => void;
  /** 列内四钮互斥视图（检查点/任务看板/群组设置/目录区；null=回落 views[0]） */
  rightPanelView: string | null;
  setRightPanelView: (v: string | null) => void;

  // Page-specific sidebar content
  // （pageWorkspace→workspace 面板通道已整体拆除：页面 detail 一律页内渲染，
  //   workspace 面板只属于工作区——结构性杜绝「点击开进 workspace」）
  pageSidebar: React.ReactNode | null;
  setPageSidebar: (content: React.ReactNode | null) => void;

  // Per-session workspace tabs (right panel state)
  workspaceTabsBySession: Record<string, WorkspaceState>;
  getWorkspaceTabs: (sessionId: string) => WorkspaceState;
  setWorkspaceTabs: (sessionId: string, state: WorkspaceState) => void;
  updateWorkspaceTab: (sessionId: string, tabId: string, updates: Partial<WorkspaceTab>) => void;
  addWorkspaceTab: (sessionId: string, tab: WorkspaceTab, makeActive?: boolean) => void;
  removeWorkspaceTab: (sessionId: string, tabId: string) => void;
  setActiveWorkspaceTab: (sessionId: string, tabId: string) => void;
  navigateWorkspaceTab: (sessionId: string, tabId: string, url: string) => void;
  goBackWorkspaceTab: (sessionId: string, tabId: string) => void;
  goForwardWorkspaceTab: (sessionId: string, tabId: string) => void;
  setWorkspaceTabFilePath: (sessionId: string, tabId: string, filePath: string) => void;
}

// 回弹（用户令 2026-11-29）：工作区关闭 → leftpanel/rightpanel 自动展开
// （桌面=双展开；手机=回弹到收起缺省，避免又糊屏）
const restorePanels = () => {
  const desktop = typeof window === 'undefined' || window.innerWidth >= 1024;
  return { rightPanelOpen: desktop, sidebarCollapsed: !desktop };
};
// 工作区展开时双折叠（互斥+让位）
const foldPanelsForWorkspace = { rightPanelOpen: false, sidebarCollapsed: true } as const;

export const useAppStore = create<AppLayoutState>((set, get) => ({
  // 移动端自适应（V+）：手机（<1024）双抽屉默认收起——加载即主区全宽；
  // 桌面保持原语义（左栏展开）
  sidebarCollapsed: typeof window !== 'undefined' && window.innerWidth < 1024,
  toggleSidebar: () =>
    set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  // 互斥+联动（用户令 2026-11-29）：工作区展开 ⇔ rightpanel 折叠；
  // 工作区展开时 leftpanel 一并折叠（主区让位给工作区）；关闭=自动回弹
  workspaceOpen: false,
  toggleWorkspace: () =>
    set((s) => (s.workspaceOpen
      ? { workspaceOpen: false, ...restorePanels() }
      : { workspaceOpen: true, ...foldPanelsForWorkspace })),
  setWorkspaceOpen: (open: boolean) =>
    set(open
      ? { workspaceOpen: true, ...foldPanelsForWorkspace }
      : { workspaceOpen: false, ...restorePanels() }),

  // Q：桌面（≥1024）rightpanel 默认弹出/在场；手机=覆盖层默认收起（移动自适应，
  // 加载不糊屏，由 切换右面板/裙摆钮 按需拉出）
  rightPanelOpen: typeof window === 'undefined' || window.innerWidth >= 1024,
  // 互斥（用户令）：打开 rightpanel ⇔ 工作区折叠（该路径关工作区→左栏同步回弹）
  toggleRightPanel: () =>
    set((s) => (s.rightPanelOpen
      ? { rightPanelOpen: false }
      : { ...restorePanels(), rightPanelOpen: true, workspaceOpen: false })),
  setRightPanelOpen: (open: boolean) =>
    set(open
      ? { ...restorePanels(), rightPanelOpen: true, workspaceOpen: false }
      : { rightPanelOpen: false }),
  rightPanelView: null,
  setRightPanelView: (v) =>
    set({ rightPanelView: v }),

  pageSidebar: null,
  setPageSidebar: (content) => set({ pageSidebar: content }),

  // ── Per-session workspace tabs ──────────────────────────────────

  workspaceTabsBySession: {},

  getWorkspaceTabs: (sessionId) => {
    const state = get();
    const existing = state.workspaceTabsBySession[sessionId];
    if (existing) return existing;
    const defaultTab: WorkspaceTab = { id: `tab-${Date.now()}-0`, type: 'new-tab', title: '新标签页', history: [], historyIndex: -1 };
    return { tabs: [defaultTab], activeTabId: defaultTab.id };
  },

  setWorkspaceTabs: (sessionId, wsState) =>
    set((s) => ({ workspaceTabsBySession: { ...s.workspaceTabsBySession, [sessionId]: wsState } })),

  addWorkspaceTab: (sessionId, tab, makeActive) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId] || { tabs: [], activeTabId: '' };
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: {
            tabs: [...existing.tabs, tab],
            activeTabId: makeActive ? tab.id : existing.activeTabId,
          },
        },
      };
    }),

  removeWorkspaceTab: (sessionId, tabId) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      const filtered = existing.tabs.filter((t) => t.id !== tabId);
      const newActive = existing.activeTabId === tabId
        ? (filtered[filtered.length - 1]?.id || '')
        : existing.activeTabId;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: { tabs: filtered, activeTabId: newActive },
        },
      };
    }),

  updateWorkspaceTab: (sessionId, tabId, updates) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: {
            ...existing,
            tabs: existing.tabs.map((t) => (t.id === tabId ? { ...t, ...updates } : t)),
          },
        },
      };
    }),

  setActiveWorkspaceTab: (sessionId, tabId) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: { ...existing, activeTabId: tabId },
        },
      };
    }),

  navigateWorkspaceTab: (sessionId, tabId, url) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: {
            ...existing,
            tabs: existing.tabs.map((t) => {
              if (t.id !== tabId) return t;
              const newHistory = [...t.history.slice(0, t.historyIndex + 1), url];
              return { ...t, url, history: newHistory, historyIndex: newHistory.length - 1 };
            }),
          },
        },
      };
    }),

  goBackWorkspaceTab: (sessionId, tabId) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: {
            ...existing,
            tabs: existing.tabs.map((t) => {
              if (t.id !== tabId || t.historyIndex <= 0) return t;
              const newIndex = t.historyIndex - 1;
              return { ...t, url: t.history[newIndex], historyIndex: newIndex };
            }),
          },
        },
      };
    }),

  goForwardWorkspaceTab: (sessionId, tabId) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: {
            ...existing,
            tabs: existing.tabs.map((t) => {
              if (t.id !== tabId || t.historyIndex >= t.history.length - 1) return t;
              const newIndex = t.historyIndex + 1;
              return { ...t, url: t.history[newIndex], historyIndex: newIndex };
            }),
          },
        },
      };
    }),

  setWorkspaceTabFilePath: (sessionId, tabId, filePath) =>
    set((s) => {
      const existing = s.workspaceTabsBySession[sessionId];
      if (!existing) return s;
      return {
        workspaceTabsBySession: {
          ...s.workspaceTabsBySession,
          [sessionId]: {
            ...existing,
            tabs: existing.tabs.map((t) =>
              t.id === tabId ? { ...t, filePath, title: filePath.split('/').pop() || t.title } : t
            ),
          },
        },
      };
    }),
}));
