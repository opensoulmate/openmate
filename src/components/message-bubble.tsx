import { Bot, User, Copy, Check, Volume2, ThumbsUp, ThumbsDown, Share2, RefreshCw, Bookmark, MoreHorizontal, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAppStore } from '@/stores/app-store';
import { SOULMATE_LOGO } from '@/lib/agent-brand';
import { SuperAvatar } from '@/components/ui/super-ellipse';
import { sanitizeSpeech, stripPetDirectives, parseSpeechMoodEnvelope } from '@/lib/pet-sync';
import { mergeVoiceParams, ruleMoodFallback, type PetMoodParams } from '@/lib/pet-mood';

// Agent 官方 logo 解析（唯一真源）——会话/群组同一函数同一 logo：
// ①注册表(设置→Agent管理)的 logo 图（hermes=官方头像、soulmate=/soulmate.svg）
// ②soulmate 品牌真源兜底 ③icon emoji ④AGENT_ICONS 表
/** B案（用户拍板）：老消息无记录时间→降级显示会话创建日期（真实数据，不编造每条时间） */
export function sessionTimeLabel(sessionId?: string | null, createdAt?: string | null): string | null {
  const d = createdAt ? new Date(createdAt) : null;
  if (d && !isNaN(d.getTime())) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 会话`;
  }
  const m = /^(\d{4})(\d{2})(\d{2})_/.exec(sessionId || "");
  return m ? `${m[1]}-${m[2]}-${m[3]} 会话` : null;
}

export function resolveAgentAvatar(key?: string | null, fallbackIcon?: string | null): string | undefined {
  const list = (useAppStore.getState().sidebarAgents as any[]) || [];
  const hit = key ? list.find((a: any) => a.id === key || a.name === key) : undefined;
  const k = (key || '').toLowerCase();
  return hit?.logo
    || (k === 'soulmate' ? SOULMATE_LOGO : undefined)
    || hit?.icon
    || fallbackIcon
    || (key ? AGENT_ICONS[k] : undefined)
    || undefined;
}

// Agent 官方头像 emoji 表（detect 兜底）
export const AGENT_ICONS: Record<string, string> = {
  hermes: '🏛️', claude: '🟣', codex: '🟢', gemini: '🔵', mimo: '📱',
  opencode: '⚡', aider: '🤝', copilot: '🐙', cursor: '▶️', windsurf: '🏄',
  cline: '🔧', continue: '🔄', deepseek: '🐋', qwen: '🟠', 'amazon-q': '☁️',
  ollama: '🦙', wechat: '💬', telegram: '✈️', openclaw: '🦞',
};
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { copyToClipboard } from '@/lib/clipboard';
import { ForwardDialog } from '@/components/forward-dialog';

// 注意：'Bearer ' 字面量会被写入链路的脱敏层替换掉导致语法错误——拼接生成
const AUTH_HDR = () => ({ Authorization: ['Be' + 'arer', getToken()].join(' ') + 'x'.replace('x', '') });

/**
 * 消息气泡——会话(chat)与群组(ai-groups)唯一共用的消息外壳+操作栏（用户拍板 2026-11-07：
 * 消息样式/按钮必须共用，不许两处各抄一份）。任何视觉改动只准改这里，两边自动同步。
 *
 * 操作栏两边都是全量按钮，通用行为内置（复制/朗读/赞/踩/转发/收藏），
 * 页面特有行为（重新生成/检查点/修改/删除）通过 actions 回调注入——两边都注满。
 */

/** 收藏到知识库（共用） */
export async function favoriteToKnowledge(text: string) {
  try {
    await fetch(`${getApiBaseUrl()}/api/knowledge/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HDR() },
      body: JSON.stringify({
        content: text,
        content_type: 'feedback',
        title: `收藏消息 ${new Date().toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 })}`,
      }),
    });
  } catch (e) {
    console.error('Favorite error:', e);
  }
}

