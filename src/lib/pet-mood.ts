// pet-mood.ts — soulmate 情绪结构化输出（2027-01-02 语音情感链今天清单 2/2）
//
// 回复协议：soulmate 同轮输出隐藏情绪标记 ①[mood:playful s:0.6 em:好呀 pa:。 tail:呀 breath:light]
// （LLM 在台词里内联输出，解析器剥除——剥除部分不进显示文本与朗读文本，同 stripPetDirectives
// 口径）；②标记缺失时按语气词/句式/标点轻量规则兜底（ruleMoodFallback，与 acp-proxy/agent/
// mood_marker.py 规则镜像）。长文按句切分每句独立参数，情绪变化在分句边界切。
//
// 强度阈值（用户拍板）：mood_strength<0.3 不调参数（只留 tail/停顿事件）；0.3-0.7 保守
// 幅度；>0.7 也只到保守上限（moodVoiceParams）。信封 mood 字段与上一路 prosody 字段合并
// （mergeVoiceParams：prosody 显式键优先，mood 推导只补缺口，互不覆盖）。
//
// 本文件零依赖（node 可直跑做解析冒烟）。

export type PetMood =
  | 'happy' | 'playful' | 'serious' | 'thinking' | 'teasing' | 'sad' | 'angry' | 'neutral';

export const PET_MOODS: readonly PetMood[] = [
  'happy', 'playful', 'serious', 'thinking', 'teasing', 'sad', 'angry', 'neutral',
];

/** 情绪元数据（随消息→前端→pet-sync say 队列；ttsd 收到同款） */
export type PetMoodParams = {
  mood: PetMood;
  mood_strength: number;       // 0..1
  emphasis_words: string[];    // 强调词
  pause_after: string[];       // 其后加停顿的词/标点
  tail?: string;               // 句尾语气词（语音层追加，显示不动）
  breath?: string;             // 换气：none|light|deep
};

/** 隐藏情绪标记：[mood:playful s:0.6 em:好呀,太棒 pa:。 tail:呀 breath:light] */
export const MOOD_TAG_RE = /\[mood:([^\]]*)\]/g;

const MOOD_SET = new Set<string>(PET_MOODS);

export function isPetMood(v: unknown): v is PetMood {
  return typeof v === 'string' && MOOD_SET.has(v);
}

/** 标记体 → 参数（解析失败= null，标记仍剥除） */
export function parseMoodTag(body: string): PetMoodParams | null {
  const raw = String(body || '').trim();
  if (!raw) return null;
  const moodTok = raw.split(/[\s,]+/)[0] || '';
  const mood = (moodTok.split(':')[1] || moodTok).trim().toLowerCase();
  if (!isPetMood(mood)) return null;
  const num = (key: string): number | null => {
    const m = raw.match(new RegExp('(?:^|\\s)' + key + ':([0-9.]+)'));
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
  };
  const list = (key: string): string[] => {
    const m = raw.match(new RegExp('(?:^|\\s)' + key + ':([^\\s,]*(?:,[^\\s,]*)*)'));
    if (!m || !m[1]) return [];
    return m[1].split(',').map((s) => s.trim()).filter(Boolean);
  };
  const word = (key: string): string => {
    const m = raw.match(new RegExp('(?:^|\\s)' + key + ':([^\\s,]+)'));
    return m && m[1] ? m[1].trim() : '';
  };
  const s = num('s');
  const strength = s == null ? 0.5 : Math.min(1, Math.max(0, s));
  const tail = word('tail');
  const breath = word('breath');
  return {
    mood,
    mood_strength: strength,
    emphasis_words: list('em'),
    pause_after: list('pa'),
    ...(tail && tail !== '-' ? { tail } : {}),
    ...(breath && breath !== '-' ? { breath } : {}),
  };
}

/** 剥除隐藏情绪标记（显示/朗读口径：与 stripPetDirectives 同用，标记永不外泄） */
export function stripMoodMarkers(text: string): string {
  return String(text || '').replace(MOOD_TAG_RE, '');
}

export type MoodSegment = { start: number; end: number; params: PetMoodParams | null };

export type SpeechEnvelope = {
  /** 剥净（指令标签+情绪标记）后的可见文本，\s+ 归一+trim——与旧 consumeVisibleSpeech 口径一致 */
  visible: string;
  /** 可见文本上的情绪分段（连续覆盖全串；params=null=无显式标记） */
  segs: MoodSegment[];
  /** 尾部隐藏标记（整轮情绪）——无后续文本时整串生效 */
  turnMood: PetMoodParams | null;
};

