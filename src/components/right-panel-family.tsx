'use client';
// 右列检查点列（M 命名归位 2026-12-03，openface 契约）：openface RightPanelColumn 标准件——
// 256 行内滑出列 + 列内四钮切换行（O：检查点/任务看板/群组设置/目录区 互斥单选）+ Q 默认弹出。
// 原右列面板家族内容零删减、全部归位到新形态对应缝（样式只在 openface 一处）：
//   检查点 → checkpoints 视图（openface CheckpointList + store 真源，回滚链不动）；
//   任务看板 → tasks 视图（AIGroupsTaskBoard，自带头=hideHeader + headerExtra 关闭钮）；
//   群组管理 → groupManage 视图（GroupManagePanel + 原标题行 群组管理·N 个成员·关闭）；
//   工作区=当前工作目录查看器（cwd）→ files 目录区视图（openface WorkspaceBrowser，真源端点）；
//   预览流（文件/网页）→ 工作区家族 preview 形态（app-shell workspace 槽 WorkspaceFamily）。
import { useCallback, useEffect, useMemo } from 'react';
import { Bookmark, FolderOpen, Settings, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  RightPanelColumn, CheckpointList, SubagentTaskTable, WorkspaceBrowser,
  type RightPanelColumnView,
} from '@opensoulmate/openface';
import { usePathname } from 'next/navigation';
import { useAppStore, type ChatCheckpoint } from '@/stores/app-store';
import { useAIGroupsStore } from '@/stores/ai-groups-store';
import { Info, SquareKanban, UserCog } from 'lucide-react';
import { AIGroupsTaskBoard } from '@/components/ai-groups-workspace';
import { GroupManagePanel } from '@/components/group-manage-panel';
import { CleanupSessionsPanel } from '@/components/cleanup-sessions-panel';
import { SchedulePanel } from '@/components/schedule-panel';
import { getApiBaseUrl, getAcpBaseUrl } from '@/lib/api-client';

/* CloseFaceButton 已拆（2026-12-03 用户令）：视图头禁挂容器关闭钮，开合只走主区折叠钮 */

/**
 * rightpanel 检查点列内容装配（P 五件套之右列）：openface RightPanelColumn 标准件，
 * 消费侧只绑视图内容（真数据零假造）；开合/互斥/默认弹出（Q）由标准件 store 承担。
 */
/** 右列内容集随主区（2026-12-03 用户令「其他页面的 rightpanel 内容应该是根据 mainpanel
 *  的内容显示的」）：每菜单只挂跟主区相关的面板（对话=四件缺省目录区、群组=四件缺省
 *  群组设置，均用户点名）。
 *  2026-12-05 用户怒令：「右侧面板内容应该是根据当前页面的主要内容相关」——修前除会话外
 *  全部页面兜底挂任务看板（执行过程随看板带出），谁也没让保留。现在：任务看板只在
 *  会话/群组（自身执行链看板）；其余页面只显各自注册的详情/操作面板（setPageRightPanel），
 *  没有相关内容=右列整个不出，不硬塞无关面板。 */
type RPView = 'files' | 'checkpoints' | 'tasks' | 'groupManage' | 'cleanup';
const ROUTE_VIEWS: Array<[RegExp, RPView[]]> = [
  [/^\/chat/, ['files', 'checkpoints', 'tasks', 'groupManage', 'cleanup']],   // 对话（用户点名：缺省目录区；cleanup=2026-12-05 用户令「rightpanel 里加一个清理按钮」）
  [/^\/ai-groups/, ['groupManage', 'tasks']],                      // 群组=会话（执行链看板+群组设置，用户点名缺省群组设置）
  [/^\/(workspace|docs|download)/, ['files']],                     // 文件类=目录区真操作面
];
const FALLBACK_VIEWS: RPView[] = [];
function routeViewsFor(pathname: string | null): RPView[] {
  const p = pathname || '';
  for (const [re, v] of ROUTE_VIEWS) if (re.test(p)) return v;
  return FALLBACK_VIEWS;
}

