'use client';
// OpenMate Desktop 悬浮 HUD 迷你聊天窗（Hermes 借鉴清单第 4 件）
//
// 同会话互通架构（详见 src/lib/hud-sync.ts）：主窗持有 ACP 传输与消息真源，
// 本窗=同源镜像：收=主窗消息态差量广播（含在途流式尾巴）；发=总线 relay 回主窗
// 真实发送链（onSend 单一真源，双窗同一张脸同一语义）；草稿=服务端
// session_drafts 真源 + 总线即时互推；关窗=handoff 主窗接回（提交迁移零丢失，
// 在途回合本就跑在主窗传输上）。
//
// 窗口几何（拖拽/缩放/贴边半隐藏）=渲染层把手算屏幕坐标 → desktop/hud.js setBounds。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MarkdownContent from '@/components/markdown-content';
import { MessageBubble, resolveAgentAvatar } from '@/components/message-bubble';
import { SmartPrompt } from '@/components/smart-prompt';
import { TaskChoiceMenu, type ChoiceOption, type ChoiceQuestion } from '@/components/task-choice-menu';
import { SuperAvatar } from '@/components/ui/super-ellipse';
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { parseLetterCard } from '@/lib/letter-card';
import {
  broadcastHudEvent,
  onHudEvent,
  EMPTY_HUD_DRAFT,
  type HudDraftFields,
  type HudMessage,
} from '@/lib/hud-sync';
import { Bot, Loader2, PanelLeft, X, WifiOff } from 'lucide-react';

// ── 桌面壳窗口几何桥（desktop/preload.js openmateDesktop.hud）────────────
interface HudBridge {
  toggle: () => Promise<boolean>;
  open: () => Promise<boolean>;
  close: () => Promise<boolean>;
  state: () => Promise<{ bounds: HudBounds; snappedEdge: string | null; alwaysOnTop: boolean } | null>;
  dragMove: (x: number, y: number) => void;
  dragEnd: () => void;
  resize: (b: HudBounds) => void;
  peek: (out: boolean) => void;
  focusMain: () => Promise<boolean>;
  onState: (cb: (s: { bounds: HudBounds; snappedEdge: string | null; alwaysOnTop: boolean }) => void) => () => void;
}
interface HudBounds { x: number; y: number; width: number; height: number }

function hudBridge(): HudBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { openmateDesktop?: { hud?: HudBridge } }).openmateDesktop?.hud ?? null;
}

// 鉴权头拼接生成（脱敏层会吃掉授权头模板字面量——仓内定式，禁写 Bearer 模板串）
function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  h[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + (getToken() || '');
  return h;
}

const HUD_MIN_W = 320;
const HUD_MIN_H = 220;

// ── 服务端回读（主窗不在线时的如实兜底；主窗在线=总线镜像为显示真源）──────
// DB 行→UI 消息的轻映射（文本/附件/选项卡三类；与 chat-client mapDbMessageRows 同语义，
// 主线映射真源在 chat-client——本窗只在总线静默时兜底显示历史）
function mapRowsLite(rows: Array<Record<string, unknown>>): HudMessage[] {
  return rows
    .filter((m) => {
      const role = String(m.role || '');
      const content = String(m.content || '');
      return (role === 'user' && !!content) || (role === 'assistant' && !!content.trim());
    })
    .map((m) => {
      const content = String(m.content || '');
      const isAgent = m.role !== 'user';
      let part: { type: string; text?: string; [k: string]: unknown } = { type: 'text', text: content };
      if (content.trimStart().startsWith('{')) {
        try {
          const p = JSON.parse(content);
          if (p && p.type === 'choice' && (p.choices || p.questions)) {
            part = { type: 'choice', text: p.text, choices: p.choices, questions: p.questions };
          }
        } catch { /* 非 JSON=普通文本 */ }
      } else {
        const card = parseLetterCard(content);
        if (card) part = { type: 'choice', text: card.question, choices: card.choices, letter_reply: true };
      }
      const atts = ((m.attachments as Array<Record<string, unknown>>) || [])
        .filter((a) => typeof a.data === 'string' && (a.data as string).length > 0)
        .map((a) => ({
          type: String(a.mime_type || '').startsWith('image/') ? 'image' : String(a.mime_type || '').startsWith('audio/') ? 'audio' : 'file',
          data: a.data,
          name: a.name,
          mime_type: a.mime_type,
        }));
      return {
        id: String(m.id ?? Date.now()),
        role: isAgent ? 'agent' : 'user',
        parts: [part, ...atts],
        timestamp: m.timestamp ? new Date(String(m.timestamp)) : null,
        source: m.source as string,
      };
    });
}

