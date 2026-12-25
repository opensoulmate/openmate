import { useEffect, useRef, useState, useCallback, type ReactNode, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { TopBar } from './top-bar';
import { MainPanel, type MainPanelProps } from './main-panel';
import type { RightPanelProps } from './right-panel';
import type { WorkspaceFamilyProps } from './workspace-family';
import { BottomBar } from './bottom-bar';
import { SuperEllipse, SuperAvatar } from './super-ellipse';
import { OPENFACE_LOGO_SRC } from './brand';
import { useAppStore } from '../store/app-store';
import { useIsMobile } from '../hooks/use-mobile';
import { Settings, LogOut, User, LayoutGrid, RefreshCw, Bell, Search, Download } from 'lucide-react';
import { CommandMenu, type CommandItem } from './command-menu';
import { registerCommands, unregisterCommands } from '../lib/command-registry';
import { cn } from '../lib/utils';

// ── Types ────────────────────────────────────────────────────────

export interface NavItem {
  path: string;
  label: string;
  icon: ReactNode;
}

export interface AppShellProps {
  /** 应用名称，显示在TopBar左侧 */
  appName?: string;
  /** 应用Logo，显示在TopBar左侧名称前 */
  logo?: ReactNode;
  /** Logo 图片地址（真源同款 36×36 超椭圆头像裁切）；缺省=品牌资产 app-icon-512.png（一个软件一个 logo，全家同脸），logo 节点仅作无图兜底 */
  logoSrc?: string;

  /** 导航项，用于BottomBar中间滚动导航 */
  nav?: NavItem[];
  /** 当前激活路径 */
  activePath?: string;
  /** 导航点击回调 */
  onNavigate?: (path: string) => void;

  /** TopBar左侧自定义内容（覆盖appName/logo） */
  topLeft?: ReactNode;
  /** TopBar中间自定义内容 */
  topMiddle?: ReactNode;
  /** TopBar右侧自定义内容（覆盖默认设置按钮） */
  topRight?: ReactNode;
  /** 点击设置按钮回调（产品路由跳转用；缺省=打开内置设置视图 settingsPage） */
  onSettings?: () => void;
  /** W3：TopBar 搜索钮回调（缺省=开命令面板 commands；无 commands 时派发 ⌘K 真源同款） */
  onSearch?: () => void;
  /** W3 搜索本体：命令集注入缝（传入即挂 CommandMenu 命令面板；搜索钮=直接开面板，⌘K 同开合） */
  commands?: CommandItem[];
  /** X1：设置分区元数据（自动派生命令『设置 › X』：开设置+切分区；分区内容仍走 settingsPage） */
  settingsSections?: { id: string; title: string; icon?: ReactNode; keywords?: string[] }[];
  /** W4：TopBar 通知铃回调（系统运维组） */
  onNotifications?: () => void;
  /** W4：TopBar 下载/更新回调（系统运维组） */
  onDownload?: () => void;
  /** TopBar 系统运维菜单项裁剪（缺省=三项全渲染）：产品只声明用得上的，未列出的不渲染
   *  （用户令 2026-11-29：不需要的菜单不要保留，如 opensoul 无下载） */
  topBarItems?: Array<'notifications' | 'search' | 'download'>;
  /** 设置钮高亮态（当前在设置页：真源 fill=var(--color-primary) + text-primary-foreground） */
  settingsActive?: boolean;
  /** 内置设置视图内容（标准设置容器/骨架，如 <SettingsShell/>）：齿轮点击→设置视图→面包屑可返回；
   *  传函数可拿 close 收起；与 onSettings 同传时 onSettings 优先（产品路由） */
  settingsPage?: ReactNode | ((close: () => void) => ReactNode);

  /** LeftPanel内容（不传则不显示sidebar） */
  leftPanel?: ReactElement | null;
  /** 设置分区导航（I 标准用法）：设置视图打开时①左列绑设置导航（分区切换），
   *  缺省回落 leftPanel；传函数可拿 close */
  settingsNav?: ReactNode | ((close: () => void) => ReactNode);

  /** rightpanel（M 命名：检查点列=布局右列常驻区，O 四钮切换行在列内，Q 默认弹出）——
   *  原 boardColumn 槽更名；渲染在主区右侧（真源 chat-client 2981-2983 装配位） */
  rightPanel?: ReactNode;

  /** workspace（M 命名：工作区=共享功能弹出，P 契约：右下圆形钮弹出，不是布局列）——
   *  原 rightPanel 槽更名；WorkspaceFamily 工作区家族（cwd/preview 形态）绑这里 */
  workspace?: ReactElement<WorkspaceFamilyProps> | null;

  /** BottomBar左侧自定义内容（覆盖默认用户头像） */
  bottomLeft?: ReactNode;
  /** BottomBar中间自定义内容（覆盖默认nav） */
  bottomMiddle?: ReactNode;
  /** BottomBar右侧自定义内容（覆盖默认 workspace 弹出钮；传 null 显式隐藏） */
  bottomRight?: ReactNode;

  /** 用户名（BottomBar头像显示首字母） */
  userName?: string;
  /** 用户菜单版本号行（真源 v0.1.0） */
  version?: string;
  /** 检查更新回调（消费方绑真实更新器）；缺省=真源同款反馈文案（正在检查更新…→已是最新） */
  onCheckUpdates?: () => void | Promise<void>;
  /** 退出登录回调 */
  onLogout?: () => void;
  /** 个人资料回调 */
  onProfile?: () => void;

  /** MainPanel额外props */
  mainPanelProps?: Omit<MainPanelProps, 'children' | 'sidebarOpen' | 'onToggleSidebar' | 'onToggleRightPanel'>;

  /** 主内容 */
  children: ReactNode;

  /** 左侧面板宽度 */
  leftPanelWidth?: number;
  /** 右侧面板宽度 */
  rightPanelWidth?: number;

  /** 额外className */
  className?: string;
  /** v3.7 面阶分区试点（2026-12-24）：根挂 .om-face-tier，styles/face-tier.css
   *  据此落面阶三级底色+区域间发丝线移除（试点=对话页传 true；铺开后可恒开） */
  surfaceTier?: boolean;
}

// ── User Avatar Button ───────────────────────────────────────────
// 真源逐像素（openmate bottom-nav.tsx 左下用户钮）：h-8 w-8 圆钮 bg-primary 首字母，
// 弹层 createPortal 固定定位（bottom: innerHeight - r.top + 8、left 钳位），
// 头部=头像+用户名+v0.1.0，菜单=个人资料/设置/退出登录。

function UserAvatarButton({ userName, version = 'v0.1.0', onProfile, onSettings, onCheckUpdates, onLogout }: {
  userName?: string;
  version?: string;
  onProfile?: () => void;
  onSettings?: () => void;
  onCheckUpdates?: () => void | Promise<void>;
  onLogout?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ bottom: number; left: number } | null>(null);
  // 检查更新反馈（真源 i18n 文案）：正在检查更新… → 已是最新 / 无法检查更新
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'latest' | 'failed'>('idle');
  const btnWrapRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const initial = (userName ?? 'U')[0]?.toUpperCase() ?? 'U';
  // 真源菜单「个人资料」也进设置（/settings#account）：onProfile 缺省回落设置通道，禁哑按钮
  const profile = onProfile ?? onSettings;

  const handleCheckUpdates = async () => {
    setUpdateState('checking');
    try {
      const r = onCheckUpdates?.();
      if (r && typeof (r as Promise<void>).then === 'function') await r;
      else await new Promise((res) => setTimeout(res, 1200));
      setUpdateState('latest');
    } catch {
      setUpdateState('failed');
    }
    setTimeout(() => setUpdateState('idle'), 2500);
  };

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const inBtn = btnWrapRef.current && btnWrapRef.current.contains(e.target as Node);
      const inPopup = popupRef.current && popupRef.current.contains(e.target as Node);
      if (!inBtn && !inPopup) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  return (
    <div className="relative w-12 h-full flex items-center justify-center" ref={btnWrapRef}>
      <button
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenuPos({ bottom: window.innerHeight - r.top + 8, left: Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - 232)) });
          setOpen(!open);
        }}
        className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground transition-transform hover:scale-105"
      >
        {initial}
      </button>
      {open && menuPos && createPortal(
        <div ref={popupRef} style={{ position: 'fixed', bottom: menuPos.bottom, left: menuPos.left }} className="w-56 rounded-xl border border-border bg-card shadow-lg overflow-hidden z-[100]">
          <div className="p-3 border-b border-border">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-sm font-medium text-primary-foreground">{initial}</div>
              <div className="min-w-0">
                <div className="text-sm font-medium truncate">{userName || '用户'}</div>
                <div className="text-[10px] text-muted-foreground">{version}</div>
              </div>
            </div>
          </div>
          <div className="py-1">
            {profile && (
              <button onClick={() => { profile(); setOpen(false); }}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors">
                <User size={14} className="text-muted-foreground" />个人资料
              </button>
            )}
            {onSettings && (
              <button onClick={() => { onSettings(); setOpen(false); }}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors">
                <Settings size={14} className="text-muted-foreground" />设置
              </button>
            )}
            {/* 检查更新（真源 i18n 反馈文案：正在检查更新… → 已是最新/无法检查更新） */}
            <button onClick={handleCheckUpdates}
              className={`flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors ${updateState === 'failed' ? 'text-red-500' : ''}`}>
              <RefreshCw size={14} className={`text-muted-foreground ${updateState === 'checking' ? 'animate-spin' : ''}`} />
              {updateState === 'checking' ? '正在检查更新…' : updateState === 'latest' ? '已是最新' : updateState === 'failed' ? '无法检查更新' : '检查更新'}
            </button>
          </div>
          {onLogout && (
            <div className="border-t border-border py-1">
              <button onClick={() => { onLogout(); setOpen(false); }}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/50 transition-colors text-red-500">
                <LogOut size={14} />退出登录
              </button>
            </div>
          )}
        </div>, document.body
      )}
    </div>
  );
}

