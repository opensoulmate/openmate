'use client';
// 群组管理整页（2026-11-23 用户令「我是说让你按这个布局来」+「不都是采用的openface吗」）：
// 标准三栏整页——setPageSidebar(LeftPanel 群列表) + PageLayout 主区 + 页内 detail 右列。
// 主区=群公告+群聊成员（用户参考图布局，GroupManagePanel 本体）。
// 规范依据 28-UI-v1.0 §3.3：禁止自建布局容器/弹层，入口 router.push 整页路由。
import { useEffect, useMemo, Suspense } from 'react';
import { Users, Bot, User } from 'lucide-react';
import { PageLayout } from '@/components/page-layout';
import { LeftPanel } from '@/components/left-panel';
import { useAppStore } from '@/stores/app-store';
import { useAIGroupsStore, type AIGroup } from '@/stores/ai-groups-store';
import { GroupManagePanel } from '@/components/group-manage-panel';
import { useRouter, useSearchParams } from 'next/navigation';

const TYPE_LABEL: Record<string, string> = { ai: 'AI 群', friend: '好友群', mixed: '协作群' };

function GroupManageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const setPageSidebar = useAppStore((s) => s.setPageSidebar);
  const groups = useAIGroupsStore((s) => s.groups);
  const selectedGroup = useAIGroupsStore((s) => s.selectedGroup);
  const fetchGroups = useAIGroupsStore((s) => s.fetchGroups);
  const selectGroup = useAIGroupsStore((s) => s.selectGroup);

  // ?group=<id> 深链落点（入口 router.push 整页带参）
  useEffect(() => {
    fetchGroups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const gid = searchParams.get('group');
    if (gid && groups.length > 0) {
      const g = groups.find((x) => x.id === gid);
      if (g && selectedGroup?.id !== gid) selectGroup(g);
    } else if (!gid && !selectedGroup && groups.length > 0) {
      selectGroup(groups[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, groups]);

  // 左栏=群列表（openface LeftPanel 标准注册）
  useEffect(() => {
    setPageSidebar(
      <LeftPanel
        items={groups as unknown as AIGroup[]}
        filter={(g: AIGroup, q: string) => (g.name || '').toLowerCase().includes(q)}
        renderItem={(g: AIGroup) => {
          const isActive = selectedGroup?.id === g.id;
          const Icon = (g as any).group_type === 'ai' ? Bot : (g as any).group_type === 'friend' ? User : Users;
          return (
            <button
              key={g.id}
              onClick={() => { selectGroup(g); router.replace(`/ai-groups/manage?group=${g.id}`); }}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm transition-colors text-left ${
                isActive ? 'bg-accent text-accent-foreground font-medium' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="flex-1 truncate">{g.name}</span>
              <span className="shrink-0 text-[10px] text-muted-foreground">{TYPE_LABEL[(g as any).group_type] || 'AI 群'}</span>
            </button>
          );
        }}
        placeholder="搜索群组…"
        header={
          <div className="px-3 py-3 border-b border-border">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-muted-foreground" />
              <span className="text-sm font-medium">群组管理</span>
            </div>
          </div>
        }
      />,
    );
    return () => setPageSidebar(null);
  }, [groups, selectedGroup, setPageSidebar, selectGroup, router]);

  const memberCount = useMemo(
    () => ((selectedGroup?.agents?.length || 0) + (((selectedGroup as any)?.users?.length) || 0)),
    [selectedGroup],
  );

  return (
    <PageLayout
      title={selectedGroup?.name || '群组管理'}
      icon={<Users className="w-5 h-5 text-primary" />}
      badge={selectedGroup ? `${memberCount} 个成员` : undefined}
    >
      <div className="h-full overflow-y-auto">
        <GroupManagePanel />
      </div>
    </PageLayout>
  );
}

export function GroupManageClient() {
  return (
    <Suspense fallback={null}>
      <GroupManageInner />
    </Suspense>
  );
}