export function RightPanelFamily() {
  const { t } = useTranslation();
  // 路由=新上下文：容器内容槽随主区切缺省（用户显式切换后仍随窗口走）
  const pathname = usePathname();
  const routeViews = routeViewsFor(pathname);
  // 会话页判定（以往任务表=会话作用域内容，只随会话页挂载）：/chat 路由
  const isChat = /^\/chat/.test(pathname || '');
  // 页内右格搬进右列（2026-12-03 用户令「把那个移动进入 rightpanel」）：页面把选中详情列
  // 注册进 store（setPageRightPanel），右列第一槽=详情随主区内容显；换选中即随动
  const pageRightPanel = useAppStore((s) => s.pageRightPanel);
  useEffect(() => {
    // 路由=新上下文：有详情显详情（内容随主区），无详情=该菜单集合首个（可为空=右列不出）
    useAppStore.getState().setRightPanelView(pageRightPanel ? 'page-detail' : (routeViews[0] ?? 'page-detail'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, pageRightPanel]);
  const checkpoints = useAppStore((s) => s.chatCheckpoints);
  const rollbackChatCheckpoint = useAppStore((s) => s.rollbackChatCheckpoint);
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);

  // ── 检查点动作闭环（2026-12-11 断头修复 A#12/#14）：面板接真动作端点 ──
  // 真源=acp-proxy :8092 /api/checkpoints（agent-state/checkpoints.db）：
  // 列表/创建/批准/驳回/restore 全走真端点；后端不可达=只显本地书签（静默，禁编数据）。
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(
          `${getAcpBaseUrl()}/api/checkpoints?session_id=${encodeURIComponent(activeSessionId ?? '')}&limit=50`,
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!alive || !Array.isArray(data?.checkpoints)) return;
        const rows: ChatCheckpoint[] = data.checkpoints.map((row: any) => ({
          id: `remote-${row.checkpoint_id}`,
          messageId: row.checkpoint_id,
          timestamp: (row.timestamp ?? 0) * 1000,
          messages: row.state_snapshot?.messages ?? [],
          label:
            row.metadata?.label ||
            row.state_snapshot?.label ||
            `检查点 ${String(row.checkpoint_id ?? '').slice(0, 8)}`,
          backendId: row.checkpoint_id,
          decision: row.decision || '',
          restored: (row.restore_count ?? 0) > 0,
        }));
        useAppStore.getState().mergeChatCheckpoints(rows);
      } catch {
        // 后端不可达：本地书签照常，不编造远端行
      }
    })();
    return () => {
      alive = false;
    };
  }, [activeSessionId]);

  // 动作：本地书签未落库的先真创建（POST /api/checkpoints）再动作——每个按钮都落到真状态
  const actOnCheckpoint = useCallback(
    async (id: string, action: 'approve' | 'reject' | 'restore') => {
      const st = useAppStore.getState();
      const cp = st.chatCheckpoints.find((c) => c.id === id);
      if (!cp) return;
      try {
        let backendId = cp.backendId;
        if (!backendId) {
          const created = await fetch(`${getAcpBaseUrl()}/api/checkpoints`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session_id: activeSessionId ?? '',
              label: cp.label,
              messages: cp.messages,
            }),
          });
          if (!created.ok) return;
          const row = await created.json();
          backendId = row.checkpoint_id;
          st.updateChatCheckpoint(id, { backendId });
        }
        const res = await fetch(`${getAcpBaseUrl()}/api/checkpoints/${backendId}/${action}`, {
          method: 'POST',
        });
        if (!res.ok) return;
        const data = await res.json();
        st.updateChatCheckpoint(id, {
          decision: data.checkpoint?.decision ?? cp.decision,
          restored: action === 'restore' ? true : cp.restored,
        });
      } catch {
        // 动作失败不假装成功：状态不更新（真机可见差异）
      }
    },
    [activeSessionId],
  );

  const handleApprove = useCallback((id: string) => void actOnCheckpoint(id, 'approve'), [actOnCheckpoint]);
  const handleReject = useCallback((id: string) => void actOnCheckpoint(id, 'reject'), [actOnCheckpoint]);
  // 回滚=先真 restore（载入状态快照+restore_count 留痕），再把快照消息落到聊天窗
  const handleRollback = useCallback(
    async (id: string) => {
      await actOnCheckpoint(id, 'restore');
      rollbackChatCheckpoint(id);
    },
    [actOnCheckpoint, rollbackChatCheckpoint],
  );

  const views: RightPanelColumnView[] = useMemo(() => ([
    // 文件区置首（2026-12-03 用户令）：切换行按钮排最前，且默认视图=文件区（都默认显示文件区）
    {
      id: 'files',
      title: '目录区', // 命名=目录区，勿叫工作区（防与 workspace 弹出混淆）
      icon: <FolderOpen className="w-4 h-4" />, // Z1：目录区=文件夹语义
      count: '当前工作目录',
      extra: (
        <>
          <button
            onClick={() => window.dispatchEvent(new CustomEvent('om-workspace-create'))}
            className="flex items-center gap-1.5 min-h-8 rounded-lg border border-border bg-transparent px-3 text-sm font-medium text-foreground hover:bg-muted transition-colors whitespace-nowrap shrink-0 touch-manipulation"
            aria-label="创建目录"
            title="创建目录"
          >
            ＋ 创建目录
          </button>
        </>
      ),
      // 工作台浏览器已沉入 openface（WorkspaceBrowser=WorkspaceClient(bare) 标准件）：
      // 真源端点 GET {apiBase}/api/dir、POST {apiBase}/api/execute，零假数据
      content: <WorkspaceBrowser bare apiBase={getApiBaseUrl()} />,
    },
    {
      id: 'checkpoints',
      title: t('chat.checkpoints', '检查点'),
      icon: <Bookmark className="w-4 h-4" />,
      count: `${checkpoints.length} 个检查点`,
      // 数字角标已撤（2026-12-03 用户令）：数量在标题行「N 个检查点」，图标上不重复
      content: (
        <CheckpointList
          checkpoints={checkpoints.map((cp) => ({
            id: cp.id,
            label: cp.label,
            timestamp: cp.timestamp,
            messages: cp.messages,
            status: [
              cp.decision === 'approved' ? t('chat.cpApproved', '已批准') : '',
              cp.decision === 'rejected' ? t('chat.cpRejected', '已驳回') : '',
              cp.restored ? t('chat.cpRestored', '已恢复') : '',
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
          onRollback={handleRollback}
          onApprove={handleApprove}
          onReject={handleReject}
          labels={{
            empty: t('chat.noCheckpoints', 'No checkpoints saved'),
            hint: t('chat.checkpointHint', 'Click the bookmark icon on any agent message to save a checkpoint'),
            rollback: t('chat.rollback', 'Rollback'),
            approve: t('chat.approve', '批准'),
            reject: t('chat.reject', '驳回'),
          }}
        />
      ),
    },
    {
      id: 'tasks',
      title: '任务看板',
      icon: <SquareKanban className="w-4 h-4" />, // 形象款（2026-12-03 用户令）：看板列
      hideHeader: true, // 自带头（AIGroupsTaskBoard 头行）
      // 任务列表归一（2026-12-17 用户令「以往任务可以放到右面板里面，原来那里面
      // 就有任务列表吧」）：子智能体「以往任务」挪进右面板任务视图（一个任务列表
      // 一个家，禁两个任务列表并存——状态条就地展开已撤，右面板列表=唯一任务列表）。
      // 会话作用域：只在会话页且有会话时挂（右列内容随主区；群组页/无会话不渲染
      // 不取数）。数据同源=GET /api/agent/subagent-status tasks 明细，表格形态守
      // 右面板铁则（表格永远保持表格/值行 pre-wrap 禁 truncate/禁关闭钮）。
      content: (
        <>
          {isChat && activeSessionId ? (
            <div className="border-b border-border">
              <SubagentTaskTable apiBase={getAcpBaseUrl()} sessionId={activeSessionId} />
            </div>
          ) : null}
          <AIGroupsTaskBoard />
        </>
      ),
    },
    {
      id: 'groupManage',
      title: '群组管理',
      icon: <UserCog className="w-4 h-4" />, // 形象款（2026-12-03 用户令）：成员+设置
      count: `${selectedGroup?.agents?.length || 0} 个成员`,
      content: <GroupManagePanel />,
    },
    {
      // 清理历史会话（2026-12-05 用户令「直接在 rightpanel 里面加一个清理按钮」）：
      // 切换行常驻具象钮（Trash2）→ 操作面板（操作类归 rightpanel）；两段式固定接口
      id: 'cleanup',
      title: '清理历史会话',
      icon: <Trash2 className="w-4 h-4" />,
      hideHeader: true, // 自带头（标准标题行 清理历史会话），禁双头
      content: <CleanupSessionsPanel />,
    },
  ]), [checkpoints, handleApprove, handleReject, handleRollback, selectedGroup, t, isChat, activeSessionId]);

  // 内容集随主区（2026-12-03 用户令）：该菜单只挂相关面板，无关面板不出现
  const routeScopedViews = views.filter((v) => routeViews.includes(v.id as RPView));
  // 详情槽=页面注册的原页内右格（hideHeader：内容自带标题行，禁双头）。
  // 有详情=只显详情（2026-12-03 用户令「不相关的目录区和检查点去掉」：详情=该页编辑操作面，
  // 通用目录区/检查点与该页不相关不挂）
  // 详情槽恒在（2026-12-05 用户令「谁让你把右面板删掉的」：容器常驻，只是内容随主区
  // ——有详情只显详情（2026-12-03「不相关的目录区和检查点去掉」原令保留），无详情时
  // 追加该菜单相关面板（会话/群组/文件类）；其余页=详情槽空态，右列容器不消失）。
  const detailView: RightPanelColumnView = {
    id: 'page-detail', title: '详情', hideHeader: true,
    icon: <Info className="w-4 h-4" />, content: pageRightPanel,
  };
  const allViews: RightPanelColumnView[] = pageRightPanel
    ? [detailView]
    : [detailView, ...routeScopedViews];
  // 日程常驻挂件（2026-12-17 用户令「右面板应该有一个常驻功能就是日程」）：
  // dock 槽=恒在（不随 rightPanelView/路由/会话切换消失，日程是全局面非会话面）；
  // 容器 RightPanelColumn 恒在、无关闭钮（右面板铁则）。
  return <RightPanelColumn views={allViews} width={256} dock={<SchedulePanel />} />;
}
