'use client';

// PanelShell — OpenFace 统一面板壳（只做壳 slots，内容照旧）。
// 统一契约（2026-11-21 用户令「统一布局，openface 的固定布局」+ 48px 高度节奏）：
//   - 面板标题行一律 h-12 + border-b border-border（与 LeftPanel 搜索行、MainHeader banner
//     同一水平线的分割线，跨面板连成一线 y=96）；
//   - 标题行 token 与看板式面板（BoardPanel）逐像素同源：icon 14px / 标题 text-xs font-medium /
//     次签与计数 text-[10px] text-muted-foreground / 右侧 actions 槽 + 关闭钮 h-6 w-6；
//   - 面板面色统一 bg-card、边框统一 border-border（与 LeftPanel 同一套色值）；
//   - 内容区=纯滚动槽（children 原样进，不强加内边距——内边距归内容）。

import { type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib/utils';

export interface PanelShellProps {
  /** 标题行图标槽（壳统一按 14px 渲染） */
  icon?: ReactNode;
  /** 标题 */
  title?: ReactNode;
  /** 次签（标题右侧弱化说明） */
  subtitle?: ReactNode;
  /** 计数/徽标（弱化文本） */
  count?: ReactNode;
  /** 标题行右侧扩展槽（操作按钮等） */
  actions?: ReactNode;
  /** 关闭回调（传入即渲染关闭钮） */
  onClose?: () => void;
  /** 关闭钮 aria-label */
  closeTitle?: string;
  /** 标题行下分割线（默认 true=既有面板既有线；false=新加面板不带线） */
  titleDivider?: boolean;
  /** 藏标题行（2026-11-23 用户令「群组设置 这行删掉」——内容直出） */
  hideHeader?: boolean;
  /** 内容槽 */
  children?: ReactNode;
  /** 根容器附加类 */
  className?: string;
  /** 内容区附加类（滚动行为等） */
  bodyClassName?: string;
}

/** 统一标题行（BoardPanel / RightPanel 同一实现，相同 UI 共用同一组件） */
export function PanelTitleRow({
  icon,
  title,
  subtitle,
  count,
  actions,
  onClose,
  closeTitle,
  divider = true,
}: Pick<PanelShellProps, 'icon' | 'title' | 'subtitle' | 'count' | 'actions' | 'onClose' | 'closeTitle'> & { divider?: boolean }) {
  return (
    // divider：仅保留既有面板的分割线（搜索会话框下方一条=同水平线族）；新加面板标题行不带线（用户令：新加分割线全删）
    <div className={cn('flex h-12 shrink-0 items-center gap-1.5 px-3', divider && 'border-b border-border')}>
      {icon && (
        <span className="flex shrink-0 items-center text-primary [&>svg]:h-3.5 [&>svg]:w-3.5">
          {icon}
        </span>
      )}
      {title != null && <span className="truncate text-xs font-medium">{title}</span>}
      {subtitle != null && (
        <span className="truncate text-[10px] text-muted-foreground">{subtitle}</span>
      )}
      {count != null && (
        <span className="shrink-0 text-[10px] text-muted-foreground">{count}</span>
      )}
      <div className="flex-1" />
      {actions}
      {onClose && (
        <button
          onClick={onClose}
          aria-label={closeTitle || '关闭'}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** 统一面板壳：标题行 + 内容槽 */
export function PanelShell({
  icon,
  title,
  subtitle,
  count,
  actions,
  onClose,
  closeTitle,
  titleDivider,
  hideHeader,
  children,
  className,
  bodyClassName,
}: PanelShellProps) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-background', className)}>
      {!hideHeader && <PanelTitleRow
        icon={icon}
        title={title}
        subtitle={subtitle}
        count={count}
        actions={actions}
        onClose={onClose}
        closeTitle={closeTitle}
        divider={titleDivider}
      />}
      <div className={cn('min-h-0 flex-1 overflow-y-auto', bodyClassName)}>{children}</div>
    </div>
  );
}
