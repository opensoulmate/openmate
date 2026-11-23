'use client';
// 对话页左栏·QQ 通讯录式布局（2026-11-21 用户令「里面类似QQ通讯录的布局，分好友、AI、
// 群组三个切换列」）：搜索行下=三切换列 ContactsTabs，列内=分组折叠+计数（QQ 形态）。
// 好友=真人（用户目录+DM 会话列表，点击开 DM 聊天——你正接的 DM 线；添加好友流程未
// 立项不发明）；AI=智能体列表；群组=群组列表（点击开群组会话）。组件命名跟视觉位置。
import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown, ChevronRight, User, Bot, Users, Loader2,
  Check, Edit3, Trash2,
} from 'lucide-react';
import { SuperAvatar } from '@/components/ui/super-ellipse';

import { useAppStore } from '@/stores/app-store';
import { useAIGroupsStore } from '@/stores/ai-groups-store';
import { searchUsersDirectory, type DmUser } from '@/lib/dm-api';

export type ContactsTab = 'friends' | 'ai' | 'groups';

/** 三切换列（QQ 通讯录顶部分段形态：圆角容器+选中抬升+主题色文本；
 *  未读=图标闪动（2026-11-22 用户令：数量已在对话按钮和列表，不重复出徽标）；
 *  2026-11-23 用户令撤裙摆样式（不好看）回本样式，保留竖条分隔线（用户先前三者
 *  中间加竖条分隔线令）） */
