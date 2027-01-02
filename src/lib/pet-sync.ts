// 桌面宠物活动状态总线（Hermes 借鉴清单第 8 件）
//
// 与 hud-sync 同款 BroadcastChannel 架构：主窗 chat-client 持有会话真源，
// 按活动信号广播 PetActivityState；/pet-overlay 宠物窗=纯监听（禁广播，
// 否则多窗互相触发）。事件带 from 防自回环。
// 浏览器直开 /pet-overlay 时同源标签页同样收得到（桌面壳与 Web 同一条总线）。

import type { PetActivityState } from '@/lib/pet-activity';
import {
  mergeVoiceParams, parseSpeechEnvelope, ruleMoodFallback, stripMoodMarkers,
  type PetMoodParams, type ProsodyParams,
} from '@/lib/pet-mood';

export const PET_SYNC_CHANNEL = 'openmate-pet-sync-v1';

/** 窗口身份（防本窗事件自回环） */
export const PET_WIN_ID = Math.random().toString(36).slice(2, 10);

// ── 韵律事件（2027-01-02 韵律事件化 1/2）：标点不再只留静音——sanitizeSpeech 文本
// 口径不变（标点一律不许念，现行净化口径原样），语调线索走独立事件流随 say 队列
// 传递（信封加 prosody 字段，旧消费者零破坏）：？→tail rising；！→exclaim+能量；
// ……→long 停顿+soft（ellipsis 拖音）；——→turning 停顿；逗号/顿号 short、分号/冒号/
// 句号 medium（句号 medium=规则句口径，枚举补 medium 档）。尾档：rising/falling/
// flat/trailing。
export type ProsodyPause = {
  /** 净化后句文本偏移（存活字符计数，近似定位用） */
  pos: number;
  /** short=逗号级 medium=句号级 long=省略号级 turning=破折号级 */
  type: 'short' | 'medium' | 'long' | 'turning';
  /** 基准时长 ms（播放层气口乘 pause_scale） */
  ms: number;
};
export type ProsodyEvent = {
  /** 句尾语调：？升 / ！。降 / 省略号·破折号拖音 / 其余平 */
  tail: 'rising' | 'falling' | 'flat' | 'trailing';
  pauses: ProsodyPause[];
  exclaim: boolean;
  ellipsis: boolean;
};

export type PetSyncEvent =
  /** 宠物窗上线：主窗回当前活动状态（晚开的宠物窗不丢态） */
  | { t: 'hello'; from: 'pet' }
  /** 活动状态广播（主窗→宠物窗，唯一上行方向） */
  | { t: 'activity'; state: PetActivityState; from: 'main'; id?: string }
  /** 形象渲染产物发布（3D 时代已由 slug 直建接管，事件保留兼容旧窗） */
  | { t: 'sprite-markup'; markup: string; id?: string }
  // 数字人指令（2026-12-26 用户令「你跟它说干什么，它就干什么」）：动作/意图广播
  | { t: 'stop-speech'; id?: string } // 打断=冲桌宠窗播音队列（2026-12-29 历史尾巴照播根修）
  | { t: 'act'; act: string; say?: string; opts?: Record<string, unknown>; id?: string }
  | { t: 'command'; text: string; mood?: PetMoodParams | null; prosody?: ProsodyEvent | ProsodyParams | null; prosodyEv?: ProsodyEvent[] | null; id?: string }
  // ── 鲸伴差距四件套（2027-01-01）：命令带 id 关联回执，宠物端处理完回 receipt ──
  /** 说话（直接念文本；播完回 receipt completed；mood=情绪元数据、prosody=合并语音参数（平铺键或上一路 ProsodyEvent，两种形态同口径合并）） */
  | { t: 'say'; text: string; mood?: PetMoodParams | null; prosody?: ProsodyEvent | ProsodyParams | null; prosodyEv?: ProsodyEvent[] | null; id?: string }
  /** 运行配置（声线/语速/窗口尺寸…；生效回 receipt） */
  | { t: 'config'; id?: string; [k: string]: unknown }
  /** 换形象（spec=生成款词表；url=GLB/VRM；零参数=回默认；换完回 receipt） */
  | { t: 'model'; id?: string; spec?: unknown; url?: string }
  /** 查询（capabilities|familiarity → 宠物端回广播对应声明） */
  | { t: 'query'; what: string; id?: string }
  /** 键盘信号（→宠物端击键微动；纯信号无回执） */
  | { t: 'keystroke'; id?: string }
  /** 命令回执闭环（宠物端→驱动方：received/completed/failed，id 关联原命令） */
  | { t: 'receipt'; id: string; state: 'received' | 'completed' | 'failed'; detail?: unknown }
  /** 能力声明（宠物端→驱动方：动作范围随当前模型能力） */
  | { t: 'capabilities'; version: string; acts: string[]; model: 'vrm' | 'glb' | 'spec'; voice: { rate: number; streams: string[] }; features: string[] }
  /** 0-100 了解度（宠物端→驱动方） */
  | { t: 'familiarity'; level: number; breakdown: Record<string, { count: number; pts: number; cap: number }>; text?: string };

