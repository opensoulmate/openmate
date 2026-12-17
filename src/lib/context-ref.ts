/**
 * @ 上下文引用（Hermes 借鉴清单第 5 件）——共享解析/格式化真源。
 *
 * 语义：输入框里 `@token` 内联引用文件/文件夹/git diff/URL；发送时把真实内容
 * （文件内容/目录结构/diff/网页正文）提取进消息上下文（体积上限+截断标注）。
 *
 * token 分类（parseAtRefs）：
 *   - `diff` / `diff:<仓库路径>`  → git diff
 *   - `http(s)://…` / `www.…`    → 网页抓取
 *   - 绝对路径 / `~/…` / 含 `/`  → 文件或目录（服务端 stat 定真，客户端不猜）
 *   - 其余（如 @soulmate）       → 提及/普通词，不是上下文引用（不劫持既有 @提及）
 *
 * 完全由补全浮层插入的 token 才会被用户看到 chip；但发送解析对文中一切
 * 合法 token 生效（手打 @/abs/path 同样注入）。
 */

// token 允许字符：词/中文/常见路径与 URL 字符（含 ?&=%# 查询串）
export const AT_TOKEN_CHARS = '\\w\\u4e00-\\u9fff·\\-./~:%?=&#';
// token 前必须是行首/空白/常见标点——避免把邮箱 a@b.com 当 @ 引用（与 chip 词法同界）
export const AT_TOKEN_BOUNDARY = '[\\s(（[｛{，。,.、;；:：!！?？"\'`~]';

/** 行尾 @ 查询（补全浮层触发）：group(2)=查询串 */
const AT_TAIL_RE = new RegExp(`(^|${AT_TOKEN_BOUNDARY})@([${AT_TOKEN_CHARS}]*)$`);
/** 全文 @ token 扫描（发送时提取） */
const AT_TOKEN_GLOBAL_RE = new RegExp(`(^|${AT_TOKEN_BOUNDARY})@([${AT_TOKEN_CHARS}]+)`, 'g');
/** token 尾部可裁掉的句读（句子里粘连的标点不进 token，chip 查表先裁） */
export const AT_TOKEN_TRAILING_PUNCT = /[.,;:!?、，。；：！？)\]】》"'`]+$/;

/** 体积上限（发送时提取）：单引用 8000 字符、全部引用合计 24000 字符、单条消息最多 6 个引用 */
export const MAX_BLOCK_CHARS = 8000;
export const MAX_TOTAL_CHARS = 24000;
export const MAX_REFS = 6;

export type AtRefKind = 'path' | 'diff' | 'url';

export interface AtRef {
  kind: AtRefKind;
  /** 文中原始 token（@ 后的部分） */
  token: string;
  /** 解析后的值：路径已展开 ~、URL 已补协议、diff 的仓库路径（''=默认根） */
  value: string;
}

/** 行尾 @ 查询匹配（补全浮层触发用；无匹配返回 null） */
export function matchAtTail(text: string): RegExpExecArray | null {
  return AT_TAIL_RE.exec(text);
}

/** 用替换串替换行尾的 @查询（选中补全项后写回） */
export function replaceAtTail(text: string, replacement: string): string {
  return text.replace(new RegExp(`@([${AT_TOKEN_CHARS}]*)$`), replacement);
}

function classifyToken(token: string): AtRef | null {
  if (token === 'diff' || token.startsWith('diff:')) {
    return { kind: 'diff', token, value: token === 'diff' ? '' : token.slice('diff:'.length) };
  }
  if (/^https?:\/\//i.test(token)) {
    return { kind: 'url', token, value: token };
  }
  if (/^www\./i.test(token)) {
    return { kind: 'url', token, value: `https://${token}` };
  }
  if (token.startsWith('/') || token.startsWith('~/') || token.startsWith('./') || token.startsWith('../') || token.includes('/')) {
    return { kind: 'path', token, value: token };
  }
  return null; // 提及/普通词
}

/** 扫描文本里的全部 @ 上下文引用（去重、按出现顺序；提及词不计入） */
export function parseAtRefs(text: string): AtRef[] {
  const out: AtRef[] = [];
  const seen = new Set<string>();
  AT_TOKEN_GLOBAL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AT_TOKEN_GLOBAL_RE.exec(text))) {
    const token = m[2].replace(AT_TOKEN_TRAILING_PUNCT, '');
    if (!token) continue;
    const ref = classifyToken(token);
    if (!ref) continue;
    const key = ref.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length >= MAX_REFS) break;
  }
  return out;
}

// ── 提取结果 → 注入文本 ─────────────────────────────────────────────

export interface ContextBlock {
  /** 真实类型（服务端 stat/抓取结果）：file/dir/diff/url/error */
  kind: string;
  /** 原始 token */
  ref: string;
  /** 类型+体积+截断标注（服务端组装，一处口径） */
  summary: string;
  content: string;
  totalChars: number;
  truncated: boolean;
  error?: string;
}

/**
 * 组装「── 上下文引用 ──」注入段（发送时拼在消息尾部，真实内容随消息进 agent 上下文）。
 * 截断标注在 summary 里（服务端口径），此处只负责分节排版——不改写内容本体。
 */
export function formatContextBlocks(blocks: ContextBlock[]): string {
  if (!blocks.length) return '';
  const lines: string[] = [];
  lines.push('');
  lines.push(`── 上下文引用（@ 自动附带真实内容，共 ${blocks.length} 项）──`);
  for (const b of blocks) {
    lines.push(`【@${b.ref}】${b.summary}`);
    if (b.content) {
      lines.push(b.content);
    }
  }
  lines.push('── 上下文引用结束 ──');
  return lines.join('\n');
}
