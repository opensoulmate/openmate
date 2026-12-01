'use client';
/**
 * 工作区浏览器（当前工作目录查看器）—— 真源逐像素：~/openmate/src/app/(app)/
 * workspace/workspace-client.tsx（334 行本体：面包屑/返回/错误条/加载/空态/
 * 平铺文件列表/创建目录 Dialog + om-workspace-create 事件），chrome 全量沉
 * openface 一份实现，产品只绑 IO 与文案：
 * - IO 注入缝（WorkspacePanel executeCommand 同思路）：listDir / executeCommand
 *   缺省走真源端点 GET {apiBase}/api/dir?path=… 与 POST {apiBase}/api/execute；
 *   demo 等消费方注入假文件系统/桩即可全交互。
 * - i18n：t 同真源 useTranslation().t 签名，缺省=中文默认文案（可覆盖）。
 * - onOpenFile：真源文件行不可点（disabled）；给回调即解锁文件点击（demo 预览接线）。
 * 消费面（真源三处）：chat-client 目录区列（bare）/ right-panel-family cwd 视图（bare）/
 * workspace 整页（非 bare=标题动作行版）。契约：openmate 的 WorkspaceClient 后续
 * 应变薄为本件的绑定（listDir/executeCommand 绑 getApiBaseUrl 端点 + t 绑 i18n）。
 */
import { useState, useEffect, useCallback, type ReactNode } from 'react';
import {
  FolderOpen,
  FileText,
  ChevronRight,
  RefreshCw,
  ArrowLeft,
  Loader2,
  AlertCircle,
  FolderPlus,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { Dialog } from './dialog';

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: string | number;
}

