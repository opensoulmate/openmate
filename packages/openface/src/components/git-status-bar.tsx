'use client';
/**
 * GitStatusBar —— 整件逐字迁移（U+）：~/openmate/src/components/git-status-bar.tsx（248 行，
 * 类名/度量/交互态/空态文案逐字；i18n t() 同签名透传，缺省=zh 默认文案）。挂载位=工作区底部
 * （真源 terminal-panel.tsx 底部状态条同位）。注入缝：fetchStatus/commit（缺省=真源
 * GET {apiBase}/api/git/status / POST {apiBase}/api/git/commit 端点，Bearer token）；
 * onRunCommand=快捷 git 命令缝（真源同款回调）。
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { GitBranch, GitCommit, GitFork, FileDiff, Check, Loader2, RefreshCw } from 'lucide-react';
import { cn } from '../lib/utils';

export interface GitStatus {
  branch: string;
  modified: number;
  staged: number;
  untracked: number;
  ahead: number;
  behind: number;
  loading: boolean;
}

const ZH: Record<string, string> = {
  'git.viewChanges': '查看更改',
  'git.viewStaged': '查看已暂存',
  'git.modified': '处修改',
  'git.staged': '已暂存',
  'git.untracked': '未跟踪',
  'git.clean': '工作台干净',
  'git.refresh': '刷新',
  'git.commitPlaceholder': '提交信息...',
  'git.commit': '提交',
};

function defaultT(key: string): string {
  return ZH[key] ?? key;
}

/** 页面可见性感知轮询（真源 useVisibilityPoll 语义：隐藏暂停、回显立即跑、30s 间隔） */
function useVisibilityPoll(fn: () => void, intervalMs: number, deps: unknown[]) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    fnRef.current();
    const tick = () => { if (!document.hidden) fnRef.current(); };
    const id = setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export interface GitStatusBarProps {
  apiBase: string;
  token: string;
  /** 快捷 git 命令回调（真源 onRunCommand：status/diff/add all/push/pull 落终端） */
  onRunCommand?: (command: string) => void;
  /** 注入缝：状态拉取（缺省=真源 GET {apiBase}/api/git/status） */
  fetchStatus?: () => Promise<Omit<GitStatus, 'loading'>>;
  /** 注入缝：提交（缺省=真源 POST {apiBase}/api/git/commit） */
  commit?: (message: string) => Promise<void>;
  /** i18n 透传（真源 useTranslation().t 同签名）；缺省=中文默认文案 */
  t?: (key: string, opts?: Record<string, unknown>) => string;
  className?: string;
}

