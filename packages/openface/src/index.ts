// @opensoulmate/openface — Soulmate Design System

// Components
export { AppShell, WorkspaceButton } from './components/app-shell';
export type { AppShellProps, NavItem } from './components/app-shell';
export { SkirtTabs } from './components/skirt-tabs';
export { BoardPanel } from './components/board-panel';
export type { BoardPanelProps } from './components/board-panel';
export { TitlePanel } from './components/title-panel';
export type { TitlePanelProps } from './components/title-panel';
export { TopbarLine } from './components/topbar-line';
export type { TopbarLineProps } from './components/topbar-line';
export type { SkirtTabsProps, SkirtTab } from './components/skirt-tabs';
export { WorkspacePanel } from './components/workspace-panel';
export type { WorkspacePanelProps } from './components/workspace-panel';
export { WorkspaceFamily } from './components/workspace-family';
export type { WorkspaceFamilyProps, WorkspaceFamilyView } from './components/workspace-family';
export { ChatViewToggle } from './components/chat-view-toggle';
export type { ChatViewType, ChatViewTab, ChatViewToggleProps } from './components/chat-view-toggle';
export { MainPanel } from './components/main-panel';
export type { MainPanelProps } from './components/main-panel';
export { LeftPanel } from './components/left-panel';
export { MenuRow, MenuSectionHeader } from './components/menu-rows';
export type { MenuRowProps, MenuSectionHeaderProps } from './components/menu-rows';
export { RightPanel, useRightPanel } from './components/right-panel';
export type { RightPanelProps, RightPanelSection, RightPanelItem } from './components/right-panel';
export { PanelShell, PanelTitleRow } from './components/panel-shell';

// 聊天共用脸（2026-11-21 抽入：输入框/竖轨/消息流，会话·群组·私聊一处实现）
export { ChatComposer, ChatToolButton } from './components/chat-composer';
export type { ChatComposerProps } from './components/chat-composer';
// 输入框可视化表格（2026-12-25 用户定案「编辑器内可视化表格」豆包同款）：CM6 装饰
// 插件+表格块直插助手，真源在此，三端同享；样式唯一实现=styles/cm-table.css（消费端
// 只 @import 一行，app 端零样式接线）
export { markdownTablePreview, insertTableMarkdown, parseGfmTableBlocks, splitGfmRow } from './lib/cm-table-preview';
export type { GfmTableBlock } from './lib/cm-table-preview';
// Tooltip/tips 全站统一标准（2026-12-17 用户拍板：唯一 .om-tip 视觉；Tip=唯一组件，
// TitleTips=原生 title 提示整类归一适配器，挂应用根布局全站生效）
export { Tip, TipBubble, placeTip } from './components/tip';
export type { TipProps, TipSide, TipPlacement } from './components/tip';
export { TitleTips } from './components/title-tips';
export { SubagentStatusBar, SubagentTaskTable } from './components/subagent-status-bar';
export type { SubagentStatusBarProps, SubagentSessionStatus, SubagentActiveItem, SubagentTaskItem, SubagentTaskTableProps } from './components/subagent-status-bar';
export { MessageTimelineRail, deriveTimelineEntries, useTimelineActiveIndex, timelinePreview } from './components/chat-timeline';
export type { TimelineEntry, TimelineMessage, MessageTimelineRailProps } from './components/chat-timeline';
export { ChatStream, ChatEmptyState } from './components/chat-stream';
export type { ChatStreamProps } from './components/chat-stream';
// 会话压缩谱系（Hermes compression lineages 移植，2026-12-17）：谱系导航 +
// 分页转录回看 + 常驻压缩入口 + 4130/4131 超限提示（三端 UI 同源标准件）
export { SessionLineageBar, SegmentTranscript } from './components/session-lineage';
export type {
  LineageSegment,
  LineageCompressResult,
  SessionLineageBarProps,
} from './components/session-lineage';
export type { PanelShellProps } from './components/panel-shell';

export { TopBar } from './components/top-bar';
export type { TopBarProps } from './components/top-bar';

export { BottomBar } from './components/bottom-bar';
export type { BottomBarProps } from './components/bottom-bar';

// Hooks
export { useIsMobile, useMediaQuery } from './hooks/use-mobile';
export { useResizeObserver } from './hooks/use-resize-observer';

// URL 准入策略（workspace 面板 vs 整页路由的单一判定）
export { isAppSelfWebUrl, appSelfPath } from './lib/url-policy';

// Design Tokens
export * from './design-tokens';

// Charts (ECharts option builders)
export { buildLineOption } from './charts/line-chart';
export { buildBarOption } from './charts/bar-chart';
export { buildPieOption } from './charts/pie-chart';
export { buildGaugeOption, buildDualGaugeOption } from './charts/gauge-chart';
export { buildAreaOption } from './charts/area-chart';
// 图表 tooltip 全站统一标准（唯一定义处=charts/tip-style.ts，视觉=.om-tip 同款令牌）
export { CHART_TIP } from './charts/tip-style';

