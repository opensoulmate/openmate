'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';
import {
  Users, Bot, Shield, Zap, User, Trash2, Check, Edit3,
  MoreHorizontal, Plus, AtSign, Mail, Wand2, ListFilter,
} from 'lucide-react';
import { useAIGroupsStore, type AgentRole, type AIGroup } from '@/stores/ai-groups-store';
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { LeftPanel } from '@/components/left-panel';

/** 候选 agent 形状（与 store availableAgents 同构） */
type AIAgent = { agent_id?: string; name: string; role?: string; model?: string };

const ROLE_ICONS: Record<string, any> = { advisor: Shield, executor: Zap, verifier: Bot, human: User };

const AGENT_AVATAR_COLORS = [
  'bg-rose-500/20 text-rose-400', 'bg-sky-500/20 text-sky-400', 'bg-emerald-500/20 text-emerald-400',
  'bg-amber-500/20 text-amber-400', 'bg-violet-500/20 text-violet-400', 'bg-pink-500/20 text-pink-400',
  'bg-teal-500/20 text-teal-400', 'bg-orange-500/20 text-orange-400',
];

function getAgentAvatarColor(index: number) {
  return AGENT_AVATAR_COLORS[index % AGENT_AVATAR_COLORS.length];
}

/* ── Teamily 搜索行模式（2026-11-21 用户令）────────────────────────────────────
 * 搜索行 = [更多按钮][搜索框][加号]（对图 Teamily 参考截图：菜单浮层形态/行高/图标位/高亮态，
 * 配色走本主题）。更多=筛选分组菜单（六项）；加号=功能菜单（只上有真功能的）。
 * 两层理解：加号菜单=入口层、展开表单创建/取消=确认层；
 * （若本意加号取代独立创建按钮，等用户纠正——本实现两者并存，报告已注明）。
 */

type FilterKey = 'all' | 'agent' | 'unread' | 'mention' | 'personal' | 'group';

/** 更多菜单·筛选六项（Teamily 参考图 ①移动端筛选菜单：全部/智能体/未读/提及/个人/群组） */
const FILTER_ITEMS: { key: FilterKey; label: string; icon: any }[] = [
  { key: 'all', label: '全部', icon: ListFilter },
  { key: 'agent', label: '智能体', icon: Bot },
  { key: 'unread', label: '未读', icon: Mail },
  { key: 'mention', label: '提及', icon: AtSign },
  { key: 'personal', label: '个人', icon: User },
  { key: 'group', label: '群组', icon: Users },
];

/** 未读判据的已读水位（真实数据：每群最近消息 created_at vs 本机 last-seen，localStorage） */
const SEEN_KEY = 'om-ai-groups-last-seen';
function getSeenMap(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; }
}
function markSeen(gid: string) {
  try {
    const m = getSeenMap();
    m[gid] = new Date().toISOString();
    localStorage.setItem(SEEN_KEY, JSON.stringify(m));
  } catch { /* 隐私模式等，忽略 */ }
}

/** 菜单浮层（对图 Teamily：圆角浮层+细边+软阴影，行高/图标位/高亮态对图，配色走本主题） */
function GroupMenuLayer({ open, onClose, align, children }: {
  open: boolean; onClose: () => void; align: 'left' | 'right'; children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className={`absolute top-full mt-1.5 z-50 min-w-[184px] rounded-xl border border-border bg-popover p-1.5 shadow-lg ${align === 'left' ? 'left-0' : 'right-0'}`}>
        {children}
      </div>
    </>
  );
}

/** 更多按钮（搜索框左）→ 筛选分组菜单 */
function GroupMoreButton({ filterKey, onFilter }: { filterKey: FilterKey; onFilter: (k: FilterKey) => void }) {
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
      <GroupMenuLayer open={open} onClose={() => setOpen(false)} align="left">
        {FILTER_ITEMS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => { onFilter(key); setOpen(false); }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm transition-colors ${filterKey === key ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted'}`}
          >
            <Icon className="h-[22px] w-[22px] shrink-0" />
            <span className="flex-1 text-left">{label}</span>
            {filterKey === key && <Check className="h-4 w-4 shrink-0" />}
          </button>
        ))}
      </GroupMenuLayer>
    </div>
  );
}

