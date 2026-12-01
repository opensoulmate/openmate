'use client';
// ③④右栏家族标准件（2026-11-28 沉入 openface：布局一份实现，消费方只绑内容）——
// 从 openmate src/components/workspace-family.tsx 抽象而来，去掉 openmate store
// 依赖（视图状态全由 props 绑定），内容改可传入：
// - views 互斥单选、同栏内切换（activeViewId/onViewChange 单一真源），不做浮层不挪位；
// - board 视图=TitlePanel（标准标题行 title+count+extra 关闭钮）；
// - workspace 视图=WorkspacePanel（含 SkirtTabs 裙摆标签行）；
// - 右栏左边缘裙摆边缘钮：复刻 SkirtTabs genTabPath 几何（TOP_R=12 圆角 +
//   SKIRT=10 下摆外翻），横向 tab 生成后旋转 -90° 贴竖直面板边缘：
//   圆角朝外、下摆沿边缘翻出（几何直接取 genTabPath 真源，禁自造弧度）。
import { type ReactNode, useState } from 'react';
import { X, LayoutGrid, Terminal } from 'lucide-react';
import { TitlePanel } from './title-panel';
import { WorkspacePanel } from './workspace-panel';
import { genTabPath, SKIRT } from './skirt-tabs';
import { cn } from '../lib/utils';

// ── Types ────────────────────────────────────────────────────────

export interface WorkspaceFamilyView {
  /** 视图 id（③④互斥单选） */
  id: string;
  /** 标题（board=标题行 title；workspace=workspaceTitle） */
  title: string;
  /** 标题行计数（如 "4 个任务" / "当前工作目录"） */
  count?: ReactNode;
  /** 标题行图标（如 <Bookmark className="w-3.5 h-3.5 text-primary" />） */
  icon?: ReactNode;
  /** board=TitlePanel 标准标题行；workspace='cwd' 真源形态=TitlePanel+注入裸工作区客户端；
   *  preview='preview' 真源形态=WorkspacePanel 预览流（SkirtTabs 文件/网页标签） */
  type: 'board' | 'workspace' | 'preview';
  /** 视图内容（board=TitlePanel children；workspace=注入的裸工作区客户端（真源 WorkspaceClient(bare)）；
   *  preview=WorkspacePanel pageWorkspace 落地页渲染槽） */
  content?: ReactNode;
  /** preview 视图：待预览文件（真源 pendingFilePreview 同语义） */
  pendingFilePreview?: { url: string; name: string; mimeType?: string } | null;
  /** preview 视图：待打开网页（真源 pendingWebUrl 同语义） */
  pendingWebUrl?: string | null;
  /** preview 视图：终端注入（透传 WorkspaceTerminal，含 GitStatusBar 缝） */
  terminalProps?: import('./workspace-terminal').WorkspaceTerminalProps extends infer T ? Partial<T> : never;
  /** workspace 视图注入缝（透传 WorkspacePanel）：终端行模式执行 */
  executeCommand?: (cmd: string, cwd?: string) => Promise<{ output: string; exit_code: number }>;
  /** workspace 视图注入缝：API 基址（终端缺省端点） */
  apiBase?: string;
  /** workspace 视图注入缝：编辑保存 */
  saveFile?: (path: string, content: string) => Promise<void>;
}

export interface WorkspaceFamilyProps {
  /** ③④视图集合（互斥单选、同栏内切换） */
  views: WorkspaceFamilyView[];
  /** 当前激活视图 id（缺省回落 views[0]） */
  activeViewId: string | null;
  /** 视图切换回调（裙摆边缘钮循环切换也走它） */
  onViewChange: (id: string) => void;
  /** 关闭回调（TitlePanel 标题行关闭钮 / WorkspacePanel 最后一个标签关闭） */
  onClose?: () => void;
  /** 裙摆边缘钮点击覆盖（缺省=循环切到下一个 view） */
  onEdgeClick?: () => void;
  /** 额外 className */
  className?: string;
}

// ── 裙摆边缘钮（旋转 -90° 贴右栏左边缘） ─────────────────────────

/**
 * 裙摆边缘钮：复刻 SkirtTabs genTabPath 几何（TOP_R=12 圆角 + SKIRT=10 下摆外翻），
 * 横向 tab 生成后旋转 -90° 贴竖直面板边缘：圆角朝外、下摆沿边缘翻出。
 * 布局：沿边长 w=36 + 下摆外翻 2×SKIRT=20 → 高 56（w-5 h-14 同度量），
 * 厚 h=24 宽；左移 8px 让面板边缘切进圆角弧（与手搓原型同一比例）。
 */