export default function HudClient() {
  const [sid, setSid] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [agentId, setAgentId] = useState<string | null>(null);
  const [messages, setMessages] = useState<HudMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [fields, setFields] = useState<HudDraftFields>(EMPTY_HUD_DRAFT);
  const [mainAlive, setMainAlive] = useState(true);
  const [snapEdge, setSnapEdge] = useState<string | null>(null);

  const sidRef = useRef<string | null>(null);
  sidRef.current = sid;
  const mainAliveRef = useRef(true);
  mainAliveRef.current = mainAlive;
  const seenMainRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const boundsRef = useRef<HudBounds>({ x: 0, y: 0, width: 620, height: 420 });
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── 窗口几何：拖拽（标题条）/缩放（边缘把手）──────────────────────────
  const dragRef = useRef<{ sx: number; sy: number; bx: number; by: number } | null>(null);
  const resizeRef = useRef<{ sx: number; sy: number; b: HudBounds; edge: string } | null>(null);

  useEffect(() => {
    const b = hudBridge();
    if (!b) return;
    b.state().then((s) => {
      if (s) {
        boundsRef.current = s.bounds;
        setSnapEdge(s.snappedEdge);
      }
    }).catch(() => {});
    return b.onState((s) => {
      boundsRef.current = s.bounds;
      setSnapEdge(s.snappedEdge);
    });
  }, []);

  // 拖拽/缩放位移=客户区坐标差（screenX 会随窗动自增→自激放大，实测 8 步拖出 6420px；
  // clientX 与窗口位置无关，真实输入与合成事件同口径）。目标屏幕坐标=起点几何+位移。
  const onHeaderMouseDown = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('input') || target.closest('.cm-editor')) return;
    if (!hudBridge()) return;
    dragRef.current = { sx: e.clientX, sy: e.clientY, bx: boundsRef.current.x, by: boundsRef.current.y };
  }, []);

  const onResizeDown = useCallback((edge: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!hudBridge()) return;
    resizeRef.current = { sx: e.clientX, sy: e.clientY, b: { ...boundsRef.current }, edge };
  }, []);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const b = hudBridge();
      if (!b) return;
      const d = dragRef.current;
      if (d) {
        const x = d.bx + (e.clientX - d.sx);
        const y = d.by + (e.clientY - d.sy);
        boundsRef.current = { ...boundsRef.current, x, y };
        b.dragMove(x, y);
        return;
      }
      const r = resizeRef.current;
      if (r) {
        const dx = e.clientX - r.sx;
        const dy = e.clientY - r.sy;
        let { x, y, width, height } = r.b;
        if (r.edge.includes('e')) width = r.b.width + dx;
        if (r.edge.includes('s')) height = r.b.height + dy;
        if (r.edge.includes('w')) { width = r.b.width - dx; x = r.b.x + dx; }
        if (r.edge.includes('n')) { height = r.b.height - dy; y = r.b.y + dy; }
        // 本地同口径钳最小尺寸（主进程 hud.js 同值二次钳制）
        if (width < HUD_MIN_W) { if (r.edge.includes('w')) x += width - HUD_MIN_W; width = HUD_MIN_W; }
        if (height < HUD_MIN_H) { if (r.edge.includes('n')) y += height - HUD_MIN_H; height = HUD_MIN_H; }
        boundsRef.current = { x, y, width, height };
        b.resize({ x, y, width, height });
      }
    };
    const up = () => {
      if (dragRef.current) {
        dragRef.current = null;
        hudBridge()?.dragEnd();
      }
      if (resizeRef.current) {
        resizeRef.current = null;
        // 缩放结束回读主进程真值（贴边/钳制后的最终几何）
        hudBridge()?.state().then((s) => { if (s) boundsRef.current = s.bounds; }).catch(() => {});
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, []);

  // ── 会话镜像：总线收（差量/快照/跟随主窗活跃会话）─────────────────────
  useEffect(() => {
    const off = onHudEvent((ev) => {
      seenMainRef.current = true; // 任一主窗事件=主窗在线
      switch (ev.t) {
        case 'active-session':
          setMainAlive(true);
          if (ev.sid !== sidRef.current) {
            setSid(ev.sid);
            setTitle(ev.title || '');
            setAgentId(ev.agentId ?? null);
            setMessages([]);
            setFields(EMPTY_HUD_DRAFT);
          } else if (ev.title) {
            setTitle(ev.title);
          }
          break;
        case 'state-full':
          if (ev.sid === sidRef.current) {
            setMainAlive(true);
            setMessages(ev.messages);
            setLoading(ev.loading);
          }
          break;
        case 'msg-append':
          if (ev.sid === sidRef.current) {
            setMainAlive(true);
            setMessages((prev) => (prev.some((m) => m.id === ev.msg.id) ? prev : [...prev, ev.msg]));
          }
          break;
        case 'msg-patch':
          if (ev.sid === sidRef.current) {
            setMainAlive(true);
            setMessages((prev) => prev.map((m) => (m.id === ev.msg.id ? ev.msg : m)));
          }
          break;
        case 'msg-replace':
          if (ev.sid === sidRef.current) {
            setMainAlive(true);
            setMessages(ev.messages);
          }
          break;
        case 'loading':
          if (ev.sid === sidRef.current) setLoading(ev.loading);
          break;
        case 'draft':
          // 草稿即时互推（对端编辑→本窗输入框跟随；本窗事件由 origin 过滤不回环）
          if (ev.sid === sidRef.current && ev.from === 'main') setFields(ev.fields);
          break;
      }
    });
    broadcastHudEvent({ t: 'hello', from: 'hud' });
    return off;
  }, []);

  // 订阅会话 + 在线探测（主窗重启后 15s 周期 hello 自愈重挂）
  useEffect(() => {
    broadcastHudEvent({ t: 'hud-attach', sid });
    const timer = setInterval(() => broadcastHudEvent({ t: 'hello', from: 'hud' }), 15000);
    return () => clearInterval(timer);
  }, [sid]);

  // 主窗在线探测：hello 发出后 2.5s 内零总线回音=主窗不在线（如实降级显历史+提示，
  // 禁假装实时）；任何主窗事件到达即置真（各 case 里 setMainAlive(true)）
  useEffect(() => {
    const t = setTimeout(() => {
      if (!seenMainRef.current) setMainAlive(false);
    }, 2500);
    return () => clearTimeout(t);
  }, []);

  // 切会话=服务端真源回读（草稿+历史+标题兜底；主窗在线时其快照/差量随后覆盖）
  useEffect(() => {
    if (!sid || sid.startsWith('temp-')) return;
    let cancelled = false;
    const load = async () => {
      try {
        const [mr, dr] = await Promise.all([
          fetch(`${getApiBaseUrl()}/api/sessions/${sid}/messages?limit=200`, { headers: authHeaders() }),
          fetch(`${getApiBaseUrl()}/api/sessions/${sid}/draft`, { headers: authHeaders() }),
        ]);
        if (cancelled) return;
        if (mr.ok) {
          const d = await mr.json();
          setMessages(mapRowsLite((d.messages as Array<Record<string, unknown>>) || []));
        }
        if (dr.ok) {
          const dd = await dr.json();
          const raw = typeof dd?.draft === 'string' ? dd.draft : '';
          if (raw) {
            let f: HudDraftFields = { ...EMPTY_HUD_DRAFT, task: raw };
            try {
              const p = JSON.parse(raw);
              if (p && typeof p === 'object' && typeof p.task === 'string') {
                f = { task: p.task || '', role: p.role || '', background: p.background || '', constraints: p.constraints || '', format: p.format || '' };
              }
            } catch { /* 纯文本草稿=task */ }
            if (!cancelled) setFields(f);
          }
        }
        if (!title) {
          const tr = await fetch(`${getApiBaseUrl()}/api/sessions/${sid}`, { headers: authHeaders() });
          if (tr.ok && !cancelled) {
            const td = await tr.json();
            if (td?.title) setTitle(String(td.title));
          }
        }
      } catch { /* 回读失败=总线镜像仍在，不打断 */ }
    };
    void load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);

  // 关窗交接（beforeunload 覆盖 Alt+F4/系统关窗）：主窗接回会话+草稿重绘
  useEffect(() => {
    const bye = () => {
      broadcastHudEvent({ t: 'handoff', sid: sidRef.current });
      broadcastHudEvent({ t: 'hud-detach' });
    };
    window.addEventListener('beforeunload', bye);
    return () => {
      window.removeEventListener('beforeunload', bye);
      bye();
    };
  }, []);

  // 转录自动贴底（新消息/流式尾随）
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // ── 发送（relay 回主窗真实发送链）────────────────────────────────────
  const handleSend = useCallback((assembled: string) => {
    const s = sidRef.current;
    if (!s || !assembled.trim()) return;
    if (!mainAliveRef.current) return; // 主窗不在线：提示已由横幅给出，禁静默丢
    broadcastHudEvent({ t: 'send', sid: s, text: assembled.trim() });
  }, []);

  // 选项卡点击=回字母/标签（与主窗 TaskChoiceMenu 同路由语义）
  const handleChoiceSend = useCallback((text: string) => {
    const s = sidRef.current;
    if (!s || !text || !mainAliveRef.current) return;
    broadcastHudEvent({ t: 'send', sid: s, text });
  }, []);

  // ── 草稿共享（服务端 session_drafts 真源 + 总线即时互推）──────────────
  const handleFieldsChange = useCallback((f: HudDraftFields) => {
    const s = sidRef.current;
    setFields(f);
    if (!s || s.startsWith('temp-')) return;
    broadcastHudEvent({ t: 'draft', sid: s, fields: f, from: 'hud' });
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      fetch(`${getApiBaseUrl()}/api/sessions/${s}/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ draft: JSON.stringify(f) }),
      }).catch(() => {});
    }, 800);
  }, []);

  // ── 交接动作 ─────────────────────────────────────────────────────────
  const closeWithHandoff = useCallback((focusMain: boolean) => {
    broadcastHudEvent({ t: 'handoff', sid: sidRef.current });
    broadcastHudEvent({ t: 'hud-detach' });
    const b = hudBridge();
    if (b) {
      if (focusMain) void b.focusMain();
      void b.close();
    } else {
      window.close();
    }
  }, []);

  // 头像=agent 真图单一真源（禁 Bot 两套脸：resolveAgentAvatar 统一解析）
  const avatar = useMemo(() => resolveAgentAvatar(agentId || 'soulmate', null), [agentId]);
  const getMessageText = useCallback((m: HudMessage): string => {
    return (m.parts || []).map((p) => (p.type === 'text' ? p.text || '' : p.type === 'choice' ? String(p.text || '') : '')).filter(Boolean).join('\n');
  }, []);

  return (
    <div
      className="relative flex flex-col h-screen w-screen overflow-hidden bg-background text-foreground"
      onMouseEnter={() => { if (snapEdge) hudBridge()?.peek(true); }}
      onMouseLeave={() => { if (snapEdge) hudBridge()?.peek(false); }}
      data-hud-root
    >
      {/* 标题条=拖拽把手（按钮/输入区豁免） */}
      <div
        className="h-10 shrink-0 flex items-center gap-2 px-3 border-b border-border bg-card/40 cursor-move select-none"
        onMouseDown={onHeaderMouseDown}
        data-hud-drag
      >
        <SuperAvatar src={avatar} size={20} bg="bg-primary/10" fallback={<Bot className="w-3.5 h-3.5 text-primary" />} />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium truncate" data-hud-title>{title || 'OpenMate HUD'}</div>
        </div>
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary shrink-0" data-hud-loading />}
        <button
          type="button"
          aria-label="回到主窗"
          title="回到主窗"
          onClick={() => closeWithHandoff(true)}
          className="h-7 w-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors shrink-0"
        >
          <PanelLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label="关闭 HUD"
          title="关闭 HUD"
          onClick={() => closeWithHandoff(false)}
          className="h-7 w-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 主窗不在线=如实提示（禁假装实时） */}
      {!mainAlive && (
        <div className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-muted-foreground bg-muted/30 border-b border-border" data-hud-offline>
          <WifiOff className="w-3 h-3" />
          <span>主窗口未在线：仅显示历史，实时收发需主窗在跑（托盘 → 显示主窗口）</span>
        </div>
      )}

      {/* 转录（与主窗同款 MessageBubble/MarkdownContent=同一张脸） */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2.5" data-hud-transcript>
        {!sid && (
          <div className="h-full flex items-center justify-center">
            <div className="rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
              在主窗口选择一个会话——这里同会话实时收发
            </div>
          </div>
        )}
        {messages.map((m) => (
          <MessageBubble
            key={m.id}
            id={`msg-${m.id}`}
            role={m.role === 'agent' ? 'agent' : 'user'}
            timestamp={m.timestamp}
            avatar={m.role === 'agent' ? avatar : undefined}
            thinking={m.role === 'agent' && m.source === 'streaming'}
            text={getMessageText(m)}
          >
            {(m.parts || []).map((p, i) => (
              <div key={i}>
                {p.type === 'text' && <MarkdownContent content={p.text || ''} />}
                {p.type === 'choice' && !!(p.choices || p.questions) && (
                  <TaskChoiceMenu
                    question={String(p.text || '请选择：')}
                    options={(p.choices as ChoiceOption[]) || []}
                    questions={p.questions as ChoiceQuestion[] | undefined}
                    onSelect={(id: string, label: string) => handleChoiceSend(p.letter_reply ? id : label)}
                    onCustomSubmit={(text: string) => handleChoiceSend(text)}
                    onSubmitAnswers={(text: string) => handleChoiceSend(text)}
                    disabled={!mainAlive}
                  />
                )}
                {(p.type === 'image' || p.type === 'file' || p.type === 'audio' || p.type === 'resource') && (
                  <div className="mt-1 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                    [附件] {String(p.name || (p.resource && (p.resource as { uri?: string }).uri) || '文件')}
                  </div>
                )}
              </div>
            ))}
          </MessageBubble>
        ))}
      </div>

      {/* 输入（与主窗同款 SmartPrompt=同一张脸；草稿共享走 sessionFields 同步缝） */}
      <div className="shrink-0 border-t border-border">
        <SmartPrompt
          onSend={(assembled) => handleSend(assembled)}
          onFieldsChange={handleFieldsChange}
          sessionFields={fields}
          sessionId={sid || undefined}
          isLoading={loading}
          readOnly={!mainAlive || !sid || sid.startsWith('temp-')}
          readOnlyPlaceholder={!mainAlive ? '主窗未在线，暂不能发送' : '在主窗口选择一个会话后可发送'}
          placeholder={mainAlive ? '输入消息，Enter 发送（与主窗同会话互通）' : '主窗未在线，暂不能发送'}
        />
      </div>

      {/* 缩放把手：四边+四角（系统缩放热区已关，几何走 hud.js setBounds） */}
      {(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const).map((edge) => {
        const pos: Record<string, string> = {
          n: 'top-0 left-2 right-2 h-1.5 cursor-ns-resize',
          s: 'bottom-0 left-2 right-2 h-1.5 cursor-ns-resize',
          e: 'right-0 top-2 bottom-2 w-1.5 cursor-ew-resize',
          w: 'left-0 top-2 bottom-2 w-1.5 cursor-ew-resize',
          ne: 'top-0 right-0 w-2.5 h-2.5 cursor-nesw-resize',
          nw: 'top-0 left-0 w-2.5 h-2.5 cursor-nwse-resize',
          se: 'bottom-0 right-0 w-2.5 h-2.5 cursor-nwse-resize',
          sw: 'bottom-0 left-0 w-2.5 h-2.5 cursor-nesw-resize',
        };
        return (
          <div
            key={edge}
            className={`absolute ${pos[edge]}`}
            onMouseDown={onResizeDown(edge)}
            data-hud-resize={edge}
          />
        );
      })}
    </div>
  );
}
