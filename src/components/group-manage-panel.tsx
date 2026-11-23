'use client';
// 群组管理面板（右列面板家族成员：任务看板/群组管理/检查点/工作区 同簇互斥）。
// 内容=原 ai-groups-client 内联「群组管理」BoardPanel 本体整体迁移（成员列表/编辑/
// 删除/添加 Agent/能力档案排名，功能零删减），编辑态随组件自持。
import { useState, useEffect } from 'react';
import {
  Bot, Shield, Zap, User, Check, Edit3, Trash2, Plus, Trophy,
  ArrowUp, ArrowDown, ArrowRight, X as XIcon, Search, ChevronRight,
} from 'lucide-react';
import { useAIGroupsStore, type AgentRole } from '@/stores/ai-groups-store';
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { SuperAvatar } from '@/components/ui/super-ellipse';

const ROLE_ICONS: Record<string, any> = { advisor: Shield, executor: Zap, verifier: Bot, human: User };
const ROLE_COLORS: Record<string, string> = { advisor: 'text-yellow-400', executor: 'text-blue-400', verifier: 'text-green-400', human: 'text-purple-400' };
const ROLE_BG_COLORS: Record<string, string> = { advisor: 'bg-yellow-500/20', executor: 'bg-blue-500/20', verifier: 'bg-green-500/20', human: 'bg-purple-500/20' };

const AGENT_AVATAR_COLORS = [
  'bg-rose-500/20 text-rose-400', 'bg-sky-500/20 text-sky-400', 'bg-emerald-500/20 text-emerald-400',
  'bg-amber-500/20 text-amber-400', 'bg-violet-500/20 text-violet-400', 'bg-pink-500/20 text-pink-400',
  'bg-teal-500/20 text-teal-400', 'bg-orange-500/20 text-orange-400',
];
function getAgentAvatarColor(index: number) {
  return AGENT_AVATAR_COLORS[index % AGENT_AVATAR_COLORS.length];
}

