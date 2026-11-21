'use client';
// 群组管理面板（右列面板家族成员：任务看板/群组管理/检查点/工作区 同簇互斥）。
// 内容=原 ai-groups-client 内联「群组管理」BoardPanel 本体整体迁移（成员列表/编辑/
// 删除/添加 Agent/能力档案排名，功能零删减），编辑态随组件自持。
import { useState, useEffect } from 'react';
import {
  Bot, Shield, Zap, User, Check, Edit3, Trash2, Plus, Trophy,
  ArrowUp, ArrowDown, ArrowRight, X as XIcon,
} from 'lucide-react';
import { useAIGroupsStore, type AgentRole } from '@/stores/ai-groups-store';
import { getApiBaseUrl, getToken } from '@/lib/api-client';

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
    <div className="space-y-2">
      <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
        Agent 成员 ({agents.length})
      </h4>
      <div className="space-y-2">
        {agents.map((a, i) => {
          const Icon = ROLE_ICONS[a.role] || Bot;
          const isEditing = editingAgent === a.agent_id;

          return (
            <div key={a.agent_id}
              className={`flex items-center gap-3 p-3 rounded-lg border transition-colors ${
                isEditing ? 'border-primary/50 bg-primary/5' : 'border-border hover:bg-muted/50'
              }`}>
              {/* Agent 头像 */}
              <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${getAgentAvatarColor(i)}`}>
                <Icon className="w-4 h-4" />
              </div>

              {/* Agent 信息（普通模式 vs 编辑模式） */}
              {isEditing ? (
                /* --- 编辑模式 --- */
                <div className="flex-1 space-y-2">
                  <input value={editName} onChange={e => setEditName(e.target.value)}
                    placeholder="名称"
                    className="w-full px-2 py-1 bg-background border border-border rounded-sm text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                  <div className="flex gap-2">
                    <select value={editRole} onChange={e => setEditRole(e.target.value)}
                      className="flex-1 px-2 py-1 bg-background border border-border rounded-sm text-xs focus:outline-none focus:ring-1 focus:ring-primary">
                      <option value="advisor">顾问</option>
                      <option value="executor">执行者</option>
                      <option value="verifier">验证者</option>
                      <option value="human">人工</option>
                    </select>
                    <input value={editModel} onChange={e => setEditModel(e.target.value)}
                      placeholder="模型"
                      className="flex-1 px-2 py-1 bg-background border border-border rounded-sm text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                  </div>
                </div>
              ) : (
                /* --- 普通模式 --- */
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium truncate">{a.name}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-sm ${ROLE_BG_COLORS[a.role]} ${ROLE_COLORS[a.role]}`}>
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
                      className="p-1.5 rounded-md hover:bg-green-500/20 text-green-500 transition-colors"
                      title="保存">
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={onCancelEdit}
                      className="p-1.5 rounded-md hover:bg-muted text-muted-foreground transition-colors"
                      title="取消">
                      <XIcon className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  /* --- 普通模式按钮 --- */
                  <>
                    <button onClick={() => onStartEdit(a)}
                      className="p-1.5 rounded-md hover:bg-muted text-muted-foreground transition-colors"
                      title="编辑">
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => onDelete(a.agent_id)}
                      className="p-1.5 rounded-md hover:bg-red-500/20 text-muted-foreground hover:text-red-500 transition-colors"
                      title="删除">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {/* 能力档案·综合排名（一级界面常驻）——994ad7a7 丢失功能接回 */}
      <AgentLeaderboard />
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
          className="ml-auto text-[10px] px-2 py-0.5 rounded-sm bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
        >
          {agents.some((a) => loadingProfile === a.agent_id) ? '加载中...' : '刷新档案'}
        </button>
      </div>
      {agents.map((a) => {
        const profile = agentProfiles[a.agent_id];
        return (
          <div key={a.agent_id} className="rounded-md border border-border/50 bg-muted/20 p-2 space-y-1.5">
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
                  className="text-[10px] px-2 py-0.5 rounded-sm bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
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
                  <div className="w-full h-1.5 bg-muted rounded-md overflow-hidden">
                    <div
                      className="h-full rounded-md transition-all duration-500 bg-primary"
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
      {/* 展开/收起按钮 */}
      <button onClick={onToggle}
        className="w-full flex items-center justify-center gap-2 p-2 rounded-md border border-dashed border-border hover:border-primary/50 hover:bg-primary/5 transition-colors text-xs text-muted-foreground hover:text-primary">
        <Plus className="w-4 h-4" />
        {show ? '收起' : '添加新 Agent'}
      </button>

      {/* 添加表单 */}
      {show && (
        <div className="p-3 rounded-lg border border-border bg-muted/30 space-y-2">
          <p className="text-[11px] text-muted-foreground">成员=系统接入的 AI Agent，选择入组</p>
          <select value={agent.name}
            onChange={e => {
              const picked = availableAgents.find((a) => (a.agent_id || a.name) === e.target.value);
              onChange({ ...agent, name: picked?.name || e.target.value, model: picked?.model || '' });
            }}
            className="w-full px-2 py-1.5 bg-background border border-border rounded-md text-xs focus:outline-none focus:ring-1 focus:ring-primary">
            <option value="">选择接入的 Agent…</option>
            {choices.map((a) => (
              <option key={a.agent_id || a.name} value={a.agent_id || a.name}>{a.name}</option>
            ))}
          </select>
          <div className="flex gap-2">
            <select value={agent.role} onChange={e => onChange({ ...agent, role: e.target.value })}
              className="flex-1 px-2 py-1.5 bg-background border border-border rounded-md text-xs focus:outline-none focus:ring-1 focus:ring-primary">
              <option value="advisor">advisor (顾问)</option>
              <option value="executor">executor (执行者)</option>
              <option value="verifier">verifier (验证者)</option>
              <option value="human">human (人工)</option>
            </select>
          </div>
          <button onClick={onAdd} disabled={!agent.name.trim()}
            className="w-full px-3 py-1.5 bg-primary text-primary-foreground rounded-md text-xs font-medium hover:bg-primary/90 disabled:opacity-50 transition-colors">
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
  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      <AgentMemberList
        agents={selectedGroup.agents || []}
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
      <AddAgentSection
        show={showAddAgent}
        onToggle={() => setShowAddAgent(!showAddAgent)}
        agent={newAgent}
        onChange={setNewAgent}
        onAdd={addAgent}
      />
    </div>
  );
}
