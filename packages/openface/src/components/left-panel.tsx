'use client';
import { useState, useMemo, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '../lib/utils';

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
  /** Search placeholder text */
  placeholder?: string;
  /** 搜索行左插槽（Teamily 搜索行模式：更多按钮等，只做壳 slots） */
  searchLeft?: ReactNode;
  /** 搜索行右插槽（Teamily 搜索行模式：加号按钮等，只做壳 slots） */
  searchRight?: ReactNode;
  /** Additional className */
  className?: string;
}

export function LeftPanel<T>({
  items = [],
  filter,
  renderItem,
  renderContent,
  header,
  emptyState,
  placeholder = '搜索...',
  searchLeft,
  searchRight,
  className,
}: LeftPanelProps<T>) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    if (!query.trim() || !filter) return items ?? [];
    return (items ?? []).filter(item => filter(item, query.trim().toLowerCase()));
  }, [items, query, filter]);

  return (
    // bg-card：LeftPanel 配色与统一面板（PanelShell/BoardPanel）完全同一套色值（2026-11-21 用户令）
    <div className={cn('flex flex-col h-full min-w-0 bg-background', className)}>
      {/* Search bar — h-12 + border-b：分割线与 MainHeader banner / 统一标题行同一水平线 */}
      <div className="px-2 flex items-center gap-1.5 h-12 shrink-0 border-b border-border">
        {searchLeft}
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={placeholder}
            className="w-full pl-8 pr-8 py-1.5 text-xs bg-muted/50 rounded-md border border-border focus:outline-none focus:border-primary/50 transition-colors"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {searchRight}
      </div>

      {/* Optional header */}
      {header}

      {/* Content — renderContent or item list */}
      {renderContent ? (
        renderContent(query.trim().toLowerCase())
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