function SkirtEdgeButton({ onClick, title }: { onClick: () => void; title?: string }) {
  const w = 36;
  const h = 24;
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title || '切换右栏视图'}
      className="absolute top-16 z-10"
      style={{ left: -8, width: h, height: w + SKIRT * 2 }}
    >
      <svg
        width={h}
        height={w + SKIRT * 2}
        viewBox={`0 0 ${h} ${w + SKIRT * 2}`}
        style={{ overflow: 'visible', display: 'block' }}
      >
        {/* 横向 tab（genTabPath 真源几何）→ rotate(-90°)：圆角朝外、下摆沿边缘翻出 */}
        <g transform={`translate(0, ${w + SKIRT}) rotate(-90)`}>
          <path
            d={genTabPath(w, h)}
            fill="var(--color-background, var(--background, #18181b))"
            stroke="var(--color-border, var(--border, #27272a))"
            strokeWidth={1}
            strokeLinejoin="round"
          />
        </g>
      </svg>
    </button>
  );
}

// ── WorkspaceFamily ─────────────────────────────────────────────

/**
 * ③④右栏家族开关：互斥单选、同栏内切换（不做浮层不挪位）。
 * OpenSoul/OpenSoma 只传 views 内容即可复用，布局/标题行/裙摆件全由 openface 出。
 */
export function WorkspaceFamily({
  views,
  activeViewId,
  onViewChange,
  onClose,
  onEdgeClick,
  className,
}: WorkspaceFamilyProps) {
  const active = views.find((v) => v.id === activeViewId) ?? views[0];
  const idx = Math.max(0, views.findIndex((v) => v.id === active?.id));
  const next = views.length ? views[(idx + 1) % views.length] : undefined;

  const handleEdge = () => {
    if (onEdgeClick) {
      onEdgeClick();
      return;
    }
    if (next) onViewChange(next.id);
  };

  // 标题行关闭钮（TitlePanel extra 槽）；无 onClose 时按 SkirtTabs 惯例隐藏
  const closeBtn = onClose ? (
    <button
      onClick={onClose}
      aria-label="关闭面板"
      className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <X className="h-3 w-3" />
    </button>
  ) : undefined;

  // 工作区终端按钮（L/N3：终端唯一入口——工作区内的终端按钮）：cwd 形态标题行 →
  // 切到 preview 形态并幂等开终端标签（pendingTerminal 时间戳驱动 WorkspacePanel openTerminal）
  const [pendingTerminal, setPendingTerminal] = useState(0);
  const openWorkspaceTerminal = () => {
    const preview = views.find((v) => v.type === 'preview');
    if (preview) {
      setPendingTerminal(Date.now());
      onViewChange(preview.id);
    } else {
      // 无 preview 形态的宿主：走真源事件桥（WorkspacePanel 若在别处挂载即接住）
      window.dispatchEvent(new CustomEvent('openmate-terminal-toggle'));
    }
  };
  const terminalBtn = (
    <button
      onClick={openWorkspaceTerminal}
      aria-label="终端"
      title="终端"
      data-testid="workspace-terminal-button"
      className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Terminal className="h-3 w-3" />
    </button>
  );

  return (
    <div className={cn('relative flex h-full min-h-0 w-full', className)}>
      {/* 裙摆边缘钮仅多视图宿主需要（B 修：单视图=标准形态，左缘不冒裙摆线） */}
      {views.length > 1 && (
        <SkirtEdgeButton
          onClick={handleEdge}
          title={next && next.id !== active?.id ? `切到${next.title}` : '切换右栏视图'}
        />
      )}
      {active && active.type === 'workspace' ? (
        /* 'cwd' 真源形态（openmate right-panel-family.tsx 130-145 逐像素）：TitlePanel 承载 +
         * 注入的裸工作区客户端（真源 WorkspaceClient(bare)；demo=WorkspaceBrowser bare）。
         * 不是 WorkspacePanel「新标签页」——WorkspacePanel+SkirtTabs 只属 'preview' 态（用户令 H） */
        <TitlePanel
          open
          fullWidth
          icon={<LayoutGrid className="w-3.5 h-3.5 text-primary" />}
          title="工作台"
          count="当前工作目录"
          extra={<>{terminalBtn}{closeBtn}</>}
        >
          <div className="flex-1 min-h-0 overflow-auto">{active.content}</div>
        </TitlePanel>
      ) : active && active.type === 'preview' ? (
        /* 'preview' 真源形态（openmate right-panel-family.tsx 71-81 逐像素）：WorkspacePanel
         * 预览流（文件/网页标签 SkirtTabs），最后一个标签关闭钮=收起右面板 */
        <WorkspacePanel
          className="h-full flex-1 min-w-0"
          sessionId={active.id}
          pageWorkspace={active.content ?? undefined}
          pendingFilePreview={active.pendingFilePreview}
          pendingWebUrl={active.pendingWebUrl ?? null}
          pendingTerminal={pendingTerminal}
          terminalProps={active.terminalProps}
          executeCommand={active.executeCommand}
          apiBase={active.apiBase}
          saveFile={active.saveFile}
          onLastTabClose={onClose}
        />
      ) : (
        <TitlePanel open fullWidth icon={active!.icon} title={active!.title} count={active!.count} extra={closeBtn}>
          {active!.content}
        </TitlePanel>
      )}
    </div>
  );
}