/** 命令关联键：驱动事件带 id（宠物端缺省自生成），receipt 按 id 闭环 */
export function petCmdId(): string {
  return 'cmd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

// ── 身体指令（2026-12-26 用户令「桌宠就是 soulmate 的实体表现」）──────────────
// SoulMate 回复里的动作标签：[[act:动作|台词]] 驱动桌宠身体动起来+说话；
// [[say:话]] 只说话。渲染前剥离（指令原文对用户隐藏），广播给宠物窗执行。
const PET_DIRECTIVE_RE = /\[\[(act|say):([^\]|]+)(?:\|([^\]]*))?\]\]/g;

/** 指令标签纯替换（无 trim/无折叠）：parseSpeechEnvelope 逐片剥除用，与 stripPetDirectives 同语义 */
function replacePetDirectivesRaw(text: string): string {
  return String(text || '').replace(PET_DIRECTIVE_RE, (_full, kind: string, arg: string, say?: string) => {
    // 台词=用户可见的回复正文：隐藏标签语法、留下说的话（裸标签回合=空消息的根修）
    const line = (say || '').trim();
    if (kind === 'act') return line;
    return String(arg || '').trim();
  });
}

export function stripPetDirectives(text: string): string {
  return stripMoodMarkers(replacePetDirectivesRaw(text))
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** 情绪信封解析（对外一口）：指令标签+情绪标记一次剥净，分段带情绪参数（朗读/桌宠同口径） */
export function parseSpeechMoodEnvelope(rawText: string) {
  return parseSpeechEnvelope(rawText, replacePetDirectivesRaw);
}

const consumedDirectives = new Set<string>(); // 标签级判重（同标签只消费一次）
// ── 台词格式化层（2026-12-29 用户报障「很多说话重复/语调不完善」根修）────────
// 大模型流式吐的标签原文不干净：近似重复片段（差一个标点就逃过精确判重）、夹
// markdown/emoji/链接、4-8 字碎片逐条独立合成=语调碎。格式化层三件事：
// 净化 → 判重（标签+内容子串覆盖）→ 按停顿并句（攒到自然语段再合成——pocket
// 真流式首帧 0.1s，并句不牺牲开口速度，只把碎语调拼回自然语段）。
const spokenKeys: string[] = [];   // 已念 key（滚动 200）
const spokenCover: string[] = [];  // 近窗念过的内容（子串覆盖判重）
type SpeakPiece = { text: string; params: PetMoodParams | null; events?: ProsodyEvent[] };
const speakBuf: SpeakPiece[] = []; // 并句缓冲（每片带情绪参数+韵律事件：长文按句切分每句独立参数）
let speakFlushTimer: ReturnType<typeof setTimeout> | null = null;
let speakBufStartAt = 0;           // 并句缓冲首片时间（P1-13：兜底死线起算点，不随碎片顺延）

// ── 切句参数（2027-01-01 审查 P1-13 抽具名：改参数只动这里，注释与行为同步）────
const SPEAK_END_MIN = 8;      // 硬标点（。！？…!?）成段下限：≥8 字即发车（原 ≥14=短句干等兜底）
const SPEAK_SOFT_MIN = 18;    // 软标点（，、；：）意群下限：≥18 字成段
const SPEAK_TARGET_LEN = 30;  // 无标点目标段长：≥30 字即发
const SPEAK_FIRST_MIN = 8;    // 回合首段快走：带标点 ≥8 字即发（压首音延迟）
const SPEAK_FIRST_LEN = 12;   // 回合首段快走：无标点 ≥12 字即发
const SPEAK_FLUSH_WAIT = 700; // 兜底总等待上限 ms：首片起算、不随碎片流入顺延（原每片重置=永不发车）

/** 净化：markdown/链接/emoji/多余空白；标点只留停顿载体（2027-01-02 用户报
 * 「~、！都加了读音」：装饰标点会被引擎念出来——波浪/括号/破折号/感叹号/顿号
 * 全部换成停顿或剥净，显示层不动，只管语音口径） */
export function sanitizeSpeech(s: string): string {
  return String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')            // 代码块=不念（2026-12-29「把代码也读了」）
    .replace(/`[^`]*`/g, ' ')                     // 行内代码=不念
    .replace(/\[\[[\s\S]*?\]\]/g, ' ')      // 指令标签残渣=不念（读了=首字前杂音）
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>|~～]/g, '')                 // 波浪号等装饰=不念（2027-01-02）
    .replace(/[\[\]()（）【】「」『』〈〉《》{}]/g, ' ') // 括号类=不念「括号」二字
    .replace(/[—–‐‑‒―-]{1,}/g, ' ')              // 破折号=不念「破折号」
    .replace(/[!！]{1,}/g, '。')                  // 感叹号=换句停顿（2027-01-02 被念）
    .replace(/、/g, '，')                          // 顿号=换逗号停顿（2027-01-02 被念）
    .replace(/[？?；：]/g, '，')                   // 问号/分号/冒号=纯停顿（2027-01-02 用户令：标点一律不许念）
    .replace(/[“”‘’"'’]/g, ' ')                   // 引号=不念「引号」
    .replace(/…{1,}|\.{2,}/g, '。')
    .replace(/。{2,}/g, '。')
    .replace(/[，。；：？,;:?]{2,}/g, (m) => m[0]) // 连续标点=留一个
    .replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/^[，。、；：！？…,.!?;:\s]+/, '')
    .trim();
}

// ── 标点→韵律事件提取（2027-01-02 韵律事件化）────────────────────────────────
// 净化把 ！？…—— 降级纯停顿后语调线索全丢——出口拆两路：文本走 sanitizeSpeech（现行
// 口径不变），本函数从原文独立提取每句事件：？→tail rising；！→exclaim+能量（emphasis）；
// ……→long 停顿+soft（ellipsis 拖音）；——→turning 停顿；逗号/顿号 short、分号/冒号/
// 句号 medium。pos=净化后句文本偏移（存活字符计数，近似定位用）；事件随 say 队列传递
//（信封 prosodyEv 字段，旧消费者零破坏）。
const PROSODY_DROP_RE = /[*_`#>|~～[\]()（）【】「」『』〈〉《》{}“”‘'"'’]/;
const PROSODY_DASH_RE = /[—–‐‑‒―-]/;

export function extractProsody(s: string): ProsodyEvent[] {
  const marked = String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\[\[[\s\S]*?\]\]/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{27BF}\u{FE0F}]/gu, '');
  const events: ProsodyEvent[] = [];
  let pauses: ProsodyPause[] = [];
  let tail: ProsodyEvent['tail'] = 'flat';
  let exclaim = false;
  let ellipsis = false;
  let pos = 0;
  let body = false;
  const push = () => {
    events.push({ tail, pauses, exclaim, ellipsis });
    pauses = [];
    tail = 'flat';
    exclaim = false;
    ellipsis = false;
    pos = 0;
    body = false;
  };
  let i = 0;
  while (i < marked.length) {
    const ch = marked[i];
    if (PROSODY_DASH_RE.test(ch)) {
      let j = i;
      while (j < marked.length && PROSODY_DASH_RE.test(marked[j])) j += 1;
      pauses.push({ pos, type: 'turning', ms: 250 }); // ——→turning 停顿
      if (j >= marked.length) tail = 'trailing'; // 句尾破折号=话没说完拖音
      i = j;
      continue;
    }
    if (ch === '…' || (ch === '.' && marked[i + 1] === '.')) {
      let j = i;
      while (j < marked.length && (marked[j] === '…' || marked[j] === '.')) j += 1;
      pauses.push({ pos, type: 'long', ms: 500 }); // ……→long 停顿+soft
      ellipsis = true;
      tail = 'trailing';
      pos += 1;
      push(); // 省略号收句（拖音）
      i = j;
      continue;
    }
    if (/[。！？!?]/.test(ch)) {
      let j = i;
      while (j < marked.length && /[。！？!?]/.test(marked[j])) j += 1;
      const run = marked.slice(i, j);
      if (/[！!]/.test(run)) exclaim = true; // ！→exclaim+能量
      if (/[？?]/.test(run)) tail = 'rising'; // ？→tail rising
      else if (tail !== 'trailing') tail = 'falling'; // ！。→降调
      if (/[。]/.test(run)) pauses.push({ pos, type: 'medium', ms: 300 }); // 句号 medium（句界停顿）
      pos += 1;
      push();
      i = j;
      continue;
    }
    if (/[，、；：,;:]/.test(ch)) {
      const isShort = /[，、,]/.test(ch);
      pauses.push({ pos, type: isShort ? 'short' : 'medium', ms: isShort ? (ch === '、' ? 100 : 150) : 220 }); // 逗号 short/分号冒号 medium
      pos += 1;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      let j = i;
      while (j < marked.length && /\s/.test(marked[j])) j += 1;
      pos += 1; // 空白游程=净化留 1 空格（近似）
      i = j;
      continue;
    }
    if (!PROSODY_DROP_RE.test(ch)) {
      pos += 1;
      body = true;
    }
    i += 1;
  }
  if (body || pauses.length || tail !== 'flat' || exclaim || ellipsis) push();
  return events;
}

