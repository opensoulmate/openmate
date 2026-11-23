'use client';
// 右列面板家族（2026-11-21 用户令「把群组的任务看板、群组管理和检查点、还有工作区整合到右侧列里面」）：
// 任务看板 / 群组管理 / 检查点 / 工作区（=当前工作目录查看器，用户拍板定义）——
// 四面板同簇互斥、全部右列内切换（PanelShell 同壳同款标题行，不做浮层不挪位）。
// preview 态=文件/网页预览流专用（非按钮簇，预览按钮直达）——零删减边界。
import { Bookmark, FolderOpen, ListChecks, Settings, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BoardPanel, WorkspacePanel } from '@opensoulmate/openface';
import { useAppStore, type ChatCheckpoint } from '@/stores/app-store';
import { useAIGroupsStore } from '@/stores/ai-groups-store';
import { AIGroupsTaskBoard } from '@/components/ai-groups-workspace';
import { GroupManagePanel } from '@/components/group-manage-panel';
import { WorkspaceClient } from '@/app/(app)/workspace/workspace-client';
import { SidebarProvider } from '@/components/ui/sidebar';

/** 检查点列表内容（原聊天窗 renderCheckpointList 本体迁右列，内容照旧） */
function CheckpointList() {
  const { t } = useTranslation();
  const checkpoints = useAppStore((s) => s.chatCheckpoints);
  const rollbackChatCheckpoint = useAppStore((s) => s.rollbackChatCheckpoint);
  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-2">
      {checkpoints.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
          <Bookmark className="w-8 h-8 mb-2 opacity-40" />
          <p className="text-xs">{t("chat.noCheckpoints", "No checkpoints saved")}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{t("chat.checkpointHint", "Click the bookmark icon on any agent message to save a checkpoint")}</p>
        </div>
      ) : (
        checkpoints.map((cp: ChatCheckpoint) => (
          <div key={cp.id} className="flex items-center justify-between p-3 rounded-lg border border-border bg-card hover:bg-muted/50 transition-colors">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium truncate">{cp.label}</p>
              <p className="text-[10px] text-muted-foreground">{new Date(cp.timestamp).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 })} · {cp.messages.length} msgs</p>
            </div>
            <button
              onClick={() => rollbackChatCheckpoint(cp.id)}
              className="shrink-0 ml-2 px-2.5 py-1.5 rounded-md text-xs text-primary hover:bg-primary/10 transition-colors"
            >
              {t("chat.rollback", "Rollback")}
            </button>
          </div>
        ))
      )}
    </div>
  );
}

/**
 * 右列面板家族开关：互斥单选（rightPanelView 单一真源）。
 * 工作区面板=当前工作目录查看器（cwd+文件树+文件预览）；预览态落 WorkspacePanel。
 */
export function RightPanelFamily({
  sessionId,
  pendingFilePreview,
  pendingWebUrl,
}: {
  sessionId: string;
  pendingFilePreview?: { url: string; name: string; mimeType?: string } | null;
  pendingWebUrl?: string | null;
}) {
  const view = useAppStore((s) => s.rightPanelView);
  const setRightPanelView = useAppStore((s) => s.setRightPanelView);
  const setRightPanelOpen = useAppStore((s) => s.setRightPanelOpen);
  const tasks = useAIGroupsStore((s) => s.tasks);
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const checkpoints = useAppStore((s) => s.chatCheckpoints);
  // 预览流（文件/网页）无按钮簇：rightPanelOpen 开而 view 未选=preview 态
  const effective = view ?? 'preview';

  if (effective === 'preview') {
    // 最后一个标签的关闭钮=收起整个右面板（2026-11-23 用户令「隐藏它」）
    return (
      <WorkspacePanel
        sessionId={sessionId}
        className="h-full"
        pendingFilePreview={pendingFilePreview}
        pendingWebUrl={pendingWebUrl}
        onLastTabClose={() => setRightPanelOpen(false)}
      />
    );
  }
  const closeBtn = (
    <button onClick={() => setRightPanelView(null)} aria-label="关闭面板" className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
      <X className="h-3 w-3" />
    </button>
  );
  if (effective === 'tasks') {
    return (
      <BoardPanel
        open
        fullWidth
        icon={<ListChecks className="w-3.5 h-3.5 text-primary" />}
        title="任务看板"
        count={`${tasks.length} 个任务`}
        extra={closeBtn}
      >
        <AIGroupsTaskBoard />
      </BoardPanel>
    );
  }
  if (effective === 'groupManage') {
    return (
      <BoardPanel
        open
        fullWidth
        icon={<Settings className="w-3.5 h-3.5 text-primary" />}
        title="群组管理"
        count={`${selectedGroup?.agents?.length || 0} 个成员`}
        extra={closeBtn}
      >
        <GroupManagePanel />
      </BoardPanel>
    );
  }
  if (effective === 'checkpoints') {
    return (
      <BoardPanel
        open
        fullWidth
        icon={<Bookmark className="w-3.5 h-3.5 text-primary" />}
        title="检查点"
        count={`${checkpoints.length} 个检查点`}
        extra={closeBtn}
      >
        <CheckpointList />
      </BoardPanel>
    );
  }
  // 'cwd' —— 工作区=底栏那个工作区本尊（用户令：合并到检查点所在的面板；/workspace 页与裙摆按钮不动）
  // 崩因已根修：PageLayout 的 useSidebar 需要 SidebarProvider 上下文（右列挂载点外于 provider，故套本地 provider）
  return (
    <BoardPanel
      open
      fullWidth
      icon={<FolderOpen className="w-3.5 h-3.5 text-primary" />}
      title="工作区"
      count="当前工作目录"
      extra={closeBtn}
    >
      <div className="flex-1 min-h-0 overflow-auto">
        <SidebarProvider>
          <WorkspaceClient />
        </SidebarProvider>
      </div>
    </BoardPanel>
  );
}
