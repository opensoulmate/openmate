'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Bot, Users, User, Mail, AtSign, ListFilter, Check,
  MoreHorizontal, Plus, Wand2, MessageSquarePlus,
} from 'lucide-react';

/* ── /chat 对话页左栏搜索行：Teamily 模式（2026-11-21 用户令）────────────────
 * 搜索行 = [更多按钮][搜索框][加号]（与 AI 群组左栏同款形态：菜单浮层/行高/
 * 图标位/高亮态逐像素对齐，配色走本主题）。
 * 更多→筛选菜单六项（只上真数据过滤器）；加号→功能菜单（只上有真功能的，
 * 添加联系人=好友未立项不上，禁哑按钮）。
 * 组件命名跟视觉位置：ChatMoreButton（搜索框左）/ ChatAddButton（搜索框右）/
 * ChatFilterMenu（更多浮层）/ ChatAddMenu（加号浮层）。
 */

export type ChatFilterKey = 'all' | 'agent' | 'unread' | 'mention' | 'personal' | 'group';

/** 更多菜单·筛选六项（对图 Teamily：全部/智能体/未读/提及/个人/群组） */
export const CHAT_FILTER_ITEMS: { key: ChatFilterKey; label: string; icon: any }[] = [
  { key: 'all', label: '全部', icon: ListFilter },
  { key: 'agent', label: '智能体', icon: Bot },
  { key: 'unread', label: '未读', icon: Mail },
  { key: 'mention', label: '提及', icon: AtSign },
  { key: 'personal', label: '个人', icon: User },
  { key: 'group', label: '群组', icon: Users },
];

/** 菜单浮层（对图 Teamily：圆角浮层+细边+软阴影，行高/图标位/高亮态对图，配色走本主题） */
function ChatMenuLayer({ open, onClose, align, children }: {
  open: boolean; onClose: () => void; align: 'left' | 'right'; children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className={`absolute top-full mt-1.5 z-50 min-w-[184px] rounded-xl border border-border bg-popover p-1.5 elev-2 ${align === 'left' ? 'left-0' : 'right-0'}`}>
        {children}
      </div>
    </>
  );
}

/** 更多菜单（搜索框左按钮的浮层）：筛选六项，当前项高亮+勾 */
export function ChatFilterMenu({ filterKey, onFilter }: { filterKey: ChatFilterKey; onFilter: (k: ChatFilterKey) => void }) {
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
      <ChatMenuLayer open={open} onClose={() => setOpen(false)} align="left">
        {CHAT_FILTER_ITEMS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => { onFilter(key); setOpen(false); }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm transition-colors duration-200 ${filterKey === key ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted active:bg-muted/80'}`}
          >
            <Icon className="h-[22px] w-[22px] shrink-0" />
            <span className="flex-1 text-left">{label}</span>
            {filterKey === key && <Check className="h-4 w-4 shrink-0" />}
          </button>
        ))}
      </ChatMenuLayer>
    </div>
  );
}

/** 更多按钮（搜索框左）——视觉位置命名 */
export function ChatMoreButton({ filterKey, onFilter }: { filterKey: ChatFilterKey; onFilter: (k: ChatFilterKey) => void }) {
  return <ChatFilterMenu filterKey={filterKey} onFilter={onFilter} />;
}

/** 加号菜单（搜索框右按钮的浮层）：只上有真功能的——新建会话/新建群组/创建智能体（添加联系人不上：好友未立项） */
export function ChatAddMenu({ onNewSession, onNewGroup }: { onNewSession: () => void; onNewGroup: () => void }) {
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
      <ChatMenuLayer open={open} onClose={() => setOpen(false)} align="right">
        {/* 新建会话：现有能力（空白入口默认 SoulMate 新会话流） */}
        <button
          onClick={() => { onNewSession(); setOpen(false); }}
          className="flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm text-foreground hover:bg-muted active:bg-muted/80 transition-colors duration-200"
        >
          <MessageSquarePlus className="h-[22px] w-[22px] shrink-0" />
          <span className="flex-1 text-left">新建会话</span>
        </button>
        {/* 新建群组（二页合一后入口层唯一覆盖点）：展开建组表单（表单内创建/取消=确认层） */}
        <button
          onClick={() => { onNewGroup(); setOpen(false); }}
          className="flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm text-foreground hover:bg-muted active:bg-muted/80 transition-colors duration-200"
        >
          <Users className="h-[22px] w-[22px] shrink-0" />
          <span className="flex-1 text-left">新建群组</span>
        </button>
        {/* 创建智能体 → 现有 agent 管理/注册真入口（设置·Agent 管理） */}
        <button
          onClick={() => { setOpen(false); router.push('/settings#agentManage'); }}
          className="flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm text-foreground hover:bg-muted active:bg-muted/80 transition-colors duration-200"
        >
          <Wand2 className="h-[22px] w-[22px] shrink-0" />
          <span className="flex-1 text-left">创建智能体</span>
        </button>
        {/* 添加联系人=好友功能已立项未动工：菜单项不上（随好友项目上线），禁哑按钮 */}
      </ChatMenuLayer>
    </div>
  );
}

/** 通用「更多」筛选菜单（圆钮+同款浮层）：items 自定——群成员分组查看（好友/AI）等复用，一份实现 */
export function ChatMoreSelectMenu({ items, selectedKey, onSelect, ariaLabel, title }: {
  items: { key: string; label: string; icon: any }[];
  selectedKey: string;
  onSelect: (k: string) => void;
  ariaLabel?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        aria-label={ariaLabel || '更多筛选'} title={title || '筛选分组'}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      <ChatMenuLayer open={open} onClose={() => setOpen(false)} align="left">
        {items.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => { onSelect(key); setOpen(false); }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 min-h-[48px] text-sm transition-colors duration-200 ${selectedKey === key ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted active:bg-muted/80'}`}
          >
            <Icon className="h-[22px] w-[22px] shrink-0" />
            <span className="flex-1 text-left">{label}</span>
            {selectedKey === key && <Check className="h-4 w-4 shrink-0" />}
          </button>
        ))}
      </ChatMenuLayer>
    </div>
  );
}

/** 加号按钮（搜索框右）——视觉位置命名 */
export function ChatAddButton({ onNewSession, onNewGroup }: { onNewSession: () => void; onNewGroup: () => void }) {
  return <ChatAddMenu onNewSession={onNewSession} onNewGroup={onNewGroup} />;
}