function speechKey(s: string): string {
  return sanitizeSpeech(s)
    .replace(/[\s，。、；：！？…,.!?;:～~—\-·「」“”"'()（）]/g, '')
    .toLowerCase();
}

/** 判重距离（2027-01-01 审查 P2-4 判重不吞新台词）：只认「整句相同或编辑距离 ≤2」，
 * 有界 DP（>2 即止）。原 .includes 子串判把新台词当旧句尾巴吞掉——「谢谢。」是新话
 * 不是「不客气，谢谢你的耐心」的重复。 */
function nearDupKey(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > 2) return false; // 整行已超 2=不可能回到 ≤2
    prev = cur;
  }
  return prev[b.length] <= 2;
}

/** 近窗覆盖判重（P2-4）：只对 ≥8 字长句生效（短句不吞新台词），只认整句相同/编辑距离 ≤2 */
function coveredByRecent(key: string): boolean {
  return key.length >= 8 && spokenCover.some((c) => nearDupKey(c, key));
}

function flushSpeak(): void {
  if (speakFlushTimer) { clearTimeout(speakFlushTimer); speakFlushTimer = null; }
  const gen = speechGen; // 捕获代际：作废代不发声
  void gen;
  const mood = speakBuf.length ? speakBuf[0].params : null; // 段内情绪一致（情绪变化在分句边界切）
  const events = speakBuf.flatMap((p) => p.events || []); // 标点韵律事件流（每句一条，随 say 队列传递）
  const clean = sanitizeSpeech(speakBuf.map((p) => p.text).join(''));
  speakBuf.length = 0;
  speakBufStartAt = 0; // 新缓冲重新起算兜底死线（P1-13）
  const key = speechKey(clean);
  if (!key) return;
  // 覆盖判重（P2-4 判重不吞新台词）：≥8 字长句只认整句相同/编辑距离 ≤2——原 ≥3 字
  // .includes 子串判把新短句当旧句尾巴吞掉；短句只走上面 spokenKeys 的精确判重。
  if (coveredByRecent(key)) return;
  spokenKeys.push(key);
  if (spokenKeys.length > 200) spokenKeys.shift();
  spokenCover.push(key);
  if (spokenCover.length > 6) spokenCover.shift();
  if (!speakBufEverFlushed) { speakBufEverFlushed = true; beacon('parser-first', { ms: llmFirstAt ? Date.now() - llmFirstAt : 0 }); }
  beacon('tts-req', { ms: clean.length });
  // 标点韵律 cues（2027-01-02 韵律事件化）：段内事件合成单件 cues 进合并链（tail 取末句、
  // exclaim/ellipsis 任一即真）；pauses 是播放层气口不进合成参数（原样随 prosodyEv 走）。
  const cues = events.length
    ? { tail: events[events.length - 1].tail, exclaim: events.some((e) => e.exclaim), ellipsis: events.some((e) => e.ellipsis) }
    : null;
  // 首句默认参数（2027-01-02 语句级生效）：回合首段不等情绪判断——mood 不进语音参数
  //（标点韵律照走：tail/停顿/感叹零成本零延迟，不阻塞首音）；后续段用真参数；
  // 块间不切参数（情绪变化在分句边界切=一句一参数）。
  const firstOfTurn = turnFirstFlush;
  turnFirstFlush = false;
  // 信封 mood 字段随台词进 say 队列（2027-01-02 情绪进语音链）：prosody=合并后的语音
  // 参数（mood 推导+标点韵律 cues+显式键，mergeVoiceParams 互不覆盖）；mood=元数据
  // 原样（tail/停顿/强调事件与 ttsd 日志口径）；prosodyEv=每句韵律事件流（播放层气口/拖音）。
  broadcastPetEvent({
    t: 'command',
    text: `说：${clean}`,
    mood,
    prosody: mergeVoiceParams(cues, firstOfTurn ? null : mood),
    prosodyEv: events,
    id: petCmdId(),
  });
}

