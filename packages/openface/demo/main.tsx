// openface 标准布局 demo —— 「布局全沉 openface 一份，消费方只绑内容」的活样板。
// 本文件每一段 = 消费方要绑的一个内容槽（nav/左列/主区/右栏 views）；
// 所有布局（折叠、滑入滑出、裙摆几何、行高、搜索行）来自 @opensoulmate/openface 源码。
// 以后改进 openface → bash demo/build.sh → 刷新页面即见。
import { useState, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell } from '../src/components/app-shell';
import { LeftPanel } from '../src/components/left-panel';
import { RightPanelColumn, RightPanelSwitcher, CheckpointList, type RightPanelColumnView } from '../src/components/rightpanel-column';
import { AppearanceSettings } from '../src/components/appearance-settings';
import { SettingsShell } from '../src/components/settings-shell';
import { WorkspaceBrowser, type DirEntry } from '../src/components/workspace-browser';
import { LoginShell } from '../src/components/login-shell';
import { AccountBindings } from '../src/components/account-bindings';
import { type CommandItem } from '../src/components/command-menu';
import { applyTheme, persistTheme } from '../src/lib/theme';
import { MessageSquare, Users, LayoutGrid, Settings as SettingsIcon, Palette, Info, Bookmark, Terminal as TerminalIcon, Moon, Sun } from 'lucide-react';
import { FileViewer } from '../src/components/file-viewer';
import { WorkspaceFamily, type WorkspaceFamilyView } from '../src/components/workspace-family';
import { useAppStore } from '../src/store/app-store';

const I = (d: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-full w-full"><path d={d} /></svg>
);

// ── 绑定槽 1：BottomBar 中间滚动导航（nav 全局只在 BottomBar 出现一次）──
const NAV = [
  { path: '/chat', label: '对话', icon: I('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z') },
  { path: '/contacts', label: '联系人', icon: I('M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75') },
  { path: '/workspace', label: '工作台', icon: I('M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z') },  // W7：工作区入口=LayoutGrid 工作台语义（原文件夹标识）
  { path: '/reports', label: '报表', icon: I('M18 20V10M12 20V4M6 20v-6') },  // X1 证明项：nav 新页面→搜索自动出现（零命令代码）
];

// ── 绑定槽 2：① 左栏内容（标准搜索行 [更多][搜索][加号] 由 LeftPanel 出；只绑列表行 h-12）──
const SESSIONS = [
  { name: '设计评审群', sub: 'Alice: 图标再对齐一下像素' },
  { name: 'SoulMate', sub: '记忆压缩任务已完成' },
  { name: 'OpenSoma', sub: '构建产物已更新' },
  { name: '采购对接群', sub: '明天下午踏勘' },
  { name: '前端攻坚组', sub: '滚动条样式已统一' },
  { name: 'Grape Studio', sub: '画布节点卡片超椭圆' },
  { name: 'OpenFace 布局', sub: '四栏壳折叠动画顺滑' },
  { name: '终端联动', sub: 'openmate-terminal-toggle 事件' },
];

function DemoLeft() {
  return (
    <LeftPanel
      placeholder="搜索会话"
      moreItems={[
        { key: 'all', label: '全部会话', selected: true, onClick: () => {} },
        { key: 'unread', label: '未读', selected: false, onClick: () => {} },
      ]}
      addItems={[
        { key: 'new', label: '新建会话', onClick: () => {} },
        { key: 'group', label: '新建群组', onClick: () => {} },
      ]}
      renderContent={(q: string) => (
        <div className="p-2 space-y-1">
          {SESSIONS.filter((s) => !q || s.name.includes(q)).map((s) => (
            <div key={s.name} className="h-12 overflow-hidden rounded-lg px-3 py-1.5 hover:bg-accent cursor-pointer">
              <div className="text-sm truncate">{s.name}</div>
              <div className="text-xs text-muted-foreground truncate">{s.sub}</div>
            </div>
          ))}
        </div>
      )}
    />
  );
}

