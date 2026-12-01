'use client';

import * as React from 'react';
import { PanelShell } from './panel-shell';

export interface TitlePanelProps {
  /** 是否展开（0↔width 平移动画，leftpanel 同款手感） */
  open: boolean;
  /** 移动端全宽视图（对话列隐藏时） */
  fullWidth?: boolean;
  /** 桌面端面板宽度，默认 340（任务看板同款） */
  width?: number;
  /** 标题行图标（如 <Bookmark className="w-3.5 h-3.5 text-primary" />） */
  icon?: React.ReactNode;
  title?: React.ReactNode;
  /** 标题行计数（如 "4 个任务"） */
  count?: React.ReactNode;
  /** 标题行右侧扩展位 */
  extra?: React.ReactNode;
  children?: React.ReactNode;
}

/**
 * 看板式侧栏面板（检查点/任务看板/群组管理统一壳）：
 * - 宽度 0↔width 平移展开（transition-[width] duration-200 ease-linear，leftpanel 同款）
 * - **PanelShell 同壳**（2026-11-21 检查点面板归位令）：标题行=PanelTitleRow、面色/边框=
 *   PanelShell 同一实现，与固定布局右列（RightPanel）逐像素同源；内容经 body 槽原样进
 *   （只做壳 slots，内容照旧；bodyClassName="contents" 布局零扰动，子项自管滚动=原样）
 * - border-t 上边线带 -mt-px 1px 校准：与 topbar 下边线同一像素行（高度节奏不动）
 */
export function TitlePanel({ open, fullWidth, width = 340, icon, title, count, extra, hideHeader, children }: TitlePanelProps & { hideHeader?: boolean }) {
  return (
    <aside
      className="relative flex flex-col min-h-0 overflow-hidden shrink-0 -mt-px transition-[width] duration-200 ease-linear"
      style={{ width: open ? (fullWidth ? '100%' : width) : 0 }}
    >
      {/* width 钉住：展开动画期间内容不随宽度塌缩（原样） */}
      <div className="h-full flex flex-col" style={{ width: fullWidth ? '100%' : width }}>
        <PanelShell
          /* 无 border-l：左分割线由宿主提供（rightpanel 列壳/app-shell workspace 弹出壳
             各自 border-l 单线，与 LeftPanel border-r 镜像）——内壳再画即叠出残段 */
          className="border-t border-border"
          bodyClassName="contents"
          icon={icon}
          title={title}
          count={count}
          actions={extra}
          hideHeader={hideHeader}
        >
          {children}
        </PanelShell>
      </div>
    </aside>
  );
}
