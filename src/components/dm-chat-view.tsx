'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Send, Loader2, User } from 'lucide-react';
import MarkdownContent from '@/components/markdown-content';
import { MessageBubble } from '@/components/message-bubble';
import { SuperAvatar } from '@/components/ui/super-ellipse';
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
 * DM 聊天窗（内容区+输入条）——复用现有消息链 UI：气泡组件 MessageBubble 同款、
 * 正文 MarkdownContent 同款；流式无需（DM 是人↔人直聊），WS 实时收发走
 * om-dm-message/om-dm-read 事件（dm-websocket 派发），已读回执=对方 dm_read 事件
 * 在我最后一条消息下展示「已读」。
 */
export function DmChatView({ session }: { session: DmSessionLike }) {
  const convId = session.id;
  const peerName = session.name || session.title || '对方';
  const [messages, setMessages] = useState<DmMessage[]>([]);
  const [peerReadAt, setPeerReadAt] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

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

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      const { message } = await sendDmMessage(convId, text);
      appendMessages([message]);
      setInput('');
    } catch {
      // 发送失败必须可见（静默丢消息=最严重级）
      setError('⚠️ 发送失败，请重试');
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }, [input, sending, convId, appendMessages]);

  // 已读回执展示：对方已读位覆盖我最后一条消息=「已读」（无事件前不冒充状态）
  const myLast = [...messages].reverse().find(m => m.mine);
  const peerReadCovered = !!(myLast && peerReadAt && myLast.timestamp && new Date(peerReadAt) >= new Date(myLast.timestamp));

  return (
    <>
      {/* 消息链（与 agent 会话同一 MessageBubble 气泡组件） */}
      <div className="relative flex flex-1 min-h-0">
        <div ref={scrollRef} className="flex-1 min-w-0 overflow-y-auto pl-2 pr-7 lg:pl-6 lg:pr-12 py-3 lg:py-4 space-y-3 lg:space-y-4 chat-scrollbar relative">
          {messages.length === 0 && !error && (
            <div className="flex flex-col items-center [justify-content:safe_center] min-h-full text-muted-foreground">
              <SuperAvatar src={session.avatar} size={48} bg="bg-primary/10" fallback={<User className="w-6 h-6 text-primary" />} />
              <p className="mt-3 text-sm font-medium text-foreground">{peerName}</p>
              <p className="mt-1 text-xs">和 {peerName} 的私聊——发条消息打个招呼吧</p>
            </div>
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
        </div>
      </div>

      {/* 输入条（DM：纯文本 8000 字内，人↔人直聊无流式/无任务字段） */}
      <div className="px-3 lg:px-4 pt-3 pb-6 shrink-0">
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <textarea
            ref={inputRef}
            value={input}
            maxLength={8000}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={`发消息给 ${peerName}（Enter 发送，Shift+Enter 换行）`}
            rows={2}
            className="w-full resize-none bg-transparent px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[10px] text-muted-foreground/60 pl-1">{input.length > 0 ? `${input.length}/8000` : ''}</span>
            <button
              onClick={send}
              disabled={sending || !input.trim()}
              aria-label="发送"
              title="发送"
              className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              发送
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