// ── 绑定槽 5：工作区（缺陷 #D）——demo 假文件系统（注入 listDir/executeCommand 桩）──
// 目录树/文件/预览全交互：目录可进、文件可点开预览（FileViewer）、创建目录 Dialog 真写入。
const now = Math.floor(Date.now() / 1000);
const FAKE_DIRS: Record<string, DirEntry[]> = {
  '~': [
    { name: 'design', path: '~/design', is_dir: true, size: 0, modified: now - 3600 },
    { name: 'docs', path: '~/docs', is_dir: true, size: 0, modified: now - 7200 },
    { name: 'src', path: '~/src', is_dir: true, size: 0, modified: now - 86400 },
    { name: 'README.md', path: '~/README.md', is_dir: false, size: 1280, modified: now - 600 },
    { name: 'package.json', path: '~/package.json', is_dir: false, size: 640, modified: now - 900 },
  ],
  '~/design': [
    { name: 'design-spec.md', path: '~/design/design-spec.md', is_dir: false, size: 14521, modified: now - 1200 },
    { name: 'tokens.json', path: '~/design/tokens.json', is_dir: false, size: 2048, modified: now - 1800 },
  ],
  '~/docs': [
    { name: 'workspace.md', path: '~/docs/workspace.md', is_dir: false, size: 3340, modified: now - 2400 },
    { name: 'empty', path: '~/docs/empty', is_dir: true, size: 0, modified: now - 3000 },
  ],
  '~/docs/empty': [],
  '~/src': [
    { name: 'app-shell.tsx', path: '~/src/app-shell.tsx', is_dir: false, size: 16500, modified: now - 3600 },
    { name: 'left-panel.tsx', path: '~/src/left-panel.tsx', is_dir: false, size: 6600, modified: now - 4200 },
  ],
};
const FAKE_FILES: Record<string, string> = {
  '~/README.md': '# OpenFace Demo Workspace\n\n这是一个 demo 假文件系统：\n\n- 目录可进入 / 返回 / 面包屑跳转\n- 点击文件 → 右侧预览（FileViewer）\n- 「创建目录」Dialog 真实写入假 FS\n\nIO 由消费方注入（listDir / executeCommand），布局与交互全在 openface WorkspaceBrowser。',
  '~/package.json': '{\n  "name": "openface-demo-workspace",\n  "version": "0.1.0",\n  "private": true\n}',
  '~/design/design-spec.md': '# 设计规范 v3.4（节选）\n\n- 色彩：Dracula 固定皮，角色制\n- 圆角：4 / 8 / 12 / 16 / 28 / full + squircle\n- 状态层：hover 8% / pressed 12% / focus 12%\n- 文本对比 ≥ 4.5:1',
  '~/design/tokens.json': '{ "--radius-lg": "12px", "--type-body-md": "14px", "--elevation-2": "…" }',
  '~/docs/workspace.md': '# 工作台浏览器\n\n真源 workspace-client.tsx 已沉入 openface WorkspaceBrowser：\n面包屑、返回、错误条、加载、空态、平铺列表、创建目录 Dialog。',
  '~/src/app-shell.tsx': '// AppShell — 四栏壳标准件（demo 装配源码示意）\nexport function AppShell() { /* … */ }',
  '~/src/left-panel.tsx': '// LeftPanel — 标准搜索行 [更多][搜索][加号]\nexport function LeftPanel() { /* … */ }',
};
const fakeListDir = async (path: string): Promise<DirEntry[]> => {
  await new Promise((r) => setTimeout(r, 120));
  const entries = FAKE_DIRS[path];
  if (!entries) throw new Error(`ENOENT: ${path}`);
  return entries.map((e) => ({ ...e }));
};
const fakeExec = async (cmd: string): Promise<{ output: string; exit_code: number }> => {
  const m = cmd.match(/^mkdir -p (.+)$/);
  if (m) {
    const path = m[1];
    if (!FAKE_DIRS[path]) {
      FAKE_DIRS[path] = [];
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) || '~' : '~';
      const name = path.slice(path.lastIndexOf('/') + 1);
      const list = FAKE_DIRS[parent] ?? (FAKE_DIRS[parent] = []);
      if (!list.some((e) => e.name === name)) {
        list.push({ name, path, is_dir: true, size: 0, modified: Math.floor(Date.now() / 1000) });
      }
    }
    return { output: '', exit_code: 0 };
  }
  return { output: '', exit_code: 0 };
};
const mimeFor = (name: string) =>
  name.endsWith('.md') ? 'text/markdown' : name.endsWith('.json') ? 'application/json' : 'text/plain';

