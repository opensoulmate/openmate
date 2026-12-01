'use client';
/**
 * 命令面板 CommandMenu（W3 搜索本体）——真源逐字迁移：~/openmate/src/components/command-menu.tsx
 * （388 行：CommandItem{label/labelEn/labelJa/icon/keywords/group/groupEn/groupJa/action}、
 * 分组渲染、query 过滤（label+labelEn+labelJa+keywords）、最近使用（getRecentIds/pushRecent，
 * localStorage 'openmate-cmd-recent' 真源键名不动）、selectedIndex 键盘导航（↑↓/Enter/Esc）、
 * ⌘K 开合（真源 228-237 handler）、面板/输入/列表/底栏样式逐字）。
 * 注入缝：commands: CommandItem[]——产品各自绑自己的导航/命令（openface 不写死路由）；
 * 语言字段保留（label/labelEn/labelJa 缺省回退，lang prop 取代真源 i18n.language）。
 */
import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { Command } from 'lucide-react';
import { cn } from '../lib/utils';
import { useRegistryCommands } from '../lib/command-registry';

export interface CommandItem {
  id: string;
  label: string;
  labelEn: string;
  labelJa: string;
  icon: React.ReactNode;
  action: () => void;
  keywords: string[];
  group: string;
  groupEn: string;
  groupJa: string;
}

const MAX_RECENT = 8;
const RECENT_KEY = 'openmate-cmd-recent'; // 真源键名不动（协议）

function getRecentIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  } catch { return []; }
}

function pushRecent(id: string) {
  const recent = getRecentIds().filter((r) => r !== id);
  recent.unshift(id);
  localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, MAX_RECENT)));
}

const ZH: Record<string, string> = {
  'command.recent': '最近使用',
  'command.noMatch': '没有匹配的命令',
  'command.navigate': '导航',
  'command.execute': '执行',
  'command.close': '关闭',
  'command.commandCount': '条命令',
  'command.searchCommands': '搜索页面、命令...',
};

function defaultT(key: string, fallback: string): string {
  return ZH[key] ?? fallback;
}

export interface CommandMenuProps {
  /** 显式命令集（产品绑自己的命令；与注册表合并去重 by id，显式优先）——X1：自动派生部分走注册表 */
  commands?: CommandItem[];
  /** X1 异步内容搜索缝（如会话/文件数据面）：query→附加命令项（面板 UI/键盘行为不变） */
  searchContent?: (q: string) => Promise<CommandItem[]>;
  /** 语言（缺省 zh；真源 i18n.language 同语义回退） */
  lang?: 'zh' | 'ja' | 'en';
  /** 受控开合（缺省内部态+⌘K 自管） */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 文案覆盖 */
  t?: (key: string, fallback: string) => string;
}