function queueSpeech(frag: string, params: PetMoodParams | null = null): void {
  const clean = sanitizeSpeech(frag);
  if (!clean) return;
  const key = speechKey(clean);
  if (!key) return;
  if (spokenKeys.includes(key)) return;                              // 同标签重复
  if (coveredByRecent(key)) return; // 近窗覆盖（P2-4：≥8 字且整句相同/编辑距离 ≤2）
  // 情绪变化在分句边界切（2027-01-02）：新片情绪与缓冲不同=先冲旧段，段内参数一致
  const curMood = speakBuf.length ? speakBuf[0].params?.mood ?? null : null;
  const newMood = params?.mood ?? null;
  if (speakBuf.length && curMood !== newMood) flushSpeak();
  speakBuf.push({ text: clean, params, events: extractProsody(frag) }); // 标点韵律事件随片进缓冲（随 say 队列传递）
  const joined = sanitizeSpeech(speakBuf.map((p) => p.text).join(''));
  // 切句策略（2026-12-29 语速忽快忽慢根修，按外部专家分析落；2027-01-01 审查 P1-13
  // 参数根修+抽具名）：碎片合成=每段各自起调（实测每字 204-313ms 波动 1.5 倍）。改意群级长段：
  // · 首段：≥8 字且带标点（或 ≥12 字）就走=压首音延迟；
  // · 后续：硬标点 ≥8 字即发（原 ≥14=「好。」这类短句干等 700ms）；软标点须 ≥18 字意群；
  //   30 字目标即发；
  // · 700ms=兜底总等待上限（首片起算不顺延，见 SPEAK_FLUSH_WAIT）。
  const isEnd = /[。！？…!?]$/.test(clean);
  const isSoft = /[，、；：,;]$/.test(clean);
  // 2027-01-01 审查 P0 根修：原判据 spokenKeys/spokenCover 只增不减=只有全页第一段
  // 能走快分支，此后每回合首段永久慢。改回合级布尔（换代/清账时复位）。
  const firstOfTurn = turnFirstSegment;
  if (firstOfTurn) {
    turnFirstSegment = false;
    if ((isEnd || isSoft) && joined.length >= SPEAK_FIRST_MIN) { flushSpeak(); return; }
    if (joined.length >= SPEAK_FIRST_LEN) { flushSpeak(); return; }
  } else {
    if (isEnd && joined.length >= SPEAK_END_MIN) { flushSpeak(); return; }   // 硬标点 ≥8 字即发（P1-13）
    if (joined.length >= SPEAK_TARGET_LEN) { flushSpeak(); return; }          // 目标段长即发
    if (isSoft && joined.length >= SPEAK_SOFT_MIN) { flushSpeak(); return; }  // 软标点意群成段
  }
  // 700ms 兜底=总等待上限（P1-13 根修）：原每来一片就重置定时器=碎片持续流入时兜底
  // 被无限重置、尾巴永远不发车。改首片起算的死线，定时器只排剩余时间。
  if (!speakBufStartAt) speakBufStartAt = Date.now();
  const waitLeft = Math.max(0, speakBufStartAt + SPEAK_FLUSH_WAIT - Date.now());
  const genAtQueue = speechGen;
  if (speakFlushTimer) clearTimeout(speakFlushTimer);
  speakFlushTimer = setTimeout(() => { if (genAtQueue === speechGen) flushSpeak(); }, waitLeft);
}