// ── BottomBar Nav (scrollable icons, like OpenMate) ─────────────

function BottomNavItems({ items, activePath, onNavigate }: { items: NavItem[]; activePath?: string; onNavigate?: (path: string) => void }) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  return (
    <div ref={scrollRef} className="flex-1 flex h-full items-center gap-0.5 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
      {items.map((item) => {
        const active = item.path === '/' ? activePath === '/' : activePath?.startsWith(item.path);
        return (
          <button
            key={item.path}
            onClick={() => onNavigate?.(item.path)}
            className={cn(
              'relative flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2.5 py-1.5 text-[9px] font-medium transition-colors min-w-[48px]',
              active ? 'text-primary bg-primary/10' : 'text-muted-foreground hover:text-foreground hover:bg-accent'
            )}
          >
            <span className="w-4 h-4">{item.icon}</span>
            <span className="truncate max-w-[56px] leading-tight">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// ── AppShell ─────────────────────────────────────────────────────

/**
 * AppShell — openface标准布局容器
 *
 * 布局规则（不重复原则）：
 * - TopBar：左侧logo+名称，右侧设置按钮。不放导航。
 * - LeftPanel：消费者自定义内容（如详细搜索导航）。不放默认导航。
 * - BottomBar：左侧用户头像（弹出菜单），中间滚动导航图标，右侧自定义。
 * - nav只在BottomBar中间出现一次。
 */
export function AppShell({
  appName,
  logo,
  logoSrc,
  nav,
  activePath,
  onNavigate,
  topLeft,
  topMiddle,
  topRight,
  onSettings,
  onSearch,
  commands,
  settingsSections,
  onNotifications,
  onDownload,
  topBarItems,
  settingsActive,
  settingsPage,
  settingsNav,
  leftPanel,
  rightPanel,
  workspace,
  bottomLeft,
  bottomMiddle,
  bottomRight,
  userName,
  version,
  onCheckUpdates,
  onLogout,
  onProfile,
  mainPanelProps,
  children,
  leftPanelWidth = 256,
  rightPanelWidth = 280,
  className,
  surfaceTier,
}: AppShellProps) {
  const workspaceOpen = useAppStore((s) => s.workspaceOpen);
  const toggleWorkspace = useAppStore((s) => s.toggleWorkspace);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const isMobile = useIsMobile();

  // ── 内置设置视图（E1）：齿轮点击→设置视图（settingsPage=标准设置容器）；
  //    onSettings 优先（产品路由跳转），否则开/合内置视图；用户菜单「设置」行同通道
  const [settingsOpen, setSettingsOpen] = useState(false);
  // W3 搜索本体：命令面板开合（commands 注入即挂；搜索钮直接开面板，⌘K 由 CommandMenu 自管同开合）
  const [commandOpen, setCommandOpen] = useState(false);

  // ── X1 自动派生命令：nav→导航命令（挂载即注册/卸载反注册；加新页面项→搜索自动出现，零命令代码）──
  useEffect(() => {
    if (!nav?.length) return;
    const cmds: CommandItem[] = nav.map((n) => ({
      id: `nav-auto-${n.path}`,
      label: n.label,
      labelEn: n.label,
      labelJa: n.label,
      icon: n.icon,
      action: () => onNavigate?.(n.path),
      keywords: [n.label.toLowerCase(), n.path.replace(/[/-]/g, ' ').trim(), 'nav', '导航', '页面'],
      group: '导航', groupEn: 'Navigation', groupJa: 'ナビ',
    }));
    registerCommands('__nav__', cmds);
    return () => unregisterCommands('__nav__');
  }, [nav, onNavigate]);

  // ── X1 自动派生命令：设置分区（settingsSections 元数据→『设置 › X』命令，action=开设置+切分区）──
  useEffect(() => {
    const cmds: CommandItem[] = [];
    if (settingsPage) {
      cmds.push({
        id: 'auto-open-settings', label: '打开设置', labelEn: 'Open Settings', labelJa: '設定を開く',
        icon: <Settings size={16} />, action: () => setSettingsOpen(true),
        keywords: ['settings', '设置', 'open', 'config'],
        group: '设置', groupEn: 'Settings', groupJa: '設定',
      });
    }
    for (const s of settingsSections ?? []) {
      cmds.push({
        id: `auto-setting-${s.id}`,
        label: `设置 › ${s.title}`, labelEn: `Settings › ${s.title}`, labelJa: `設定 › ${s.title}`,
        icon: s.icon ?? <Settings size={16} />,
        action: () => {
          setSettingsOpen(true);
          setTimeout(() => window.dispatchEvent(new CustomEvent('openface-settings-section', { detail: { id: s.id } })), 80);
        },
        keywords: [...(s.keywords ?? []), s.title, '设置', 'settings'],
        group: '设置', groupEn: 'Settings', groupJa: '設定',
      });
    }
    if (!cmds.length) return;
    registerCommands('__settings__', cmds);
    return () => unregisterCommands('__settings__');
  }, [settingsPage, settingsSections]);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const handleSettingsClick = onSettings ?? (settingsPage ? () => setSettingsOpen((v) => !v) : undefined);
  const settingsHighlighted = settingsActive ?? settingsOpen;

  // workspace 弹出宽度: 桌面 50vw；移动端=整屏宽幅（用户令 2026-11-29）
  const [dynamicRightWidth, setDynamicRightWidth] = useState(rightPanelWidth);
  useEffect(() => {
    const update = () => setDynamicRightWidth(isMobile ? window.innerWidth : Math.round(window.innerWidth / 2));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [isMobile]);

  // rightPanel 直接渲染在下方布局（页面自己的右格），不再经 store 的
  // pageWorkspace 通道转手（该通道=「内容开进 workspace 面板」病灶，已整体拆除）。

  // ── TopBar: 左侧logo+名称，右侧设置 ─────────────────────
  // 真源逐像素（openmate top-bar.tsx）：logo=36×36 超椭圆头像 + gap-1.5 px-3 +
  // text-sm font-semibold text-foreground hidden sm:inline；设置钮=36×36 超椭圆
  // fill=var(--color-muted) + Settings size=18，外层 h-full px-3 同色 hover。

  const resolvedTopLeft = topLeft || (
    <div className="flex items-center gap-1.5 shrink-0 px-3 hover:opacity-80 transition-opacity">
      <SuperAvatar src={logoSrc ?? OPENFACE_LOGO_SRC} alt={appName || 'logo'} size={36} bg="bg-muted" fallback={logo} />
      {appName && <span className="text-sm font-semibold text-foreground hidden sm:inline">{appName}</span>}
    </div>
  );

  // ── W4：TopBar=系统运维菜单组（搜索/通知铃/下载·更新；设置齿轮在 right 槽）──
  // W3：搜索钮=真源 top-bar.tsx 83-90 逐字（Search 14 + 「搜索」hidden lg:inline + ⌘K kbd，
  // 点击派发 ⌘K KeyboardEvent 真源同款）。
  const opsBtnCls = 'flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-[10px] font-medium transition-colors text-muted-foreground hover:text-foreground hover:bg-accent';
  const topItems = topBarItems ?? (['notifications', 'search', 'download'] as const);
  const resolvedTopMiddle = topMiddle || (
    <>
      {topItems.includes('notifications') && (
        <button
          onClick={() => onNotifications?.()}
          className={opsBtnCls}
          title="通知"
          aria-label="通知"
        >
          <Bell size={14} />
          <span className="hidden lg:inline truncate">通知</span>
        </button>
      )}
      {topItems.includes('search') && (
        <button
          onClick={() => (onSearch ? onSearch() : commands ? setCommandOpen(true) : document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true })))}
          className={opsBtnCls}
          title="搜索"
          aria-label="搜索"
        >
          <Search size={14} />
          <span className="hidden lg:inline truncate">搜索</span>
          <kbd className="hidden lg:inline pointer-events-none select-none rounded border border-border bg-muted px-1 text-[9px] font-mono text-muted-foreground">⌘K</kbd>
        </button>
      )}
      {topItems.includes('download') && (
        <button
          onClick={() => onDownload?.()}
          className={opsBtnCls}
          title="下载"
          aria-label="下载"
        >
          <Download size={14} />
          <span className="hidden lg:inline truncate">下载</span>
        </button>
      )}
    </>
  );

  const resolvedTopRight = topRight || (
    <button
      onClick={() => handleSettingsClick?.()}
      aria-label="设置"
      title="设置"
      className={cn(
        'flex shrink-0 items-center justify-center h-full px-3 transition-colors',
        settingsHighlighted ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
      )}
    >
      <SuperEllipse size={36} fill={settingsHighlighted ? 'var(--color-primary)' : 'var(--color-muted)'}>
        <Settings size={18} className={settingsHighlighted ? 'text-primary-foreground' : 'text-muted-foreground'} />
      </SuperEllipse>
    </button>
  );

  // ── BottomBar: 左侧用户头像，中间nav，右侧终端钮 ────────

  const resolvedBottomLeft = bottomLeft || (
    <UserAvatarButton userName={userName} version={version} onProfile={onProfile} onSettings={handleSettingsClick} onCheckUpdates={onCheckUpdates} onLogout={onLogout} />
  );

  const resolvedBottomMiddle = bottomMiddle || (nav ? (
    <BottomNavItems items={nav} activePath={activePath} onNavigate={onNavigate} />
  ) : null);

  // 右下 workspace 弹出钮（P 契约/N1：工作区=共享功能，右下圆形钮弹出；图标 folder 类，
  // aria=workspace，title=工作区）——点击弹出/收起 workspace（50vw 工作区家族）。
  const resolvedBottomRight = bottomRight === undefined ? (
    <div className="relative w-12 h-full flex items-center justify-center">
      <button
        onClick={() => toggleWorkspace()}
        className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-105"
        title="工作台"
        aria-label="workspace"
      >
        <LayoutGrid size={14} />  {/* W7：工作台语义（原 FolderOpen 文件夹标识） */}
      </button>
    </div>
  ) : bottomRight;

  return (
    <div className={'flex flex-col h-svh overflow-hidden' + (surfaceTier ? ' om-face-tier' : '') + (className ? ` ${className}` : '')}>
      {/* TopBar */}
      <TopBar left={resolvedTopLeft} middle={resolvedTopMiddle} right={resolvedTopRight} />

      {/* 五件套主体（P 最终契约）：LeftPanel | MainPanel+MainHeader | rightpanel(检查点列)。
          设置视图（I）=壳内切换主区内容+左列设置导航——四栏+BottomBar 全程在场，禁整页替换壳 */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* LeftPanel — 折叠/展开动画 */}
        {leftPanel && (
          <>
            {isMobile && !sidebarCollapsed && (
              <div className="fixed inset-0 z-20 bg-black/40 animate-in fade-in-0" onClick={toggleSidebar} aria-hidden="true" />
            )}
            <div
              data-slot="sidebar-frame"
              className="shrink-0 overflow-hidden transition-[width] duration-200 ease-linear relative z-30"
              style={{ ...(isMobile ? { position: 'fixed', top: 0, bottom: 0, left: 0, zIndex: 30 } : {}), width: sidebarCollapsed ? 0 : leftPanelWidth }}
            >
              <div className="h-full bg-background border-r border-border" style={{ width: leftPanelWidth }}>
                {/* 设置视图时①左列=设置分区导航（I 标准用法），平时=会话列表 */}
                {settingsOpen && settingsNav
                  ? (typeof settingsNav === 'function' ? settingsNav(closeSettings) : settingsNav)
                  : leftPanel}
              </div>
            </div>
          </>
        )}

        {/* MainPanel */}
        <MainPanel
          {...mainPanelProps}
          sidebarOpen={!sidebarCollapsed}
          onToggleSidebar={toggleSidebar}
        >
          {settingsOpen && settingsPage
            ? (
              // W5：设置内容区可滚（overflow-y-auto + 全局滚动条样式 styles.css 一份）
              <div className="flex-1 min-h-0 overflow-y-auto">
                {typeof settingsPage === 'function' ? settingsPage(closeSettings) : settingsPage}
              </div>
            )
            : children}
        </MainPanel>

        {/* rightpanel（M 命名：检查点列=布局右列常驻区，O 四钮切换行在列内，Q 默认弹出） */}
        {rightPanel}

        {/* workspace（P 契约·2026-11-29 修订：展开时 MainPanel 缩小（用户令）——
            舱内停靠（宽度 0↔50vw/整屏宽幅 过渡），非覆盖层；右下圆形钮开合） */}
        {workspace && (
          <div
            className="h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-linear"
            style={{ width: workspaceOpen ? dynamicRightWidth : 0 }}
            data-testid="workspace-dock"
          >
            {/* X2-5：分割线挂内层固定宽层（工作台收起不留 1px 残线；与 LeftPanel border-r 同构） */}
            <div className="flex h-full flex-col border-l border-border bg-background min-w-0" style={{ width: dynamicRightWidth }}>
              {workspace}
            </div>
          </div>
        )}
      </div>

      {/* W3 搜索本体：命令面板（commands 注入缝）——搜索钮直接开，⌘K 同开合，Esc/点外关 */}
      {commands && (
        <CommandMenu commands={commands} open={commandOpen} onOpenChange={setCommandOpen} />
      )}

      {/* BottomBar */}
      <BottomBar left={resolvedBottomLeft} middle={resolvedBottomMiddle} right={resolvedBottomRight} />
    </div>
  );
}