// demo 假 shell（终端执行面桩）：真命令语义出真输出，mkdir/touch 真写假 FS
const fakeShell = async (cmd: string): Promise<{ output: string; exit_code: number }> => {
  const c = cmd.trim();
  if (!c) return { output: '', exit_code: 0 };
  if (c === 'help') return { output: 'demo shell: help ls cat pwd echo date whoami clear mkdir touch', exit_code: 0 };
  if (c === 'ls' || c.startsWith('ls ')) {
    const dir = c === 'ls' ? '~' : c.slice(3).trim() || '~';
    const list = FAKE_DIRS[dir] ?? FAKE_DIRS['~/' + dir];
    return list ? { output: list.map((e) => (e.is_dir ? e.name + '/' : e.name)).join('  '), exit_code: 0 } : { output: `ls: ${dir}: No such directory`, exit_code: 1 };
  }
  if (c.startsWith('cat ')) {
    const p = c.slice(4).trim();
    const f = FAKE_FILES[p] ?? FAKE_FILES['~/' + p];
    return f ? { output: f, exit_code: 0 } : { output: `cat: ${p}: No such file`, exit_code: 1 };
  }
  if (c === 'pwd') return { output: '/home/demo', exit_code: 0 };
  if (c.startsWith('echo ')) return { output: c.slice(5), exit_code: 0 };
  if (c === 'date') return { output: new Date().toString(), exit_code: 0 };
  if (c === 'whoami') return { output: 'demo', exit_code: 0 };
  if (c === 'clear') return { output: '\x1b[2J\x1b[H', exit_code: 0 };
  if (c.startsWith('mkdir')) return fakeExec(c);
  if (c.startsWith('touch ')) return { output: '', exit_code: 0 };
  // X2-1：git 桩已撤（GitStatusBar 从终端卸载——终端界面零 git 痕迹）
  return { output: `command not found: ${c}`, exit_code: 127 };
};
const fakeSave = async (path: string, content: string) => { FAKE_FILES[path] = content; };
// U+：GitStatusBar 演示桩（真源 /api/git/status 同数据形态）
const fakeGitStatus = async () => ({ branch: 'main', modified: 2, staged: 1, untracked: 3, ahead: 1, behind: 0 });

function DemoRight() {
  const [view, setView] = useState<string>('preview');
  const setWorkspaceOpen = useAppStore((s) => s.setWorkspaceOpen);
  const [pendingFile, setPendingFile] = useState<{ url: string; name: string; mimeType?: string } | null>(null);
  // 'cwd' 真源形态（H 项）：TitlePanel「工作区|当前工作目录」+ 裸列表（WorkspaceBrowser bare=
  // 真源 WorkspaceClient(bare) 注入缝位）；点文件→'preview' 预览流（真源 pendingFilePreview 语义）
  const browser = useMemo(() => (
    <WorkspaceBrowser
      bare
      listDir={fakeListDir}
      executeCommand={fakeExec}
      onOpenFile={(e) => {
        setPendingFile({
          url: `data:${mimeFor(e.name)};charset=utf-8,${encodeURIComponent(FAKE_FILES[e.path] ?? '')}`,
          name: e.name,
          mimeType: mimeFor(e.name),
        });
        setView('preview');
      }}
    />
  ), []);
  // workspace 家族（P：弹出共享功能）两形态：'cwd'=TitlePanel 工作区|当前工作目录+裸列表（H 真源形态），
  // 'preview'=WorkspacePanel 预览流（SkirtTabs 多标签+终端归一）
  // 标准形态单视图（B 修：左缘不冒裙摆边缘钮的线）；'cwd' 文件列表面由 rightpanel 目录区承载
  const views: WorkspaceFamilyView[] = useMemo(() => ([
    {
      id: 'preview', type: 'preview', title: '预览', count: '文件/网页预览流',
      // 标准落地页=NewTabView（用户参考图）：不绑 pageWorkspace（pageWorkspace 只顶
      // new-tab 落地页，绑了就顶掉标准启动面）；DemoWorkspace 演示页不再作落地
      pendingFilePreview: pendingFile,
      executeCommand: fakeShell,
      saveFile: fakeSave,
    },
  ]), [pendingFile, browser]);
  return <WorkspaceFamily views={views} activeViewId={view} onViewChange={setView} onClose={() => setWorkspaceOpen(false)} />;
}