/**
 * 一次遍历同时剥指令标签与情绪标记并记情绪分段。
 * @param raw 原始流式文本
 * @param replaceDirectives 指令标签替换器（pet-sync 的 PET_DIRECTIVE_RE 语义，无 trim/折叠）
 */
export function parseSpeechEnvelope(
  raw: string,
  replaceDirectives: (s: string) => string,
): SpeechEnvelope {
  const s = String(raw || '');
  // 1) 按情绪标记切片：标记即分段边界（情绪变化在分句边界切由调用方保证标记落在句界）
  const pieces: string[] = [];
  const marks: Array<{ at: number; params: PetMoodParams | null }> = [];
  MOOD_TAG_RE.lastIndex = 0;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = MOOD_TAG_RE.exec(s))) {
    pieces.push(s.slice(last, m.index));
    marks.push({ at: pieces.length - 1, params: parseMoodTag(m[1]) });
    last = m.index + m[0].length;
  }
  pieces.push(s.slice(last));

  // 2) 逐片剥指令标签 + 流式空白归一（跨片拼缝也归一=与整串 replace(/\s+/g,' ') 一致）
  let visible = '';
  const pieceStart: number[] = []; // 每片在 visible 里的起点（trim 前）
  for (const p of pieces) {
    pieceStart.push(visible.length);
    const v = replaceDirectives(p);
    for (let i = 0; i < v.length; i += 1) {
      const ch = v[i];
      if (/\s/.test(ch)) {
        if (visible.length === 0) continue;        // 前导空白=trim 同口径
        if (!/\s/.test(visible[visible.length - 1])) visible += ' ';
      } else {
        visible += ch;
      }
    }
  }
  visible = visible.replace(/\s+$/, ''); // 尾部 trim（前导已在构建时跳过）

  // 3) 分段：标记向前生效；尾部标记（其后无正文）=整轮情绪（示例 [mood:playful s:0.6]）
  const bounds = marks.map((mk) => pieceStart[mk.at + 1] ?? visible.length);
  const hasTextAfter = (i: number): boolean => {
    const from = bounds[i];
    return visible.slice(from).trim().length > 0;
  };
  let turnMood: PetMoodParams | null = null;
  const fwd: Array<{ at: number; params: PetMoodParams | null }> = [];
  marks.forEach((mk, i) => {
    if (!hasTextAfter(i) && i === marks.length - 1) { turnMood = mk.params; return; }
    fwd.push({ at: bounds[i], params: mk.params });
  });

  const segs: MoodSegment[] = [];
  let cur = 0;
  let params: PetMoodParams | null = null;
  for (const f of fwd) {
    const at = Math.min(Math.max(f.at, cur), visible.length);
    if (at > cur) segs.push({ start: cur, end: at, params });
    cur = at;
    params = f.params;
  }
  if (cur < visible.length || segs.length === 0) segs.push({ start: cur, end: visible.length, params });
  // 尾标记整轮生效：无显式标记覆盖的分段并入 turnMood（有标记段以标记为准）
  if (turnMood) {
    return {
      visible,
      segs: segs.map((sg) => ({ ...sg, params: sg.params ?? turnMood })),
      turnMood,
    };
  }
  return { visible, segs, turnMood: null };
}

/** 分段参数查询（offset=可见文本字符位） */
export function moodAt(segs: MoodSegment[], offset: number): PetMoodParams | null {
  for (const sg of segs) {
    if (offset >= sg.start && offset < sg.end) return sg.params;
  }
  return segs.length ? segs[segs.length - 1].params : null;
}

