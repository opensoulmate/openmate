'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'lucide-react';
import MarkdownContent from '@/components/markdown-content';
import { MessageBubble } from '@/components/message-bubble';
import { SuperAvatar } from '@/components/ui/super-ellipse';
import { SmartPrompt } from '@/components/smart-prompt';
import {
  ChatStream, ChatEmptyState, MessageTimelineRail,
  deriveTimelineEntries, useTimelineActiveIndex, type TimelineMessage,
} from '@opensoulmate/openface';
import { useAppStore } from '@/stores/app-store';
import { firstUnreadIndex } from '@/lib/unread-jump';
import {
  DM_EVENT_MESSAGE, DM_EVENT_READ,
  getDmMessages, markDmRead, sendDmMessage,
  type DmMessage, type DmMessageEvent, type DmReadEvent,
} from '@/lib/dm-api';

/** DM 会话行（侧栏 kind='dm' 的会话形状，聊天窗只取这四键） */
export interface DmSessionLike {
  id: string;
  name?: string;
  title?: string;
  avatar?: string;
  peer_id?: string;
}

/**
 * DM 聊天窗（内容区+输入条）——与 agent 会话/群组同款共用脸（2026-11-21 用户令
 * 「DM 禁另起一套」）：输入框=SmartPrompt（同一组件）、消息流=ChatStream（滚动/
 * 间距/竖轨同款）、气泡=MessageBubble+MarkdownContent 同款、空态=ChatEmptyState。
 * 流式无需（DM 是人↔人直聊），WS 实时收发走 om-dm-message/om-dm-read 事件
 * （dm-websocket 派发），已读回执=对方 dm_read 事件在我最后一条消息下展示「已读」。
 */