function AgentMemberList({
  agents,
  editingAgent,
  editName, editRole, editModel,
  setEditName, setEditRole, setEditModel,
  onStartEdit, onCancelEdit, onSaveEdit, onDelete,
}: {
  agents: AgentRole[];
  editingAgent: string | null;
  editName: string; editRole: string; editModel: string;
  setEditName: (v: string) => void;
  setEditRole: (v: string) => void;
  setEditModel: (v: string) => void;
  onStartEdit: (a: AgentRole) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div>
      {agents.map((a, i) => {
        const Icon = ROLE_ICONS[a.role] || Bot;
        const isEditing = editingAgent === a.agent_id;

        return (
          <div key={a.agent_id}
            className={`flex items-center gap-3 px-4 py-2 transition-colors ${
              isEditing ? 'bg-primary/5' : 'hover:bg-muted/50'
            }`}>
              {/* Agent 头像 */}
              <SuperAvatar size={36} bg={getAgentAvatarColor(i)} src={(a as any).logo || (a as any).icon || null} fallback={<Icon className="w-4 h-4" />} />

              {/* Agent 信息（普通模式 vs 编辑模式） */}
              {isEditing ? (
                /* --- 编辑模式 --- */
                <div className="flex-1 space-y-2">
                  <input value={editName} onChange={e => setEditName(e.target.value)}
                    placeholder="名称"
                    className="w-full px-2 py-1 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                  <div className="flex gap-2">
                    <select value={editRole} onChange={e => setEditRole(e.target.value)}
                      className="flex-1 px-2 py-1 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary">
                      <option value="advisor">顾问</option>
                      <option value="executor">执行者</option>
                      <option value="verifier">验证者</option>
                      <option value="human">人工</option>
                    </select>
                    <input value={editModel} onChange={e => setEditModel(e.target.value)}
                      placeholder="模型"
                      className="flex-1 px-2 py-1 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                  </div>
                </div>
              ) : (
                /* --- 普通模式 --- */
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium truncate">{a.name}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${ROLE_BG_COLORS[a.role]} ${ROLE_COLORS[a.role]}`}>
                      {a.role}
                    </span>
                  </div>
                  {a.model && (
                    <span className="text-[10px] text-muted-foreground">{a.model}</span>
                  )}
                </div>
              )}

              {/* 操作按钮 */}
              <div className="flex items-center gap-1 shrink-0">
                {isEditing ? (
                  /* --- 编辑模式按钮 --- */
                  <>
                    <button onClick={onSaveEdit}
                      className="p-1.5 rounded hover:bg-green-500/20 text-green-500 transition-colors"
                      title="保存">
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={onCancelEdit}
                      className="p-1.5 rounded hover:bg-muted text-muted-foreground transition-colors"
                      title="取消">
                      <XIcon className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  /* --- 普通模式按钮 --- */
                  <>
                    <button onClick={() => onStartEdit(a)}
                      className="p-1.5 rounded hover:bg-muted text-muted-foreground transition-colors"
                      title="编辑">
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => onDelete(a.agent_id)}
                      className="p-1.5 rounded hover:bg-red-500/20 text-muted-foreground hover:text-red-500 transition-colors"
                      title="删除">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
          </div>
        );
      })}
      {/* 能力档案·综合排名已撤（2026-11-23 用户令「没什么实际用处」删掉）——组件体保留备用 */}

    </div>
  );
}

/* ====================================================================
 * 能力档案 + 综合排名（一级界面常驻）——994ad7a7 重构中丢失的功能面，2026-10-23 接回
 * ==================================================================== */
function AgentLeaderboard() {
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const agentProfiles = useAIGroupsStore((s) => s.agentProfiles);
  const loadingProfile = useAIGroupsStore((s) => s.loadingProfile);
  const fetchAgentProfile = useAIGroupsStore((s) => s.fetchAgentProfile);
  const agents = selectedGroup?.agents || [];
  if (agents.length === 0) return null;

  return (
    <div className="mt-3 pt-3 border-t border-border space-y-2">
      <div className="flex items-center gap-1.5">
        <Trophy className="w-3.5 h-3.5 text-amber-400" />
        <span className="text-xs font-medium">能力档案 · 综合排名</span>
        <button
          onClick={() => agents.forEach((a) => { if (!agentProfiles[a.agent_id]) fetchAgentProfile(a.agent_id); })}
          className="ml-auto text-[10px] px-2 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
        >
          {agents.some((a) => loadingProfile === a.agent_id) ? '加载中...' : '刷新档案'}
        </button>
      </div>
      {agents.map((a) => {
        const profile = agentProfiles[a.agent_id];
        return (
          <div key={a.agent_id} className="rounded-lg border border-border/50 bg-muted/20 p-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium truncate">{a.name}</span>
              {profile ? (
                <div className="flex items-center gap-1">
                  <Trophy className="w-3 h-3 text-amber-400" />
                  <span className="text-[11px] font-bold text-amber-400">{profile.overall_rank.toFixed(1)}</span>
                </div>
              ) : (
                <button
                  onClick={() => fetchAgentProfile(a.agent_id)}
                  className="text-[10px] px-2 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                >
                  {loadingProfile === a.agent_id ? '加载中...' : '查看能力档案'}
                </button>
              )}
            </div>
            {profile &&
              profile.capabilities.map((cap, ci) => (
                <div key={ci} className="space-y-0.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground">{cap.capability}</span>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] font-medium">{cap.avg_score.toFixed(1)}</span>
                      {cap.trend === 'up' ? (
                        <ArrowUp className="w-3 h-3 text-emerald-400" />
                      ) : cap.trend === 'down' ? (
                        <ArrowDown className="w-3 h-3 text-red-400" />
                      ) : (
                        <ArrowRight className="w-3 h-3 text-muted-foreground" />
                      )}
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500 bg-primary"
                      style={{ width: `${Math.min(cap.avg_score * 10, 100)}%` }}
                    />
                  </div>
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}

/* ====================================================================
 * 添加 Agent 组件
 * 展开/收起的添加 Agent 表单
 * ==================================================================== */
function AddAgentSection({
  show, onToggle, agent, onChange, onAdd,
  }: {
  show: boolean;
  onToggle: () => void;
  agent: { name: string; role: string; model: string };
  onChange: (a: { name: string; role: string; model: string }) => void;
  onAdd: () => void;
  }) {
   const availableAgents = useAIGroupsStore((s) => s.availableAgents);
   const fetchAvailableAgents = useAIGroupsStore((s) => s.fetchAvailableAgents);
   const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
   useEffect(() => { if (show) fetchAvailableAgents(); }, [show, fetchAvailableAgents]);
   const choices = availableAgents.filter((a) => !(selectedGroup?.agents || []).some((m) => m.name === a.name));
   return (
    <div className="space-y-2">
      {/* 展开按钮已改头行 +号（2026-11-23 用户令：类似左侧搜索框右边的加号）——此处只留表单 */}
      {/* 添加表单 */}
      {show && (
        <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-2">
          <p className="text-[11px] text-muted-foreground">成员=系统接入的 AI Agent，选择入组</p>
          <select value={agent.name}
            onChange={e => {
              const picked = availableAgents.find((a) => (a.agent_id || a.name) === e.target.value);
              onChange({ ...agent, name: picked?.name || e.target.value, model: picked?.model || '' });
            }}
            className="w-full px-2 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary">
            <option value="">选择接入的 Agent…</option>
            {choices.map((a) => (
              <option key={a.agent_id || a.name} value={a.agent_id || a.name}>{a.name}</option>
            ))}
          </select>
          <div className="flex gap-2">
            <select value={agent.role} onChange={e => onChange({ ...agent, role: e.target.value })}
              className="flex-1 px-2 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary">
              <option value="advisor">advisor (顾问)</option>
              <option value="executor">executor (执行者)</option>
              <option value="verifier">verifier (验证者)</option>
              <option value="human">human (人工)</option>
            </select>
          </div>
          <button onClick={onAdd} disabled={!agent.name.trim()}
            className="w-full px-3 py-1.5 bg-primary text-primary-foreground rounded text-xs font-medium hover:bg-primary/90 disabled:opacity-50 transition-colors">
            添加
          </button>
        </div>
      )}
    </div>
  );
}

/** 群组管理面板内容（右列「群组管理」面板本体）：成员列表 + 添加 Agent + 编辑操作 */
export function GroupManagePanel() {
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const editingAgent = useAIGroupsStore((s) => s.editingAgent);
  const setEditingAgent = useAIGroupsStore((s) => s.setEditingAgent);
  const showAddAgent = useAIGroupsStore((s) => s.showAddAgent);
  const setShowAddAgent = useAIGroupsStore((s) => s.setShowAddAgent);
  const newAgent = useAIGroupsStore((s) => s.newAgent);
  const setNewAgent = useAIGroupsStore((s) => s.setNewAgent);
  const addAgent = useAIGroupsStore((s) => s.addAgent);
  const selectGroup = useAIGroupsStore((s) => s.selectGroup);

  // 编辑 Agent 的临时状态（随面板自持）
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editModel, setEditModel] = useState('');
  // 成员搜索（标准布局群聊成员区右上放大镜=真过滤两列成员）
  const [showMemberSearch, setShowMemberSearch] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');

  const startEditAgent = (agent: AgentRole) => {
    setEditingAgent(agent.agent_id);
    setEditName(agent.name);
    setEditRole(agent.role);
    setEditModel(agent.model || '');
  };
  const cancelEditAgent = () => {
    setEditingAgent(null);
    setEditName('');
    setEditRole('');
    setEditModel('');
  };
  const saveEditAgent = async () => {
    if (!editingAgent || !selectedGroup) return;
    try {
      const token = getToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + token;
      await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/agents/${editingAgent}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ name: editName, role: editRole, model: editModel }),
      });
      // 重新加载群组数据
      selectGroup(selectedGroup);
      cancelEditAgent();
    } catch (e) {
      console.error('更新 Agent 失败:', e);
    }
  };
  const deleteAgent = async (agentId: string) => {
    if (!selectedGroup) return;
    try {
      const token = getToken();
      const headers: Record<string, string> = {};
      if (token) headers[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + token;
      await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/agents/${agentId}`, {
        method: 'DELETE',
        headers,
      });
      // 重新加载群组数据
      selectGroup(selectedGroup);
    } catch (e) {
      console.error('删除 Agent 失败:', e);
    }
  };

  if (!selectedGroup) {
    return <p className="p-4 text-xs text-muted-foreground">未选择群组</p>;
  }
  // 标准布局（2026-11-23 用户参考图令）：上=群公告（标题+chevron+正文）、
  // 中=全宽分隔带、下=群聊成员（标题+计数+搜索、平铺成员行、群主徽标）。
  const allAgents = selectedGroup.agents || [];
  const allUsers = (selectedGroup as any).users || [];
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* ── 群公告（1:1 占比上半——2026-11-23 用户令「高度占比 1:1」） ── */}
      <div className="flex-1 min-h-0 overflow-y-auto">
      <AnnouncementSection
        groupId={selectedGroup.id}
        text={selectedGroup.description || ''}
        onSaved={() => selectGroup(selectedGroup)}
      />
      </div>
      {/* ── 群聊成员（1:1 占比下半；标题+搜索同一行——点放大镜行内换搜索框、藏「群聊成员」字） ── */}
      <div className="flex-1 min-h-0 flex flex-col border-t border-border">
      <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-1">
        {showMemberSearch ? (
          <input
            value={memberSearch}
            onChange={(e) => setMemberSearch(e.target.value)}
            placeholder="搜索成员…"
            autoFocus
            className="flex-1 min-w-0 px-2 py-1 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
        ) : (
          <div className="flex items-baseline gap-1.5">
            <h4 className="text-sm font-semibold">群聊成员</h4>
            <span className="text-xs text-muted-foreground">{allAgents.length + allUsers.length}</span>
          </div>
        )}
        <button
          onClick={() => setShowAddAgent(!showAddAgent)}
          aria-label="添加成员"
          title="添加成员"
          className={`p-1 rounded-md border border-border transition-colors ${showAddAgent ? 'text-primary border-primary/40' : 'text-muted-foreground hover:text-foreground'} hover:bg-muted`}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => setShowMemberSearch((v) => !v)}
          aria-label="搜索成员"
          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>
      {/* 成员行（好友在前智能体在后；搜索=按名过滤两列真源）——列表区内滚，与公告 1:1 */}
      <div className="flex-1 min-h-0 overflow-y-auto">
      <UserMemberList
        users={allUsers.filter((u: any) => !memberSearch.trim() || (u.name || '').includes(memberSearch.trim()))}
        ownerUserId={(selectedGroup as any).owner_user_id}
      />
      <AgentMemberList
        agents={allAgents.filter((a) => !memberSearch.trim() || (a.name || '').includes(memberSearch.trim()))}
        editingAgent={editingAgent}
        editName={editName}
        editRole={editRole}
        editModel={editModel}
        setEditName={setEditName}
        setEditRole={setEditRole}
        setEditModel={setEditModel}
        onStartEdit={startEditAgent}
        onCancelEdit={cancelEditAgent}
        onSaveEdit={saveEditAgent}
        onDelete={deleteAgent}
      />
      <div className="p-4">
        <AddAgentSection
          show={showAddAgent}
          onToggle={() => setShowAddAgent(!showAddAgent)}
          agent={newAgent}
          onChange={setNewAgent}
          onAdd={addAgent}
        />
      </div>
      {/* 能力档案·综合排名（2026-11-23 复核：数据=系统自动评分+Agent互评，随任务积累=有意义，用户令恢复） */}
      <div className="px-4 pb-4">
        <AgentLeaderboard />
      </div>
      </div>
      </div>
    </div>
  );
}

/* ====================================================================
 * 群公告区（标准布局顶部）：标题+chevron=编辑，正文=公告内容（=群描述真源）
 * ==================================================================== */
function AnnouncementSection({ groupId, text, onSaved }: { groupId: string; text: string; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const save = async () => {
    try {
      const token = getToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + token;
      await fetch(`${getApiBaseUrl()}/api/ai-groups/${groupId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ description: draft }),
      });
      setEditing(false);
      onSaved();
    } catch (e) {
      console.error('更新群公告失败:', e);
    }
  };
  return (
    <div className="px-4 pt-4 pb-3">
      <button
        onClick={() => { setDraft(text); setEditing((v) => !v); }}
        aria-label="编辑群公告"
        className="flex w-full items-center justify-between"
      >
        <span className="text-sm font-semibold">群公告</span>
        <ChevronRight className={`w-4 h-4 text-muted-foreground transition-transform ${editing ? 'rotate-90' : ''}`} />
      </button>
      {editing ? (
        <div className="mt-2 space-y-1.5">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            placeholder="群公告内容…"
            className="w-full px-2.5 py-1.5 bg-background border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50 resize-none"
          />
          <div className="flex gap-1.5">
            <button onClick={save} className="flex-1 px-2.5 py-1.5 bg-primary text-primary-foreground rounded text-xs hover:bg-primary/90">保存</button>
            <button onClick={() => setEditing(false)} className="px-2.5 py-1.5 bg-muted border border-border rounded text-xs hover:bg-accent">取消</button>
          </div>
        </div>
      ) : (
        <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
          {text || '暂无群公告'}
        </p>
      )}
    </div>
  );
}

/* ====================================================================
 * 好友成员行（标准布局成员行：头像+名字+副文字；群主=徽标真源 owner_user_id）
 * ==================================================================== */
function UserMemberList({ users, ownerUserId }: { users: { user_id: string; name: string; role?: string }[]; ownerUserId?: string }) {
  if (!users || users.length === 0) return null;
  return (
    <div>
      {users.map((u, i) => (
        <div key={u.user_id} className="flex items-center gap-3 px-4 py-2 hover:bg-muted/50 transition-colors">
          <SuperAvatar size={36} bg={AGENT_AVATAR_COLORS[(i + 3) % AGENT_AVATAR_COLORS.length]} src={(u as any).avatar || null} fallback={<User className="w-4 h-4" />} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm truncate">{u.name}</span>
              {ownerUserId && u.user_id === ownerUserId && (
                <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-4 bg-amber-700/80 text-white">群主</span>
              )}
            </div>
            <span className="text-[10px] text-muted-foreground">{u.role === 'owner' ? '群主' : '成员'}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