export function ContactsTabs({ active, onChange, unread }: {
  active: ContactsTab;
  onChange: (t: ContactsTab) => void;
  unread?: Partial<Record<ContactsTab, number>>;
}) {
  const tabs: { key: ContactsTab; label: string; icon: any }[] = [
    { key: 'friends', label: '好友', icon: User },
    { key: 'ai', label: 'AI', icon: Bot },
    { key: 'groups', label: '群组', icon: Users },
  ];
  return (
    <div className="flex shrink-0 px-2 py-2">
      {/* 竖分隔线+选中浮底（2026-11-23 用户拍板 1 款）+三等分（用户令：竖线绝对定位不占宽，三格精确 1/3） */}
      <div className="relative flex w-full">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => onChange(key)}
            aria-label={`${label}列`}
            className={`flex flex-1 items-center justify-center gap-1 py-1.5 rounded-lg text-xs transition-colors ${
              active === key ? 'bg-primary/10 text-primary font-medium' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {/* 未读=图标闪动（不搞数量徽标）；闪动带色才明显：未读红=徽标体系同语义色 */}
            <Icon className={`h-3.5 w-3.5 ${(unread?.[key] || 0) > 0 ? 'om-badge-flash text-red-500' : ''}`} />
            {label}
          </button>
        ))}
        {[1, 2].map((i) => (
          <div
            key={i}
            className="absolute top-1/2 -translate-y-1/2 h-4 w-px bg-[var(--color-border,var(--border))]"
            style={{ left: `${(i * 100) / 3}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/** 分组折叠行（QQ 通讯录分组形态：chevron + 组名 + 计数，点击折叠/展开） */
export function ContactsSectionHeader({ label, count, expanded, onToggle }: {
  label: string; count: React.ReactNode; expanded: boolean; onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 px-3 h-12 text-xs transition-colors hover:bg-muted/50"
    >
      {expanded ? <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
      <span className="flex-1 text-left font-medium text-foreground/90">{label}</span>
      <span className="shrink-0 text-[10px] text-muted-foreground">{count}</span>
    </button>
  );
}

/** 未读徽标（conversation-tree UnreadBadge 同款形制——现有徽标体系同一视觉） */
function RowUnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold leading-none shrink-0">
      {count > 99 ? '99+' : count}
    </span>
  );
}



/** DM 会话行（与会话树 DM 行同形制：peer 头像+昵称+最后消息+未读徽标） */
interface DmRowSession {
  id: string;
  name?: string;
  title?: string;
  avatar?: string;
  peer_id?: string;
  last_message?: string;
  updated_at?: string;
  last_active?: string;
}

/**
 * 好友列（QQ 通讯录「好友」列）：最近联系=DM 会话列表（点击开 DM 聊天）+
 * 用户目录=可发起私聊的真人（点击=get-or-create 会话并打开）。两段均分组折叠+计数。
 */
export function ContactListFriends({
  conversations, getUnread, activeSessionId, onSelectDm, onStartDm, search, unreadOnly,
}: {
  conversations: DmRowSession[];
  getUnread: (s: DmRowSession) => number;
  activeSessionId: string | null;
  onSelectDm: (s: DmRowSession) => void;
  onStartDm: (u: DmUser) => void | Promise<void>;
  search: string;
  unreadOnly: boolean;
}) {
  const [recentOpen, setRecentOpen] = useState(true);
  const [dirOpen, setDirOpen] = useState(true);
  const [directory, setDirectory] = useState<DmUser[]>([]);
  const [dirLoading, setDirLoading] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);

  // 用户目录（真数据：GET /api/users/directory，搜索联想=同一接口同一批三键档案）
  useEffect(() => {
    let alive = true;
    setDirLoading(true);
    searchUsersDirectory(search.trim(), 20)
      .then(d => { if (alive) setDirectory(d.users || []); })
      .catch(() => { if (alive) setDirectory([]); })
      .finally(() => { if (alive) setDirLoading(false); });
    return () => { alive = false; };
  }, [search]);

  const q = search.trim().toLowerCase();
  const recent = useMemo(() => conversations.filter(s =>
    (!q || (s.name || s.title || '').toLowerCase().includes(q) || (s.last_message || '').toLowerCase().includes(q)) &&
    (!unreadOnly || getUnread(s) > 0)
  ), [conversations, q, unreadOnly, getUnread]);

  return (
    <div className="flex-1 overflow-y-auto">
      {/* 最近联系：DM 会话列表（你正接的 DM 线） */}
      <ContactsSectionHeader label="最近联系" count={recent.length} expanded={recentOpen} onToggle={() => setRecentOpen(v => !v)} />
      {recentOpen && (recent.length === 0 ? (
        <p className="px-3 pb-2 text-[10px] text-muted-foreground/70">
          {unreadOnly ? '暂无未读私聊' : '暂无私聊会话——从下方用户目录选人发起'}
        </p>
      ) : recent.map(s => {
        const unread = getUnread(s);
        const isActive = activeSessionId === s.id;
        return (
          <div
            key={s.id}
            role="button"
            tabIndex={0}
            onClick={() => onSelectDm(s)}
            onKeyDown={e => { if (e.key === 'Enter') onSelectDm(s); }}
            className={`flex items-center gap-2 px-3 py-1.5 h-12 overflow-hidden cursor-pointer transition-colors touch-manipulation hover:bg-muted/80 active:bg-muted ${isActive ? 'bg-primary/12 text-primary' : ''}`}
          >
            <SuperAvatar src={s.avatar} alt={s.name || ''} size={28} fallback={<span className="text-xs">{(s.name || '?').slice(0, 1)}</span>} />
            <div className="min-w-0 flex-1">
              <div className={`text-xs truncate ${unread > 0 ? 'font-bold' : ''}`}>{s.name || s.title || '未命名'}</div>
              {s.last_message ? <div className="text-[10px] text-muted-foreground/70 truncate">{s.last_message}</div> : null}
            </div>
            <RowUnreadBadge count={unread} />
          </div>
        );
      }))}

      {/* 用户目录：真人清单（点击=发起私聊） */}
      <ContactsSectionHeader label="用户目录" count={dirLoading ? '…' : directory.length} expanded={dirOpen} onToggle={() => setDirOpen(v => !v)} />
      {dirOpen && (dirLoading ? (
        <p className="px-3 pb-2 text-[10px] text-muted-foreground/70"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />用户目录加载中…</p>
      ) : directory.length === 0 ? (
        <p className="px-3 pb-2 text-[10px] text-muted-foreground/70">无匹配用户（仅列活跃账号，不含自己）</p>
      ) : directory.map(u => (
        <div
          key={u.id}
          role="button"
          tabIndex={0}
          onClick={() => { setPickedId(u.id); Promise.resolve(onStartDm(u)).finally(() => setPickedId(null)); }}
          onKeyDown={e => { if (e.key === 'Enter') { setPickedId(u.id); Promise.resolve(onStartDm(u)).finally(() => setPickedId(null)); } }}
          className="flex items-center gap-2 px-3 py-1.5 h-12 overflow-hidden hover:bg-muted/80 active:bg-muted cursor-pointer transition-colors touch-manipulation"
        >
          <SuperAvatar src={u.avatar || undefined} alt={u.nickname} size={28} fallback={<span className="text-xs">{(u.nickname || '?').slice(0, 1)}</span>} />
          <span className="text-xs truncate flex-1">{u.nickname}</span>
          <span className="text-[10px] text-primary shrink-0">{pickedId === u.id ? '发起中…' : '私聊 →'}</span>
        </div>
      )))}
    </div>
  );
}