export function GitStatusBar({ apiBase, token, onRunCommand, fetchStatus: fetchProp, commit: commitProp, t: tProp, className }: GitStatusBarProps) {
  const t = tProp ?? defaultT;
  const [status, setStatus] = useState<GitStatus>({
    branch: '', modified: 0, staged: 0, untracked: 0, ahead: 0, behind: 0, loading: false,
  });
  const [commitMessage, setCommitMessage] = useState('');
  const [showCommitInput, setShowCommitInput] = useState(false);
  const [committing, setCommitting] = useState(false);

  const fetchStatus = useCallback(async () => {
    setStatus((prev) => ({ ...prev, loading: true }));
    try {
      let data: Omit<GitStatus, 'loading'>;
      if (fetchProp) {
        data = await fetchProp();
      } else {
        const res = await fetch(`${apiBase}/api/git/status`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(String(res.status));
        const j = await res.json();
        data = {
          branch: j.branch || 'main', modified: j.modified || 0, staged: j.staged || 0,
          untracked: j.untracked || 0, ahead: j.ahead || 0, behind: j.behind || 0,
        };
      }
      setStatus({ ...data, loading: false });
    } catch {
      setStatus((prev) => ({ ...prev, loading: false }));
    }
  }, [apiBase, token, fetchProp]);

  useVisibilityPoll(fetchStatus, 30000, [apiBase, token]);

  const handleGitCommand = useCallback(
    (command: string) => { onRunCommand?.(command); },
    [onRunCommand],
  );

  const handleCommit = useCallback(async () => {
    if (!commitMessage.trim()) return;
    setCommitting(true);
    try {
      if (commitProp) {
        await commitProp(commitMessage);
      } else {
        const res = await fetch(`${apiBase}/api/git/commit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ message: commitMessage }),
        });
        if (!res.ok) throw new Error(String(res.status));
      }
      setCommitMessage('');
      setShowCommitInput(false);
      fetchStatus();
    } catch {
      // ignore（真源逐字）
    }
    setCommitting(false);
  }, [apiBase, token, commitMessage, commitProp, fetchStatus]);

  return (
    <div className={cn('border-b border-border bg-[var(--color-card)]', className)} data-testid="git-status-bar">
      {/* Main status bar */}
      <div className="flex items-center gap-2 px-3 py-1.5 text-xs">
        {/* Branch name */}
        <div className="flex items-center gap-1 text-muted-foreground">
          <GitBranch className="w-3.5 h-3.5" />
          <span className="font-mono">{status.branch || '—'}</span>
        </div>

        {/* Divider */}
        <div className="w-px h-3 bg-border" />

        {/* Status indicators */}
        <div className="flex items-center gap-3">
          {status.modified > 0 && (
            <button
              onClick={() => handleGitCommand('git diff')}
              className="flex items-center gap-1 text-yellow-500 hover:text-yellow-400 transition-colors"
              title={t('git.viewChanges')}
            >
              <FileDiff className="w-3 h-3" />
              <span>{status.modified} {t('git.modified')}</span>
            </button>
          )}
          {status.staged > 0 && (
            <button
              onClick={() => handleGitCommand('git diff --staged')}
              className="flex items-center gap-1 text-green-500 hover:text-green-400 transition-colors"
              title={t('git.viewStaged')}
            >
              <Check className="w-3 h-3" />
              <span>{status.staged} {t('git.staged')}</span>
            </button>
          )}
          {status.untracked > 0 && (
            <span className="text-muted-foreground/60">
              {status.untracked} {t('git.untracked')}
            </span>
          )}
          {(status.ahead > 0 || status.behind > 0) && (
            <div className="flex items-center gap-1 text-muted-foreground/60">
              <GitFork className="w-3 h-3" />
              {status.ahead > 0 && <span>↑{status.ahead}</span>}
              {status.behind > 0 && <span>↓{status.behind}</span>}
            </div>
          )}
          {status.modified === 0 && status.staged === 0 && status.untracked === 0 && (
            <span className="text-green-500/80">{t('git.clean')}</span>
          )}
        </div>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Refresh button */}
        <button
          onClick={fetchStatus}
          disabled={status.loading}
          className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors p-1 rounded hover:bg-muted/50"
          title={t('git.refresh')}
        >
          <RefreshCw className={cn('w-3 h-3', status.loading && 'animate-spin')} />
        </button>
      </div>

      {/* Quick action buttons */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-t border-border/50">
        <button
          onClick={() => handleGitCommand('git status')}
          className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
        >
          <span>status</span>
        </button>
        <button
          onClick={() => handleGitCommand('git diff')}
          className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
        >
          <span>diff</span>
        </button>
        <button
          onClick={() => handleGitCommand('git add .')}
          className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
        >
          <span>add all</span>
        </button>
        <button
          onClick={() => setShowCommitInput(!showCommitInput)}
          className={cn(
            'flex items-center gap-1 px-2 py-1 rounded text-[11px] transition-colors',
            showCommitInput
              ? 'bg-primary/20 text-primary'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/50',
          )}
        >
          <GitCommit className="w-3 h-3" />
          <span>commit</span>
        </button>
        <button
          onClick={() => handleGitCommand('git push')}
          className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
        >
          <span>push</span>
        </button>
        <button
          onClick={() => handleGitCommand('git pull')}
          className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
        >
          <span>pull</span>
        </button>
      </div>

      {/* Commit message input */}
      {showCommitInput && (
        <div className="flex items-center gap-2 px-3 py-2 border-t border-border/50 bg-[var(--color-card)]">
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleCommit();
              }
              if (e.key === 'Escape') {
                setShowCommitInput(false);
                setCommitMessage('');
              }
            }}
            placeholder={t('git.commitPlaceholder')}
            className="flex-1 px-2 py-1 text-xs bg-muted/50 rounded border border-border/50 focus:outline-none focus:border-primary/50"
            autoFocus
          />
          <button
            onClick={handleCommit}
            disabled={!commitMessage.trim() || committing}
            className={cn(
              'flex items-center gap-1 px-2 py-1 rounded text-[11px] transition-colors',
              commitMessage.trim() && !committing
                ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                : 'bg-muted text-muted-foreground cursor-not-allowed',
            )}
          >
            {committing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Check className="w-3 h-3" />
            )}
            <span>{t('git.commit')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