/** 真源 formatBytes 逐字 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

/** 真源 formatTime 逐字（相对时间文案，interpolation 同 {{var}} 口径） */
export function formatTime(
  modified: string | number,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  const d = typeof modified === 'number' ? new Date(modified * 1000) : new Date(modified);
  if (isNaN(d.getTime())) return '-';
  const diff = Date.now() - d.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t('workspace.justNow');
  if (minutes < 60) return t('workspace.minutesAgo', { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('workspace.hoursAgo', { hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t('workspace.daysAgo', { days });
  return d.toLocaleDateString();
}

/** 默认中文文案（真源 locales/zh.json workspace.* 逐字；t 传入即覆盖） */
const ZH: Record<string, string> = {
  'workspace.back': '返回',
  'workspace.loading': '加载中...',
  'workspace.emptyDir': '目录为空',
  'workspace.createDir': '创建目录',
  'workspace.createDirDesc': '输入目录名称',
  'workspace.dirName': '目录名称',
  'workspace.newFolder': '新建文件夹',
  'workspace.createAction': '创建',
  'workspace.create': '创建目录',
  'workspace.refresh': '刷新',
  'workspace.justNow': '刚刚',
  'workspace.minutesAgo': '{{minutes}} 分钟前',
  'workspace.hoursAgo': '{{hours}} 小时前',
  'workspace.daysAgo': '{{days}} 天前',
  'common.cancel': '取消',
};

function defaultT(key: string, opts?: Record<string, unknown>): string {
  let s = ZH[key] ?? key;
  if (opts) for (const [k, v] of Object.entries(opts)) s = s.replace(`{{${k}}}`, String(v));
  return s;
}

export interface WorkspaceBrowserProps {
  /** 目录区列模式（真源 bare）：去标题动作行/紧身内距，内容直接进 TitlePanel */
  bare?: boolean;
  /** 非 bare 模式标题（真源 title="工作区"） */
  title?: string;
  /** 非 bare 模式隐藏「创建目录」钮（真源 hideCreate） */
  hideCreate?: boolean;
  /** API 基址（真源 getApiBaseUrl() 由消费方绑）；注入 listDir/executeCommand 时可不传 */
  apiBase?: string;
  /** 注入缝①：列目录（缺省=真源 GET {apiBase}/api/dir?path=… 映射+目录优先排序） */
  listDir?: (path: string) => Promise<DirEntry[]>;
  /** 注入缝②：执行命令（缺省=真源 POST {apiBase}/api/execute {cmd, cwd}）；创建目录走它 */
  executeCommand?: (cmd: string, cwd?: string) => Promise<{ output: string; exit_code: number }>;
  /** i18n 透传（真源 useTranslation().t 同签名）；缺省=中文默认文案 */
  t?: (key: string, opts?: Record<string, unknown>) => string;
  /** 文件行点击（真源文件行 disabled 不可点；给回调即解锁——demo 文件预览接线） */
  onOpenFile?: (entry: DirEntry) => void;
  className?: string;
}

export function WorkspaceBrowser({
  bare,
  title = '工作台',
  hideCreate,
  apiBase = '',
  listDir: listDirProp,
  executeCommand: execProp,
  t: tProp,
  onOpenFile,
  className,
}: WorkspaceBrowserProps) {
  const t = tProp ?? defaultT;
  const [currentPath, setCurrentPath] = useState('~');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showMkdir, setShowMkdir] = useState(false);
  // 目录区列的「创建目录」钮在 TitlePanel 标题行（真源用户令 2026-11-22），经事件唤起本对话框
  useEffect(() => {
    const h = () => setShowMkdir(true);
    window.addEventListener('om-workspace-create', h);
    return () => window.removeEventListener('om-workspace-create', h);
  }, []);
  const [mkdirName, setMkdirName] = useState('');
  const [mkdirLoading, setMkdirLoading] = useState(false);

  // ── IO（缺省=真源 /api/dir + /api/execute 端点；注入缝可换假文件系统/桩）──
  const fetchDir = useCallback(
    async (path: string) => {
      setLoading(true);
      setError(null);
      try {
        let data: DirEntry[];
        if (listDirProp) {
          data = await listDirProp(path);
        } else {
          const res = await fetch(`${apiBase}/api/dir?path=${encodeURIComponent(path)}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = await res.json();
          // API returns {path, entries[]} — map to our interface（真源映射逐字）
          const raw = Array.isArray(json) ? json : (json.entries || []);
          data = raw.map((e: any) => ({
            name: e.name,
            path: e.path,
            is_dir: e.is_dir ?? e.type === 'directory',
            size: e.size ?? 0,
            modified: e.modified ?? '',
          }));
        }
        // Sort: directories first, then files, alphabetically（真源排序逐字）
        data.sort((a, b) => {
          if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        setEntries(data);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'Unknown error');
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [apiBase, listDirProp],
  );

  useEffect(() => {
    fetchDir(currentPath);
  }, [currentPath, fetchDir]);

  const handleNavigate = (entry: DirEntry) => {
    if (entry.is_dir) {
      setCurrentPath(entry.path);
    }
  };

  const handleBreadcrumbClick = (segmentPath: string) => {
    setCurrentPath(segmentPath);
  };

  const handleBack = () => {
    if (currentPath === '~') return;
    const isAbs = currentPath.startsWith('/');
    const parts = currentPath.split('/').filter(Boolean);
    if (parts.length <= 1) {
      setCurrentPath('~');
    } else {
      parts.pop();
      // 绝对路径必须还原标题斜杠——join 丢“/”会把 /home/climbing 打成 home/climbing（相对）→ /api/dir 报错
      setCurrentPath((isAbs ? '/' : '') + parts.join('/'));
    }
  };

  const handleMkdir = async () => {
    const name = mkdirName.trim();
    if (!name) return;
    setMkdirLoading(true);
    try {
      const fullPath = currentPath === '~' ? `~/${name}` : `${currentPath}/${name}`;
      const executeCommand =
        execProp ??
        (async (cmd: string, cwd?: string) => {
          const res = await fetch(`${apiBase}/api/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cmd, cwd }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return { output: '', exit_code: 0 };
        });
      await executeCommand(`mkdir -p ${fullPath}`, '~');
      setShowMkdir(false);
      setMkdirName('');
      fetchDir(currentPath);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to create directory');
    } finally {
      setMkdirLoading(false);
    }
  };

  // Build breadcrumb segments（真源逐字：绝对口径 built 从首段起建）
  const breadcrumbs = (): { label: string; path: string }[] => {
    if (currentPath === '~') return [{ label: '~', path: '~' }];
    const isAbs = currentPath.startsWith('/');
    const parts = currentPath.split('/').filter(Boolean);
    const result: { label: string; path: string }[] = [{ label: '~', path: '~' }];
    let built = isAbs ? `/${parts[0]}` : parts[0];
    for (let i = 1; i < parts.length; i++) {
      built += `/${parts[i]}`;
      result.push({ label: parts[i], path: built });
    }
    return result;
  };

  // bare=目录区列（真源用户令 2026-11-22）：不要标题行/刷新行，内容直接进 TitlePanel；
  // 整页消费走非 bare 保持原样
  const inner: ReactNode = (
    <div className={cn('flex h-full min-w-0 flex-1 flex-col', className)}>
      {/* Breadcrumb */}
      <div className="mt-3 flex items-center gap-1 text-sm overflow-x-auto">
        {breadcrumbs().map((crumb, i, arr) => (
          <span key={crumb.path} className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => handleBreadcrumbClick(crumb.path)}
              className={cn(
                'px-1.5 py-0.5 rounded text-xs hover:bg-accent transition-colors',
                i === arr.length - 1
                  ? 'text-foreground font-medium'
                  : 'text-muted-foreground',
              )}
            >
              {crumb.label}
            </button>
            {i < arr.length - 1 && (
              <ChevronRight size={12} className="text-muted-foreground" />
            )}
          </span>
        ))}
      </div>

      {/* Content */}
      <div className={`flex-1 overflow-auto ${bare ? 'px-2 py-2' : 'px-2 lg:px-4 md:px-3 lg:px-6 py-4 md:py-3 lg:py-6'}`}>
        {/* Back button */}
        {currentPath !== '~' && (
          <button
            onClick={handleBack}
            className="mb-3 flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft size={14} />
            {t('workspace.back')}
          </button>
        )}

        {/* Error */}
        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2 lg:px-4 py-3 text-xs text-destructive">
            <AlertCircle size={14} />
            {error}
          </div>
        )}

        {/* Loading */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-muted-foreground" />
            <p className="mt-3 text-xs text-muted-foreground">
              {t('workspace.loading')}
            </p>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-muted">
              <FolderOpen size={28} className="text-muted-foreground" />
            </div>
            <h3 className="mt-4 text-sm font-medium text-foreground">
              {t('workspace.emptyDir')}
            </h3>
          </div>
        ) : (
          <div className="py-1">
            {/* 文件列表=资源管理器平铺列表（真源用户令「为什么非要用表格」：去表格化——图标+名+大小一行式，无框无表头） */}
            {entries.map((entry) => (
              <button
                key={entry.path}
                onClick={() => (entry.is_dir ? handleNavigate(entry) : onOpenFile?.(entry))}
                disabled={!entry.is_dir && !onOpenFile}
                className={cn(
                  'flex w-full items-center gap-2.5 px-2 py-1.5 rounded-md text-sm transition-colors duration-200 active:bg-accent/70',
                  entry.is_dir
                    ? 'hover:bg-accent cursor-pointer'
                    : onOpenFile
                      ? 'hover:bg-accent cursor-pointer'
                      : 'cursor-default',
                )}
              >
                {entry.is_dir ? (
                  <FolderOpen size={16} className="shrink-0 text-primary" />
                ) : (
                  <FileText size={16} className="shrink-0 text-muted-foreground" />
                )}
                <span className="truncate flex-1 min-w-0 text-left text-foreground">
                  {entry.name}
                </span>
                {!entry.is_dir && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatBytes(entry.size)}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Mkdir Dialog */}
      <Dialog
        open={showMkdir}
        onClose={() => { setShowMkdir(false); setMkdirName(''); }}
        title={t('workspace.createDir')}
        description={t('workspace.createDirDesc')}
        footer={
          <>
            <button
              onClick={() => { setShowMkdir(false); setMkdirName(''); }}
              className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleMkdir}
              disabled={!mkdirName.trim() || mkdirLoading}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {mkdirLoading ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                t('workspace.createAction')
              )}
            </button>
          </>
        }
      >
        <div>
          <label className="mb-1.5 block text-xs font-medium text-foreground">
            {t('workspace.dirName')}
          </label>
          <input
            type="text"
            value={mkdirName}
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleMkdir()}
            placeholder={t('workspace.newFolder')}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            autoFocus
          />
        </div>
      </Dialog>
    </div>
  );
  if (bare) return inner;
  return (
    // 整页消费（真源 PageLayout 槽位语义）：标题行=MainHeader banner 由页面装配，
    // 此处出动作行（创建目录 + 刷新）+ 内容
    <div className={cn('flex h-full min-w-0 flex-1 flex-col', className)}>
      <div className="flex items-center gap-2 flex-wrap px-2 lg:px-4 py-2">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <div className="flex-1" />
        {!hideCreate && (
          <button onClick={() => setShowMkdir(true)} className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent transition-colors">
            <FolderPlus size={14} />
            {t('workspace.create')}
          </button>
        )}
        <button onClick={() => fetchDir(currentPath)} disabled={loading} className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent transition-colors disabled:opacity-50">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          {t('workspace.refresh')}
        </button>
      </div>
      {inner}
    </div>
  );
}