// Theme
export { darkTheme } from './theme/dark';
export { lightTheme } from './theme/light';
export { purpleTheme } from './theme/purple';
export { ThemeProvider, ThemeContext } from './theme/provider';
export { useTheme } from './theme/use-theme';
export type { ThemeTokens, ThemeName } from './theme/types';

// 主题机制（class/localStorage 真源同款）+ 外观设置标准件 + 品牌 logo
export {
  useThemeSetting, applyTheme, persistTheme, getStoredTheme, getThemes, isLightTheme, themes,
  loadCustomColors, saveCustomColors, applyCustomColors,
  resolveMode, normalizeTheme, isSystemDark, getStoredMode, persistMode,
  themeClasses, syncThemeColorMeta, themeBootScript,
  THEME_STORAGE_KEY, CUSTOM_COLORS_STORAGE_KEY, CUSTOM_COLOR_DEFS, THEME_MODE_STORAGE_KEY,
} from './lib/theme';
export type { ThemeId, ThemeEntry, ThemeSetting, CustomColors, ThemeMode } from './lib/theme';
export { AppearanceSettings } from './components/appearance-settings';
export type { AppearanceSettingsProps, AppearanceLabels } from './components/appearance-settings';
export { SettingsShell } from './components/settings-shell';
export type { SettingsShellProps, SettingsSectionNode } from './components/settings-shell';
// 通用设置（General）标准件 + 配置真源（语言/字体大小/动画效果，三端同享）
export { GeneralSettings } from './components/general-settings';
export type { GeneralSettingsProps, GeneralSettingsLabels } from './components/general-settings';
export {
  useGeneralSettings, getGeneralSettings, applyGeneralEffects, resolveLanguage,
  FONT_SCALE_OPTIONS, GENERAL_STORAGE_KEY, GENERAL_CHANGE_EVENT,
} from './lib/general-settings';
export type {
  GeneralLanguage, ResolvedLanguage, StoredGeneralSettings, GeneralSettingsState,
} from './lib/general-settings';
export { OPENFACE_LOGO_SRC } from './components/brand';
export { Dialog } from './components/dialog';
export type { DialogProps } from './components/dialog';
export { WorkspaceBrowser, formatBytes, formatTime } from './components/workspace-browser';
export type { WorkspaceBrowserProps, DirEntry } from './components/workspace-browser';
export { WorkspaceTerminal, TERMINAL_TOGGLE_EVENT } from './components/workspace-terminal';
export { LoginShell, LoginOAuthDivider } from './components/login-shell';
export { GitStatusBar } from './components/git-status-bar';
export { AccountBindings } from './components/account-bindings';
export { CommandMenu } from './components/command-menu';
export { TerminalManager, wsSshTransport, loadConnections, saveConnections, loadBridgeConfig, saveBridgeConfig } from './components/terminal-manager';
export type { SshConnection, SshAuth, SshTransport, SshSessionStream, TerminalManagerProps } from './components/terminal-manager';
export { registerCommands, unregisterCommands, useRegistryCommands, getRegistryCommands } from './lib/command-registry';
export type { CommandMenuProps, CommandItem } from './components/command-menu';
export type { AccountBindingsProps, BoundIdentity } from './components/account-bindings';
export type { GitStatusBarProps, GitStatus } from './components/git-status-bar';
export { RightPanelColumn, RightPanelSwitcher, CheckpointList, RightPanelContainer } from './components/rightpanel-column';
export type { RightPanelColumnProps, RightPanelColumnView, RightPanelContainerProps, RightPanelSlot, RightPanelSwitcherProps, RightPanelSwitcherItem, CheckpointListProps, CheckpointItem } from './components/rightpanel-column';
export type { LoginShellProps } from './components/login-shell';
export type { WorkspaceTerminalProps, TerminalTransport } from './components/workspace-terminal';

// Store
export { useAppStore } from './store/app-store';

// Utils
export { cn } from './lib/utils';

export { MainHeader } from './components/main-header';
export type { MainHeaderProps } from './components/main-header';

export { FileViewer } from './components/file-viewer';
export type { FileViewerProps, FileCategory } from './components/file-viewer';
export { CanvasAnnotation } from './components/file-viewer';
export type { CanvasAnnotationProps } from './components/file-viewer';
export { BrowserAIControl } from "./components/file-viewer/renderers/browser-ai-control";
export * from './components/settings';
export * from './schema';

// OpenForge（插件前端可视化编辑器内核，2026-11-23 自研）
export { ForgeEditor, exportHtml } from './components/forge';
export type { ForgeEditorProps } from './components/forge';
export {
  createNode, createRoot, deserializeProject, serializeProject,
} from './components/forge';
export type { StudioNode, StudioNodeType, StudioProject } from './components/forge';