// ── 说话源=屏幕可见文本（2026-12-29 用户令「不显示的内容你读什么」根修）────────
// 此前 [[say:]] 标签内容=独立说话源：与屏幕显示脱节（念了不显示的随机应答/动作自带词/
// 标签原文），重复与杂音由此而来。改「念屏幕」：可见文本（stripPetDirectives 同一函数）
// 的增量就是唯一台词源，标签只驱动动作不产声——念的一字一句=你看到的一字一句。
let spokenVisible = '';

export function consumeVisibleSpeech(rawText: string): void {
  // 情绪信封解析（2027-01-02 情绪进语音链）：指令标签+隐藏情绪标记一次剥净，
  // 分段带情绪参数（标记缺失=规则兜底 per 句）。visible 口径与旧 stripPetDirectives
  // +\s+归一完全一致（无情绪标记的旧文本行为零漂移）。
  const env = parseSpeechEnvelope(rawText, replacePetDirectivesRaw);
  let visible = env.visible; // 空白归一：拼接差异不触发重念
  // 尾部半截标签=还没显示完，不念。注意标签含内层 ']'（[[act:wave|你好呀] 这种
  // 半截），[^\]]*$ 匹配不到——一律从最后一个未闭合 '[[' 截掉；情绪标记半截同理。
  const open = visible.lastIndexOf('[[');
  if (open >= 0 && !visible.slice(open).includes(']]')) visible = visible.slice(0, open);
  const openMood = visible.lastIndexOf('[mood:');
  if (openMood >= 0 && !visible.slice(openMood).includes(']')) visible = visible.slice(0, openMood);
  const bare = (s: string) => s.replace(/\s+/g, '');
  if (bare(visible) === bare(spokenVisible)) {
    // 只是空白差异（parts 重建拼接串变）=零新内容，不念（2026-12-29 回归逮到的残留）
    spokenVisible = visible;
    return;
  }
  if (!visible.startsWith(spokenVisible)) {
    // 非前缀变化（2026-12-29「历史消息又读了一遍」根修）：流式结束后 parts 重建
    // （工具结果插入）让拼接串局部变化=整段重念。改公共前缀续读：只念变化点后的
    // 新增尾巴；真·新回合（内容全不同）公共前缀≈0=整段念新文，语义自洽。
    let lcp = 0;
    const n = Math.min(spokenVisible.length, visible.length);
    while (lcp < n && spokenVisible[lcp] === visible[lcp]) lcp += 1;
    spokenVisible = visible.slice(0, lcp);
  }
  const delta = visible.slice(spokenVisible.length);
  const base = spokenVisible.length; // delta 在可见文本里的绝对起点（情绪分段对齐用）
  spokenVisible = visible;
  if (delta.trim()) {
    if (!llmFirstAt) { llmFirstAt = Date.now(); beacon('llm-first', { ms: 0 }); }
    // 长文按句切分每句独立参数（2027-01-02）：句×情绪分段双重切——显式标记段内参数
    // 一致直接透传；无标记句走规则兜底（②），情绪变化恰好落在分句边界。
    const sents = delta.match(/[^。！？…!?]+[。！？…!?]*|[。！？…!?]+/g) || [delta];
    let off = 0;
    for (const sent of sents) {
      const abs = base + off;
      const seg = env.segs.find((sg) => abs >= sg.start && abs < sg.end) || env.segs[env.segs.length - 1];
      const params = seg?.params ?? ruleMoodFallback(sent);
      queueSpeech(sent, params);
      off += sent.length;
    }
  }
}