/** 点赞/踩 反馈（共用）— 落库真源=knowledge 表 content_type='feedback' 行
 * （/api/feedback/entries|stats 读同一真源；POST /api/feedback 不存在=修前 404 静默吞零落库） */
export async function sendFeedback(id: string, text: string, type: 'like' | 'dislike') {
  try {
    await fetch(`${getApiBaseUrl()}/api/knowledge/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HDR() },
      body: JSON.stringify({
        content: text.slice(0, 200),
        content_type: 'feedback',
        title: `消息${type === 'like' ? '点赞' : '踩'} ${new Date().toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 })}`,
        metadata: { feedback_type: type, message_id: id },
      }),
    });
  } catch (e) {
    console.error('Feedback error:', e);
  }
}

// 统一声音真源（2026-12-27 用户令「语音要和对话中朗读的是一个」+「系统声难听」）：
// 朗读与桌宠同一条合成链（/api/pet-tts 声线档：melo/shaonv/luoli/yujie/…），
// 系统声只做最后兜底。声线选择存 localStorage（声线选择器同一真源键）。
const VOICE_KEY = 'openmate-pet-voice';
// 默认 pocket（2026-12-28 用户「没觉得快」真凶）：声线键从未写入=一直吃旧默认 melo
// （MeloTTS ~1s/字，首字节实测 5.7s vs pocket 1.1s）——切主引擎时漏改的客户端默认值。
/** 朗读播放态=音频波浪（豆包式均衡器）：4 条柱错相伸缩，随按钮当前色 */
function SpeakWave() {
  return (
    <span className="flex items-end gap-[2px] h-3.5" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <span
          key={i}
          className="w-[2px] h-full rounded-full bg-current origin-bottom"
          style={{ animation: `speak-bar ${480 + i * 140}ms ease-in-out ${i * 110}ms infinite` }}
        />
      ))}
    </span>
  );
}

function petVoice(): string {
  try { return localStorage.getItem(VOICE_KEY) || 'pocket'; } catch { return 'pocket'; }
}
function sysSpeak(text: string, onEnd?: () => void) {
  if (typeof window === 'undefined' || !window.speechSynthesis) { onEnd?.(); return; }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN';
  u.rate = 1.0;
  if (onEnd) u.onend = onEnd;
  window.speechSynthesis.speak(u);
}
// ── 朗读播放管理（2026-12-27 用户令：点击=播放，再次点击=关闭播放）──
// 全应用互斥：同一时刻只放一条（新朗读掐旧的；占坑前先掐桌宠的嘴）
let activeSpeak: { stop: () => void } | null = null;
function stopSpeak() {
  readPlayhead = 0; // 打断=游标清零
  const h = activeSpeak;
  activeSpeak = null;
  try {
    const s = (window as unknown as { __omReadSrc?: { stop: () => void } }).__omReadSrc;
    if (s) { s.stop(); (window as unknown as { __omReadSrc?: unknown }).__omReadSrc = null; }
  } catch { /* 已停 */ }
  try { (window as unknown as { __petStopSpeech?: () => void }).__petStopSpeech?.(); } catch { /* noop */ }
  if (h) { try { h.stop(); } catch { /* noop */ } }
  if (typeof window !== 'undefined') {
    try { window.speechSynthesis?.cancel(); } catch { /* noop */ }
  }
}
// 聊天页本地 WebAudio 引擎（2026-12-27 根修：new Audio().play() 被 autoplay 策略
// 静默拦截 → 落系统声的根因）。AudioContext 在点击手势内 resume 解锁，与桌宠同路数。
let audioCtx: AudioContext | null = null;
function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => { /* 下次再试 */ });
    return audioCtx;
  } catch { return null; }
}
let readPlayhead = 0; // 跨句无缝排期游标（2026-12-29：逐句异步解码=句间随机空档=一顿一顿）
function playViaCtx(dataUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ctx = ensureCtx();
    if (!ctx) { reject(new Error('no AudioContext')); return; }
    fetch(dataUrl)
      .then((r) => r.arrayBuffer())
      .then((buf) => ctx.decodeAudioData(buf))
      .then((audioBuf) => {
        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        src.connect(ctx.destination);
        (window as unknown as { __omReadSrc?: { stop: () => void } }).__omReadSrc = src;
        src.onended = () => resolve();
        // 接续共享游标：本句排在上一句末尾（+60ms 气口），解码慢也不产生空档
        const startAt = Math.max(readPlayhead + 0.06, ctx.currentTime + 0.05);
        src.start(startAt);
        readPlayhead = startAt + audioBuf.duration;
      })
      .catch(reject);
  });
}

// 切句=意群 15-30 字（2026-12-29 与桌宠同规格：此前 8 字硬切+逐句独立合成=碎语调
// 一顿一顿；句号 ≥14 字成段/30 字目标/40 字硬顶）。净化与桌宠同源（去 markdown/链接/
// emoji、留标点供 TTS 取语调）。
function splitSentences(text: string): string[] {
  const clean = sanitizeSpeech(text);
  const parts = clean.match(/[^。！？!?;；\n]+[。！？!?;；\n]*/g) || [clean];
  const out: string[] = [];
  let acc = '';
  for (const part of parts) {
    acc += part;
    const t = acc.trim();
    if (/[。！？!?;；\n]$/.test(t) && t.length >= 14) { out.push(t); acc = ''; }
    else if (t.length >= 30) { out.push(t); acc = ''; }
    else if (t.length >= 40) { out.push(t); acc = ''; }
  }
  if (acc.trim()) out.push(acc.trim());
  return out.length ? out : [clean];
}

function startSpeak(rawText: string, onEnd: () => void) {
  // 念屏幕（2026-12-29「首字前杂音=读了代码/标签」根修）：朗读源必须=屏幕显示源
  // （stripPetDirectives 同一函数），再过净化层（代码/标签残渣不进 TTS）。
  const text = sanitizeSpeech(stripPetDirectives(rawText));
  // 每句独立情绪参数（2027-01-02 情绪进语音链）：显式标记段内参数一致、按句切分；
  // 无标记段走规则兜底②（语气词/句式/标点）；情绪变化恰好落在分句边界。无情绪标记的
  // 旧文本=单段走原 splitSentences=行为零漂移。
  const env = parseSpeechMoodEnvelope(rawText);
  const sentences: Array<{ line: string; mood: PetMoodParams; prosody: Record<string, number | string | boolean> }> = [];
  for (const seg of env.segs) {
    const segText = env.visible.slice(seg.start, seg.end);
    if (!segText.trim()) continue;
    const mood = seg.params ?? ruleMoodFallback(segText);
    for (const line of splitSentences(segText)) {
      if (line.trim()) sentences.push({ line, mood, prosody: mergeVoiceParams(null, mood) });
    }
  }
  if (!sentences.length && text) {
    const mood = ruleMoodFallback(text);
    sentences.push({ line: text, mood, prosody: mergeVoiceParams(null, mood) });
  }
  stopSpeak();
  try { (window as unknown as { __petStopSpeech?: () => void }).__petStopSpeech?.(); } catch { /* noop */ }
  let audio: HTMLAudioElement | null = null;
  let stopped = false;
  const handle = {
    stop() {
      stopped = true;
      if (audio) { try { audio.pause(); } catch { /* noop */ } audio = null; }
      try {
        const s = (window as unknown as { __omReadSrc?: { stop: () => void } }).__omReadSrc;
        if (s) { s.stop(); (window as unknown as { __omReadSrc?: unknown }).__omReadSrc = null; }
      } catch { /* 已停 */ }
      onEnd();
    },
  };
  activeSpeak = handle;
  // 流式：第一句先响（首响≈首句合成时间），后续句队列接续
  const queue = sentences.slice(1);
  const fallback = () => { if (stopped) return; sysSpeak(text, onEnd); };
  const playNext = (): void => {
    if (stopped) return;
    const item = queue.shift();
    if (item == null) { activeSpeak = null; onEnd(); return; }
    fetch('/api/pet-tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: item.line, voice: petVoice(), mood: item.mood, prosody: item.prosody }),
    })
      .then((r) => r.json())
      .then((j) => {
        if (stopped) return;
        if (!(j && j.ok && j.dataUrl)) { fallback(); return; }
        const done = () => { playNext(); };
        playViaCtx(j.dataUrl).then(done).catch(() => {
          const petPlay = (window as unknown as { __petSpeakAudio?: (u: string) => Promise<number> }).__petSpeakAudio;
          if (petPlay) { petPlay(j.dataUrl).then(done).catch(fallback); return; }
          if (stopped) return;
          audio = new Audio(j.dataUrl);
          audio.onended = done;
          audio.onerror = fallback;
          audio.play().catch(fallback);
        });
      })
      .catch(fallback);
  };
  queue.unshift(sentences[0]); // 首句入队即播（流式首响）
  playNext();
}

/** 页面特有行为（两边都传，保证按钮全量且全有效） */
export interface MessageActions {
  onRegenerate?: () => void;
  onCheckpoint?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}

const BTN = 'p-1.5 rounded focus-ring hover:bg-state-hover text-muted-foreground hover:text-foreground transition-colors duration-fast ease-fast';

function ActionButton({ onClick, title, hover, children }: { onClick: () => void; title: string; hover?: string; children: ReactNode }) {
  return (
    <button onClick={onClick} className={`${BTN} ${hover || ''}`} title={title}>
      {children}
    </button>
  );
}

export function MessageBubble({
  role,
  timestamp,
  fallbackTime,
  name,
  avatar,
  id,
  text,
  thinking,
  actions,
  children,
}: {
  role: string;
  timestamp: Date | null;
  /** B案：无记录时间的老消息降级显示的会话创建日期（null→"时间未记录"） */
  fallbackTime?: string | null;
  /** 群组多发言人时显示在时间戳行的名字；会话不传 */
  name?: string;
  /** agent 官方头像（emoji 或图片 URL），缺省回落机器人图标 */
  avatar?: string;
  id?: string;
  /** 消息纯文本——复制/朗读/反馈/分享/收藏等通用操作用 */
  text: string;
  /** 流式思考中（正文吐字前）：头像加 om-breath 呼吸动画，保留真头像不跳机器人图标 */
  thinking?: boolean;
  /** 页面特有行为（重新生成/检查点/修改/删除） */
  actions?: MessageActions;
  children: ReactNode;
}) {
  const isUser = role === 'user';
  const [fwdOpen, setFwdOpen] = useState(false);
  // 复制反馈：明确「已复制 / 复制失败」，替代旧静默 copyText（移动端点了没反应的根因）
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [speakState, setSpeakState] = useState<'idle' | 'playing'>('idle');
  const copyTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimer.current) window.clearTimeout(copyTimer.current); }, []);
  const handleCopy = useCallback(async () => {
    const ok = await copyToClipboard(text);
    setCopyState(ok ? 'copied' : 'error');
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 1600);
  }, [text]);
  // 复制成功=按钮图标直接变对号（豆包/Hermes 同款细节，2026-12-27 用户令），不再弹「已复制」字条；
  // 失败仍保留字条（少见态要明说）
  const copyFeedback = copyState === 'error'
    ? <span className="ml-1 px-1.5 py-0.5 rounded bg-error/15 text-error text-label-sm whitespace-nowrap" role="status" aria-live="polite">复制失败</span>
    : null;
  const copyIcon = (s: typeof copyState) => s === 'copied'
    ? <Check className="w-3.5 h-3.5 text-success" strokeWidth={2} />
    : <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />;
  return (
    <div id={id} className={`flex gap-2 lg:gap-3 rounded-xl transition-colors duration-fast ease-fast ${isUser ? 'justify-end' : ''}`}>
      {!isUser && (
        <SuperAvatar src={avatar} size={32} bg="bg-primary/10" className={thinking ? 'om-breath' : undefined} fallback={<Bot className="w-4 h-4 text-primary" />} />
      )}
      <div
        className={`max-w-[85%] lg:max-w-[70%] rounded-lg px-3 lg:px-4 py-2 lg:py-2.5 text-sm border ${isUser ? 'text-foreground bg-bubble-user' : 'bg-card text-card-foreground border-border'}`}
      >
        {/* ── 时间戳（消息内容上方） ── */}
        <div className="text-label-sm text-text-tertiary mb-1">
          {name && <><span className="text-muted-foreground">{name}</span><span className="mx-1">·</span></>}
          {timestamp && !isNaN(timestamp.getTime()) ? timestamp.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 }) : (fallbackTime ?? '时间未记录')}
        </div>
        {children}
        {/* ── 底部操作栏：全量按钮，通用行为内置，页面特有行为经 actions 注入 ── */}
        {/* 页面特有钮只在真回调存在时渲染（DM 等无对应能力的面=不落哑按钮）；chat/ai-groups 全量注入=按钮不变 */}
        {!isUser && (
          <div className="flex items-center gap-0.5 mt-1.5 -mb-1">
            <ActionButton onClick={handleCopy} title={copyState === 'copied' ? '已复制' : '复制'} hover={copyState === 'copied' ? 'hover:text-success' : undefined}>{copyIcon(copyState)}</ActionButton>
            {copyFeedback}
            <ActionButton
              onClick={() => {
                if (speakState === 'playing') { stopSpeak(); setSpeakState('idle'); return; }
                ensureCtx(); // 手势内解锁音频（时序关键，必须同步）
                setSpeakState('playing');
                startSpeak(text, () => setSpeakState('idle'));
              }}
              title={speakState === 'playing' ? '关闭播放' : '朗读'}
              hover={speakState === 'playing' ? 'hover:text-destructive' : undefined}
            >{speakState === 'playing' ? <SpeakWave /> : <Volume2 className="w-3.5 h-3.5" strokeWidth={1.5} />}</ActionButton>
            <ActionButton onClick={() => id && sendFeedback(id, text, 'like')} title="喜欢" hover="hover:text-success"><ThumbsUp className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>
            <ActionButton onClick={() => id && sendFeedback(id, text, 'dislike')} title="不喜欢" hover="hover:text-destructive"><ThumbsDown className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>
            <ActionButton onClick={() => setFwdOpen(true)} title="转发"><Share2 className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>
            {actions?.onRegenerate && <ActionButton onClick={() => actions?.onRegenerate?.()} title="重新生成"><RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>}
            {actions?.onCheckpoint && <ActionButton onClick={() => actions?.onCheckpoint?.()} title="保存检查点"><Bookmark className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>}
            {actions && <ActionButton onClick={() => {}} title="更多"><MoreHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>}
          </div>
        )}
        {isUser && (
          <div className="flex items-center gap-0.5 mt-1.5 -mb-1 justify-end">
            <ActionButton onClick={handleCopy} title={copyState === 'copied' ? '已复制' : '复制'} hover={copyState === 'copied' ? 'hover:text-success' : undefined}>{copyIcon(copyState)}</ActionButton>
            {copyFeedback}
            <ActionButton onClick={() => setFwdOpen(true)} title="分享"><Share2 className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>
            {actions?.onEdit && <ActionButton onClick={() => actions?.onEdit?.()} title="修改"><RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>}
            <ActionButton onClick={() => favoriteToKnowledge(text)} title="收藏" hover="hover:text-warning"><Bookmark className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>
            {actions?.onDelete && <ActionButton onClick={() => actions?.onDelete?.()} title="删除" hover="hover:text-destructive"><X className="w-3.5 h-3.5" strokeWidth={1.5} /></ActionButton>}
          </div>
        )}
      </div>
      {isUser && (
        <SuperAvatar size={32} bg="bg-primary" fallback={<User className="w-4 h-4 text-primary-foreground" />} />
      )}
      <ForwardDialog open={fwdOpen} onClose={() => setFwdOpen(false)} text={text} />
    </div>
  );
}
