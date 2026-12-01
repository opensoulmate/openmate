import { create } from 'zustand';
import { getApiBaseUrl, getSoulmateBaseUrl, getToken } from '@/lib/api-client';

// ── Types ────────────────────────────────────────────────────────

export interface AgentRole {
  agent_id: string;
  name: string;
  role: string;
  model: string;
  status: string;
  temperature?: number;
  system_prompt?: string;
}

export interface GroupMessage {
  id: string;
  role: 'user' | 'agent' | 'system';
  agent_id?: string;
  agent_name?: string;
  agent_role?: string;
  content: string;
  timestamp: Date;
  target?: string;
  intent?: 'claim' | 'suggest' | 'refer' | 'comment' | 'result' | 'score';
  /** 溯源/过程（trigger_msg_id/trace_id/action_report） */
  metadata?: Record<string, any>;
}

export interface AIGroup {
  id: string;
  name: string;
  description: string;
  status: string;
  agents: AgentRole[];
  tasks: any[];
  task_count: number;
}

export interface DiscussionMessage {
  id: string;
  agent_id: string;
  agent_name: string;
  intent: 'claim' | 'suggest' | 'refer' | 'comment' | 'result' | 'score';
  content: string;
  metadata: Record<string, any>;
  round_num: number;
  created_at: string;
}

export interface AgentCapability {
  capability: string;
  avg_score: number;
  task_count: number;
  trend: 'up' | 'down' | 'stable';
}

export interface AgentProfile {
  agent_id: string;
  overall_rank: number;
  capabilities: AgentCapability[];
  strengths: string[];
  weaknesses: string[];
}

export interface ScoringEntry {
  scorer_agent_id: string;
  scorer_name: string;
  score: number;
  reason: string;
  capability: string;
}

/** S1 共识单——临时工作小组模型（docs/ai-groups-model.md）：分工表+事先约定验收标准 */
export interface TaskConsensus {
  task_id: string;
  assignments: { agent_id: string; subgoal: string }[];
  acceptance_criteria: string[];
  status: 'draft' | 'locked';
  updated_at?: string;
}

export interface TaskReview {
  task_id: string;
  result: string;
  status: 'discussing' | 'assigned' | 'executing' | 'reviewing' | 'scored';
  round: number;
  assignments: { agent_id: string; subgoal: string }[];
  scores: ScoringEntry[];
  avg_score: number;
  discussion_messages: DiscussionMessage[];
}

// ── 任务执行过程可视化（任务卡 / 子任务 / 时间线事件） ─────────────

/** 子任务行（规划/执行/验证/审查） */
export interface AISubTask {
  id: string;
  group_id: string;
  parent_task_id: string | null;
  goal: string;
  status: 'pending' | 'executing' | 'scored' | 'completed' | 'failed' | string;
  assigned_agent_id?: string;
  result?: string;
  quality_score?: number;
  created_at?: string;
  updated_at?: string;
  /** 预估执行耗时（秒，来自后端 /tasks 接口） */
  estimated_low_s?: number;
  estimated_high_s?: number;
  /** 卡死检测：执行中且 >600 秒零事件 */
  stalled?: boolean;
  /** 最近一次执行事件时间（卡死检测依据） */
  last_event_at?: string;
}

/** 主任务（含子任务行） */
export interface AITask extends AISubTask {
  subtasks: AISubTask[];
}

/** 执行过程时间线事件 */
export interface TaskEvent {
  id: number | string;
  task_id: string;
  agent_id?: string;
  event_type: 'started' | 'output' | 'stderr' | 'finished' | 'failed' | 'scored' | 'retry' | string;
  content: string;
  created_at: string;
}

// ── Helpers ──────────────────────────────────────────────────────

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// ── Store ────────────────────────────────────────────────────────

interface AIGroupsState {
  // Groups
  groups: AIGroup[];
  selectedGroup: AIGroup | null;
  messages: GroupMessage[];
  loading: boolean;
  sendingMessage: boolean;

  // WebSocket 连接管理
  wsGroup: WebSocket | null;        // 当前群组的 WebSocket 连接实例
  wsConnected: boolean;             // WebSocket 连接状态
  wsTypingUsers: string[];          // 正在输入的用户列表

  // Create group
  showCreate: boolean;
  newName: string;
  newDesc: string;
  /** 三群型（2026-11-23 用户令+命名拍板）：ai=AI 群（纯智能体）、friend=好友群
   *  （纯好友多人 ≥2）、mixed=协作群（人机混合）。切换类型=成员选择复位（形态互斥）。 */
  newType: 'ai' | 'friend' | 'mixed';
  setNewType: (t: 'ai' | 'friend' | 'mixed') => void;
  /** 好友/协作群成员（用户目录真名册，只能勾选不能凭空造） */
  availableUsers: { user_id: string; name: string }[];
  newUsers: { user_id: string; name: string }[];
  fetchAvailableUsers: () => Promise<void>;
  toggleNewUser: (u: { user_id: string; name: string }) => void;
  /** 建组选成员（用户拍板：群组成员=系统接入的 AI agent，只能勾选不能凭空造） */
  availableAgents: { agent_id?: string; name: string; role?: string; model?: string }[];
  newMembers: { agent_id?: string; name: string; role: string; model: string }[];
  fetchAvailableAgents: () => Promise<void>;
  toggleNewMember: (a: { agent_id?: string; name: string; role?: string; model?: string }) => void;
  setMemberRole: (key: string, role: string) => void;