// 代际控制（2026-12-29 架构收敛「增量解析后并行 fan-out」点 5）：打断/新回合/
// 重新生成=代际 +1，旧代的待合成句与定时器一律作废；声源由 PetLife.stopSpeech 停，
// 共享 AudioContext 不关。⚠️「已念光标」跨代必须保留——清了它，下一拍会把上一条
// 回复的旧文本（loading 起点 agentText 还是旧消息）当新台词整段重念=「第一个字前面
// 多余的内容」根因（2026-12-29 用户报障）。
let speechGen = 0;
let turnFirstSegment = true; // 回合首段快走闸（2027-01-01 P0：换代/清账复位）
let turnFirstFlush = true;   // 回合首段参数闸（2027-01-02 语句级生效）：首段广播不带情绪参数

// 端到端遥测（专家清单六点补齐）：llm-first=回合首个字符、parser-first=首句提交、
// tts-req=台词送合成；与 pet 窗的 audio-fetch/audio-first/audio-end 同通道回传。
function beacon(tag: string, extra?: Record<string, number | string>) {
  try {
    const p = new URLSearchParams({ tag });
    if (extra) for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    void fetch('https://climbing.top/openmate-releases/pt.txt?' + p.toString(), { mode: 'no-cors' });
  } catch { /* 遥测失败不碍事 */ }
}
export { beacon };
let llmFirstAt = 0;
let speakBufEverFlushed = false;

