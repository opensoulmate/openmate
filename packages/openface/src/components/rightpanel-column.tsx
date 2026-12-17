'use client';
// rightpanel 容器面板标准件（布局一份实现；真源逐像素：openmate chat-client.tsx 1473-1475 /
// 2498-2524 / 2981-2983 + right-panel-family.tsx CheckpointList 16-47）：
// ① RightPanelSwitcher 按钮切换器（列内视图槽互斥切换，点哪个显哪个，激活 text-primary）
// ② RightPanelColumn=容器面板本体（=RightPanelContainer，M 命名统一 rightpanel）——
//    **容器语义（用户定稿 2026-12-03）：容器里不一定是检查点**，内容=消费端按当前窗口
//    上下文绑的 slots（RightPanelSlot[]），当前窗口该显什么就绑什么，禁绑死检查点。
// ③ 与右栏 50vw workspace 家族互斥单开协议（app-store rightPanelView 通道一份实现）
// ④ CheckpointList 标准检查点行（可选内容件：空态书签图标+提示；行=label+时间戳+msgs 数+回滚钮）
import { useEffect, type ReactNode } from 'react';
import { Bookmark } from 'lucide-react';
import { registerCommands, unregisterCommands } from '../lib/command-registry';
import type { CommandItem } from './command-menu';
import { TitlePanel } from './title-panel';
import { useAppStore } from '../store/app-store';
import { useMediaQuery } from '../hooks/use-mobile';
import { cn } from '../lib/utils';

// ── ① 按钮切换器（真源 2499-2528 逐像素）────────────────────────

export interface RightPanelSwitcherItem {
  /** 视图 id（与 RightPanelColumnView.id 对应） */
  id: string;
  /** 图标（真源 w-4 h-4，如 <Bookmark className="w-4 h-4" />） */
  icon: ReactNode;
  /** title + aria-label（真源 aria-label="切换检查点" title="检查点"） */
  title: string;
  /** 计数徽标（检查点数：text-[10px] font-medium，无则不渲染） */
  badge?: ReactNode;
}

export interface RightPanelSwitcherProps {
  items: RightPanelSwitcherItem[];
  /** 当前激活视图 id（null=全不亮） */
  activeId: string | null;
  /** 点击回调（真源语义：点激活项=收起；点其他=切过去；合并列开⇒右栏关） */
  onToggle: (id: string) => void;
  className?: string;
}

export function RightPanelSwitcher({ items, activeId, onToggle, className }: RightPanelSwitcherProps) {
  return (
    <div className={cn('flex flex-1 items-center', className)}>
      {items.map((it) => (
        <button
          key={it.id}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(it.id);
          }}
          /* 图标钮规格（design-spec §10/§七，2026-12-06 按钮归一）：命中区 ≥32px（p-2 透明
             扩展 + min-h-8），图标本体 h-3.5 w-3.5（禁放大图标），圆角 rounded-lg，徽标
             绝对定位不撑宽度——四钮尺寸永一致 */
          className={`flex min-h-8 flex-1 items-center justify-center relative rounded-lg p-2 hover:bg-muted/50 active:bg-muted transition-colors touch-manipulation ${activeId === it.id ? 'text-primary' : 'text-muted-foreground'}`}
          aria-label={`切换${it.title}`}
          title={it.title}
        >
          <span className="flex h-3.5 w-3.5 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5">{it.icon}</span>
          {it.badge != null && <span className="absolute -top-0.5 -right-0.5 text-[9px] leading-none font-medium">{it.badge}</span>}
        </button>
      ))}
    </div>
  );
}

// ── ④ 标准 CheckpointList 行样式（真源 right-panel-family.tsx 16-47 逐像素）────

export interface CheckpointItem {
  id: string;
  /** 行主文案（text-xs font-medium truncate） */
  label: string;
  /** 时间戳（Date/string/number 均可，格式化与真源同款 zh-CN 三段+毫秒） */
  timestamp: string | number | Date;
  /** 消息数（行尾 "· N msgs"） */
  messages: unknown[];
  /** 状态徽标文案（裁决/恢复等，展示层给定原样显示；空=不渲染） */
  status?: string;
}

export interface CheckpointListProps {
  checkpoints: CheckpointItem[];
  /** 回滚回调（真源 rollbackChatCheckpoint） */
  onRollback?: (id: string) => void;
  /** 批准回调（真动作端点 POST /api/checkpoints/{id}/approve；缺省不渲染钮） */
  onApprove?: (id: string) => void;
  /** 驳回回调（真动作端点 POST /api/checkpoints/{id}/reject；缺省不渲染钮） */
  onReject?: (id: string) => void;
  /** 文案覆盖（缺省=真源英文文案） */
  labels?: {
    empty?: string;
    hint?: string;
    rollback?: string;
    approve?: string;
    reject?: string;
  };
  className?: string;
}