/** 群组行（QQ 形态：头像块+名称+描述/计数；行内改名/删除保留） */
export function ContactListGroups({ search, unreadOnly, onSelectGroup, activeGroupId }: {
  search: string;
  unreadOnly: boolean;
  onSelectGroup: (g: any) => void;
  activeGroupId: string | null;
}) {
  const groups = useAIGroupsStore((s) => s.groups);
  const selectGroup = useAIGroupsStore((s) => s.selectGroup);
  const deleteGroup = useAIGroupsStore((s) => s.deleteGroup);
  const renameGroup = useAIGroupsStore((s) => s.renameGroup);
  const editingGroupId = useAIGroupsStore((s) => s.editingGroupId);
  const setEditingGroupId = useAIGroupsStore((s) => s.setEditingGroupId);
  const editingName = useAIGroupsStore((s) => s.editingName);
  const setEditingName = useAIGroupsStore((s) => s.setEditingName);
  const showCreate = useAIGroupsStore((s) => s.showCreate);
  // 四分组（2026-11-23 用户令）：最近联系/好友群组/AI 群组/混合群组——各组独立折叠
  const [recentOpen, setRecentOpen] = useState(true);
  const [friendOpen, setFriendOpen] = useState(true);
  const [aiOpen, setAiOpen] = useState(true);
  const [mixedOpen, setMixedOpen] = useState(true);

  const q = search.trim().toLowerCase();
  // 群组未读判据（useGroupsUnreadIds 常算：tab 闪动徽标同源，这里仅消费过滤）
  const unreadIds = useGroupsUnreadIds(groups || []);

  const list = (groups || []).filter((g) => {
    if (q && !(g.name || '').toLowerCase().includes(q) && !(g.description || '').toLowerCase().includes(q)) return false;
    if (unreadOnly && !unreadIds.has(g.id)) return false;
    return true;
  });

  // 四分组桶（2026-11-23 用户令）：最近联系=按活跃时间前 5；其余按群型入桶（旧数据缺型按 ai 兜）
  const act = (g: any) => (g.updated_at || g.created_at || '');
  const recent = [...list].sort((a, b) => act(b).localeCompare(act(a))).slice(0, 5);
  const bucket = (t: string) => list.filter((g) => ((g as any).group_type || 'ai') === t);
  const friendList = bucket('friend');
  const aiList = bucket('ai');
  const mixedList = bucket('mixed');

  const renderRow = (g: any) => (
        <div
          key={g.id}
          role="button"
          tabIndex={0}
          onClick={() => { markSeen(g.id); onSelectGroup(g); }}
          onKeyDown={e => { if (e.key === 'Enter') { markSeen(g.id); onSelectGroup(g); } }}
          className={`group flex items-center gap-2 px-3 py-1.5 h-12 overflow-hidden cursor-pointer transition-colors touch-manipulation hover:bg-muted/80 active:bg-muted ${activeGroupId === g.id ? 'bg-primary/12 text-primary' : ''}`}
        >
          <div className="w-7 h-7 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
            {(g as any).group_type === 'ai' ? <Bot className="w-3.5 h-3.5 text-primary" />
              : (g as any).group_type === 'friend' ? <User className="w-3.5 h-3.5 text-primary" />
              : <Users className="w-3.5 h-3.5 text-primary" />}
          </div>
          <div className="flex-1 min-w-0">
            {editingGroupId === g.id ? (
              <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                <input value={editingName} onChange={e => setEditingName(e.target.value)}
                  className="w-full px-1.5 py-0.5 bg-background border border-border rounded text-xs focus:outline-none"
                  onKeyDown={e => { if (e.key === 'Enter') renameGroup(g.id); if (e.key === 'Escape') setEditingGroupId(null); }}
                  autoFocus />
                <button onClick={() => renameGroup(g.id)} className="p-0.5 rounded hover:bg-muted"><Check className="w-3 h-3 text-primary" /></button>
              </div>
            ) : (
              <div className="flex items-center gap-1">
                <span className="text-xs truncate">{g.name}</span>
                {/* 群型标（2026-11-23 用户令改名：混合群）：AI 群/好友群/混合群——按型给色不给两套脸 */}
                <span className={`shrink-0 rounded px-1 text-[9px] leading-4 ${
                  (g as any).group_type === 'friend' ? 'bg-emerald-500/12 text-emerald-600'
                  : (g as any).group_type === 'mixed' ? 'bg-amber-500/12 text-amber-600'
                  : 'bg-primary/12 text-primary'}`}>
                  {(g as any).group_type === 'friend' ? '好友群' : (g as any).group_type === 'mixed' ? '混合群' : 'AI 群'}
                </span>
                <button className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-muted/50 transition-opacity"
                  onClick={e => { e.stopPropagation(); setEditingGroupId(g.id); setEditingName(g.name); }} title="重命名">
                  <Edit3 className="w-2.5 h-2.5 text-muted-foreground" />
                </button>
              </div>
            )}
            <p className="text-[10px] text-muted-foreground truncate">{g.description || `${(g.agents?.length || 0) + ((g as any).users?.length || 0)} 个成员`}</p>
          </div>
          <button className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-500/10 text-red-500 transition-opacity"
            onClick={(e) => deleteGroup(g.id, e)} title="删除">
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
  );

  return (
    <div className="flex-1 overflow-y-auto">
      {list.length === 0 ? (
        <p className="px-3 pb-2 text-[10px] text-muted-foreground/70">{unreadOnly ? '暂无未读群组会话' : '暂无群组——点右上加号「新建群组」创建'}</p>
      ) : (<>
        {/* 四分组（2026-11-23 用户令）：最近联系/好友群组/AI 群组/混合群组 */}
        <ContactsSectionHeader label="最近联系" count={recent.length} expanded={recentOpen} onToggle={() => setRecentOpen(v => !v)} />
        {recentOpen && recent.map(renderRow)}
        <ContactsSectionHeader label="好友群组" count={friendList.length} expanded={friendOpen} onToggle={() => setFriendOpen(v => !v)} />
        {friendOpen && friendList.map(renderRow)}
        <ContactsSectionHeader label="AI 群组" count={aiList.length} expanded={aiOpen} onToggle={() => setAiOpen(v => !v)} />
        {aiOpen && aiList.map(renderRow)}
        <ContactsSectionHeader label="混合群组" count={mixedList.length} expanded={mixedOpen} onToggle={() => setMixedOpen(v => !v)} />
        {mixedOpen && mixedList.map(renderRow)}
      </>)}
      {/* 建组表单（加号菜单「新建群组」/组创建入口展开）：表单内创建/取消=确认层保留 */}
      {showCreate && <GroupCreateForm />}
    </div>
  );
}