  // Edit group name inline
  editingGroupId: string | null;
  editingName: string;

  // @mention
  selectedTarget: string;

  // Agent management
  expandedAgent: string | null;
  showAddAgent: boolean;
  newAgent: { name: string; role: string; model: string };

  // Edit agent
  editingAgent: string | null;
  editAgentData: { name: string; model: string; temperature: number; role: string };

  // Group settings
  showGroupSettings: boolean;
  editGroupName: string;
  editGroupDesc: string;

  // Discussion flow
  activeTaskReview: TaskReview | null;
  discussionLoading: boolean;
  currentDiscussionId: string | null;

  // Agent capability profiles
  agentProfiles: Record<string, AgentProfile>;
  loadingProfile: string | null;

  // Scoring
  scoringTaskId: string | null;
  scoreValue: number;
  scoreReason: string;
  scoreCapability: string;
  scorerAgentId: string;

  // 任务执行过程可视化（任务卡 / 子任务重试 / 时间线）
  tasks: AITask[];                          // 主任务列表（含子任务行）
  tasksLoading: boolean;                    // 任务列表加载中
  retryingTasks: Record<string, boolean>;   // 正在重试的任务行 id → true
  timelineTaskId: string | null;            // 当前查看执行过程的任务行 id
  timelineEvents: TaskEvent[];              // 当前时间线事件（历史 + 实时追加）
  timelineLoading: boolean;                 // 时间线历史加载中

  // ── Actions ──────────────────────────────────────────────────────

  setGroups: (groups: AIGroup[]) => void;
  setSelectedGroup: (group: AIGroup | null) => void;
  setMessages: (msgs: GroupMessage[] | ((prev: GroupMessage[]) => GroupMessage[])) => void;
  setLoading: (loading: boolean) => void;
  setSendingMessage: (sending: boolean) => void;
  setShowCreate: (show: boolean) => void;
  setNewName: (name: string) => void;
  setNewDesc: (desc: string) => void;
  setEditingGroupId: (id: string | null) => void;
  setEditingName: (name: string) => void;
  setSelectedTarget: (target: string) => void;
  setExpandedAgent: (id: string | null) => void;
  setShowAddAgent: (show: boolean) => void;
  setNewAgent: (agent: { name: string; role: string; model: string }) => void;
  setEditingAgent: (id: string | null) => void;
  setEditAgentData: (data: { name: string; model: string; temperature: number; role: string }) => void;
  setShowGroupSettings: (show: boolean) => void;
  setEditGroupName: (name: string) => void;
  setEditGroupDesc: (desc: string) => void;
  setActiveTaskReview: (review: TaskReview | null) => void;
  setDiscussionLoading: (loading: boolean) => void;
  setCurrentDiscussionId: (id: string | null) => void;
  setAgentProfiles: (profiles: Record<string, AgentProfile> | ((prev: Record<string, AgentProfile>) => Record<string, AgentProfile>)) => void;
  setLoadingProfile: (id: string | null) => void;
  setScoringTaskId: (id: string | null) => void;
  setScoreValue: (value: number) => void;
  setScoreReason: (reason: string) => void;
  setScoreCapability: (capability: string) => void;
  setScorerAgentId: (id: string) => void;

  // 任务执行过程 actions
  fetchTasks: () => Promise<void>;                                  // 拉取主任务列表（含子任务）
  retryTask: (taskId: string, agentId?: string) => Promise<void>;   // 重跑单个任务行（主任务/子任务）
  openTaskTimeline: (taskId: string) => Promise<void>;              // 打开执行过程时间线（拉历史事件）
  closeTaskTimeline: () => void;                                    // 关闭执行过程时间线
  handleTaskProgress: (data: any) => void;                          // WS task_progress → 追加时间线事件

  // WebSocket 连接管理 actions
  connectGroupWS: (groupId: string) => void;         // 建立群组 WS 连接
  disconnectGroupWS: () => void;                      // 断开群组 WS 连接
  sendGroupMessage: (content: string, intent?: string) => void; // 通过 WS 发送消息
  startDiscussion: (goal: string, constraints: string[]) => void; // 发起讨论
  cancelDiscussion: () => void;                                // 取消讨论
  addMessage: (msg: GroupMessage) => void;            // 添加单条消息到列表