// ── 绑定槽 3.5：三按钮合并列（缺陷 #9 标准件——切换器 + 256 行内滑出列 + 互斥 + CheckpointList）──
const ICONS = {
  bookmark: 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z',
  listChecks: 'M11 6h10M11 12h10M11 18h10M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17',
  folderOpen: 'M6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2',
  sun: 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.66-5.66 1.42-1.42M4.92 19.08l1.42-1.42m11.32 0 1.42 1.42M4.92 4.92l1.42 1.42M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-3-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-3l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
};
const CHECKPOINTS = [
  { id: 'cp-1', label: '布局对齐 v1', timestamp: Date.now() - 1000 * 60 * 12, messages: [1, 2] },
  { id: 'cp-2', label: '收尾清理', timestamp: Date.now() - 1000 * 60 * 3, messages: [1, 2, 3, 4, 5] },
];

/** 工作区真演示：标签开合（终端/网页/文件标签全可点）+ 左=WorkspaceBrowser（假 FS），右=文件预览（FileViewer） */
function DemoWorkspace() {
  const [preview, setPreview] = useState<{ name: string; url: string; mime: string } | null>(null);
  const openTab = (detail: Record<string, unknown>) =>
    window.dispatchEvent(new CustomEvent('om-workspace-add-tab', { detail }));
  const btn = 'flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors';
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 标签开合行（G：多标签体系演示——SkirtTabs 切换 + 新标签全可点） */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-2 py-1.5">
        <span className="text-[10px] text-muted-foreground">开标签：</span>
        <button className={btn} onClick={() => openTab({ type: 'terminal', title: '终端' })}>＋ 终端</button>
        <button className={btn} onClick={() => openTab({ type: 'web-browser', url: 'https://example.com', title: 'example.com' })}>＋ 网页</button>
        <button
          className={btn}
          onClick={() => openTab({
            type: 'file-preview',
            filePath: `data:text/markdown;base64,${btoa(unescape(encodeURIComponent('# 标签文件预览\n\n经 om-workspace-add-tab 打开的 file-preview 标签（FileViewer 渲染）。')))}`,
            title: 'notes.md',
          })}
        >＋ 文件</button>
      </div>
      <div className="flex flex-1 min-h-0">
      <div className={preview ? 'w-1/2 min-w-0 border-r border-border' : 'flex-1 min-w-0'}>
        <WorkspaceBrowser
          bare
          listDir={fakeListDir}
          executeCommand={fakeExec}
          onOpenFile={(e) => {
            const content = FAKE_FILES[e.path] ?? `（demo 假文件：${e.name}）`;
            setPreview({
              name: e.name,
              url: `data:${mimeFor(e.name)};base64,${btoa(unescape(encodeURIComponent(content)))}`,
              mime: mimeFor(e.name),
            });
          }}
        />
      </div>
      {preview && (
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 border-b border-border">
            <span className="text-xs truncate text-foreground">{preview.name}</span>
            <button
              onClick={() => setPreview(null)}
              className="shrink-0 rounded px-2 py-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            >
              关闭预览
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-hidden">
            <FileViewer fileName={preview.name} fileUrl={preview.url} mimeType={preview.mime} />
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

function DemoBoard() {
  const views: RightPanelColumnView[] = [
    {
      id: 'checkpoints', title: '检查点', count: `${CHECKPOINTS.length} 个检查点`,
      icon: <span className="w-3.5 h-3.5 text-primary">{I(ICONS.bookmark)}</span>,
      content: <CheckpointList checkpoints={CHECKPOINTS} onRollback={() => {}} />,
    },
    {
      id: 'tasks', title: '任务看板', hideHeader: true,
      content: <div className="p-3 text-xs text-muted-foreground">任务看板内容槽（消费方绑定）</div>,
    },
    {
      id: 'groupManage', title: '群组设置', hideHeader: true,
      content: <div className="p-3 text-xs text-muted-foreground">群组设置内容槽（消费方绑定）</div>,
    },
    {
      id: 'files', title: '目录区',
      icon: <span className="w-3.5 h-3.5 text-primary">{I('M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z')}</span>,  // Z1：目录区=文件夹语义（还原 W7 误扫）
      extra: <button onClick={() => window.dispatchEvent(new CustomEvent('om-workspace-create'))} className="flex items-center gap-1 px-2 py-1 rounded-md border border-border text-xs text-foreground hover:bg-muted/50 transition-colors">＋ 创建目录</button>,
      content: <WorkspaceBrowser bare listDir={fakeListDir} executeCommand={fakeExec} />,
    },
  ];
  return <RightPanelColumn views={views} width={256} />;
}

// ── 绑定槽 4：② 主区内容（标题行 title/badge 走 mainPanelProps，内容 = children）──
function DemoMain() {
  return (
    <div className="p-4 lg:p-6 space-y-4 break-words min-w-0">
      <div className="rounded-xl border border-border bg-card p-4 space-y-2 min-w-0">
        <div className="text-sm font-semibold">openface 标准布局验收清单</div>
        {[
          '五件套布局（P 最终契约）：TopBar(上)/BottomBar(下)/LeftPanel(左)/MainPanel+MainHeader(中)/rightpanel 检查点列(右)',
          'workspace=共享功能弹出（不是布局列）：右下圆形钮弹出/收起（P/N1），50vw 工作台家族（cwd+preview 形态）',
          'rightpanel 检查点列（M 命名）默认弹出（Q）：列内四钮切换行 检查点/任务看板/群组设置/目录区 互斥切换（O）',
          'MainPanel 标题行右侧=rightpanel 弹出钮（N2，bookmark 图标）；右下圆形钮=workspace 弹出钮（N1，folder 图标）',
          '终端归一（L）：终端唯一实现=工作台终端（新标签菜单终端项/openmate-terminal-toggle 同一实例）',
          '设置页跑在标准布局壳内（I）：齿轮→左列设置导航+主区设置内容，四栏+BottomBar 全程在场',
          'TopBar 三槽（logo+名/导航/设置超椭圆钮）；①左列标准搜索行 [更多][搜索][加号] + 列表行 h-12',
          '主题选择器按 Hermes Desktop 参考图明暗双基准（J/K）：每卡真实主题底色 mockup、选中卡=主题 accent 描边',
          '裙摆边缘钮（genTabPath 真源几何旋转 -90°）循环切视图；工作台 SkirtTabs 裙摆标签行',
          'BottomBar：用户头像 + 滚动导航（nav 只在此出现一次）+ 右下 workspace 圆形弹出钮',
    ].map((t) => (
          <div key={t} className="flex items-start gap-2 text-xs text-muted-foreground min-w-0 break-words">
            <span className="text-primary mt-0.5">✓</span><span>{t}</span>
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground leading-relaxed min-w-0 break-words">
        这个页面本身就是「消费方只绑内容」的示范：demo/main.tsx 里只有内容槽（nav / 左列 / 主区 / 右栏 views / 工作台假 FS / 设置页），
        所有布局（折叠、滑入滑出、裙摆几何、行高、搜索行、token/主题体系、工作台浏览器、主题选择器）来自 @opensoulmate/openface 源码。
        点右上齿轮 → 设置 › 外观 › 主题（主题选择器在此，按参考图逐像素）。
      </div>
    </div>
  );
}

function App() {
  const [path, setPath] = useState('/chat');
  // 设置视图（I）：齿轮→壳内设置（左列设置导航+主区设置内容）
  const [settingsSection, setSettingsSection] = useState<string | null>(null);
  // X1：手写命令只留真业务项（主题切换）；导航/设置分区/rightpanel 视图/工作区动作=注册表自动派生
  // （AppShell nav、settingsSections、RightPanelColumn、WorkspacePanel 挂载即注册——加页面零命令代码）
  const commands: CommandItem[] = useMemo(() => [
    { id: 'theme-dark', label: '深色主题', labelEn: 'Dark Theme', labelJa: 'ダークテーマ', icon: <Moon size={16} />, action: () => { applyTheme('dark'); persistTheme('dark'); }, keywords: ['dark', '深色', '主题', 'theme'], group: '系统操作', groupEn: 'System Actions', groupJa: 'システムアクション' },
    { id: 'theme-light', label: '浅色主题', labelEn: 'Light Theme', labelJa: 'ライトテーマ', icon: <Sun size={16} />, action: () => { applyTheme('light'); persistTheme('light'); }, keywords: ['light', '浅色', '主题', 'theme'], group: '系统操作', groupEn: 'System Actions', groupJa: 'システムアクション' },
  ], []);
  return (
    <AppShell
      appName="OpenFace"
      nav={NAV}
      activePath={path}
      onNavigate={setPath}
      leftPanel={<DemoLeft />}
      rightPanel={<DemoBoard />}   // M：rightpanel=检查点列（O 四钮切换行在列内，Q 默认弹出）
      workspace={<DemoRight />}    // M：workspace=共享功能弹出（P 契约：右下圆形钮，终端入口在内）
      commands={commands}
      settingsSections={[
        { id: 'appearance', title: '外观', icon: <Palette size={16} />, keywords: ['主题', 'theme', '外观', '明暗', '颜色'] },
        { id: 'account', title: '账户', icon: <Users size={16} />, keywords: ['绑定', '账号', '微信', 'QQ', '登录'] },
        { id: 'about', title: '关于', icon: <Info size={16} />, keywords: ['version', '版本', '关于', '更新'] },
      ]}
      userName="Demo"
      onCheckUpdates={() => new Promise((resolve) => setTimeout(resolve, 1200))}
      onLogout={() => {}}
      mainPanelProps={{ title: 'openface 标准布局 Demo', badge: 'AppShell + WorkspaceFamily' }}
      settingsNav={(close) => (
        // I：设置分区导航（①左列绑设置导航=标准用法），主区=SettingsShell 内容；四栏壳全程在场
        <div className="p-2 space-y-1">
          <div className="px-2 py-1.5 text-[10px] font-medium text-muted-foreground">设置</div>
          {[{ id: 'appearance', title: '外观', desc: '主题、明暗模式与配色' }, { id: 'account', title: '账户', desc: '账号绑定（微信/QQ）' }, { id: 'about', title: '关于', desc: '版本与构建信息' }].map((s) => (
            <button
              key={s.id}
              onClick={() => setSettingsSection(s.id)}
              className={`w-full rounded-md px-3 py-2 text-left transition-colors ${settingsSection === s.id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50'}`}
            >
              <div className="text-xs font-medium">{s.title}</div>
              <div className="text-[10px] text-muted-foreground truncate">{s.desc}</div>
            </button>
          ))}
          <button
            onClick={() => { setSettingsSection(null); close(); }}
            className="w-full rounded-md px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent/50 transition-colors"
          >
            ← 返回对话
          </button>
        </div>
      )}
      settingsPage={(close) => (
        <SettingsShell
          title="设置"
          menuMode="external"
          activeSectionId={settingsSection}
          onSectionChange={setSettingsSection}
          onClose={close}
          sections={[
            {
              id: 'appearance', title: '外观', hideBreadcrumb: true,
              icon: <span className="w-4 h-4">{I(ICONS.sun)}</span>,
              description: '主题、明暗模式与配色',
              content: (
                <AppearanceSettings
                  breadcrumb={[
                    { label: '设置', onClick: () => setSettingsSection(null) },
                    { label: '外观', onClick: () => setSettingsSection('appearance') },
                    { label: '主题' },
                  ]}
                />
              ),
            },
            {
              id: 'account', title: '账户', hideBreadcrumb: true,
              icon: <span className="w-4 h-4">{I(ICONS.user)}</span>,
              description: '账号绑定（微信/QQ 登录身份）',
              content: (
                <AccountBindings
                  apiBase=""
                  token=""
                  fetchIdentities={async () => [{ provider: 'wechat', nickname: 'Demo' }]}
                  fetchProviders={async () => ['wechat', 'qq']}
                  bind={async (p) => ({ detail: `demo 桩：发起 ${p} 绑定（产品绑真实 OAuth）` })}
                  unbind={async () => ({ ok: false, detail: '无密码账号不许解绑最后一个身份' })}
                />
              ),
            },
            {
              id: 'about', title: '关于',
              icon: <span className="w-4 h-4">{I(ICONS.bookmark)}</span>,
              description: '版本与构建信息',
              content: (
                <div className="text-[13px] leading-relaxed" style={{ color: '#8c8c8c' }}>
                  OpenFace 标准布局 Demo · v0.1.0<br />
                  布局 / token / 主题 / 工作台 / 主题选择器标准件全部来自 @opensoulmate/openface。
                </div>
              ),
            },
          ]}
        />
      )}
    >
      <DemoMain />
    </AppShell>
  );
}

// R：登录界面标准件（LoginShell）——demo 绑桩登录（任意输入→进入标准布局壳）
function Root() {
  const [authed, setAuthed] = useState(false);
  if (!authed) {
    return (
      <LoginShell
        title="OpenFace"
        onLogin={async () => { await new Promise((r) => setTimeout(r, 400)); setAuthed(true); }}
        onRegister={async () => { await new Promise((r) => setTimeout(r, 400)); setAuthed(true); }}
        labels={{ login: '登录', register: '注册' }}
      />
    );
  }
  return <App />;
}

createRoot(document.getElementById('root')!).render(<Root />);