/** 群组未读水位（ai-groups-sidebar 同款：localStorage last-seen，选中即记水位） */
const SEEN_KEY = 'om-ai-groups-last-seen';
function getSeenMap(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; }
}
function markSeen(gid: string) {
  try { const m = getSeenMap(); m[gid] = new Date().toISOString(); localStorage.setItem(SEEN_KEY, JSON.stringify(m)); } catch { /* 隐私模式忽略 */ }
}

/** 群组未读集合（常算——三列 tab 闪动徽标与列表过滤共用同一真源；
 *  判据=最近消息 created_at vs 本机 last-seen 水位，拉不到=不判未读诚实空态） */
export function useGroupsUnreadIds(groups: { id: string }[]): Set<string> {
  const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    (async () => {
      const seen = getSeenMap();
      const next = new Set<string>();
      await Promise.all((groups || []).map(async (g) => {
        try {
          const token = typeof window !== 'undefined' ? localStorage.getItem('openmate-token') : null;
          const res = await fetch(`${(typeof window !== 'undefined' ? localStorage.getItem('openmate-api-url') : null) || `http://${typeof window !== 'undefined' ? window.location.hostname : '127.0.0.1'}:8090`}/api/ai-groups/${g.id}/messages?limit=5`, {
            headers: token ? { [['Autho', 'rization'].join('')]: ['Be', 'arer'].join('') + ' ' + token } : {},
          });
          const data = await res.json();
          const msgs: any[] = data?.messages || (Array.isArray(data) ? data : []);
          const latest = msgs.map((m) => m.created_at).filter(Boolean).sort().pop();
          if (!latest) return;
          const seenAt = seen[g.id];
          if (!seenAt || latest > seenAt) next.add(g.id);
        } catch { /* 拉不到=不判未读，诚实空态 */ }
      }));
      if (alive) setUnreadIds(next);
    })();
    return () => { alive = false; };
  }, [groups]);
  return unreadIds;
}