/** 加号按钮（搜索框右）→ 功能菜单（只上有真功能的：新建群组/创建智能体） */
function GroupAddButton({ onNewGroup }: { onNewGroup: () => void }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-primary hover:bg-primary/25 transition-colors"
        aria-label="更多功能" title="新建"
      >
        <Plus className="h-4 w-4" />
      </button>
      <GroupMenuLayer open={open} onClose={() => setOpen(false)} align="right">
        {/* 入口层：新建群组 → 向下展开建组表单（群组成员/描述/参与成员+创建/取消钮=确认层） */}
        <button
          onClick={() => { onNewGroup(); setOpen(false); }}
          className="flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm text-foreground hover:bg-muted transition-colors"
        >
          <Users className="h-[22px] w-[22px] shrink-0" />
          <span className="flex-1 text-left">新建群组</span>
        </button>
        {/* 创建智能体 → 现有 agent 管理/注册真入口（设置·Agent 管理，原 /agents 页） */}
        <button
          onClick={() => { setOpen(false); router.push('/settings#agentManage'); }}
          className="flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm text-foreground hover:bg-muted transition-colors"
        >
          <Wand2 className="h-[22px] w-[22px] shrink-0" />
          <span className="flex-1 text-left">创建智能体</span>
        </button>
        {/* 添加联系人=好友功能已立项未动工：菜单项先不上（报告注明"随好友项目上线"），禁哑按钮 */}
      </GroupMenuLayer>
    </div>
  );
}

/* ── 群组左栏·创建区组件（命名跟视觉位置/职责一致，2026-11-21 用户令）───────── */

/** 创建按钮（常驻搜索框下）：收起态=展开建组表单；展开态=提交创建（确认层） */
function GroupCreateButton({ expanded, loading, onClick }: { expanded: boolean; loading: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onClick}
      disabled={loading}
      aria-label="创建"
      title={expanded ? t('aiGroups.create') : '展开建组表单'}
      className="flex-1 px-2.5 py-1.5 bg-primary text-primary-foreground rounded text-xs hover:bg-primary/90 disabled:opacity-50"
    >
      {loading ? t('aiGroups.creating') : t('aiGroups.create')}
    </button>
  );
}

/** 取消按钮（常驻搜索框下）：收起建组表单回默认态（按字面语义=收起，不删已填内容） */
function GroupCancelButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onClick}
      aria-label="取消"
      className="px-2.5 py-1.5 bg-muted border border-border rounded text-xs hover:bg-accent"
    >
      {t('aiGroups.cancel')}
    </button>
  );
}