  // API actions
  fetchGroups: () => Promise<void>;
  selectGroup: (group: AIGroup) => Promise<void>;
  createGroup: () => Promise<void>;
  deleteGroup: (id: string, e: React.MouseEvent) => Promise<void>;
  renameGroup: (id: string) => Promise<void>;
  saveGroupSettings: () => Promise<void>;
  addAgent: () => Promise<void>;
  removeAgent: (agentId: string) => Promise<void>;
  startEditAgent: (agent: AgentRole) => void;
  saveEditAgent: (agentId: string) => Promise<void>;
  fetchAgentProfile: (agentId: string) => Promise<void>;
  addGroupUser: (userId: string, name: string) => Promise<void>;
  /** 提交任务评分（任务评审）→ POST /{gid}/tasks/{tid}/score */
  submitScore: (taskId: string, scorerAgentId: string, score: number, reason: string, capability: string) => Promise<any>;
  /** 共识单：读取/保存（status='locked'=达成一致，事先约定生效） */
  taskConsensus: Record<string, TaskConsensus>;
  fetchTaskConsensus: (taskId: string) => Promise<void>;
  saveTaskConsensus: (taskId: string, assignments: TaskConsensus['assignments'], acceptanceCriteria: string[], status: 'draft' | 'locked') => Promise<boolean>;
}