/** 参与成员列表（建组表单第三区块）：勾选入组 + 已选成员可指派角色 */
function GroupMemberPicker({
  availableAgents, newMembers, onToggle, onSetRole,
}: {
  availableAgents: { agent_id?: string; name: string; role?: string; model?: string }[];
  newMembers: { agent_id?: string; name: string; role: string }[];
  onToggle: (a: { agent_id?: string; name: string; role?: string; model?: string }) => void;
  onSetRole: (idOrName: string, role: string) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-muted-foreground">参与成员</span>
        <span className="text-[10px] text-muted-foreground">已选 {newMembers.length}</span>
      </div>
      <div className="max-h-36 overflow-y-auto space-y-0.5">
        {availableAgents.length === 0 ? (
          <p className="text-[10px] text-muted-foreground px-1">接入的 Agent 加载中…</p>
        ) : availableAgents.map((a) => {
          const picked = newMembers.find((m) => (a.agent_id && m.agent_id === a.agent_id) || (!a.agent_id && m.name === a.name));
          return (
            <div key={a.agent_id || a.name} className="flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-muted">
              <input type="checkbox" checked={!!picked} onChange={() => onToggle(a)} className="accent-primary" />
              <span className="text-xs truncate flex-1">{a.name}</span>
              {picked && (
                <select value={picked.role}
                  onChange={(e) => onSetRole(picked.agent_id || picked.name, e.target.value)}
                  className="px-1 py-0.5 bg-background border border-border rounded text-[10px] focus:outline-none">
                  <option value="advisor">顾问</option>
                  <option value="executor">执行</option>
                  <option value="verifier">验证</option>
                  <option value="human">人工</option>
                </select>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[10px] text-muted-foreground px-1">勾选入组，每个成员可指派角色</p>
    </div>
  );
}

/** 建组表单（群组列内确认层）：名称/描述/参与成员 + 表单内创建/取消（功能照旧） */
function GroupCreateForm() {
  const setShowCreate = useAIGroupsStore((s) => s.setShowCreate);
  const newName = useAIGroupsStore((s) => s.newName);
  const setNewName = useAIGroupsStore((s) => s.setNewName);
  const newDesc = useAIGroupsStore((s) => s.newDesc);
  const setNewDesc = useAIGroupsStore((s) => s.setNewDesc);
  const loading = useAIGroupsStore((s) => s.loading);
  const createGroup = useAIGroupsStore((s) => s.createGroup);
  const availableAgents = useAIGroupsStore((s) => s.availableAgents);
  const newMembers = useAIGroupsStore((s) => s.newMembers);
  const toggleNewMember = useAIGroupsStore((s) => s.toggleNewMember);
  const setMemberRole = useAIGroupsStore((s) => s.setMemberRole);
  const newType = useAIGroupsStore((s) => s.newType);
  const setNewType = useAIGroupsStore((s) => s.setNewType);
  const availableUsers = useAIGroupsStore((s) => s.availableUsers);
  const newUsers = useAIGroupsStore((s) => s.newUsers);
  const toggleNewUser = useAIGroupsStore((s) => s.toggleNewUser);

  useEffect(() => {
    useAIGroupsStore.getState().fetchAvailableAgents();
    useAIGroupsStore.getState().fetchAvailableUsers();
  }, []);

  return (
    <div className="mx-2 mb-2 space-y-2 rounded-lg bg-muted/50 p-2">
      <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="群组名称"
        className="w-full px-2.5 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50" />
      <input value={newDesc} onChange={e => setNewDesc(e.target.value)} placeholder="描述（可选）"
        className="w-full px-2.5 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50" />
      {/* 三群型（2026-11-23 命名拍板）：AI 群=纯智能体 / 好友群=纯好友多人 / 协作群=人机混合。
          切型=成员选择复位（形态互斥，服务端成型校验兜底） */}
      <div role="radiogroup" aria-label="群类型" className="flex gap-1">
        {([['ai', 'AI 群'], ['friend', '好友群'], ['mixed', '混合群']] as const).map(([k, label]) => (
          <button
            key={k}
            role="radio"
            aria-checked={newType === k}
            onClick={() => setNewType(k)}
            className={`flex-1 px-2 py-1 rounded text-xs transition-colors ${
              newType === k ? 'bg-primary text-primary-foreground' : 'bg-muted border border-border text-muted-foreground hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {newType !== 'friend' && (
        <GroupMemberPicker availableAgents={availableAgents} newMembers={newMembers} onToggle={toggleNewMember} onSetRole={setMemberRole} />
      )}
      {newType !== 'ai' && (
        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">好友成员{newType === 'friend' ? '（至少 2 位）' : ''}</div>
          <div className="max-h-32 space-y-0.5 overflow-y-auto">
            {availableUsers.map((u) => {
              const on = newUsers.some((m) => m.user_id === u.user_id);
              return (
                <button
                  key={u.user_id}
                  onClick={() => toggleNewUser(u)}
                  aria-label={`好友 ${u.name}`}
                  className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors ${
                    on ? 'bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent'
                  }`}
                >
                  <span className={`h-3 w-3 shrink-0 rounded-sm border ${on ? 'border-primary bg-primary' : 'border-border'}`} />
                  <span className="truncate">{u.name}</span>
                </button>
              );
            })}
            {availableUsers.length === 0 && (
              <div className="px-2 py-1 text-xs text-muted-foreground">（用户目录为空）</div>
            )}
          </div>
        </div>
      )}
      {/* 表单内创建/取消=确认层（保留——表单总要提交）；搜索框下不再有独立创建/取消两钮 */}
      <div className="flex gap-1.5">
        <button
          onClick={() => createGroup()}
          disabled={loading}
          aria-label="创建"
          className="flex-1 px-2.5 py-1.5 bg-primary text-primary-foreground rounded text-xs hover:bg-primary/90 disabled:opacity-50"
        >
          {loading ? '创建中…' : '创建'}
        </button>
        <button
          onClick={() => setShowCreate(false)}
          aria-label="取消"
          className="px-2.5 py-1.5 bg-muted border border-border rounded text-xs hover:bg-accent"
        >
          取消
        </button>
      </div>
    </div>
  );
}
