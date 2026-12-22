/**
 * escape-single-tilde —— 渲染前预处理：单波浪号转义为字面量（渲染器层一处，全消息流生效）
 *
 * 根因：remark-gfm（micromark-extension-gfm-strikethrough）把成对**单** `~`
 * 也当删除线（~文字~）——区间温标「-8~-2℃」「10~20%」两个 `~` 之间的正文被划掉。
 *
 * 修法（渲染前预处理，禁删改原文）：非删除线语法的 `~` 一律转义成 `\~`
 * （markdown 解析后显示文本与原文一字不差），成对 `~~text~~` 删除线语法原样保留。
 * 在 markdown-content.tsx 渲染入口统一生效，禁逐条消息堵漏。
 *
 * 保护区（不转义，转义即破坏既有语义）：
 *   1. 围栏代码块（``` / ~~~ 围栏，围栏里 `~` 本就是字面量，加反斜杠反而显形）
 *   2. 行内代码 span（同上）
 *   3. 行内 HTML 标签/注释（属性值里的 `~` 会被原样带出）
 *   4. 链接/图片目标 `]( ... )`（目标里的 `\~` 会污染 href）
 *   5. 裸 URL（http(s)://、ftp://、www.）——保 GFM autolink literal 照常成链
 *   6. 既有 `\~` 转义（用户自己转义过，别叠床架屋）
 *
 * 边界（有意为之）：缩进式代码块（4 空格）不做保护区——聊天正文几乎全用围栏，
 * 而列表续行的 4 空格缩进是普通段落，误当代码反而漏转义。
 */

/** 围栏行：≤3 空格缩进 + ≥3 个同字符（` 或 ~） */
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/** 行内 HTML 标签或注释（保守形：标签名开头，属性值不含 `>`） */
const HTML_TOKEN = /^(?:<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*?)?\/?>)/;

const URL_SCHEME = /^(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"'`]+/;

/**
 * 把 markdown 源文里的单 `~` 转义为 `\~`；`~~` 与保护区原样保留。
 * 输出只增反斜杠、不删不改任何原文字符。
 */
export function escapeSingleTildes(markdown: string): string {
  if (!markdown || markdown.indexOf('~') === -1) return markdown;

  const out: string[] = [];
  const n = markdown.length;
  let i = 0;

  /** 行首判定（围栏只能从行首起） */
  const atLineStart = (pos: number) => pos === 0 || markdown[pos - 1] === '\n';

  while (i < n) {
    // ── 1. 围栏代码块：整块逐字拷贝到闭合围栏 ──
    if (atLineStart(i)) {
      const lineEnd = markdown.indexOf('\n', i);
      const line = markdown.slice(i, lineEnd === -1 ? n : lineEnd);
      const fence = line.match(FENCE_OPEN);
      if (fence) {
        const marker = fence[2];
        // 闭合围栏：同行首缩进规则 + 同字符、长度 ≥ 开围栏（CommonMark 语义）
        const close = new RegExp(
          `^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`
        );
        // 从下一行起找闭合围栏；找不到=未闭合，整段残文都是代码（CommonMark 语义）
        let cursor = lineEnd === -1 ? n : lineEnd + 1;
        while (cursor < n) {
          const nextEnd = markdown.indexOf('\n', cursor);
          const row = markdown.slice(cursor, nextEnd === -1 ? n : nextEnd);
          if (close.test(row)) {
            cursor = nextEnd === -1 ? n : nextEnd + 1;
            break;
          }
          if (nextEnd === -1) { cursor = n; break; }
          cursor = nextEnd + 1;
        }
        out.push(markdown.slice(i, cursor));
        i = cursor;
        continue;
      }
    }

    // ── 2. 行内代码 span：反标点游程等长配对，游程内逐字拷贝 ──
    if (markdown[i] === '`') {
      let run = 0;
      while (i + run < n && markdown[i + run] === '`') run++;
      let j = i + run;
      let close = -1;
      while (j < n) {
        if (markdown[j] === '`') {
          let r = 0;
          while (j + r < n && markdown[j + r] === '`') r++;
          if (r === run) { close = j; break; }
          j += r;
        } else {
          j++;
        }
      }
      if (close !== -1) {
        out.push(markdown.slice(i, close + run));
        i = close + run;
      } else {
        out.push(markdown.slice(i, i + run));
        i += run;
      }
      continue;
    }

    // ── 3. 行内 HTML 标签/注释 ──
    if (markdown[i] === '<') {
      const m = markdown.slice(i, Math.min(n, i + 2048)).match(HTML_TOKEN);
      if (m) {
        out.push(m[0]);
        i += m[0].length;
        continue;
      }
    }

    // ── 4. 链接/图片目标 ]( ... )：平衡括号逐字拷贝 ──
    if (markdown[i] === ']' && markdown[i + 1] === '(') {
      let depth = 0;
      let j = i + 1;
      let hit = -1;
      while (j < n) {
        const c = markdown[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '(') depth++;
        else if (c === ')') { depth--; if (depth === 0) { hit = j; break; } }
        j++;
      }
      if (hit !== -1) {
        out.push(markdown.slice(i, hit + 1));
        i = hit + 1;
        continue;
      }
    }

    // ── 5. 裸 URL：保 autolink literal 照常成链 ──
    const prev = i === 0 ? '' : markdown[i - 1];
    if (i === 0 || /[\s(<'"`]/.test(prev)) {
      const u = markdown.slice(i, Math.min(n, i + 2048)).match(URL_SCHEME);
      if (u) {
        out.push(u[0]);
        i += u[0].length;
        continue;
      }
    }

    // ── 6. 既有 `\~` 转义不动 ──
    if (markdown[i] === '\\' && markdown[i + 1] === '~') {
      out.push('\\~');
      i += 2;
      continue;
    }

    // ── 7. `~~` 删除线语法原样保留；单 `~` 转义为字面量 ──
    if (markdown[i] === '~') {
      if (markdown[i + 1] === '~') {
        out.push('~~');
        i += 2;
      } else {
        out.push('\\~');
        i += 1;
      }
      continue;
    }

    out.push(markdown[i]);
    i++;
  }

  return out.join('');
}
