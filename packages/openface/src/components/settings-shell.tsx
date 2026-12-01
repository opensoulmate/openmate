'use client';
/**
 * 设置容器/骨架（标准件）——面包屑 + 分区，产品设置页绑内容不重写布局。
 * 结构：root=分区列表（icon+标题+描述 卡行）；分区视图=section.content 原样渲染
 * （内容自带面包屑时用 breadcrumb 联动，如主题选择器「设置 › 外观 › 主题」）。
 * 配合 AppShell settingsPage 槽：齿轮点击→设置视图→分区→返回（面包屑可回退）。
 */
import { useState, useEffect, type ReactNode } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { cn } from '../lib/utils';

export interface SettingsSectionNode {
  /** 分区 id */
  id: string;
  /** 分区标题（如 外观） */
  title: string;
  /** 分区图标 */
  icon?: ReactNode;
  /** 分区描述（root 列表行） */
  description?: string;
  /** 分区内容（进区后渲染；自带面包屑时接 breadcrumb 联动） */
  content: ReactNode;
  /** 内容自带面包屑时隐藏容器面包屑（如主题选择器「设置 › 外观 › 主题」） */
  hideBreadcrumb?: boolean;
}

export interface SettingsShellProps {
  /** 设置根标题（缺省 设置） */
  title?: string;
  /** 分区集合 */
  sections: SettingsSectionNode[];
  /** 受控当前分区（缺省内部状态；null=root 分区列表） */
  activeSectionId?: string | null;
  /** 分区切换回调（受控联动） */
  onSectionChange?: (id: string | null) => void;
  /** 关闭设置（右上 X；AppShell 设置视图收起） */
  onClose?: () => void;
  /** 菜单装配位：'inline'=本组件渲染分区卡列表（单栏用）；'external'=菜单在外部装配
   *  （如 AppShell settingsNav→LeftPanel），主区永不渲染菜单、无选中回落首个分区内容 */
  menuMode?: 'inline' | 'external';
  className?: string;
}

export function SettingsShell({
  title = '设置',
  sections,
  activeSectionId,
  onSectionChange,
  onClose,
  menuMode = 'inline',
  className,
}: SettingsShellProps) {
  const [internalId, setInternalId] = useState<string | null>(null);
  const current = activeSectionId !== undefined ? activeSectionId : internalId;
  const setCurrent = (id: string | null) => {
    if (onSectionChange) onSectionChange(id);
    else setInternalId(id);
  };
  // external 菜单装配位：主区永不渲染分区菜单，无选中回落首个分区内容
  const section = sections.find((s) => s.id === current) ?? (menuMode === 'external' ? sections[0] ?? null : null);

  // X1 事件桥：命令面板『设置 › X』（AppShell 自动派生命令）→ 开设置+切分区落点
  useEffect(() => {
    const h = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id && sections.some((s) => s.id === id)) setCurrent(id);
    };
    window.addEventListener('openface-settings-section', h);
    return () => window.removeEventListener('openface-settings-section', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections]);

  return (
    <div className={cn('mx-auto w-full max-w-5xl px-8 py-6', className)}>
      {/* 顶行：面包屑/标题 + 关闭钮 */}
      <div className="flex items-center justify-between gap-4">
        {section ? (
          section.hideBreadcrumb ? (
            <div />
          ) : (
            <div className="flex items-center gap-1.5 text-[12.5px]">
              <button className="transition-colors hover:opacity-80" style={{ color: '#8c8c8c' }} onClick={() => setCurrent(null)}>
                {title}
              </button>
              <span style={{ color: '#666' }}>›</span>
              <span style={{ color: '#d0d0d0' }}>{section.title}</span>
            </div>
          )
        ) : (
          <h1 className="text-[21px] font-bold leading-tight text-foreground">{title}</h1>
        )}
        {/* X 关闭钮：hideBreadcrumb 视图（如主题页自带面包屑）不再多加一个关闭钮（用户令） */}
        {onClose && !section?.hideBreadcrumb && (
          <button
            onClick={onClose}
            aria-label="关闭设置"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {section ? (
        <div className="mt-4">{section.content}</div>
      ) : (
        /* root：分区列表 */
        <div className="mt-4 space-y-2">
          {sections.map((s) => (
            <button
              key={s.id}
              onClick={() => setCurrent(s.id)}
              className="flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-muted/50"
            >
              {s.icon && (
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">{s.icon}</div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{s.title}</div>
                {s.description && <div className="mt-0.5 text-xs text-muted-foreground truncate">{s.description}</div>}
              </div>
              <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
