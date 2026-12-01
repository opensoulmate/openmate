'use client';
// ⚠ 命名辨析（M 统一命名）：本文件的 RightPanel=面板表单件（PanelShell 表单/详情面板），
//   **≠ rightpanel 列**（检查点列=rightpanel-column.tsx，布局右列常驻区）。概念勿混。
import { useState, type ReactNode } from 'react';
import { PanelShell } from './panel-shell';

// ── Types ────────────────────────────────────────────────────────

export interface RightPanelItem {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
}

export interface RightPanelSection {
  title: string;
  items: RightPanelItem[];
  actions?: ReactNode;
}

export interface RightPanelProps {
  /** Title displayed at top */
  title: string;
  /** Subtitle/description */
  subtitle?: string;
  /** Icon displayed in header */
  icon?: ReactNode;
  /** Badge/label */
  badge?: string;
  /** Sections to display */
  sections?: RightPanelSection[];
  /** Custom content (overrides sections) */
  children?: ReactNode;
  /** Close handler */
  onClose?: () => void;
  /** Additional header actions */
  headerActions?: ReactNode;
  /** Additional class names */
  className?: string;
}

// ── Main Component ───────────────────────────────────────────────

/**
 * RightPanel — 右侧详情面板（统一面板壳 PanelShell 的右列形态）。
 * 2026-11-21 归位：废弃自成一派的头部（p-3 大头+双行标题），改用统一标题行
 * （h-12 + 同一分割线 + TitlePanel 同源 token）；内容原样经 children/sections 渲染。
 */
export function RightPanel({
  title,
  subtitle,
  icon,
  badge,
  sections,
  children,
  onClose,
  headerActions,
  className,
}: RightPanelProps) {
  return (
    <PanelShell
      icon={icon}
      title={title}
      subtitle={subtitle}
      count={badge}
      actions={headerActions}
      onClose={onClose}
      closeTitle="关闭"
      className={className}
    >
      {children ?? (
        <div className="space-y-4 p-3 lg:p-4">
          {sections?.map((section, idx) => (
            <div key={idx} className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  {section.title}
                </h3>
                {section.actions}
              </div>
              <div className="space-y-1.5">
                {section.items.map((item, itemIdx) => (
                  <div
                    key={itemIdx}
                    className="flex items-start gap-2 p-2 rounded-lg bg-muted/30 hover:bg-muted/50 transition-colors"
                  >
                    {item.icon && (
                      <span className="text-muted-foreground shrink-0 mt-0.5">
                        {item.icon}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] text-muted-foreground">{item.label}</div>
                      <div className="text-sm truncate">{item.value}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </PanelShell>
  );
}

// ── Hook for managing detail panel state ─────────────────────────

export function useRightPanel() {
  const [detailItem, setRightPanelItem] = useState<{
    id: string;
    type: string;
    data: any;
  } | null>(null);

  const openDetail = (id: string, type: string, data: any) => {
    setRightPanelItem({ id, type, data });
  };

  const closeDetail = () => {
    setRightPanelItem(null);
  };

  return {
    detailItem,
    openDetail,
    closeDetail,
    isOpen: detailItem !== null,
  };
}
