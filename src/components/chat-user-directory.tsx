'use client';
import { useEffect, useState } from 'react';
import { UserSearch, Loader2 } from 'lucide-react';
import { SuperAvatar } from '@/components/ui/super-ellipse';
import { searchUsersDirectory, type DmUser } from '@/lib/dm-api';

/**
 * 搜索框下的用户目录联想区（发起私聊入口）：GET /api/users/directory 搜索联想——
 * 输入即按昵称/用户名联想（id/昵称/头像 三键最小化），选人 get-or-create 私聊会话。
 * 组件命名跟视觉位置：ChatUserDirectory（搜索框正下方的联想列表）。
 */
export function ChatUserDirectory({
  query,
  onStartDm,
}: {
  /** 左栏搜索框当前查询（空=不联想，不打扰会话列表） */
  query: string;
  /** 选人后回调：app-shell 建会话→刷新树→打开聊天窗 */
  onStartDm: (user: DmUser) => void | Promise<void>;
}) {
  const [users, setUsers] = useState<DmUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);

  useEffect(() => {
    const q = (query || '').trim();
    if (!q) {
      setUsers([]);
      return;
    }
    let alive = true;
    setLoading(true);
    // 轻防抖：联想跟随输入
    const timer = setTimeout(() => {
      searchUsersDirectory(q, 5)
        .then(d => { if (alive) setUsers(d.users || []); })
        .catch(() => { if (alive) setUsers([]); }) // 目录不可用=不联想，不假转
        .finally(() => { if (alive) setLoading(false); });
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [query]);

  if (!(query || '').trim()) return null;

  return (
    <div className="shrink-0 border-b border-border">
      <div className="px-3 pt-2 pb-1 flex items-center gap-1.5">
        <UserSearch className="w-3 h-3 text-muted-foreground" />
        <span className="text-[10px] text-muted-foreground">用户目录 · 发起私聊</span>
        {loading && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
      </div>
      {users.length === 0 && !loading && (
        <p className="px-3 pb-2 text-[10px] text-muted-foreground/70">无匹配用户（仅列活跃账号，不含自己）</p>
      )}
      {users.map(u => (
        <div
          key={u.id}
          role="button"
          tabIndex={0}
          onClick={() => { setPickedId(u.id); Promise.resolve(onStartDm(u)).finally(() => setPickedId(null)); }}
          onKeyDown={e => { if (e.key === 'Enter') { setPickedId(u.id); Promise.resolve(onStartDm(u)).finally(() => setPickedId(null)); } }}
          className="flex items-center gap-2 px-3 py-2 hover:bg-muted/80 active:bg-muted cursor-pointer transition-colors touch-manipulation"
        >
          <SuperAvatar src={u.avatar || undefined} alt={u.nickname} size={20} fallback={<span className="text-xs">{(u.nickname || '?').slice(0, 1)}</span>} />
          <span className="text-xs truncate flex-1">{u.nickname}</span>
          <span className="text-[10px] text-primary shrink-0">{pickedId === u.id ? '发起中…' : '私聊 →'}</span>
        </div>
      ))}
    </div>
  );
}