/** 打断/取消：丢弃未合成的句（不念），光标保留（已念过的内容永不重念） */
export function cancelSpeech(): void {
  speechGen += 1;
  turnFirstSegment = true; // 新回合首段恢复快走（2027-01-01 P0）
  turnFirstFlush = true;   // 新回合首段恢复默认参数（2027-01-02 语句级生效）
  speakBufEverFlushed = false;
  llmFirstAt = 0;
  broadcastPetEvent({ t: 'stop-speech', id: petCmdId() }); // 桌宠窗播音队列同步冲（上一条尾巴不照播）
  speakBuf.length = 0;
  speakBufStartAt = 0; // 兜底死线一并清（P1-13）
  if (speakFlushTimer) { clearTimeout(speakFlushTimer); speakFlushTimer = null; }
  consumedDirectives.clear();
  // P2-4 判重不吞新台词：覆盖账只在回合内有效，打断即清——跨回合留着会把新回合里
  // 「与上回合相近」的新台词当重复吞掉。⚠️ spokenVisible 光标必须保留（清了=整段重念）。
  spokenCover.length = 0;
}

/** 回合起点清账=换代（用户新指令到达=打断旧朗读尾巴） */
export function resetSpeechConsumption(): void {
  cancelSpeech();
}

/** 流式回合里消费动作标签（同一条只执行一次）：loading 期扫增量文本 */
export function consumePetDirectives(text: string): void {
  const s = String(text || '');
  PET_DIRECTIVE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PET_DIRECTIVE_RE.exec(s))) {
    const [full, kind, arg, say] = m;
    if (consumedDirectives.has(full)) continue;
    consumedDirectives.add(full);
    // 台词已改「念屏幕」（consumeVisibleSpeech）：标签只管动作，不产声——
    // 标签自带台词会由可见文本增量统一念出来，这里再念=重复的根因。
    if (kind === 'act') {
      broadcastPetEvent({ t: 'act', act: arg.trim(), id: petCmdId() });
    }
  }
}