export function DmChatView({ session }: { session: DmSessionLike }) {
  const convId = session.id;
  const peerName = session.name || session.title || '对方';
  const [messages, setMessages] = useState<DmMessage[]>([]);
  const [peerReadAt, setPeerReadAt] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 消息追加（按 id 去重：REST 回包与 WS 回显可能先后各到一次）
  const appendMessages = useCallback((incoming: DmMessage[]) => {
    setMessages(prev => {
      const seen = new Set(prev.map(m => m.id));
      const fresh = incoming.filter(m => !seen.has(m.id));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
  }, []);

  // 历史加载（会话切换即拉）+ 打开即已读（对端收已读回执、本端未读归零）
  useEffect(() => {
    let alive = true;
    setMessages([]);
    setPeerReadAt(null);
    setError(null);
    getDmMessages(convId, 200).then(d => {
      if (alive) setMessages(d.messages || []);
    }).catch(() => {
      if (alive) setError('⚠️ 历史消息加载失败，请稍后重试');
    });
    markDmRead(convId).catch(() => { /* 已读位失败不阻断聊天 */ });
    return () => { alive = false; };
  }, [convId]);

  // WS 实时：收消息（当前会话）+ 已读回执
  useEffect(() => {
    const onMessage = (e: Event) => {
      const frame = (e as CustomEvent<DmMessageEvent>).detail;
      if (!frame || frame.conversation_id !== convId) return;
      appendMessages([frame.message]);
      // 打开本会话期间来信=即时已读（对端收已读回执）
      markDmRead(convId).catch(() => {});
    };
    const onRead = (e: Event) => {
      const frame = (e as CustomEvent<DmReadEvent>).detail;
      if (!frame || frame.conversation_id !== convId) return;
      // 只认对方的已读位（自己的已读回执不构成"对方已读"）
      if (session.peer_id && frame.user_id !== session.peer_id) return;
      setPeerReadAt(frame.last_read_at);
    };
    window.addEventListener(DM_EVENT_MESSAGE, onMessage);
    window.addEventListener(DM_EVENT_READ, onRead);
    return () => {
      window.removeEventListener(DM_EVENT_MESSAGE, onMessage);
      window.removeEventListener(DM_EVENT_READ, onRead);
    };
  }, [convId, session.peer_id, appendMessages]);

  // 新消息落底
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // 未读徽标直达（现有徽标体系同款）：badge 点击=定位到本会话第一条未读消息
  const pendingUnreadJump = useAppStore((s) => s.pendingUnreadJump);
  useEffect(() => {
    if (!pendingUnreadJump || pendingUnreadJump.sessionId !== convId) return;
    if (messages.length === 0) return;
    const target = messages[firstUnreadIndex(messages.length, pendingUnreadJump.count)];
    const el = target ? document.getElementById(`msg-${target.id}`) : null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      useAppStore.getState().setPendingUnreadJump(null);
    }
  }, [pendingUnreadJump, convId, messages]);

  // 竖轨刻度（与 agent 聊天同款）：左轨=对方消息（回复位），右轨=我的消息
  const timelineMsgs = useMemo<TimelineMessage[]>(
    () => messages.map(m => ({ id: m.id, role: m.mine ? 'user' : 'agent', text: m.content })),
    [messages],
  );
  const agentEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'agent'), [timelineMsgs]);
  const userEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'user'), [timelineMsgs]);
  const agentActive = useTimelineActiveIndex(scrollRef, agentEntries);
  const userActive = useTimelineActiveIndex(scrollRef, userEntries);
  const timelineJump = useCallback((id: string) => {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      const { message } = await sendDmMessage(convId, text);
      appendMessages([message]);
    } catch {
      // 发送失败必须可见（静默丢消息=最严重级）
      setError('⚠️ 发送失败，请重试');
    } finally {
      setSending(false);
    }
  }, [sending, convId, appendMessages]);

  // 已读回执展示：对方已读位覆盖我最后一条消息=「已读」（无事件前不冒充状态）
  const myLast = [...messages].reverse().find(m => m.mine);
  const peerReadCovered = !!(myLast && peerReadAt && myLast.timestamp && new Date(peerReadAt) >= new Date(myLast.timestamp));

  return (
    <>
      {/* 消息链（ChatStream 全局同款壳：滚动/间距/左右竖轨） */}
      <ChatStream
        scrollRef={scrollRef}
        railLeft={<MessageTimelineRail entries={agentEntries} activeIndex={agentActive} onJump={timelineJump} side="left" className="relative" />}
        railRight={<MessageTimelineRail entries={userEntries} activeIndex={userActive} onJump={timelineJump} side="right" className="absolute top-0 bottom-0 z-10 right-1.5" />}
      >
        {messages.length === 0 && !error && (
          <ChatEmptyState
            avatar={<SuperAvatar src={session.avatar} size={48} bg="bg-primary/10" fallback={<User className="w-6 h-6 text-primary" />} />}
            title={peerName}
            desc={`和 ${peerName} 的私聊——发条消息打个招呼吧`}
          />
        )}
        {messages.map(msg => (
          <MessageBubble
            key={msg.id}
            id={`msg-${msg.id}`}
            role={msg.mine ? 'user' : 'agent'}
            timestamp={msg.timestamp ? new Date(msg.timestamp) : null}
            avatar={msg.mine ? undefined : (session.avatar || undefined)}
            text={msg.content}
          >
            <MarkdownContent content={msg.content} onCodeApply={(code: string) => {
              navigator.clipboard?.writeText(code).catch(() => {});
            }} />
          </MessageBubble>
        ))}
        {/* 已读回执：对方已读位覆盖我最后一条消息时展示（真数据=dm_read 事件） */}
        {peerReadCovered && (
          <div className="flex justify-end pr-1">
            <span className="text-[10px] text-muted-foreground/60">已读</span>
          </div>
        )}
        {error && (
          <div className="flex justify-center">
            <span className="rounded border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-500">{error}</span>
          </div>
        )}
      </ChatStream>

      {/* 输入条=SmartPrompt（与 agent 会话/群组同一输入框组件；Enter 发送，Shift+Enter 换行） */}
      <div className="px-3 lg:px-4 pt-3 pb-6 shrink-0">
        <div className="space-y-2 min-h-[80px]">
          <SmartPrompt
            key={convId}
            placeholder={`发消息给 ${peerName}（Enter 发送，Shift+Enter 换行）`}
            isLoading={sending}
            onSend={(text) => void send(text)}
          />
        </div>
      </div>
    </>
  );
}