// ── ② 规则兜底（与 acp-proxy/agent/mood_marker.py 镜像）：语气词/句式/标点 ────────
export function ruleMoodFallback(text: string): PetMoodParams {
  const t = String(text || '');
  const score: Record<string, number> = {};
  const bump = (k: string, w = 1) => { score[k] = (score[k] || 0) + w; };
  if (/[～~]{1,}|嘻嘻|嘿嘿|哈哈|呀[！。？!?]*$|啦[！。？!?]*$|嘛[！。？!?]*$|哼哼|啦啦|耶[！。]?$/.test(t)) bump('playful', 2);
  if (/略略|才不|你猜|诶嘿|嘿[，,]|哼[，,]/.test(t)) bump('teasing', 2);
  if (/呜|唉[，。]|难过|伤心|哭|舍不得|失落|委屈|心疼/.test(t)) bump('sad', 2);
  if (/生气|气死|讨厌|烦(死|人|！)?|太过分|愤怒|恼火|[！!]{2,}/.test(t)) bump('angry', 2);
  if (/嗯…|让我想想|想想看|或许|可能|大概|应该|莫非|…{1,}/.test(t)) bump('thinking', 2);
  if (/必须|务必|千万|注意|警告|严重|正式|切勿/.test(t)) bump('serious', 2);
  if (/太好了|好耶|开心|真棒|恭喜|哈哈|赞|万岁/.test(t)) bump('happy', 2);
  if (/乖|哄|抱抱|亲[亲亲]|人家|嘛～|好不好嘛/.test(t)) bump('playful', 1);
  let best: PetMood = 'neutral';
  let bestV = 0;
  for (const [k, v] of Object.entries(score)) {
    if (v > bestV) { best = k as PetMood; bestV = v; }
  }
  const strength = Math.min(0.85, 0.35 + 0.15 * bestV);
  return {
    mood: best,
    mood_strength: best === 'neutral' ? 0.2 : strength,
    emphasis_words: [],
    pause_after: [],
  };
}

// ── 强度阈值→语音参数（用户拍板）→ 与上一路 prosody 字段合并 ────────────────────
// 参数面=上一路 prosody.py 平铺键 {mood, mood_strength, speed, pitch, energy, pause_scale,
// tail, emphasis}（幅度出口由 prosody.CAPS 限幅：语速±10%/音高±5%/能量±10%/停顿 0.8-1.3）。
// 阈值口径（与 ttsd._merge_req 互为镜像）：<0.3 不调参数（只留 tail/停顿事件——tail 语调
// 与 pause_after/语气词在文本层照走）；0.3-0.7 保守幅度（情绪偏差×强度由 prosody 侧缩放）；
// >0.7 也只到保守上限（mood_strength 截 0.7）。
export const TAIL_BIAS = ['rising', 'falling', 'flat', 'trailing'] as const;
export type ProsodyParams = Record<string, number | string | boolean>;
const BREATH_PAUSE: Record<string, number> = { light: 1.15, '轻': 1.15, deep: 1.3, '深': 1.3 };

export function moodToProsody(p: PetMoodParams | null | undefined): ProsodyParams {
  if (!p) return {};
  const s = Math.min(1, Math.max(0, Number(p.mood_strength) || 0));
  if (s < 0.3) return {}; // 不调参数（只留 tail/停顿事件）
  const out: ProsodyParams = { mood: p.mood, mood_strength: Math.min(s, 0.7) };
  if (p.emphasis_words && p.emphasis_words.length) out.emphasis = true;
  const tail = String(p.tail || '').trim();
  if ((TAIL_BIAS as readonly string[]).includes(tail)) out.tail = tail;
  const breath = String(p.breath || '').trim().toLowerCase();
  if (breath in BREATH_PAUSE) out.pause_scale = BREATH_PAUSE[breath];
  return out;
}

/**
 * 信封合并（与上一路 prosody 字段合并）：mood 先摊平推导，prosody 覆盖推导。
 * prosody 两种形态都收（同 ttsd._merge_req 镜像）：
 *   · 平铺键 {speed, pitch, energy, pause_scale, tail, emphasis}（显式=最终值）；
 *   · 韵律事件 ProsodyEvent（上一路：标点语调线索）——tail 直取、exclaim→emphasis、
 *     ellipsis→pause_scale 上调（拖音），pauses 是播放层气口不进合成参数。
 * 两边任何一边缺省都零破坏（旧调用无 mood/prosody=空参数=原行为）。
 */
export type ProsodyCues = {
  tail?: string;
  exclaim?: boolean;
  ellipsis?: boolean;
  pauses?: unknown[];
  [k: string]: unknown;
};

export function mergeVoiceParams(
  prosody: ProsodyParams | ProsodyCues | null | undefined,
  mood: PetMoodParams | null | undefined,
): ProsodyParams {
  const out: ProsodyParams = { ...moodToProsody(mood) };
  if (prosody) {
    for (const [k, v] of Object.entries(prosody)) {
      if (k === 'pauses' || k === 'exclaim' || k === 'ellipsis') continue;
      if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') out[k] = v;
    }
    const cues = prosody as ProsodyCues;
    if (cues.exclaim) out.emphasis = true;
    if (cues.ellipsis) out.pause_scale = Math.max(Number(out.pause_scale) || 1, 1.15);
  }
  return out;
}