export function CommandMenu({ commands, searchContent, lang = 'zh', open: openProp, onOpenChange, t: tProp }: CommandMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = openProp ?? internalOpen;
  const setOpen = useCallback((v: boolean) => {
    onOpenChange?.(v);
    if (openProp === undefined) setInternalOpen(v);
  }, [onOpenChange, openProp]);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const t = tProp ?? defaultT;

  // X1：命令源=显式 commands ∪ 注册表（挂载即注册的自动派生面），按 id 去重（显式优先）
  const registry = useRegistryCommands();
  const [asyncResults, setAsyncResults] = useState<CommandItem[]>([]);
  const baseCommands = useMemo(() => {
    const seen = new Set<string>();
    const out: CommandItem[] = [];
    for (const c of [...(commands ?? []), ...registry]) {
      if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
    }
    return out;
  }, [commands, registry]);
  // X1：异步内容搜索缝（200ms 防抖，过期响应丢弃）
  const searchSeq = useRef(0);
  useEffect(() => {
    if (!searchContent || !query.trim()) { setAsyncResults([]); return; }
    const seq = ++searchSeq.current;
    const id = setTimeout(() => {
      searchContent(query.trim()).then((r) => { if (searchSeq.current === seq) setAsyncResults(r); }).catch(() => {});
    }, 200);
    return () => clearTimeout(id);
  }, [query, searchContent]);
  const allCommands = useMemo(() => {
    const seen = new Set<string>();
    const out: CommandItem[] = [];
    for (const c of [...baseCommands, ...asyncResults]) {
      if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
    }
    return out;
  }, [baseCommands, asyncResults]);

  // Get display label based on language（真源逐字）
  const getLabel = useCallback((cmd: CommandItem) => {
    if (lang === 'zh') return cmd.label;
    if (lang === 'ja') return cmd.labelJa;
    return cmd.labelEn;
  }, [lang]);

  const getGroup = useCallback((cmd: CommandItem) => {
    if (lang === 'zh') return cmd.group;
    if (lang === 'ja') return cmd.groupJa;
    return cmd.groupEn;
  }, [lang]);

  // Filter commands（真源逐字：label+labelEn+labelJa+keywords）
  const filtered = useMemo(() => {
    if (!query.trim()) return allCommands;
    const q = query.toLowerCase();
    return allCommands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.labelEn.toLowerCase().includes(q) ||
        cmd.labelJa.toLowerCase().includes(q) ||
        cmd.keywords.some((k) => k.includes(q)),
    );
  }, [query, allCommands]);

  // Build display list: recent first (when no query), then filtered（真源逐字）
  const displayList = useMemo(() => {
    if (query.trim()) return filtered;
    const recentIds = getRecentIds();
    const recentCmds = recentIds
      .map((id) => allCommands.find((c) => c.id === id))
      .filter(Boolean) as CommandItem[];
    const recentFiltered = recentCmds.filter((c) => filtered.includes(c));
    const rest = filtered.filter((c) => !recentFiltered.includes(c));
    return [...recentFiltered, ...rest];
  }, [query, filtered, allCommands]);

  // Group display list（真源逐字：无 query 时最近使用组置顶）
  const grouped = useMemo(() => {
    if (!query.trim()) {
      const recentIds = getRecentIds();
      const recentCmds = recentIds
        .map((id) => allCommands.find((c) => c.id === id))
        .filter((c): c is CommandItem => !!c && displayList.includes(c));
      const rest = displayList.filter((c) => !recentCmds.includes(c));
      const groups: Record<string, CommandItem[]> = {};
      if (recentCmds.length > 0) {
        const recentLabel = t('command.recent', 'Recent');
        groups[recentLabel] = recentCmds;
      }
      for (const cmd of rest) {
        const g = getGroup(cmd);
        (groups[g] ??= []).push(cmd);
      }
      return groups;
    }
    return displayList.reduce<Record<string, CommandItem[]>>((acc, cmd) => {
      const g = getGroup(cmd);
      (acc[g] ??= []).push(cmd);
      return acc;
    }, {});
  }, [displayList, query, allCommands, getGroup, lang]);

  // Keyboard shortcut（真源 228-237 逐字：⌘K 开合）
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen(!open);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, setOpen]);

  // Focus input when opened（真源逐字）
  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  // Scroll selected item into view（真源逐字）
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.querySelector(`[data-idx="${selectedIndex}"]`) as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const executeCommand = useCallback(
    (cmd: CommandItem) => {
      pushRecent(cmd.id);
      setOpen(false);
      cmd.action();
    },
    [setOpen],
  );

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % displayList.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => (i - 1 + displayList.length) % displayList.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = displayList[selectedIndex];
      if (cmd) executeCommand(cmd);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  if (!open) return null;

  const noResultsText = t('command.noMatch', 'No matching commands');
  const navText = t('command.navigate', 'Navigate');
  const execText = t('command.execute', 'Execute');
  const closeText = t('command.close', 'Close');
  const cmdCountText = t('command.commandCount', 'commands');
  const placeholderText = t('command.searchCommands', 'Search pages, commands...');

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center pt-[15vh]">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm"
        onClick={() => setOpen(false)}
      />

      {/* Panel */}
      <div className="relative z-50 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card shadow-2xl" data-testid="command-menu">
        {/* Input */}
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Command size={16} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholderText}
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            data-testid="command-menu-input"
          />
          <kbd className="shrink-0 select-none rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
            ESC
          </kbd>
        </div>

        {/* Command list */}
        <div ref={listRef} className="max-h-80 overflow-y-auto p-1.5">
          {displayList.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              {noResultsText}
            </div>
          ) : (
            Object.entries(grouped).map(([group, items]) => (
              <div key={group}>
                <div className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {group}
                </div>
                {items.map((cmd) => {
                  const idx = displayList.indexOf(cmd);
                  const isSelected = idx === selectedIndex;
                  return (
                    <button
                      key={cmd.id}
                      data-idx={idx}
                      onClick={() => executeCommand(cmd)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                        isSelected
                          ? 'bg-primary/12 text-primary'
                          : 'text-muted-foreground hover:bg-accent/50',
                      )}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted">
                        {cmd.icon}
                      </span>
                      <span className="flex-1 text-left">{getLabel(cmd)}</span>
                      {isSelected && (
                        <kbd className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          Enter
                        </kbd>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer（真源逐字） */}
        <div className="flex items-center justify-between border-t border-border px-4 py-2">
          <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <kbd className="rounded border border-border px-1">↑</kbd>
              <kbd className="rounded border border-border px-1">↓</kbd>
              {navText}
            </span>
            <span className="flex items-center gap-1">
              <kbd className="rounded border border-border px-1">↵</kbd>
              {execText}
            </span>
            <span className="flex items-center gap-1">
              <kbd className="rounded border border-border px-1">Esc</kbd>
              {closeText}
            </span>
          </div>
          <span className="text-[10px] text-muted-foreground">
            {displayList.length} {cmdCountText}
          </span>
        </div>
      </div>
    </div>
  );
}
