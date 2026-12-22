"use client";

import { useCallback, useEffect, useMemo, useRef, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { MessageSquare, ChevronDown, ChevronRight, Plus, Trash2, Loader2 } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { SuperAvatar } from "@/components/ui/super-ellipse";
import { AgentLogoMark } from "@/components/ui/agent-logo";
import { AgentConnectionBadge } from "@/components/agent-connection-badge";
import { perfMark } from "@/lib/perf-marks";

// ── Types ────────────────────────────────────────────────────────

interface Session {
  id: string;
  name?: string;
  title?: string;
  platform?: string;
  chat_id?: string;
  last_message?: string;
  unread?: number;
  workspace?: string;
  last_active?: string;
  updated_at?: string;
  created_at?: string;
  message_count?: number;
  source?: string;
  tags?: string[];
  /** DM 会话（kind='dm'）：peer 头像/身份——行头像+聊天窗复用 */
  avatar?: string;
  kind?: string;
  peer_id?: string;
}

interface SourceGroup {
  source: string;
  label: string;
  icon: string;
  sessions: Session[];
  expanded: boolean;
}

export interface AgentInfo {
  id: string;
  name: string;
  icon: string;
  logo?: string;
  description: string;
  installed: boolean;
  available?: boolean;
  category?: string;
  path?: string;
  sessions: Session[];
  expanded: boolean;
  sourceGroups?: SourceGroup[];
  /** 缺凭据（detect support_tier=needs-credentials）：标灰+角标展示，禁新建会话 */
  needsCredentials?: boolean;
  /**
   * 产品本体分类（概念归位 2026-11-20）：
   * agent=真 agent（会话树只留它）；model-direct/model-runner/…=非 agent——
   * 裸模型聊天入口不进会话树（撤入口不删路由）。与 support_tier（可对话实测）正交。缺省=agent。
   * kind='dm'：用户私聊块（会话=DM 会话，peer 昵称+头像+未读徽标，与 agent 会话同列表共存）。
   */
  kind?: string;
  /** 连接来源（本机/远程）：真源=acp-proxy GET /agents 的 connection_* 字段 */
  connection_origin?: string;
  connection_addr?: string;
}

// ── Unread badge ─────────────────────────────────────────────────

function UnreadBadge({ count, onClick }: { count: number; onClick?: (e: MouseEvent) => void }) {
  if (count <= 0) return null;
  const cls = "inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-destructive text-white text-label-sm font-bold leading-none shrink-0";
  // 未读徽标直达（2026-11-21 用户报障根修）：badge 可点击=跳到对应未读消息（用户令②）
  if (onClick) {
    return (
      <span
        role="button"
        tabIndex={0}
        title="跳到未读消息"
        onClick={onClick}
        onKeyDown={(e) => { if (e.key === 'Enter') onClick(e as unknown as MouseEvent); }}
        className={cls + " cursor-pointer hover:opacity-80"}
      >
        {count > 99 ? '99+' : count}
      </span>
    );
  }
  return (
    <span className={cls}>
      {count > 99 ? '99+' : count}
    </span>
  );
}

// ── Props ────────────────────────────────────────────────────────

interface ConversationTreeProps {
  agents: AgentInfo[];
  activeSessionId: string | null;
  getUnread: (session: Session) => number;
  onToggleAgent: (agentId: string) => void;
  onToggleSourceGroup: (agentId: string, source: string) => void;
  onSelectSession: (session: Session, agent: AgentInfo) => void;
  onNewSession?: (agentId: string) => void;
  onDeleteSession?: (sessionId: string) => void;
  /** 未读徽标直达（2026-11-21）：badge 点击=定位到该会话第一条未读消息 */
  onUnreadJump?: (session: Session, agent: AgentInfo, count: number) => void;
  /** Optional search query — filters agents/sessions when non-empty */
  search?: string;
  /** 筛选无命中时的诚实空态（如「提及」无数据源、「群组」不在本列表）——不传=维持加载态 */
  emptyState?: ReactNode;
  /** Optional class for the root container */
  className?: string;
}

// ── Component ────────────────────────────────────────────────────

export function ConversationTree({
  agents,
  activeSessionId,
  getUnread,
  onToggleAgent,
  onToggleSourceGroup,
  onSelectSession,
  onNewSession,
  onDeleteSession,
  onUnreadJump,
  search,
  emptyState,
  className,
}: ConversationTreeProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

  // Filter agents/sessions when search is active
  const displayAgents = useMemo(() => {
    const q = (search || '').trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(a => {
      const nameMatch = a.name.toLowerCase().includes(q);
      const sessionMatch = a.sessions.some(s =>
        (s.title || s.name || '').toLowerCase().includes(q) ||
        (s.last_message || '').toLowerCase().includes(q)
      );
      return nameMatch || sessionMatch;
    }).map(a => ({
      ...a,
      expanded: true, // auto-expand when searching
      sourceGroups: a.sourceGroups?.map(g => ({
        ...g,
        expanded: true,
        sessions: g.sessions.filter(s =>
          a.name.toLowerCase().includes(q) ||
          (s.title || s.name || '').toLowerCase().includes(q) ||
          (s.last_message || '').toLowerCase().includes(q)
        ),
      })).filter(g => g.sessions.length > 0),
    }));
  }, [agents, search]);

  // Sort sessions: unread first, then by last_active desc
  const sortSessions = (sessions: Session[]) =>
    sessions.slice().sort((a, b) => {
      const ua = getUnread(a), ub = getUnread(b);
      if (ua > 0 && ub === 0) return -1;
      if (ua === 0 && ub > 0) return 1;
      const ta = a.last_active || a.updated_at || '';
      const tb = b.last_active || b.updated_at || '';
      return tb.localeCompare(ta);
    });

  // ── 概念归位终版（2026-11-20 用户再拍板"模型直连有什么意义"）：会话树只留真 agent ──
  // 裸模型聊天入口整个从会话树撤掉（不是分组是移除）：Ollama / DeepSeek-R1 (Ollama) 等
  // 不进列表；acp 路由代码保留（路由在、入口无，不删能力）。Ollama 归位监控页
  // "模型运行器"状态块。会话树=真 agent（含 DeepSeek Harness）+ 用户私聊块（kind='dm'），
  // 一个不少。
  const agentEntries = displayAgents.filter(a => (a.kind || 'agent') === 'agent' || a.kind === 'dm');

  // 三段 mark 之「树可见」（2026-11-21 可观测性铁律，内容级）：首次渲染出非空 agent 行即打点
  const treeMarkedRef = useRef(false);
  useEffect(() => {
    if (!treeMarkedRef.current && agentEntries.length > 0) {
      treeMarkedRef.current = true;
      perfMark('tree-visible');
    }
  }, [agentEntries.length]);

  const renderAgentBlock = (agent: AgentInfo) => (
          <div key={agent.id}>
            {/* Agent header */}
            <div className={`flex items-center justify-between px-2 py-2 lg:py-1.5 h-12 overflow-hidden hover:bg-state-hover active:bg-state-press group touch-manipulation${agent.needsCredentials ? ' opacity-60' : ''}`}>
              <button onClick={() => onToggleAgent(agent.id)} className="flex items-center gap-1.5 flex-1 min-w-0">
                {agent.expanded
                  ? <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" strokeWidth={1.5} />
                  : <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" strokeWidth={1.5} />}
                {/* 集成 agent logo 呈现层试点（用户令 2026-12-22）：超椭圆暗底托+官方品牌标+
                    同族 monogram+统一饱和度档。自家 SoulMate 标（已拍板超椭圆定稿方向，在途
                    任务）与私聊块不动。用户点头后再铺其余出现面。 */}
                {agent.id === 'soulmate' || agent.kind === 'dm' ? (
                  <SuperAvatar src={agent.logo || agent.icon} alt={agent.name} size={20} fallback={<span className="text-sm">{agent.icon}</span>} />
                ) : (
                  <AgentLogoMark src={agent.logo || undefined} name={agent.name} id={agent.id} size={20} />
                )}
                {/* truncate 行内全名悬浮可读（TitleTips 同款 .om-tip）：徽标占宽后长名截断不丢信息 */}
                <span className="text-sm font-medium truncate" title={agent.name}>{agent.name}</span>
                {/* 本机/远程连接标识（同组件复用 agent 管理页同款徽标）；DM 块非 agent 不标 */}
                {agent.kind !== 'dm' && (
                  <AgentConnectionBadge origin={agent.connection_origin} addr={agent.connection_addr} />
                )}
                {agent.needsCredentials && (
                  <span
                    data-testid="needs-credentials-badge"
                    className="shrink-0 text-label-sm leading-none px-1 py-0.5 rounded border border-warning/40 bg-warning/10 text-warning dark:text-warning"
                    title={t("sidebar.needsCredentialsHint", "缺 API 凭据，补齐后可对话")}
                  >
                    {t("sidebar.needsCredentials", "需凭据")}
                  </span>
                )}
              </button>
              {(() => {
                const agentUnread = agent.sessions.reduce((s, session) => s + getUnread(session), 0);
                return agentUnread > 0 ? (
                  <UnreadBadge count={agentUnread} onClick={(e) => {
                    e.stopPropagation();
                    // 未读徽标直达：跳到该 agent 第一条未读会话的第一条未读消息
                    const target = sortSessions(agent.sessions).find(s => getUnread(s) > 0);
                    if (target) onUnreadJump?.(target, agent, getUnread(target));
                  }} />
                ) : (
                  <span className="text-label-sm text-muted-foreground shrink-0">{agent.sessions.length}</span>
                );
              })()}
              {/* 缺凭据=禁新建会话（不进新建）：不渲染 + 按钮；DM 块无"新建会话"语义（发起私聊走用户目录选人） */}
              {!agent.needsCredentials && agent.kind !== 'dm' && (
                <button
                  onClick={(e) => { e.stopPropagation(); onNewSession?.(agent.id); }}
                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-primary/10 text-muted-foreground hover:text-primary transition-[color,background-color,opacity] shrink-0"
                  title={t("sidebar.newChat", "新建会话")}
                >
                  <Plus size={13} />
                </button>
              )}
            </div>

            {/* Source groups or flat sessions — mobile: always flat (2-level), desktop: 3-level tree */}
            {agent.expanded && !isMobile && agent.sourceGroups && agent.sourceGroups.length > 0 ? (
              agent.sourceGroups.map(group => (
                <div key={group.source}>
                  <button onClick={() => onToggleSourceGroup(agent.id, group.source)}
                    className="w-full flex items-center gap-1.5 pl-6 pr-3 py-2 lg:py-1.5 h-12 overflow-hidden hover:bg-state-hover active:bg-state-press touch-manipulation transition-colors">
                    {group.expanded
                      ? <ChevronDown className="w-3 h-3 text-muted-foreground shrink-0" strokeWidth={1.5} />
                      : <ChevronRight className="w-3 h-3 text-muted-foreground shrink-0" strokeWidth={1.5} />}
                    <span className="text-xs">{group.icon}</span>
                    <span className="text-xs font-medium text-muted-foreground">{group.label}</span>
                    {(() => {
                      const groupUnread = group.sessions.reduce((s, session) => s + getUnread(session), 0);
                      return groupUnread > 0 ? (
                        <span className="ml-auto"><UnreadBadge count={groupUnread} onClick={(e) => {
                          e.stopPropagation();
                          const target = sortSessions(group.sessions).find(s => getUnread(s) > 0);
                          if (target) onUnreadJump?.(target, agent, getUnread(target));
                        }} /></span>
                      ) : (
                        <span className="text-label-sm text-muted-foreground ml-auto">{group.sessions.length}</span>
                      );
                    })()}
                  </button>
                  {group.expanded && sortSessions(group.sessions).map(session => {
                    const unread = getUnread(session);
                    const isActive = activeSessionId === session.id;
                    return (
                      <div key={session.id}
                        role="button" tabIndex={0}
                        onClick={(e) => { e.stopPropagation(); onSelectSession(session, agent); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelectSession(session, agent); }}
                        className={cn(
                          "group w-full text-left pl-8 lg:pl-12 pr-3 py-1.5 h-12 overflow-hidden hover:bg-state-hover active:bg-muted transition-colors cursor-pointer touch-manipulation",
                          isActive && "bg-primary/12 text-primary"
                        )}>
                        <div className="flex items-center gap-1.5">
                          {session.kind === 'dm' ? (
                        // DM 会话行：peer 头像（昵称在行标题）——与 agent 会话同列表共存
                        <SuperAvatar src={session.avatar} alt={session.name || ''} size={20} fallback={<MessageSquare className={cn("w-3 h-3", isActive ? "text-primary" : "text-muted-foreground")} />} />
                      ) : (
                        <MessageSquare className={cn("w-3 h-3 shrink-0", isActive ? "text-primary" : "text-muted-foreground")} />
                      )}
                          <span className={cn("text-xs truncate flex-1", unread > 0 ? "font-bold" : "", isActive && "text-primary")}>{session.name || session.title || "未命名"}</span>
                          <UnreadBadge count={unread} onClick={(e) => { e.stopPropagation(); onUnreadJump?.(session, agent, unread); }} />
                          {/* DM 会话无删除端点（语义删除留待 /api/dm 专用端点）——不落哑删除钮 */}
                      {onDeleteSession && session.kind !== 'dm' && (
                            <button
                              onClick={(e) => { e.stopPropagation(); onDeleteSession(session.id); }}
                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-all"
                              title="删除会话"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                        {isMobile && session.last_message ? (
                          <div className="text-label-sm text-muted-foreground truncate ml-4.5 mt-0.5">
                            {session.last_message}
                          </div>
                        ) : (session.last_active || session.updated_at) ? (
                          <div className="text-label-sm text-muted-foreground ml-4.5 mt-0.5">
                            {new Date(session.last_active || session.updated_at!).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ))
            ) : (
              agent.expanded && <>
              {sortSessions(agent.sessions).map(session => {
                const unread = getUnread(session);
                const isActive = activeSessionId === session.id;
                return (
                  <div key={session.id}
                    role="button" tabIndex={0}
                    onClick={(e) => { e.stopPropagation(); onSelectSession(session, agent); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') onSelectSession(session, agent); }}
                    className={cn(
                      "group w-full text-left pl-8 pr-3 py-1.5 h-12 overflow-hidden hover:bg-state-hover active:bg-muted transition-colors cursor-pointer touch-manipulation",
                      isActive && "bg-primary/12 text-primary"
                    )}>
                    <div className="flex items-center gap-1.5">
                      {session.kind === 'dm' ? (
                        // DM 会话行：peer 头像（昵称在行标题）——与 agent 会话同列表共存
                        <SuperAvatar src={session.avatar} alt={session.name || ''} size={20} fallback={<MessageSquare className={cn("w-3 h-3", isActive ? "text-primary" : "text-muted-foreground")} />} />
                      ) : (
                        <MessageSquare className={cn("w-3 h-3 shrink-0", isActive ? "text-primary" : "text-muted-foreground")} />
                      )}
                      <span className={cn("text-xs truncate flex-1", unread > 0 ? "font-bold" : "", isActive && "text-primary")}>{session.name || session.title || "未命名"}</span>
                      <UnreadBadge count={unread} onClick={(e) => { e.stopPropagation(); onUnreadJump?.(session, agent, unread); }} />
                      {/* DM 会话无删除端点（语义删除留待 /api/dm 专用端点）——不落哑删除钮 */}
                      {onDeleteSession && session.kind !== 'dm' && (
                        <button
                          onClick={(e) => { e.stopPropagation(); onDeleteSession(session.id); }}
                          className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-all"
                          title="删除会话"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                    {isMobile && session.last_message ? (
                      <div className="text-label-sm text-muted-foreground truncate ml-4.5 mt-0.5">
                        {session.last_message}
                      </div>
                    ) : (session.last_active || session.updated_at) ? (
                      <div className="text-label-sm text-muted-foreground ml-4.5 mt-0.5">
                        {new Date(session.last_active || session.updated_at!).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              </>
            )}

            {agent.expanded && agent.sessions.length === 0 && (
              <div className="pl-8 pr-3 py-1">
                <div className="py-1 text-xs text-muted-foreground italic">
                  {t("chat.noSessions")}
                </div>

              </div>
            )}
          </div>
  );

  return (
    <div className={cn("flex-1 overflow-y-auto", className)}>


      {displayAgents.length === 0 ? (
        emptyState || (
        <div className="flex-1 flex items-center justify-center min-h-[200px]">
          <div className="flex items-center gap-2 text-xs text-muted-foreground animate-pulse">
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
            <span>{t("common.loading", "加载中...")}</span>
          </div>
        </div>
        )
      ) : (
        <>
          {/* 真 agent（会话树只有真 agent；裸模型入口已撤） */}
          {agentEntries.map(renderAgentBlock)}
        </>
      )}
    </div>
  );
}