/** 参与成员列表（建组表单第三区块）：勾选入组 + 已选成员可指派角色 */
function GroupMemberPicker({
  availableAgents,
  newMembers,
  onToggle,
  onSetRole,
}: {
  availableAgents: AIAgent[];
  newMembers: { agent_id?: string; name: string; role: string }[];
  onToggle: (a: AIAgent) => void;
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

export function AIGroupsSidebar() {
  const { t } = useTranslation();

  // 建组表单常驻后无人触发拉取——挂载即拉候选 agent（否则"接入的 Agent 加载中"卡死）
  useEffect(() => {
    useAIGroupsStore.getState().fetchAvailableAgents();
  }, []);

  const groups = useAIGroupsStore((s) => s.groups);
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const showCreate = useAIGroupsStore((s) => s.showCreate);
  const setShowCreate = useAIGroupsStore((s) => s.setShowCreate);
  const newName = useAIGroupsStore((s) => s.newName);
  const setNewName = useAIGroupsStore((s) => s.setNewName);
  const newDesc = useAIGroupsStore((s) => s.newDesc);
  const setNewDesc = useAIGroupsStore((s) => s.setNewDesc);
  const editingGroupId = useAIGroupsStore((s) => s.editingGroupId);
  const setEditingGroupId = useAIGroupsStore((s) => s.setEditingGroupId);
  const editingName = useAIGroupsStore((s) => s.editingName);
  const setEditingName = useAIGroupsStore((s) => s.setEditingName);
  const loading = useAIGroupsStore((s) => s.loading);
  const selectGroup = useAIGroupsStore((s) => s.selectGroup);
  const createGroup = useAIGroupsStore((s) => s.createGroup);
  const availableAgents = useAIGroupsStore((s) => s.availableAgents);
  const newMembers = useAIGroupsStore((s) => s.newMembers);
  const toggleNewMember = useAIGroupsStore((s) => s.toggleNewMember);
  const setMemberRole = useAIGroupsStore((s) => s.setMemberRole);
  const deleteGroup = useAIGroupsStore((s) => s.deleteGroup);
  const renameGroup = useAIGroupsStore((s) => s.renameGroup);

  /* ── 筛选六项：真实过滤器（诚实映射，禁发明）──────────────────────────────
   * 全部=不过滤；智能体=含智能体成员（role≠human）；未读=最近消息晚于本机已读水位
   * （真实数据：/messages 最新 created_at vs localStorage last-seen，选中群组即记水位）；
   * 提及=无 @提及数据源（消息接口无 target/mention 字段）——诚实空态，不做假筛选；
   * 个人=单成员群组（1对1 形态，agents≤1）；群组=多成员群组（agents>1）。
   */
  const [filterKey, setFilterKey] = useState<FilterKey>('all');
  const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (filterKey !== 'unread') return;
    let alive = true;
    (async () => {
      const seen = getSeenMap();
      const next = new Set<string>();
      await Promise.all((groups || []).map(async (g) => {
        try {
          const token = getToken();
          const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${g.id}/messages?limit=5`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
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
  }, [filterKey, groups]);

  const categoryMatch = (g: AIGroup): boolean => {
    const agents = g.agents || [];
    switch (filterKey) {
      case 'all': return true;
      case 'agent': return agents.some((a) => a.role !== 'human');
      case 'unread': return unreadIds.has(g.id);
      case 'mention': return false; // 无 @提及数据源——诚实空态，不转假筛选
      case 'personal': return agents.length <= 1;
      case 'group': return agents.length > 1;
    }
  };

  return (
    <LeftPanel
      // 类目筛选在 items 侧做（LeftPanel 空查询时跳过 filter()，壳契约不动）
      items={(groups || []).filter(categoryMatch)}
      filter={(group, q) => group.name.toLowerCase().includes(q) || (group.description || '').toLowerCase().includes(q)}
      placeholder={t("aiGroups.searchPlaceholder") || "搜索群组..."}
      searchLeft={<GroupMoreButton filterKey={filterKey} onFilter={setFilterKey} />}
      searchRight={<GroupAddButton onNewGroup={() => setShowCreate(true)} />}
      header={
        // 交互重排（2026-11-21 用户令）：搜索框下=创建+取消两钮（确认层）；其余默认隐藏，
        // 点「创建」/加号菜单「新建群组」自按钮下方向下弹出建组表单（群组成员名称/描述/参与成员列表）
        <div className="px-2 pb-2">
          {/* 创建/取消 两按钮：紧贴搜索框下 */}
          <div className="flex gap-1.5 px-2 py-2">
            <GroupCreateButton
              expanded={showCreate}
              loading={loading}
              onClick={() => (showCreate ? createGroup() : setShowCreate(true))}
            />
            <GroupCancelButton onClick={() => setShowCreate(false)} />
          </div>

          {/* 建组表单：默认隐藏，点「创建」/加号「新建群组」向下弹出（三区块） */}
          {showCreate && (
            <div className="space-y-2 p-2 rounded-lg bg-muted/50 mb-2">
              {/* 群组成员（名称） */}
              <input value={newName} onChange={e => setNewName(e.target.value)} placeholder={t("aiGroups.groupNamePlaceholder")}
                className="w-full px-2.5 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50" />
              {/* 描述 */}
              <input value={newDesc} onChange={e => setNewDesc(e.target.value)} placeholder={t("aiGroups.descriptionOptional")}
                className="w-full px-2.5 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50" />
              {/* 参与成员列表——创建群组即选人（用户拍板：建组必须能选择参与的 agent） */}
              <GroupMemberPicker
                availableAgents={availableAgents}
                newMembers={newMembers}
                onToggle={toggleNewMember}
                onSetRole={setMemberRole}
              />
            </div>
          )}
        </div>
      }
      renderItem={(group) => (
        <div key={group.id}
          className={`group px-3 py-2.5 cursor-pointer hover:bg-muted/80 transition-colors border-b border-border/30 ${selectedGroup?.id === group.id ? 'bg-primary/12 text-primary' : ''}`}
          onClick={() => { markSeen(group.id); selectGroup(group); }}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
                <Users className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                {editingGroupId === group.id ? (
                  <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                    <input value={editingName} onChange={e => setEditingName(e.target.value)}
                      className="w-full px-1.5 py-0.5 bg-background border border-border rounded text-xs focus:outline-none"
                      onKeyDown={e => { if (e.key === 'Enter') renameGroup(group.id); if (e.key === 'Escape') setEditingGroupId(null); }}
                      autoFocus />
                    <button onClick={() => renameGroup(group.id)} className="p-0.5 rounded hover:bg-muted"><Check className="w-3 h-3 text-primary" /></button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <span className="text-xs lg:text-sm font-medium truncate">{group.name}</span>
                    <button className="lg:opacity-0 lg:group-hover:opacity-100 p-1 lg:p-0.5 rounded hover:bg-muted/50 touch-manipulation transition-opacity"
                      onClick={e => { e.stopPropagation(); setEditingGroupId(group.id); setEditingName(group.name); }}>
                      <Edit3 className="w-3 h-3 lg:w-2.5 lg:h-2.5 text-muted-foreground" />
                    </button>
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground truncate">
                  {group.description || t('aiGroups.agentCount', { count: group.agents?.length || 0 })}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <div className="flex -space-x-1.5 mr-1">
                {(group.agents || []).slice(0, 3).map((a, i) => {
                  const Icon = ROLE_ICONS[a.role] || Bot;
                  return <div key={i} className={`w-5 h-5 rounded-full flex items-center justify-center border border-card ${getAgentAvatarColor(i)}`}><Icon className="w-2.5 h-2.5" /></div>;
                })}
              </div>
              <button className="lg:opacity-0 lg:group-hover:opacity-100 p-1 lg:p-0.5 rounded hover:bg-red-500/10 text-red-500 touch-manipulation transition-opacity"
                onClick={(e) => deleteGroup(group.id, e)} title={t("aiGroups.delete")}>
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      )}
      emptyState={
        filterKey === 'mention' ? (
          // 提及：无 @提及数据源（消息接口无 target/mention 字段）——如实空态，不转假筛选
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground px-4 text-center">
            <AtSign className="w-8 h-8 mb-2 opacity-40" />
            <p className="text-xs">无 @提及数据源（消息接口无提及字段），未提供假筛选</p>
          </div>
        ) : filterKey === 'unread' ? (
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
            <Mail className="w-8 h-8 mb-2 opacity-40" />
            <p className="text-xs">暂无未读（按最近消息与本机已读水位判据）</p>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
            <Users className="w-8 h-8 mb-2 opacity-40" />
            <p className="text-xs">{t("aiGroups.noGroups")}</p>
          </div>
        )
      }
    />
  );
}