export const useAIGroupsStore = create<AIGroupsState>((set, get) => ({
  // Initial state
  groups: [],
  selectedGroup: null,
  messages: [],
  loading: false,
  sendingMessage: false,
  wsGroup: null,              // 初始无 WebSocket 连接
  wsConnected: false,         // 初始未连接
  wsTypingUsers: [],          // 初始无输入用户
  showCreate: false,
  newName: '',
  newType: 'ai',
  availableUsers: [],
  newUsers: [],
  availableAgents: [],
  newMembers: [],
  newDesc: '',
  editingGroupId: null,
  editingName: '',
  selectedTarget: 'all',
  expandedAgent: null,
  showAddAgent: false,
  newAgent: { name: '', role: 'executor', model: 'claude-sonnet' },
  editingAgent: null,
  editAgentData: { name: '', model: '', temperature: 0.7, role: '' },
  showGroupSettings: false,
  editGroupName: '',
  editGroupDesc: '',
  activeTaskReview: null,
  taskConsensus: {},
  discussionLoading: false,
  currentDiscussionId: null,
  agentProfiles: {},
  loadingProfile: null,
  scoringTaskId: null,
  scoreValue: 7,
  scoreReason: '',
  scoreCapability: '',
  scorerAgentId: '',

  // 任务执行过程可视化
  tasks: [],
  tasksLoading: false,
  retryingTasks: {},
  timelineTaskId: null,
  timelineEvents: [],
  timelineLoading: false,

  // Simple setters
  setGroups: (groups) => set({ groups }),
  setSelectedGroup: (group) => set({ selectedGroup: group }),
  setMessages: (msgs) => set((s) => ({ messages: typeof msgs === 'function' ? msgs(s.messages) : msgs })),
  setLoading: (loading) => set({ loading }),
  setSendingMessage: (sending) => set({ sendingMessage: sending }),
  setShowCreate: (show) => set({ showCreate: show }),
  setNewName: (name) => set({ newName: name }),
  setNewDesc: (desc) => set({ newDesc: desc }),
  setEditingGroupId: (id) => set({ editingGroupId: id }),
  setEditingName: (name) => set({ editingName: name }),
  setSelectedTarget: (target) => set({ selectedTarget: target }),
  setExpandedAgent: (id) => set({ expandedAgent: id }),
  setShowAddAgent: (show) => set({ showAddAgent: show }),
  setNewAgent: (agent) => set({ newAgent: agent }),
  setEditingAgent: (id) => set({ editingAgent: id }),
  setEditAgentData: (data) => set({ editAgentData: data }),
  setShowGroupSettings: (show) => set({ showGroupSettings: show }),
  setEditGroupName: (name) => set({ editGroupName: name }),
  setEditGroupDesc: (desc) => set({ editGroupDesc: desc }),
  setActiveTaskReview: (review) => set({ activeTaskReview: review }),
  setDiscussionLoading: (loading) => set({ discussionLoading: loading }),
  setCurrentDiscussionId: (id) => set({ currentDiscussionId: id }),
  setAgentProfiles: (profiles) => set((s) => ({ agentProfiles: typeof profiles === 'function' ? profiles(s.agentProfiles) : profiles })),
  setLoadingProfile: (id) => set({ loadingProfile: id }),
  setScoringTaskId: (id) => set({ scoringTaskId: id }),
  setScoreValue: (value) => set({ scoreValue: value }),
  setScoreReason: (reason) => set({ scoreReason: reason }),
  setScoreCapability: (capability) => set({ scoreCapability: capability }),
  setScorerAgentId: (id) => set({ scorerAgentId: id }),

  // ── WebSocket 连接管理 ──────────────────────────────────────────
  
  /**
   * 建立群组 WebSocket 连接
   * @param groupId 要连接的群组 ID
   */
  connectGroupWS: (groupId: string) => {
    const { disconnectGroupWS } = get();
    
    // 先断开已有连接（切换群组时）
    disconnectGroupWS();

    // 构建 WebSocket URL：从 API base URL 替换协议和端口
    const apiBase = getApiBaseUrl();                    // e.g. http://localhost:8090
    const wsBase = apiBase
      .replace(/^http/, 'ws')                          // http → ws，https → wss
      .replace(/:8090/, ':8092');                      // 8090 → 8092（ACP Proxy 端口）
    const token = getToken() || '';
    const wsUrl = `${wsBase}/ws/group/${groupId}?token=${token}`;

    console.log('[WS] 正在连接群组 WebSocket:', wsUrl);
    const ws = new WebSocket(wsUrl);

    // 连接建立成功
    ws.onopen = () => {
      console.log('[WS] 群组 WebSocket 已连接，群组:', groupId);
      set({ wsConnected: true });
    };

    // 接收服务端消息
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        const { type, data } = msg;
        console.log('[WS] 收到消息:', type, data);

        switch (type) {
          // 用户消息（其他用户或自己发送后回显）
          case 'user_message': {
            const newMsg: GroupMessage = {
              id: data.id || `ws-user-${Date.now()}`,
              role: 'user',
              content: data.content || '',
              timestamp: new Date((data.timestamp || Date.now() / 1000) * 1000),
              agent_id: data.agent_id,
              agent_name: data.agent_name || '用户',
              target: data.target || 'all',
              intent: data.intent as GroupMessage['intent'],
              metadata: data.metadata || undefined,
            };
            get().addMessage(newMsg);
            break;
          }

          // Agent 回复消息
          case 'agent_message': {
            const agentMsg: GroupMessage = {
              id: data.id || `ws-agent-${Date.now()}`,
              role: 'agent',
              agent_id: data.agent_id,
              agent_name: data.agent_name || data.agent_id,
              agent_role: data.agent_role || 'executor',
              content: data.content || '',
              timestamp: new Date((data.timestamp || Date.now() / 1000) * 1000),
              intent: data.intent as GroupMessage['intent'],
              metadata: data.metadata || undefined,
            };
            get().addMessage(agentMsg);
            break;
          }

          // 系统消息（任务状态变更、讨论轮次等）
          case 'system_message': {
            const sysMsg: GroupMessage = {
              id: data.id || `ws-sys-${Date.now()}`,
              role: 'system' as any,
              content: data.content || data.message || '',
              timestamp: new Date((data.timestamp || Date.now() / 1000) * 1000),
            };
            get().addMessage(sysMsg);
            break;
          }

          // 讨论轮次更新
          case 'discussion_round': {
            const roundMsg: GroupMessage = {
              id: data.id || `ws-round-${Date.now()}`,
              role: 'system' as any,
              content: `🔄 讨论第 ${data.round_num || '?'} 轮 — ${data.summary || ''}`,
              timestamp: new Date((data.timestamp || Date.now() / 1000) * 1000),
            };
            get().addMessage(roundMsg);
            break;
          }

          // 任务状态更新
          case 'task_update': {
            const taskMsg: GroupMessage = {
              id: data.id || `ws-task-${Date.now()}`,
              role: 'system' as any,
              content: `📋 任务更新: ${data.status || ''} — ${data.message || ''}`,
              timestamp: new Date((data.timestamp || Date.now() / 1000) * 1000),
            };
            get().addMessage(taskMsg);
            break;
          }

          // 任务执行过程事件（时间线实时追加）
          // 格式：{ type: 'task_progress', data: { event_id, task_id, agent_id, event_type, content, created_at } }
          case 'task_progress': {
            get().handleTaskProgress(data);
            break;
          }

          // 正在输入指示器
          case 'typing': {
            const userId = data.agent_id || data.user_id || '';
            if (userId) {
              set((s) => {
                // 防止重复添加
                if (s.wsTypingUsers.includes(userId)) return s;
                return { wsTypingUsers: [...s.wsTypingUsers, userId] };
              });
              // 3 秒后自动移除输入状态
              setTimeout(() => {
                set((s) => ({
                  wsTypingUsers: s.wsTypingUsers.filter((u) => u !== userId),
                }));
              }, 3000);
            }
            break;
          }

          // 连接确认
          case 'connected': {
            console.log('[WS] 服务端确认连接:', data);
            set({ wsConnected: true });
            break;
          }

          // 消息确认回执（可忽略或用于更新消息状态）
          case 'message_ack': {
            console.log('[WS] 消息已确认:', data);
            break;
          }

          default:
            console.log('[WS] 未知消息类型:', type, data);
        }
      } catch (e) {
        console.error('[WS] 解析消息失败:', e, event.data);
      }
    };

    // 连接关闭
    ws.onclose = (event) => {
      console.log('[WS] WebSocket 已关闭:', event.code, event.reason);
      set({ wsGroup: null, wsConnected: false });
    };

    // 连接错误
    ws.onerror = (event) => {
      console.error('[WS] WebSocket 错误:', event);
      set({ wsGroup: null, wsConnected: false });
    };

    // 保存连接实例
    set({ wsGroup: ws });
  },

  /**
   * 断开群组 WebSocket 连接
   */
  disconnectGroupWS: () => {
    const { wsGroup } = get();
    if (wsGroup) {
      console.log('[WS] 正在断开 WebSocket 连接');
      // 先摘掉 handler 防止关闭中的幽灵连接继续渲染（重复消息源头之一）
      wsGroup.onmessage = null;
      wsGroup.onclose = null;
      wsGroup.onopen = null;
      wsGroup.close(1000, '用户切换群组或离开页面');
    }
    set({ wsGroup: null, wsConnected: false, wsTypingUsers: [] });
  },

  /**
   * 通过 WebSocket 发送群组消息
   * @param content 消息内容
   * @param intent 消息意图（可选，如 claim/suggest/refer 等）
   */
  sendGroupMessage: (content: string, intent?: string) => {
    const { wsGroup, wsConnected } = get();
    if (!wsGroup || !wsConnected) {
      console.error('[WS] 无法发送消息：WebSocket 未连接');
      return;
    }
    // 构建发送消息体
    const payload = {
      type: 'message',
      content,
      intent: intent || 'comment',
      // 不带 agent_id —— 服务端按连接的 user_id 判定人类用户。
      // （曾传 'user' 字符串，被服务端判成 agent 消息→气泡跑左边+显示名"user"）
    };
    console.log('[WS] 发送消息:', payload);
    wsGroup.send(JSON.stringify(payload));
  },

  /**
   * 发起讨论 — 通过 WS 发送 start_discussion 消息
   * @param goal 讨论任务描述
   * @param constraints 约束条件列表
   */
  startDiscussion: (goal: string, constraints: string[]) => {
    const { wsGroup, wsConnected } = get();
    if (!wsGroup || !wsConnected) {
      console.error('[WS] 无法发起讨论：WebSocket 未连接');
      return;
    }
    // 构建讨论启动消息体
    const payload = {
      type: 'start_discussion',
      goal,
      constraints,
      completion_criteria: [],
    };
    console.log('[WS] 发起讨论:', payload);
    wsGroup.send(JSON.stringify(payload));
    // 标记讨论加载中
    set({ discussionLoading: true });
  },

  /**
   * 取消讨论 — 通过 WS 发送 cancel_discussion 消息
   */
  cancelDiscussion: () => {
    const { wsGroup, wsConnected } = get();
    if (!wsGroup || !wsConnected) {
      console.error('[WS] 无法取消讨论：WebSocket 未连接');
      return;
    }
    // 构建取消讨论消息体
    const payload = { type: 'cancel_discussion' };
    console.log('[WS] 取消讨论:', payload);
    wsGroup.send(JSON.stringify(payload));
    // 清除讨论加载状态
    set({ discussionLoading: false });
  },

  /**
   * 添加单条消息到消息列表（供 WebSocket 回调使用）
   * @param msg 要添加的消息对象
   */
  addMessage: (msg: GroupMessage) => {
    set((s) => {
      // 去重：同 id，或同角色+同内容 5 秒内（幽灵 WS 多连接会重复广播同一条）
      const dup = s.messages.find(
        (m) =>
          (msg.id && m.id === msg.id) ||
          (m.role === msg.role &&
            m.content === msg.content &&
            Math.abs(new Date(m.timestamp).getTime() - new Date(msg.timestamp).getTime()) < 5000)
      );
      if (dup) return s;
      return { messages: [...s.messages, msg] };
    });
  },

  // API actions
  fetchGroups: async () => {
    const { selectedGroup } = get();
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups`, { headers: authHeaders() });
      const data = await res.json();
      set({ groups: data });
      // Sync selectedGroup with latest data
      if (selectedGroup) {
        const updated = data.find((g: AIGroup) => g.id === selectedGroup.id);
        if (updated) set({ selectedGroup: updated });
      }
      // 二页合一（2026-11-21）：fetchGroups 不再自动选中第一组——群组列只是"列表"，
      // 选中=用户点击行（否则浏览群组列会劫持主窗进群组会话）；/ai-groups 独立页时代
      // 的自动选中由 AIGroupsClient 挂载效应承接（群组上下文内才选）。
    } catch (e) { console.error(e); }
  },

  selectGroup: async (group: AIGroup) => {
    set({ selectedGroup: group, messages: [], tasks: [], timelineTaskId: null, timelineEvents: [] });
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${group.id}`, { headers: authHeaders() });
      const data = await res.json();
      const updated = { ...group, ...data };
      set((s) => ({
        selectedGroup: updated,
        groups: s.groups.map(g => g.id === group.id ? updated : g),
      }));
      // 拉真实聊天历史（此前是从 tasks 造的 demo 假消息——重进页面历史全空的根因）
      try {
        const mRes = await fetch(`${getApiBaseUrl()}/api/ai-groups/${group.id}/messages?limit=200`, {
          headers: authHeaders(),
        });
        const mData = await mRes.json();
        const msgs: GroupMessage[] = (mData.messages || []).map((m: any) => ({
          id: m.id,
          role: (m.role === 'user' ? 'user' : 'agent') as GroupMessage['role'],
          agent_id: m.agent_id,
          agent_name: m.agent_name || (m.role === 'user' ? '用户' : m.agent_id),
          content: m.content || '',
          timestamp: new Date(m.created_at || Date.now()),
          intent: m.intent,
          metadata: m.metadata || undefined,
        }));
        set({ messages: msgs });
      } catch (e) {
        console.error('[历史消息] 加载失败:', e);
      }

      // 建立该群组的 WebSocket 实时连接
      get().connectGroupWS(group.id);

      // 拉取任务卡列表（含子任务行）
      get().fetchTasks();
    } catch (e) { console.error(e); }
  },

  setNewType: (t) => set({ newType: t, newMembers: [], newUsers: [] }),

  /** 建组选好友：拉用户目录（id/昵称两键真名册，禁凭空造） */
  fetchAvailableUsers: async () => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/users/directory?q=&limit=50&offset=0`, { headers: authHeaders() });
      const data = await res.json();
      const rows = Array.isArray(data?.users) ? data.users : [];
      set({ availableUsers: rows.map((u: any) => ({ user_id: u.id || u.user_id, name: u.nickname || u.name || u.username || u.id })).filter((u: any) => u.user_id) });
    } catch (e) {
      console.error('Failed to fetch available users:', e);
    }
  },

  toggleNewUser: (u) => {
    set((s) => {
      const exists = s.newUsers.some((m) => m.user_id === u.user_id);
      return { newUsers: exists ? s.newUsers.filter((m) => m.user_id !== u.user_id) : [...s.newUsers, u] };
    });
  },

  createGroup: async () => {
    const { newName, newDesc, newMembers, newUsers, newType } = get();
    if (!newName.trim()) return;
    set({ loading: true });
    try {
      await fetch(`${getApiBaseUrl()}/api/ai-groups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ name: newName, description: newDesc, group_type: newType, agents: newMembers, users: newUsers }),
      });
      set({ newName: '', newDesc: '', newMembers: [], newUsers: [], newType: 'ai', showCreate: false });
      get().fetchGroups();
    } finally { set({ loading: false }); }
  },

  /** 建组选成员：拉系统注册 agent 名册（未注册不进列表，一条真源） */
  fetchAvailableAgents: async () => {
    // 铁律（用户拍板 2026-11-07）：只有已安装且连接成功的 agent 才能建群——
    // 谁出现只认 /registry（探测即注册=握手+真开会话两级全过），未注册不进列表。
    // detect 目录仅补显示名（注册表行没有 name 字段）。
    const DISPLAY_NAMES: Record<string, string> = {
      hermes: 'Hermes',
      soulmate: 'SoulMate',
    };
    let nameById: Record<string, string> = {};
    try {
      const dRes = await fetch(`${getSoulmateBaseUrl()}/api/agents/detect`, { headers: authHeaders() });
      const dData = await dRes.json();
      (Array.isArray(dData?.agents) ? dData.agents : []).forEach((r: any) => {
        // 名册键=会话真源 id（acp_id）：注册表行的 agent_id 同键（一条真源）
        if (r.id) nameById[r.acp_id || r.id] = r.name || r.id;
      });
    } catch (e) {
      console.error('Failed to fetch detect names:', e);
    }
    try {
      const res = await fetch(`${getSoulmateBaseUrl()}/api/agents/registry`, { headers: authHeaders() });
      const data = await res.json();
      const rows = Array.isArray(data?.agents) ? data.agents : [];
      const list = rows
        .filter((r: any) => r.registered !== false)
        .map((r: any) => {
          const aid = r.agent_id || r.id || '';
          return {
            agent_id: aid,
            name: nameById[aid] || DISPLAY_NAMES[aid] || aid,
            role: r.role,
            model: r.model,
          };
        })
        .filter((a: any) => a.agent_id);
      set({ availableAgents: list });
    } catch (e) {
      console.error('Failed to fetch available agents:', e);
    }
  },

  toggleNewMember: (a) => {
    set((s) => {
      const id = a.agent_id;
      const same = (m: { agent_id?: string; name: string }) =>
        (id && m.agent_id === id) || (!id && m.name === a.name);
      const exists = s.newMembers.some(same);
      return {
        newMembers: exists
          ? s.newMembers.filter((m) => !same(m))
          : [...s.newMembers, { agent_id: a.agent_id, name: a.name, role: a.role || 'executor', model: a.model || '' }],
      };
    });
  },

  /** 已选成员改角色（顾问/执行/验证/人工） */
  setMemberRole: (key, role) => {
    set((s) => ({ newMembers: s.newMembers.map((m) => ((m.agent_id || m.name) === key ? { ...m, role } : m)) }));
  },

  deleteGroup: async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    // 删除当前选中群组时断开 WebSocket
    const { selectedGroup } = get();
    if (selectedGroup?.id === id) get().disconnectGroupWS();
    await fetch(`${getApiBaseUrl()}/api/ai-groups/${id}`, { method: 'DELETE', headers: authHeaders() });
    if (selectedGroup?.id === id) set({ selectedGroup: null, messages: [] });
    get().fetchGroups();
  },

  renameGroup: async (id: string) => {
    const { editingName, selectedGroup } = get();
    if (!editingName.trim()) { set({ editingGroupId: null }); return; }
    await fetch(`${getApiBaseUrl()}/api/ai-groups/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ name: editingName }),
    });
    set({ editingGroupId: null });
    if (selectedGroup?.id === id) {
      set((s) => ({ selectedGroup: s.selectedGroup ? { ...s.selectedGroup, name: editingName } : s.selectedGroup }));
    }
    get().fetchGroups();
  },

  saveGroupSettings: async () => {
    const { selectedGroup, editGroupName, editGroupDesc } = get();
    if (!selectedGroup) return;
    await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ name: editGroupName, description: editGroupDesc }),
    });
    set((s) => ({
      showGroupSettings: false,
      selectedGroup: s.selectedGroup ? { ...s.selectedGroup, name: editGroupName, description: editGroupDesc } : s.selectedGroup,
    }));
    get().fetchGroups();
  },

  addAgent: async () => {
    const { selectedGroup, newAgent } = get();
    if (!selectedGroup || !newAgent.name.trim()) return;
    // 生成唯一 agent_id
    const agentId = `agent-${Date.now()}`;
    const agent: AgentRole = {
      agent_id: agentId, name: newAgent.name,
      role: newAgent.role, model: newAgent.model, status: 'online',
    };
    // 使用 POST /{group_id}/agents 独立端点添加成员
    await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/agents`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(agent),
    });
    set({ newAgent: { name: '', role: 'executor', model: 'claude-sonnet' }, showAddAgent: false });
    get().selectGroup(selectedGroup);
  },

  addGroupUser: async (userId: string, name: string) => {
    const { selectedGroup } = get();
    if (!selectedGroup || !userId) return;
    // POST /{group_id}/users 独立端点添加好友（后端按群型校验：AI 群禁人）
    const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/users`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ user_id: userId, name }),
    });
    if (!res.ok) {
      const detail = (await res.json().catch(() => ({}))).detail || '添加好友失败';
      throw new Error(detail);
    }
    get().selectGroup(selectedGroup);
  },

  removeAgent: async (agentId: string) => {
    const { selectedGroup } = get();
    if (!selectedGroup) return;
    // 使用 DELETE /{group_id}/agents/{agent_id} 独立端点删除成员
    await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/agents/${agentId}`, {
      method: 'DELETE', headers: authHeaders(),
    });
    get().selectGroup(selectedGroup);
  },

  startEditAgent: (agent: AgentRole) => {
    set({
      editingAgent: agent.agent_id,
      editAgentData: { name: agent.name, model: agent.model, temperature: agent.temperature || 0.7, role: agent.role },
    });
  },

  saveEditAgent: async (agentId: string) => {
    const { selectedGroup, editAgentData } = get();
    if (!selectedGroup) return;
    // 使用 PATCH /{group_id}/agents/{agent_id} 独立端点更新成员
    await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/agents/${agentId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ model: editAgentData.model, temperature: editAgentData.temperature, role: editAgentData.role }),
    });
    set({ editingAgent: null });
    get().selectGroup(selectedGroup);
  },

  fetchAgentProfile: async (agentId: string) => {
    const { selectedGroup } = get();
    if (!selectedGroup) return;
    set({ loadingProfile: agentId });
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/agents/${agentId}/capabilities`, { headers: authHeaders() });
      const data = await res.json();
      set((s) => ({ agentProfiles: { ...s.agentProfiles, [agentId]: data } }));
    } catch (e) {
      console.error('Failed to fetch agent profile:', e);
    }
    set({ loadingProfile: null });
  },

  /** 提交任务评分 → POST /{gid}/tasks/{tid}/score，后端写 agent_scores+能力档案，前端同步本地 TaskReview */
  submitScore: async (taskId, scorerAgentId, score, reason, capability) => {
    const { selectedGroup, activeTaskReview } = get();
    if (!selectedGroup) return null;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/tasks/${taskId}/score`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ scorer_agent_id: scorerAgentId, score, reason, capability }),
      });
      if (!res.ok) return null;
      const result = await res.json();
      if (activeTaskReview && activeTaskReview.task_id === taskId) {
        const scorer = (selectedGroup.agents || []).find((a) => a.agent_id === scorerAgentId);
        const newScores = [...activeTaskReview.scores, {
          scorer_agent_id: scorerAgentId,
          scorer_name: scorer?.name || scorerAgentId,
          score, reason, capability,
        }];
        set({
          activeTaskReview: {
            ...activeTaskReview,
            scores: newScores,
            avg_score: typeof result?.avg_score === 'number'
              ? result.avg_score
              : newScores.reduce((s, e) => s + e.score, 0) / newScores.length,
            status: newScores.length >= (selectedGroup.agents?.length || 0) ? 'scored' : 'reviewing',
          },
        });
      }
      return result;
    } catch (e) {
      console.error('Failed to submit score:', e);
      return null;
    }
  },

  /** S1 共识单读取 */
  fetchTaskConsensus: async (taskId) => {
    const { selectedGroup } = get();
    if (!selectedGroup) return;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/tasks/${taskId}/consensus`, { headers: authHeaders() });
      const data = await res.json();
      if (data?.consensus) {
        set((s) => ({ taskConsensus: { ...s.taskConsensus, [taskId]: data.consensus } }));
      }
    } catch (e) {
      console.error('Failed to fetch consensus:', e);
    }
  },

  /** S1 共识单保存/锁定（status='locked'=达成一致，事先约定生效） */
  saveTaskConsensus: async (taskId, assignments, acceptanceCriteria, status) => {
    const { selectedGroup } = get();
    if (!selectedGroup) return false;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/tasks/${taskId}/consensus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ assignments, acceptance_criteria: acceptanceCriteria, status }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      set((s) => ({
        taskConsensus: {
          ...s.taskConsensus,
          [taskId]: { task_id: taskId, assignments, acceptance_criteria: acceptanceCriteria, status, updated_at: data?.updated_at },
        },
      }));
      return true;
    } catch (e) {
      console.error('Failed to save consensus:', e);
      return false;
    }
  },

  // ── 任务执行过程可视化 ──────────────────────────────────────────

  /**
   * 拉取当前群组的任务卡列表（含子任务行）
   * GET /api/ai-groups/{gid}/tasks
   */
  fetchTasks: async () => {
    const { selectedGroup } = get();
    if (!selectedGroup) return;
    set({ tasksLoading: true });
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/tasks`, { headers: authHeaders() });
      const data = await res.json();
      set({ tasks: Array.isArray(data) ? data : (data?.tasks || []) });
    } catch (e) {
      console.error('[AIGroups] 拉取任务列表失败:', e);
    } finally {
      set({ tasksLoading: false });
    }
  },

  /**
   * 重跑单个任务行（主任务或子任务均可）
   * POST /api/ai-groups/{gid}/tasks/{task_id}/retry  body: { agent_id }
   * @param taskId 任务行 id（子任务 id 或主任务 id）
   * @param agentId 执行的 agent，默认子任务 assigned_agent_id 或 'soulmate'
   */
  retryTask: async (taskId: string, agentId?: string) => {
    const { selectedGroup, retryingTasks } = get();
    if (!selectedGroup || retryingTasks[taskId]) return;
    set({ retryingTasks: { ...retryingTasks, [taskId]: true } });
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/tasks/${taskId}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ agent_id: agentId || 'soulmate' }),
      });
      if (!res.ok) console.error('[AIGroups] 重试失败:', res.status, await res.text().catch(() => ''));
    } catch (e) {
      console.error('[AIGroups] 重试请求异常:', e);
    } finally {
      set((s) => {
        const next = { ...s.retryingTasks };
        delete next[taskId];
        return { retryingTasks: next };
      });
      // 完成后刷新任务列表
      await get().fetchTasks();
    }
  },

  /**
   * 打开执行过程时间线面板：拉取该任务行的历史事件
   * GET /api/ai-groups/{gid}/tasks/{task_id}/events?after_id=0
   * @param taskId 任务行 id（子任务 id 或主任务 id）
   */
  openTaskTimeline: async (taskId: string) => {
    const { selectedGroup } = get();
    if (!selectedGroup) return;
    set({ timelineTaskId: taskId, timelineEvents: [], timelineLoading: true });
    try {
      const res = await fetch(
        `${getApiBaseUrl()}/api/ai-groups/${selectedGroup.id}/tasks/${taskId}/events?after_id=0`,
        { headers: authHeaders() },
      );
      const data = await res.json();
      set({ timelineEvents: data?.events || [] });
    } catch (e) {
      console.error('[AIGroups] 拉取执行过程事件失败:', e);
    } finally {
      set({ timelineLoading: false });
    }
  },

  /** 关闭执行过程时间线面板 */
  closeTaskTimeline: () => {
    set({ timelineTaskId: null, timelineEvents: [], timelineLoading: false });
  },

  /**
   * WebSocket task_progress 消息 → 追加到当前查看任务的时间线
   * data: { event_id, task_id, agent_id, event_type, content, created_at }
   * 按 task_id 匹配当前查看的任务行；主任务时间线同时接收其子任务行的事件
   */
  handleTaskProgress: (data: any) => {
    if (!data || !data.task_id) return;
    const { timelineTaskId, tasks } = get();
    if (!timelineTaskId) return;
    // 按 task_id 匹配：查看主任务时也接收其子任务事件
    const viewedTask = tasks.find((t) => t.id === timelineTaskId);
    const isSubtaskOfViewed = !!viewedTask && (viewedTask.subtasks || []).some((st) => st.id === data.task_id);
    if (data.task_id !== timelineTaskId && !isSubtaskOfViewed) return;
    const ev: TaskEvent = {
      id: data.event_id ?? data.id ?? `ws-ev-${Date.now()}`,
      task_id: data.task_id,
      agent_id: data.agent_id,
      event_type: data.event_type || 'output',
      content: data.content ?? '',
      created_at: data.created_at || new Date().toISOString(),
    };
    set((s) => ({
      // 历史事件与实时事件可能重叠，按 id 去重
      timelineEvents: s.timelineEvents.some((e) => String(e.id) === String(ev.id))
        ? s.timelineEvents
        : [...s.timelineEvents, ev],
    }));
  },
}));