/** 时间戳格式化（真源 34 行逐字段同款） */
function formatCheckpointTime(ts: string | number | Date): string {
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  });
}

export function CheckpointList({ checkpoints, onRollback, onApprove, onReject, labels, className }: CheckpointListProps) {
  const empty = labels?.empty ?? 'No checkpoints saved';
  const hint = labels?.hint ?? 'Click the bookmark icon on any agent message to save a checkpoint';
  const rollback = labels?.rollback ?? 'Rollback';
  const approve = labels?.approve ?? 'Approve';
  const reject = labels?.reject ?? 'Reject';
  return (
    <div className={cn('flex-1 overflow-y-auto p-3 space-y-2', className)}>
      {checkpoints.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
          <Bookmark className="w-8 h-8 mb-2 opacity-40" />
          <p className="text-xs">{empty}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{hint}</p>
        </div>
      ) : (
        checkpoints.map((cp) => (
          <div key={cp.id} className="flex items-center justify-between p-3 rounded-lg border border-border bg-card hover:bg-muted/50 transition-colors">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium truncate">{cp.label}</p>
              <p className="text-[10px] text-muted-foreground">
                {formatCheckpointTime(cp.timestamp)} · {cp.messages.length} msgs
                {cp.status ? ` · ${cp.status}` : ''}
              </p>
            </div>
            {/* 动作组（按钮规格与回滚钮同款）：批准/驳回为可选真动作回调，缺省不渲染 */}
            <div className="flex items-center gap-1.5 ml-2 shrink-0">
              {onApprove && (
                <button
                  onClick={() => onApprove(cp.id)}
                  className="flex items-center gap-1.5 min-h-8 rounded-lg border border-border bg-transparent px-3 text-sm font-medium text-foreground hover:bg-muted transition-colors whitespace-nowrap touch-manipulation"
                >
                  {approve}
                </button>
              )}
              {onReject && (
                <button
                  onClick={() => onReject(cp.id)}
                  className="flex items-center gap-1.5 min-h-8 rounded-lg border border-border bg-transparent px-3 text-sm font-medium text-foreground hover:bg-muted transition-colors whitespace-nowrap touch-manipulation"
                >
                  {reject}
                </button>
              )}
              <button
                onClick={() => onRollback?.(cp.id)}
                className="flex items-center gap-1.5 min-h-8 rounded-lg border border-border bg-transparent px-3 text-sm font-medium text-foreground hover:bg-muted transition-colors whitespace-nowrap touch-manipulation"
              >
                {rollback}
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

// ── ② 行内滑出列 RightPanelColumn（真源 2982-3001 逐像素）────────────

export interface RightPanelColumnView {
  /** 视图 id（与 RightPanelSwitcherItem.id 对应） */
  id: string;
  /** 标题行标题（真源：检查点/任务看板/群组设置/目录区） */
  title: string;
  /** 标题行图标（真源 w-3.5 h-3.5 text-primary） */
  icon?: ReactNode;
  /** 标题行计数（如 `${n} 个检查点`） */
  count?: ReactNode;
  /** 隐藏标题行（真源 hideHeader：任务看板/群组设置自带头时） */
  hideHeader?: boolean;
  /** 标题行右侧扩展位（真源：目录区的「创建目录」钮） */
  extra?: ReactNode;
  /** 切换器徽标（如检查点数） */
  badge?: ReactNode;
  /** 视图内容 */
  content: ReactNode;
}

export interface RightPanelColumnProps {
  /** 列视图集合（O：四钮切换行项由此生成——点哪个显哪个，互斥单选） */
  views: RightPanelColumnView[];
  /** 列宽（缺省 256=左栏对称，真源 width={256}） */
  width?: number;
  /** 移动端全宽 */
  fullWidth?: boolean;
  /**
   * 常驻挂件槽（2026-12-17 用户令「右面板应该有一个常驻功能就是日程」）：
   * 不随 rightPanelView 切换、不随路由/会话变化消失——容器恒在，挂件同恒在。
   * 布局槽（本件只管落位/分割线/高度约束），内容=消费端绑定的产品件（如日程面板）。
   */
  dock?: ReactNode;
}

/**
 * rightpanel 容器面板（M：命名统一 rightpanel；P 契约五件套之右列；Q：默认弹出/在场）——
 * **容器语义（用户定稿 2026-12-03）：「rightpanel 是一个容器面板，里面不一定就是检查点」**，
 * 内容=消费端按当前窗口上下文绑的 slots（views=互斥内容槽，当前窗口该显什么就绑什么）。
 * TitlePanel 行内滑出（0↔width 平移）。O：列内自含「切换行+互斥视图内容」；
 * 开/合=store rightPanelOpen（Q 缺省 true）——折叠钮只开合容器本体，不弹工作台；
 * workspace 走独立通道（workspaceOpen），只从右下角 WorkspaceButton 进出。
 * 互斥视图=rightPanelView（null=回落 slots[0]）。
 */
export function RightPanelColumn({ views, width = 256, fullWidth, dock }: RightPanelColumnProps) {
  // ── X1 自动派生命令：rightpanel 列视图（挂载即注册/卸载反注册）──
  useEffect(() => {
    const cmds: CommandItem[] = views.map((v) => ({
      id: `auto-rp-${v.id}`,
      label: `rightpanel · ${v.title}`, labelEn: `rightpanel · ${v.title}`, labelJa: `rightpanel · ${v.title}`,
      icon: v.icon ?? <Bookmark className="h-4 w-4" />,
      action: () => { setRightPanelOpen(true); setRightPanelView(v.id); },
      keywords: [v.title, 'rightpanel', '检查点列', '看板'],
      group: 'rightpanel', groupEn: 'rightpanel', groupJa: 'rightpanel',
    }));
    registerCommands('__rp__', cmds);
    return () => unregisterCommands('__rp__');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views]);
  const open = useAppStore((s) => s.rightPanelOpen);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  const rightPanelView = useAppStore((s) => s.rightPanelView);
  const setRightPanelView = useAppStore((s) => s.setRightPanelView);
  const active = views.find((v) => v.id === rightPanelView) ?? views[0];
  // V：窄视口（<lg）列=覆盖层（手机/小窗不再挤压主区——780 小窗折叠钮挤压 bug 根修），
  // 桌面（≥lg）=行内列（与 LeftPanel 镜像对称，T）。桌面像素零变化。
  const narrow = useMediaQuery('(max-width: 1023px)');

  const inner = (
    <>
      {/* O：四钮切换行（列顶部一行按钮，点哪个显哪个，互斥）——
          T：与 LeftPanel 搜索行逐项镜像（h-12 + px-2 + gap-1.5 + border-b 同款分割线） */}
      <div className="flex items-center gap-1.5 h-12 shrink-0 border-b border-border px-2">
        <RightPanelSwitcher
          items={views.map((v) => ({
            id: v.id,
            icon: v.icon ?? <Bookmark className="w-4 h-4" />,
            title: v.title,
            badge: (v as RightPanelColumnView & { badge?: ReactNode }).badge,
          }))}
          activeId={active?.id ?? null}
          onToggle={setRightPanelView}
        />
      </div>
      <TitlePanel
        open={open}
        width={width}
        fullWidth={fullWidth}
        icon={active?.icon}
        title={active?.title}
        count={active?.count}
        hideHeader={active?.hideHeader}
        extra={active?.extra}
      >
        {active?.content}
      </TitlePanel>
      {/* 常驻挂件槽（2026-12-17）：容器恒在=挂件恒在——不随视图切换/路由/会话消失。
          分割线一份由本槽提供（宿主列壳），挂件本体不自画边框。高度自管（内容件
          自设 max-h+内部滚动），列底 shrink-0 不挤压上方视图内容。 */}
      {dock ? (
        <div className="shrink-0 border-t border-border">{dock}</div>
      ) : null}
    </>
  );

  if (narrow) {
    // V：覆盖层形态——固定右缘滑出 + 遮罩点收起；收起态 translate-x-full 不占布局
    return (
      <>
        {open && (
          <div className="fixed inset-0 z-40 bg-black/40" onClick={() => setRightPanelOpen(false)} aria-hidden="true" />
        )}
        <div
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex flex-col border-l border-border bg-background shadow-2xl',
            'transition-transform duration-200 ease-linear',
            open ? 'translate-x-0' : 'translate-x-full',
          )}
          style={{ width: fullWidth ? '100vw' : 'min(280px, 85vw)' }}
          data-testid="rightpanel-column"
        >
          {inner}
        </div>
      </>
    );
  }

  return (
    <div
      className="h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-linear"
      style={{ width: open ? width : 0 }}
      data-testid="rightpanel-column"
    >
      {/* X2-5：分割线挂内层固定宽层（宽 0 时随外层 overflow-hidden 裁掉，不再与相邻 border 挤双线） */}
      <div className="flex h-full flex-col border-l border-border bg-background" style={{ width }}>
        {inner}
      </div>
    </div>
  );
}

// ── 命名统一（用户定稿 2026-12-03）：面板名/折叠钮/代码标识一律 rightpanel ──────

/** 容器内容槽：消费端按当前窗口上下文绑定（当前窗口该显什么就绑什么，不绑死检查点） */
export type RightPanelSlot = RightPanelColumnView;
export type RightPanelContainerProps = RightPanelColumnProps;
/** rightpanel 容器面板（RightPanelColumn 的契约名——命名统一 rightpanel） */
export const RightPanelContainer = RightPanelColumn;