type PetSyncHandler = (ev: PetSyncEvent) => void;

const handlers = new Set<PetSyncHandler>();
// 跨窗通道（2027-01-02 petlocal:// 本地化配套）：Electron 下宠物窗走 petlocal:// 本地
// 源后与本页（http://）不同源，原生 BroadcastChannel 跨窗不通——优先 __petBridge
// （IPC 中继，preload 桥）；纯 web 回落原生 BC。信封 {ev, origin} 两边格式一致。
type PetSyncChannel = {
  postMessage: (d: unknown) => void;
  onmessage: ((e: { data: unknown }) => void) | null;
  close: () => void;
};
let channel: PetSyncChannel | null = null;

function ensureChannel(): PetSyncChannel | null {
  const bridge = typeof window !== 'undefined' ? (window as unknown as { __petBridge?: { post: (n: string, d: unknown) => void; on: (n: string, cb: (d: unknown) => void) => unknown } }).__petBridge : undefined;
  if (!bridge && typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    if (bridge) {
      let msgHandler: ((e: { data: unknown }) => void) | null = null;
      bridge.on(PET_SYNC_CHANNEL, (data) => { if (msgHandler) msgHandler({ data }); });
      channel = {
        postMessage: (d) => bridge.post(PET_SYNC_CHANNEL, d),
        set onmessage(fn: ((e: { data: unknown }) => void) | null) { msgHandler = fn; },
        get onmessage() { return msgHandler; },
        close: () => { msgHandler = null; },
      };
    } else {
      channel = new BroadcastChannel(PET_SYNC_CHANNEL) as unknown as PetSyncChannel;
    }
    channel.onmessage = (e: { data: unknown }) => {
      const data = e.data as { ev: PetSyncEvent; origin: string } | undefined;
      if (!data || data.origin === PET_WIN_ID || !data.ev) return;
      for (const h of handlers) {
        try {
          h(data.ev);
        } catch (err) {
          console.error('[pet-sync] handler error:', err);
        }
      }
    };
  }
  return channel;
}

/** 广播事件（结构化克隆直发；本窗不自收） */
export function broadcastPetEvent(ev: PetSyncEvent): void {
  const ch = ensureChannel();
  if (!ch) return;
  ch.postMessage({ ev, origin: PET_WIN_ID });
}

/** 订阅事件（返回退订句柄） */
export function onPetEvent(handler: PetSyncHandler): () => void {
  ensureChannel();
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/** 本窗=宠物窗（路由 /pet-overlay 判定）——宠物窗只听不播 */
export function isPetWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.replace(/\/+$/, '') === '/pet-overlay';
}
