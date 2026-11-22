'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User, FileText, Download, Eye, X, Loader2, ArrowUpRight, ArrowDownLeft } from 'lucide-react';
import { lanHub, FILE_MARK, type TransferState } from '@/lib/lan-transfer';
import { uploadDmFile, fetchDmFile, getDmPresence } from '@/lib/dm-api';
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

  // ::rtc:: 信令帧不渲染；::file:: 帧渲染为文件卡（竖轨/消息链同一过滤真源）
  const visibleMessages = useMemo(() => messages.filter(m => !(m.content || '').startsWith('::rtc::')), [messages]);

  // 竖轨刻度（与 agent 聊天同款）：左轨=对方消息（回复位），右轨=我的消息
  const timelineMsgs = useMemo<TimelineMessage[]>(
    () => visibleMessages.map(m => ({ id: m.id, role: m.mine ? 'user' : 'agent', text: m.content })),
    [visibleMessages],
  );
  const agentEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'agent'), [timelineMsgs]);
  const userEntries = useMemo(() => deriveTimelineEntries(timelineMsgs, 'user'), [timelineMsgs]);
  const agentActive = useTimelineActiveIndex(scrollRef, agentEntries);
  const userActive = useTimelineActiveIndex(scrollRef, userEntries);
  const timelineJump = useCallback((id: string) => {
    document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // ── 局域网直发（2026-11-22 用户令）：选完即发、逐块校验、实时速率 ──
  const fileRef = useRef<HTMLInputElement>(null);
  const [transfers, setTransfers] = useState<TransferState[]>([]);
  useEffect(() => {
    const off = lanHub.onUpdate((s) => {
      if (s.convId !== convId) return;
      setTransfers(prev => {
        const i = prev.findIndex(t => t.id === s.id);
        if (i < 0) return [...prev, s];
        const next = [...prev]; next[i] = s; return next;
      });
    });
    lanHub.bindSignalSend(convId, (payload) => { void sendDmMessage(convId, payload).catch(() => {}); });
    return () => { off(); };
  }, [convId]);

  const relayTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pendingFilesRef = useRef(new Map<string, File>());
  const relayedRef = useRef(new Set<string>());
  // 服务器中转（统一入口，防重入）：撤 P2P 卡 → XHR 进度上传 → ::file:: 留档卡
  const startRelay = useCallback((id: string, f: File) => {
    if (relayedRef.current.has(id)) return;
    relayedRef.current.add(id);
    const timer = relayTimers.current.get(id);
    if (timer) { clearTimeout(timer); relayTimers.current.delete(id); }
    (lanHub.sessions.get(id) as any)?.abort?.();
    setTransfers(prev => prev.filter(t => t.id !== id && t.id !== `relay-${id}`));
    const rid = `relay-${id}`;
    setTransfers(prev => [...prev, { id: rid, convId, name: f.name, size: f.size, bytes: 0, speed: 0, status: 'connecting', direction: 'send' } as TransferState]);
    uploadDmFile(convId, f, (loaded, _total, bps) => {
      setTransfers(prev => prev.map(t => t.id === rid ? { ...t, bytes: loaded, speed: bps, status: 'sending' } : t));
    }).then(async ({ file_id }) => {
      setTransfers(prev => prev.map(t => t.id === rid ? { ...t, bytes: f.size, status: 'done' } : t));
      const { message } = await sendDmMessage(convId, FILE_MARK + JSON.stringify({ name: f.name, size: f.size, file_id, lan: false }));
      appendMessages([message]);
    }).catch((err) => {
      setTransfers(prev => prev.map(t => t.id === rid ? { ...t, status: 'error', error: String(err).slice(0, 60) } : t));
    });
  }, [convId, appendMessages]);

  // 直发/中转路由（2026-11-22 用户令）：对端【在线且同局域网】→P2P 直发；
  // 【离线】零等待直转中转；【跨网段】ICE 不通（8s 上限/连接失败即刻）→中转
  const handlePickFiles = useCallback((files: FileList | null) => {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      void (async () => {
        let online = true;
        try {
          if (session.peer_id) online = (await getDmPresence(session.peer_id)).online;
        } catch { /* 查不到=按在线试直发（fail-open 到快路径） */ }
        if (!online) {
          startRelay(`off-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, f);
          return;
        }
        const st = lanHub.sendFile(convId, f, (p) => { void sendDmMessage(convId, p).catch(() => {}); });
        pendingFilesRef.current.set(st.id, f);
        relayTimers.current.set(st.id, setTimeout(() => {
          const sess = lanHub.sessions.get(st.id) as any;
          const ice = sess?.pc?.iceConnectionState;
          // 判据=ICE 实况：connected/completed=会话是活的绝不转（粗粒度 status 曾误杀
          // 「已应答等通道开」的活会话）；其余=真不通，转中转
          if (ice === 'connected' || ice === 'completed') return;
          startRelay(st.id, f);
        }, 8000)); // 8s ICE 上限（热机 2.8~3.2s、冷机偶超 5s——留余量防误降级）
      })();
    }
  }, [convId, session.peer_id, startRelay]);

  // 直传完成：发一条 ::file:: 历史卡（双方留档，标注局域网直传）
  const notifiedRef = useRef(new Set<string>());
  useEffect(() => {
    transfers.forEach(t => {
      if (t.direction === 'send' && !t.id.startsWith('relay-') && !t.id.startsWith('off-')) {
        if (t.status === 'done' || t.status === 'error') {
          const timer = relayTimers.current.get(t.id);
          if (timer) { clearTimeout(timer); relayTimers.current.delete(t.id); }
        }
        // P2P 失败（跨网段 ICE 不通等）→ 即刻转中转；用户主动取消（已取消）不转
        if (t.status === 'error' && t.error !== '已取消') {
          const f = pendingFilesRef.current.get(t.id);
          if (f) startRelay(t.id, f);
        }
        // P2P 直传完成 → ::file:: 留档卡（relay 卡在 startRelay 内自发）
        if (t.status === 'done' && !notifiedRef.current.has(t.id)) {
          notifiedRef.current.add(t.id);
          void sendDmMessage(convId, FILE_MARK + JSON.stringify({ name: t.name, size: t.size, sha: t.sha256, lan: true, path: t.path }))
            .then(({ message }) => appendMessages([message])).catch(() => {});
        }
      }
    });
  }, [transfers, convId, appendMessages]);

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
        {visibleMessages.map(msg => {
          const fc = (msg.content || '').startsWith(FILE_MARK)
            ? (() => { try { return JSON.parse(msg.content.slice(FILE_MARK.length)); } catch { return null; } })()
            : null;
          return (
            <MessageBubble
              key={msg.id}
              id={`msg-${msg.id}`}
              role={msg.mine ? 'user' : 'agent'}
              timestamp={msg.timestamp ? new Date(msg.timestamp) : null}
              avatar={msg.mine ? undefined : (session.avatar || undefined)}
              text={fc ? fc.name : msg.content}
            >
              {fc ? (
                <div className="rounded-lg border border-border/60 bg-background/80 px-3 py-2 min-w-[220px]">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-primary shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium truncate">{fc.name}</p>
                      <p className="text-[10px] text-muted-foreground">{fmtSize(fc.size)} · {fc.file_id ? '服务器中转（可离线取）' : fc.path === 'wan' ? 'P2P 外网直传' : fc.path === 'lan' ? '局域网直传' : 'P2P 直传'}</p>
                    </div>
                    {fc.file_id && (
                      <button
                        onClick={() => fetchDmFile(fc.file_id, fc.name).catch(() => {})}
                        className="flex items-center gap-1 px-2 py-1 rounded text-xs text-primary hover:bg-primary/10 transition-colors shrink-0"
                        title="下载"
                      >
                        <Download className="w-3.5 h-3.5" />
                        下载
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <MarkdownContent content={msg.content} onCodeApply={(code: string) => {
                  navigator.clipboard?.writeText(code).catch(() => {});
                }} />
              )}
            </MessageBubble>
          );
        })}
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

      {/* 直传面板（进行中/完成的传输卡：进度+速率+下载/预览/取消） */}
      {transfers.length > 0 && (
        <div className="mx-3 lg:mx-4 mb-2 space-y-1 rounded-lg border border-border/60 bg-muted/30 p-2">
          {transfers.map(t => (
            <TransferCard key={t.id} t={t} onAbort={() => (lanHub.sessions.get(t.id) as any)?.abort?.()} />
          ))}
        </div>
      )}
      {/* 输入条=SmartPrompt（与 agent 会话/群组同一输入框组件；Enter 发送，Shift+Enter 换行） */}
      <div className="px-3 lg:px-4 pt-3 pb-6 shrink-0">
        <div className="space-y-2 min-h-[80px]">
          <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { handlePickFiles(e.target.files); e.currentTarget.value = ''; }} />
          <SmartPrompt
            key={convId}
            placeholder={`发消息给 ${peerName}（Enter 发送，Shift+Enter 换行）`}
            isLoading={sending}
            onSend={(text) => void send(text)}
            onFileClick={() => fileRef.current?.click()}
          />
        </div>
      </div>
    </>
  );
}

function fmtSize(n: number): string {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

/** 传输卡（QQ 传输列表形制）：方向图标+文件名+进度条+实时速率+下载/预览/取消 */
function TransferCard({ t, onAbort }: { t: TransferState; onAbort: () => void }) {
  const pct = t.size ? Math.min(100, Math.round((t.bytes / t.size) * 100)) : 0;
  const speed = t.speed > 1048576
    ? `${(t.speed / 1048576).toFixed(1)} MB/s`
    : `${Math.max(1, Math.round(t.speed / 1024))} KB/s`;
  const save = () => {
    if (!t.blob) return;
    const url = URL.createObjectURL(t.blob);
    const a = document.createElement('a');
    a.href = url; a.download = t.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const preview = () => {
    if (!t.blob) return;
    const url = URL.createObjectURL(t.blob);
    useAppStore.getState().setPendingFilePreview({ url, name: t.name, mimeType: t.blob.type });
    useAppStore.getState().setRightPanelOpen(true);
  };
  return (
    <div className="flex items-center gap-2 text-xs">
      {t.direction === 'send'
        ? <ArrowUpRight className="w-3.5 h-3.5 text-primary shrink-0" />
        : <ArrowDownLeft className="w-3.5 h-3.5 text-green-500 shrink-0" />}
      <span className="truncate max-w-[130px]" title={t.name}>{t.name}</span>
      <span className="shrink-0 text-[9px] text-muted-foreground/70">{t.status === 'done' || t.path ? (t.path === 'wan' ? '外网直传' : t.path === 'lan' ? '局域网直传' : t.id.startsWith('relay-') || t.id.startsWith('off-') ? '服务器中转' : '') : ''}</span>
      <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${t.status === 'error' ? 'bg-red-500' : t.status === 'done' ? 'bg-green-500' : 'bg-primary'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="tabular-nums text-muted-foreground w-28 text-right shrink-0">
        {t.status === 'done' ? `${fmtSize(t.size)} 完成` : t.status === 'error' ? (t.error || '失败') : t.status === 'connecting' ? '连接中…' : `${pct}% ${speed}`}
      </span>
      {t.status === 'done' && t.blob && (
        <>
          <button onClick={preview} className="p-0.5 rounded hover:bg-muted text-muted-foreground" title="预览"><Eye className="w-3.5 h-3.5" /></button>
          <button onClick={save} className="p-0.5 rounded hover:bg-muted text-muted-foreground" title="下载"><Download className="w-3.5 h-3.5" /></button>
        </>
      )}
      {t.status !== 'done' && t.status !== 'error' && (
        <button onClick={onAbort} className="p-0.5 rounded hover:bg-red-500/10 text-red-500" title="取消"><X className="w-3.5 h-3.5" /></button>
      )}
    </div>
  );
}
