'use client';
import { useState, useMemo, type ReactNode } from 'react';
import { Search, X, MoreHorizontal, Plus, Check } from 'lucide-react';
import { cn } from '../lib/utils';

/** 统一搜索行·菜单项（页面真实筛选/视图/新建动作归位，只装真功能，禁哑按钮） */
export interface LeftPanelMenuItem {
  key: string;
  label: ReactNode;
  icon?: ReactNode;
  onClick?: () => void;
  /** 筛选类当前项：右侧打勾+高亮（对图 Teamily 高亮态） */
  selected?: boolean;
}

interface LeftPanelProps<T> {
  /** Items to display — optional when using renderContent */
  items?: T[];
  /** Custom filter function — return true to include item */
  filter?: (item: T, query: string) => boolean;
  /** Render each item */
  renderItem?: (item: T) => ReactNode;
  /** Render full content below search (replaces items list when provided) */
  renderContent?: (query: string) => ReactNode;
  /** Optional header content below search */
  header?: ReactNode;
  /** Optional empty state */
  emptyState?: ReactNode;
  /** Search placeholder text — 占位文案随页 */
  placeholder?: string;
  /** 更多菜单：页面现有筛选/视图选项归位（空=不摆按钮，禁哑按钮） */
  moreItems?: LeftPanelMenuItem[];
  /** 加号菜单：页面现有新建/添加动作归位（空=不摆按钮，禁哑按钮） */
  addItems?: LeftPanelMenuItem[];
  /** 搜索行左插槽（自定义按钮时覆盖标准更多钮，如对话页） */
  searchLeft?: ReactNode;
  /** 搜索行右插槽（自定义按钮时覆盖标准加号钮） */
  searchRight?: ReactNode;
  /** 搜索词变化回调（页面把标准搜索行接进自己的过滤逻辑，替代自造搜索框） */
  onQueryChange?: (q: string) => void;
  /** Additional className */
  className?: string;
}

/* ── 统一标准搜索行（2026-11-21 用户令）───────────────────────────────────────
 * 形态=参考图同款：[更多⋯圆钮][搜索框（胶囊）][加号+圆钮]，圆钮 h-7 w-7 rounded-full
 * 居搜索框两侧、gap-1.5、行 h-12+border-b（分割线契约不动）；圆钮/浮层几何与
 * chat-search-row 基准逐像素一致，壳层一次传导全站左栏。
 */

/** 菜单浮层（对图 Teamily：圆角浮层+细边+软阴影，行高/图标位/高亮态对图） */
function SearchMenuLayer({ open, onClose, align, children }: {
  open: boolean; onClose: () => void; align: 'left' | 'right'; children: ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className={`absolute top-full mt-1.5 z-50 min-w-[184px] rounded-xl border border-border bg-popover p-1.5 elev-2 ${align === 'left' ? 'left-0' : 'right-0'}`}>
        {children}
      </div>
    </>
  );
}

function SearchMenuItemRow({ item }: { item: LeftPanelMenuItem }) {
  return (
    <button
      onClick={() => { item.onClick?.(); }}
      className={`flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm transition-colors duration-200 ${item.selected ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted active:bg-muted/80'}`}
    >
      {item.icon ? <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center">{item.icon}</span> : null}
      <span className="flex-1 text-left">{item.label}</span>
      {item.selected && <Check className="h-4 w-4 shrink-0" />}
    </button>
  );
}

/** 更多按钮（搜索框左，圆钮⋯）→ 筛选/视图菜单 */
function SearchMoreButton({ items }: { items: LeftPanelMenuItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        aria-label="更多筛选" title="筛选分组"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      <SearchMenuLayer open={open} onClose={() => setOpen(false)} align="left">
        {items.length === 0 && <div className="px-3 py-2 text-xs text-muted-foreground">暂无可用操作</div>}
        {items.map(it => <SearchMenuItemRow key={it.key} item={{ ...it, onClick: () => { it.onClick?.(); setOpen(false); } }} />)}
      </SearchMenuLayer>
    </div>
  );
}

/** 加号按钮（搜索框右，圆钮+）→ 新建/添加菜单 */
function SearchAddButton({ items }: { items: LeftPanelMenuItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-primary hover:bg-primary/25 transition-colors"
        aria-label="更多功能" title="新建"
      >
        <Plus className="h-4 w-4" />
      </button>
      <SearchMenuLayer open={open} onClose={() => setOpen(false)} align="right">
        {items.length === 0 && <div className="px-3 py-2 text-xs text-muted-foreground">暂无可用操作</div>}
        {items.map(it => <SearchMenuItemRow key={it.key} item={{ ...it, onClick: () => { it.onClick?.(); setOpen(false); } }} />)}
      </SearchMenuLayer>
    </div>
  );
}

export function LeftPanel<T>({
  items = [],
  filter,
  renderItem,
  renderContent,
  header,
  emptyState,
  placeholder = '搜索...',
  moreItems,
  addItems,
  searchLeft,
  searchRight,
  onQueryChange,
  className,
}: LeftPanelProps<T>) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    if (!query.trim() || !filter) return items ?? [];
    return (items ?? []).filter(item => filter(item, query.trim().toLowerCase()));
  }, [items, query, filter]);

  return (
    // bg-card：LeftPanel 配色与统一面板（PanelShell/TitlePanel）完全同一套色值（2026-11-21 用户令）
    // data-slot="left-panel"：面阶覆盖层清零锚（face-tier.css 试点内透明化，样式唯一实现=face-tier）
    <div data-slot="left-panel" className={cn('flex flex-col h-full min-w-0 bg-background', className)}>
      {/* 统一标准搜索行 — h-12 + border-b：分割线与 MainHeader banner / 统一标题行同一水平线 */}
      <div className="px-2 flex items-center gap-1.5 h-12 shrink-0 border-b border-border">
        {searchLeft ?? <SearchMoreButton items={moreItems ?? []} />}
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={e => { setQuery(e.target.value); onQueryChange?.(e.target.value); }}
            placeholder={placeholder}
            className="w-full pl-8 pr-8 py-1.5 text-xs bg-muted/50 rounded-md border border-border focus:border-primary/50 focus:outline-none transition-colors"
          />
          {query && (
            <button
              onClick={() => { setQuery(''); onQueryChange?.(''); }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {searchRight ?? <SearchAddButton items={addItems ?? []} />}
      </div>

      {/* Optional header */}
      {header}

      {/* Content — renderContent or item list */}
      {renderContent ? (
        // 滚动区（真源 SidebarContent overflow-auto 同语义）：内容超出左栏高度时滚动，
        // 滚动条走全局自动隐藏 6px 样式（滚动条 chrome 一份实现在 openface styles）
        <div className="flex flex-1 flex-col min-h-0 overflow-y-auto">
          {renderContent(query.trim().toLowerCase())}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto min-h-0">
          {filtered.length > 0 ? (
            filtered.map(item => renderItem?.(item))
          ) : (
            emptyState || (
              <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <Search className="w-8 h-8 mb-2 opacity-30" />
                <p className="text-xs">无匹配结果</p>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}