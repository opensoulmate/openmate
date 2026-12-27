'use client';
import { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { useRouter } from 'next/navigation';
import { useSidebar } from '@/components/ui/sidebar';
import { useAppStore } from '@/stores/app-store';
// 任务看板组件已随面板家族移至 right-panel-family 引用（AIGroupsTaskBoard 不再本文件引用）
import {
  Users, Bot, Shield, Zap, User, Loader2,
  MessageSquare,
  ListChecks,
  PanelLeft, Settings, X,
  Plus, Trash2, Edit3, Check, XIcon, ChevronRight,
  StopCircle,
  Trophy, ArrowUp, ArrowDown, ArrowRight,
  ChevronDown,
} from 'lucide-react';
import { TopbarLine } from '@opensoulmate/openface';
import { SuperAvatar } from '@/components/ui/super-ellipse';
import { useIsMobile } from '@/hooks/use-mobile';
import { useAIGroupsStore, type AgentRole, type GroupMessage } from '@/stores/ai-groups-store';
import MarkdownContent from '@/components/markdown-content';
import { MessageBubble, favoriteToKnowledge, resolveAgentAvatar } from '@/components/message-bubble';
import { copyToClipboard } from '@/lib/clipboard';
import { ChatStream, MessageTimelineRail, deriveTimelineEntries, type TimelineMessage } from '@opensoulmate/openface';
import { extractViewData, MessageViewTabs, MessageViews } from '@/components/message-views';
import { SmartPrompt } from '@/components/smart-prompt';

/* ========== 角色配置 ========== */
const ROLE_ICONS: Record<string, any> = { advisor: Shield, executor: Zap, verifier: Bot, human: User };
const ROLE_COLORS: Record<string, string> = { advisor: 'text-yellow-400', executor: 'text-blue-400', verifier: 'text-green-400', human: 'text-purple-400' };
const ROLE_BG_COLORS: Record<string, string> = { advisor: 'bg-yellow-500/20', executor: 'bg-blue-500/20', verifier: 'bg-green-500/20', human: 'bg-purple-500/20' };


/* ========== Agent 头像颜色池 ========== */
const AGENT_AVATAR_COLORS = [
  'bg-rose-500/20 text-rose-400', 'bg-sky-500/20 text-sky-400', 'bg-emerald-500/20 text-emerald-400',
  'bg-amber-500/20 text-amber-400', 'bg-violet-500/20 text-violet-400', 'bg-pink-500/20 text-pink-400',
  'bg-teal-500/20 text-teal-400', 'bg-orange-500/20 text-orange-400',
];

/** 根据索引获取 Agent 头像背景色 */
function getAgentAvatarColor(index: number) {
  return AGENT_AVATAR_COLORS[index % AGENT_AVATAR_COLORS.length];
}

// 裙摆边缘钮路径（复刻 SkirtTabs genTabPath 几何：TOP_R=12 圆角 + SKIRT=10 下摆外翻）
// 横向 tab 生成后旋转 -90° 贴到竖直面板边缘：圆角朝外、下摆沿边缘翻出
export default function AIGroupsClient({ bare }: { bare?: boolean } = {}) {
  const { t } = useTranslation();
  const { toggleSidebar, open: sidebarOpen } = useSidebar();
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const isMobile = useIsMobile();

  /* ========== 从 Store 读取状态 ========== */
  const groups = useAIGroupsStore((s) => s.groups);
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const messages = useAIGroupsStore((s) => s.messages);
  const groupViewData = useMemo(() => extractViewData(messages.map((m: any, i: number) => ({
    id: m.id || String(i),
    role: (m.role === 'user' ? 'user' : 'agent') as 'user' | 'agent',
    timestamp: m.timestamp instanceof Date ? m.timestamp : (m.timestamp ? new Date(m.timestamp) : null),
    text: m.content,
    parts: [{ type: 'text', text: m.content }],
  }))), [messages]);
  const tasks = useAIGroupsStore((s) => s.tasks);
  const sendingMessage = useAIGroupsStore((s) => s.sendingMessage);
  const setMessages = useAIGroupsStore((s) => s.setMessages);
  const setSendingMessage = useAIGroupsStore((s) => s.setSendingMessage);
  const selectGroup = useAIGroupsStore((s) => s.selectGroup);
  // WS 相关状态
  const wsConnected = useAIGroupsStore((s) => s.wsConnected);
  const wsTypingUsers = useAIGroupsStore((s) => s.wsTypingUsers);
  const sendGroupMessage = useAIGroupsStore((s) => s.sendGroupMessage);
  // Agent 管理状态
  const showAddAgent = useAIGroupsStore((s) => s.showAddAgent);
  const setShowAddAgent = useAIGroupsStore((s) => s.setShowAddAgent);
  const editingAgent = useAIGroupsStore((s) => s.editingAgent);
  const setEditingAgent = useAIGroupsStore((s) => s.setEditingAgent);
  const newAgent = useAIGroupsStore((s) => s.newAgent);
  const setNewAgent = useAIGroupsStore((s) => s.setNewAgent);
  const addAgent = useAIGroupsStore((s) => s.addAgent);
  // 讨论相关状态
  const discussionLoading = useAIGroupsStore((s) => s.discussionLoading);
  const startDiscussion = useAIGroupsStore((s) => s.startDiscussion);
  const cancelDiscussion = useAIGroupsStore((s) => s.cancelDiscussion);

  /* ========== 本地 UI 状态 ========== */
  // 面板家族（右列互斥，2026-11-21 用户令）：任务看板/群组管理/工作区（=工作目录查看器）
  // 同簇——状态单一真源 rightPanelView，不再各自局部开关
  const rightPanelView = useAppStore((s) => s.rightPanelView);
  const rightPanelOpenState = useAppStore((s) => s.rightPanelOpen);
  const setRightPanelView = useAppStore((s) => s.setRightPanelView);
  const tasksPanelOpen = rightPanelOpenState && rightPanelView === 'tasks';
  const showGroupPanel = rightPanelOpenState && rightPanelView === 'groupManage';
  // 群组管理=标准整页（2026-11-23 用户令：按标准布局来，openface 三栏整页，禁弹层）：
  // 入口 router.push 整页路由（规范 28-UI-v1.0 §3.3），不再开右列面板。
  const router = useRouter();
  const [editDraft, setEditDraft] = useState(''); // 修改消息草稿（注入 SmartPrompt）
  const [sendReady, setSendReady] = useState(false); // 输入框是否有内容（发送钮可用态）
  const [replyMode, setReplyMode] = useState<'plan' | 'act'>('act'); // 接话模式：act=自动自由接话，plan=定点@接话（真后端 reply_mode）
  const [showThinking, setShowThinking] = useState(false); // 显示消息过程（溯源/行动报告）

  // 讨论直达：会话页"讨论"钮带 ?group=&topic= 进来 → 选群、自动发话题、自动发起讨论
  useEffect(() => {
    const run = async () => {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const topic = params.get('topic');
      const gid = params.get('group');
      if (!topic && !gid) return;
      window.history.replaceState({}, '', '/chat?view=groups'); // 清参数防刷新重放（二页合一后落对话群组视图）
      const s = useAIGroupsStore.getState();
      if (!s.groups || s.groups.length === 0) await s.fetchGroups();
      const list = useAIGroupsStore.getState().groups || [];
      const g = gid ? list.find(x => x.id === gid) : list[0];
      if (!g) return;
      await (s.selectGroup as any)(g);
      if (topic) {
        // 等 WS 连上（selectGroup 内建连接），最多 5s
        for (let i = 0; i < 25; i++) {
          if (useAIGroupsStore.getState().wsConnected) break;
          await new Promise(r => setTimeout(r, 200));
        }
        useAIGroupsStore.getState().sendGroupMessage(topic, 'comment'); // 自动把当前话题发布到群里
        setTimeout(() => useAIGroupsStore.getState().startDiscussion(topic, []), 800); // 自动发起讨论
      }
    };
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 任务看板常驻面板（Paperclip 看板式）：桌面端消息流右侧常驻，移动端全屏切换
  // （面板已整合进右列面板家族——tasksPanelOpen/showGroupPanel 为 rightPanelView 派生态）
  const [groupView, setGroupView] = useState('messages'); // 分类视图（与会话页共用）
  const [showViewTabs, setShowViewTabs] = useState(false); // 分类栏折叠（与会话页一致）
  // 编辑 Agent 的临时状态（已随「群组管理」面板迁移 group-manage-panel 自持）
  // 讨论触发 UI 状态

  const scrollRef = useRef<HTMLDivElement>(null);
  /* -- 消息历史刻度轨（左=agent 回复，右=用户消息；与会话页共用 MessageTimeline） -- */
  const timelineMsgs: TimelineMessage[] = useMemo(() => messages.map((m: any, i: number) => ({
    id: m.id || String(i),
    role: m.role === 'user' ? 'user' : 'agent',
    text: String(m.content || ''),
  })), [messages]);
  const agentEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'agent'), [timelineMsgs]);
  const userEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'user'), [timelineMsgs]);
  // 滚动当前刻度改由轨内自算（MessageTimelineRail scrollRef）——2026-12-09 大内容上滑闪烁根修①
  const timelineJump = useCallback((id: string) => {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  // 稳定引用：内联箭头破 MarkdownContent(memo)→大内容整块重排（上滑闪烁根修②）
  const handleCodeApply = useCallback((code: string) => {
    void copyToClipboard(code);
  }, []);

  /* ========== 副作用：移动端面板收起（面板在右列=与侧栏互斥由 app-shell 移动逻辑统一处理） ========== */
  /* 原「showGroupPanel 与侧栏/右栏互斥」效应删除：面板家族入右列后 rightPanelOpen 即面板开，
     旧判据恒真会秒关面板；移动互斥沿用 app-shell 移动侧栏逻辑（开侧栏=收右列） */
  useEffect(() => {
    if (isMobile) setRightPanelOpen(false);
  }, [isMobile, setRightPanelOpen]);

  /* ========== 副作用：消息列表自动滚动到底部 ========== */
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }); }, [messages]);

  /* ========== 副作用：自动选择第一个群组 ========== */
  useEffect(() => {
    if (!selectedGroup && groups.length > 0) {
      selectGroup(groups[0]);
    }
  }, [selectedGroup, groups, selectGroup]);

  /* ========== 工具函数 ========== */
  const getAgentById = (id?: string) => (selectedGroup?.agents || []).find(a => a.agent_id === id);

  /* ========== 发送消息（通过 WS） ========== */
  // 发送文本（SmartPrompt onSend 调用；@目标由上方目标选择器/消息前缀决定）
  const sendText = (raw: string) => {
    const text = raw.trim();
    if (!text || !selectedGroup || !wsConnected) return;
    // 不本地乐观添加——服务端回显 user_message 统一渲染（防重复显示）
    sendGroupMessage(text, 'comment');
  };

  /* ========== 发起讨论 ========== */

  /* ========== 取消讨论 ========== */
  const handleCancelDiscussion = () => {
    // 通过 WS 发送 cancel_discussion 消息
    cancelDiscussion();
  };


  /* ========== Agent 编辑/删除操作（已随「群组管理」面板迁移 group-manage-panel） ========== */

  /* ========== 渲染 ========== */
  return (
    <div className="flex flex-1 flex-col min-h-0 relative">
      {/* ===== 聊天头部：群组名称 + WS 连接状态 ===== */}
      {/* topbar：内容恒宽（按钮点击位置不动）；下边线随面板缩短，分类折叠钮随线平移居中 */}
      {!bare && (<div className="flex flex-col shrink-0">
      <div className="h-12 flex items-center px-2 lg:px-4 justify-between shrink-0">
        <div className="flex items-center gap-2">
          {/* 侧边栏切换按钮 */}
          <button onClick={(e) => { e.stopPropagation(); toggleSidebar(); if (isMobile) { setRightPanelOpen(false); setRightPanelView(null); } }}
            className="shrink-0 p-2 hover:bg-muted/50 active:bg-muted transition-colors text-muted-foreground touch-manipulation"
            aria-label="切换侧边栏">
            <PanelLeft className="w-4 h-4" />
          </button>
          {/* 群组图标和名称 */}
          <Users className="w-4 h-4 text-primary" />
          <span className="font-medium text-xs lg:text-sm">{selectedGroup?.name || t('aiGroups.selectGroup')}</span>
          {/* Agent 数量徽章 */}
          {selectedGroup && (
            <span className="text-xs text-muted-foreground px-1.5 py-0.5 rounded bg-muted">
              {selectedGroup.agents?.length || 0} Agent
            </span>
          )}
          {/* ===== WS 连接状态指示器 ===== */}
          <div className="flex items-center gap-1.5 ml-2">
            {wsConnected ? (
              <>
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-green-500"></span>
                </span>
                <span className="text-[10px] text-green-500 hidden lg:inline">已连接</span>
              </>
            ) : (
              <>
                <span className="flex h-2.5 w-2.5 rounded-full bg-red-500"></span>
                <span className="text-[10px] text-red-500 hidden lg:inline">未连接</span>
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {/* 任务看板开关（rightpanel 容器槽：与群组管理/目录区同簇互斥） */}
          {selectedGroup && (
            <button onClick={(e) => { e.stopPropagation(); const next = !tasksPanelOpen; setRightPanelView(next ? 'tasks' : null); setRightPanelOpen(next); }}
              className={`shrink-0 flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-muted/50 active:bg-muted transition-colors touch-manipulation ${tasksPanelOpen ? 'text-primary' : 'text-muted-foreground'}`}
              aria-label="切换任务板"
              title="任务看板">
              <ListChecks className="w-4 h-4" />
              <span className="text-[10px] font-medium">{tasks.length}</span>
            </button>
          )}
          {/* 群组管理按钮（任务看板同款：图标+计数+高亮） */}
          {selectedGroup && (
            <button onClick={(e) => { e.stopPropagation(); const next = !showGroupPanel; setRightPanelView(next ? 'groupManage' : null); setRightPanelOpen(next); }}
              className={`shrink-0 flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-muted/50 active:bg-muted transition-colors touch-manipulation ${showGroupPanel ? 'text-primary' : 'text-muted-foreground'}`}
              aria-label="群组设置"
              title="群组管理">
              <Settings className="w-4 h-4" />
              <span className="text-[10px] font-medium">{selectedGroup.agents?.length || 0}</span>
            </button>
          )}
          {/* 目录区面（rightpanel 容器槽「目录区」视图，O 契约；工作台只从右下角工作台钮进出） */}
          <button onClick={(e) => { e.stopPropagation(); const next = !(rightPanelOpenState && rightPanelView === 'files'); setRightPanelView(next ? 'files' : null); setRightPanelOpen(next); }}
            className={`shrink-0 p-2 hover:bg-muted/50 active:bg-muted transition-colors touch-manipulation ${rightPanelOpenState && rightPanelView === 'files' ? 'text-primary' : 'text-muted-foreground'}`}
            aria-label="切换目录区" title="目录区">
            <PanelLeft className="w-4 h-4 scale-x-[-1]" />
          </button>
        </div>
      </div>

      {/* topbar 下边线（缩短行）：TopbarLine */}
      <TopbarLine
        panelOpen={tasksPanelOpen || showGroupPanel}
        fullWidth={isMobile}
        expanded={showViewTabs}
        onToggleExpanded={() => setShowViewTabs(!showViewTabs)}
        toggleTitle={showViewTabs ? '收起视图切换' : '展开视图切换'}
      />
      </div>)}

      {/* ===== 主区域：消息流 + 看板式侧栏（平移展开带动画） ===== */}
      <div className="flex flex-1 min-h-0">
      {/* 消息流列（顶栏/分类栏在此列内：分类宽度=对话框宽度） */}
      <div className={`flex flex-1 min-w-0 flex-col ${isMobile && (tasksPanelOpen || showGroupPanel) ? 'hidden' : ''}`}>
      {/* 分类视图切换（与会话页共用 MessageViewTabs） */}
      {showViewTabs && selectedGroup && (
        <MessageViewTabs view={groupView} onChange={setGroupView} data={groupViewData} />
      )}
      <ChatStream scrollRef={scrollRef}
        railLeft={<MessageTimelineRail entries={agentEntries} scrollRef={scrollRef} onJump={timelineJump} side="left" className="relative" />}
        railRight={<MessageTimelineRail entries={userEntries} scrollRef={scrollRef} onJump={timelineJump} side="right" className="absolute top-0 bottom-0 z-10" style={{ position: 'absolute', right: 8 }} />}>
        {groupView === 'messages' && (<>
        {/* 未选择群组时的空状态 */}
        {!selectedGroup && (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
            <MessageSquare className="w-12 h-12 mb-4 opacity-40" />
            <p className="text-xs lg:text-sm">{t("aiGroups.selectOrCreateGroup")}</p>
          </div>
        )}
        {/* 群组已选但无消息时的欢迎状态 */}
        {selectedGroup && messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full max-w-md mx-auto text-center">
            <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
              <Users className="w-8 h-8 text-primary" />
            </div>
            <h3 className="text-lg font-semibold mb-2">{selectedGroup.name}</h3>
            <p className="text-xs lg:text-sm text-muted-foreground mb-4">{selectedGroup.description || t('aiGroups.multiAgentGroup')}</p>
            {/* 显示群组中的 Agent 成员 */}
            <div className="flex flex-wrap gap-2 justify-center">
              {(selectedGroup.agents || []).map((a, i) => {
                const Icon = ROLE_ICONS[a.role] || Bot;
                return (
                  <div key={i} className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg ${ROLE_BG_COLORS[a.role] || 'bg-muted'}`}>
                    <Icon className={`w-3.5 h-3.5 ${ROLE_COLORS[a.role]}`} />
                    <span className="text-xs font-medium">{a.name}</span>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground mt-6">{t("aiGroups.inputHint")}</p>
          </div>
        )}

        {/* ===== 消息列表渲染 ===== */}
        {messages.map(msg => {
          /* --- 系统消息：居中显示，灰色小字 --- */
          if (msg.role === 'system') {
            return (
              <div key={msg.id} className="flex justify-center">
                <div className="bg-muted/50 rounded-full px-3 py-1">
                  <p className="text-[11px] text-muted-foreground text-center">{msg.content}</p>
                </div>
              </div>
            );
          }

          /* --- 用户/Agent 消息：共用 MessageBubble 组件（与会话同一份样式代码，改动自动同步） --- */
          const isUser = msg.role === 'user';
          return (
            <MessageBubble key={msg.id} id={`msg-${msg.id}`} role={isUser ? 'user' : 'agent'} timestamp={msg.timestamp} name={isUser ? undefined : (msg.agent_name || 'Agent')}
              avatar={isUser ? undefined : resolveAgentAvatar(msg.agent_id || msg.agent_name)}
              text={msg.content}
              actions={{
                onRegenerate: () => sendText(`@${msg.agent_name || msg.agent_id} 请重新回答上面的问题`),
                onCheckpoint: () => { favoriteToKnowledge(msg.content); },
                onEdit: () => {
                  setEditDraft(msg.content);
                  useAIGroupsStore.getState().setMessages(prev => prev.filter(m => m.id !== msg.id));
                },
                onDelete: () => {
                  useAIGroupsStore.getState().setMessages(prev => prev.filter(m => m.id !== msg.id));
                },
              }}>
              <MarkdownContent content={msg.content} onCodeApply={handleCodeApply} />
              {showThinking && msg.metadata && Object.keys(msg.metadata).length > 0 && (
                <div className="mt-1.5 text-[10px] text-muted-foreground/50 font-mono border-t border-border/40 pt-1 space-y-0.5">
                  {msg.metadata.trigger_msg_id && <div>溯源 trigger: {String(msg.metadata.trigger_msg_id)}</div>}
                  {msg.metadata.trace_id && <div>trace: {String(msg.metadata.trace_id)}</div>}
                  {msg.metadata.action_report && <div>过程: {typeof msg.metadata.action_report === 'string' ? msg.metadata.action_report : JSON.stringify(msg.metadata.action_report)}</div>}
                </div>
              )}
            </MessageBubble>
          );
        })}
        </>)}
        {groupView !== 'messages' && <MessageViews view={groupView} data={groupViewData} onViewChange={setGroupView} />}

        {/* 正在发送指示器 */}
        {sendingMessage && (
          <div className="flex gap-3">
            <SuperAvatar size={32} bg="bg-primary/10" fallback={<Bot className="w-4 h-4 text-primary" />} />
            <div className="bg-muted rounded-xl px-4 py-2.5"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
          </div>
        )}

        {/* 讨论进行中指示器 — Agent 们正在思考讨论 */}
        {discussionLoading && (
          <div className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-amber-500/20 flex items-center justify-center">
              <MessageSquare className="w-4 h-4 text-amber-400" />
            </div>
            <div className="bg-muted/70 rounded-xl px-3 lg:px-4 py-2.5 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              <span className="text-xs text-muted-foreground">Agent 正在思考讨论中...</span>
              <button onClick={handleCancelDiscussion}
                className="ml-1 px-2 py-0.5 rounded text-[11px] text-red-400 hover:bg-red-500/10 transition-colors"
                title="停止讨论">
                停止讨论
              </button>
            </div>
          </div>
        )}

        {/* 正在输入指示器（来自其他用户） */}
        {wsTypingUsers.length > 0 && (
          <div className="flex gap-3">
            <SuperAvatar size={32} bg="bg-primary/10" fallback={<Bot className="w-4 h-4 text-primary" />} />
            <div className="bg-muted/50 rounded-xl px-3 py-2">
              <p className="text-xs text-muted-foreground">{wsTypingUsers.join(', ')} 正在输入...</p>
            </div>
          </div>
        )}
      </ChatStream>

      {/* ===== 输入框区域 ===== */}
      {selectedGroup && (
        <div className="px-3 lg:px-4 pt-3 pb-6 shrink-0">
          {/* ===== 输入框：共用会话页 SmartPrompt 组件（用户拍板：输入框必须共用） ===== */}
          <SmartPrompt
            initialTask={editDraft}
            sessionId={selectedGroup?.id}
            mentions={[
              { id: 'all', label: t('aiGroups.mentionAll', '所有人'), icon: <Users className="w-3.5 h-3.5 text-primary" /> },
              ...(selectedGroup?.agents || []).map((a: any) => ({ id: a.agent_id, label: a.name, icon: <Bot className="w-3.5 h-3.5 text-muted-foreground" /> })),
            ]}
            onFieldsChange={(f) => setSendReady(!!(f.task || '').trim())}
            onSend={(assembled) => { if (!wsConnected) return; sendText(assembled); setEditDraft(''); setSendReady(false); }}
            isLoading={sendingMessage}
            placeholder={!wsConnected ? '请等待 WebSocket 连接...' : t('aiGroups.inputPlaceholder')}
            controls={{
              mode: {
                value: replyMode,
                onToggle: () => {
                  const next = replyMode === 'plan' ? 'act' : 'plan';
                  setReplyMode(next);
                  sendText(`!reply_mode ${next === 'act' ? 'auto' : 'mentions'}`);
                },
              },
              thinking: { show: showThinking, onToggle: () => setShowThinking(v => !v) },
            }}
          />
        </div>
      )}
      </div>
      {/* 任务看板/群组管理面板已整合进右列面板家族（right-panel-family，同簇互斥右列内切换） */}
      </div>

    </div>
  );
}

// AgentMemberList / AgentLeaderboard / AddAgentSection 已迁移 group-manage-panel.tsx
// （右列「群组管理」面板本体，2026-11-21 面板家族整合——本文件不再保有成员管理 UI）
