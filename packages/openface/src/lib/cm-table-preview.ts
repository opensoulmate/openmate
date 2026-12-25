/**
 * cm-table-preview —— 输入框内 Markdown 表格实时可视化（CM6 装饰插件，真源=openface）
 *
 * 用户定案（2026-12-25 选 1）：「编辑器内可视化表格」——输入框里 Markdown 表格实时渲
 * 染成带边框真 <table>（豆包同款观感），不是竖线文字；点击/光标进入表格块时回到源码
 * 可改，离开后再渲回真表格。
 *
 * 实现：StateField 装饰（非 ViewPlugin——CM6 禁止插件提供替换行界的装饰）。表格块
 * 不与选区相交时整块替换为 atomic block widget（真 <table> DOM）；相交（点击/键盘进
 * 入）即撤装饰露源码。点击 widget=把光标送进块内（→源码态），天然实现「点击回源码」。
 *
 * 同文件兼收粘贴直插助手 insertTableMarkdown（根修 2026-12-25）：
 *  ① CM6 状态直插（EditorView.findFromDOM→dispatch 事务）——execCommand insertText
 *    有状态不同步/换行丢失风险（发送内容拍扁=发送后表格不成表的病灶之一），事务直插
 *    零风险且天然进 undo 栈；textarea 等非 CM 槽位才回落 execCommand。
 *  ② 表格块行隔离——行中粘贴（首行粘在既有文字后，如「看看：| 名称 | 数量 |」）会让
 *    GFM 判定列数不齐/段落续行 → 整块不成表、发送后以文本出现（真机复现：table_count=0）。
 *    插入时按前后文补空行，保证表格首行/末行独立成行，GFM 必成表。
 *
 * 样式唯一实现=packages/openface/styles/cm-table.css（表格 token 全走主题令牌，
 * 禁手搓样式）；消费端只 @import 一行（app 端零样式接线）。
 */
import { EditorView, Decoration, WidgetType, type DecorationSet } from '@codemirror/view';
import { EditorState, StateField, type Extension } from '@codemirror/state';

export interface GfmTableBlock {
  /** 块首行起点（含） */
  from: number;
  /** 块末行终点（含） */
  to: number;
  /** 表头单元格（已解 \| 转义） */
  header: string[];
  /** 数据行 */
  rows: string[][];
}

/** GFM 行解析：按未转义 | 切格；解 \| 字面量；去外层空管道（前导/尾随 |） */
export function splitGfmRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** 表格行判定：整行是管道行（首字符为 |，≥1 个未转义 |）——严格口径与 GFM 成表
 * 条件对齐：首行粘在文字后（「看看：| a |」）不算行 → 不预览、发送后也不成表，
 * 与消息渲染器同语义（禁预览层比渲染层宽松造成「输入框是表格、发出去是文字」）。 */
function isGfmRowLine(line: string): boolean {
  const s = line.trim();
  if (!s.startsWith('|')) return false;
  return splitGfmRow(s).length >= 1 && (s.match(/(^|[^\\])\|/g) || []).length >= 1;
}

/** 分隔行（| --- | :---: |）：每格 /^:?-+:?$/ 且格数=表头格数 */
function isDelimiterLine(line: string, headerCount: number): boolean {
  if (!isGfmRowLine(line)) return false;
  const cells = splitGfmRow(line);
  return cells.length === headerCount && cells.every((c) => /^:?-+:?$/.test(c.replace(/\s+/g, '')));
}

/**
 * 全文扫描 GFM 表格块（围栏代码块内不识别——围栏行切换 inside-fence 态）。
 * 语义与消息渲染器（remark-gfm）对齐：表头行 + 分隔行（格数一致）起，管道行续。
 */
export function parseGfmTableBlocks(doc: { lines: number; line(n: number): { from: number; to: number; text: string } }): GfmTableBlock[] {
  const blocks: GfmTableBlock[] = [];
  let insideFence = false;
  let fenceMarker = '';
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const t = line.text.trim();
    const fence = /^(```|~~~)/.exec(t);
    if (fence) {
      if (!insideFence) { insideFence = true; fenceMarker = fence[1]; }
      else if (t.startsWith(fenceMarker)) { insideFence = false; }
      continue;
    }
    if (insideFence || i >= doc.lines) continue;
    if (!isGfmRowLine(line.text)) continue;
    const header = splitGfmRow(line.text);
    const next = doc.line(i + 1);
    if (!isDelimiterLine(next.text, header.length)) continue;
    // 采集数据行
    const rows: string[][] = [];
    let last = i + 1;
    for (let j = i + 2; j <= doc.lines; j++) {
      const l = doc.line(j);
      if (!isGfmRowLine(l.text)) break;
      rows.push(splitGfmRow(l.text));
      last = j;
    }
    blocks.push({ from: line.from, to: doc.line(last).to, header, rows });
    i = last;
  }
  return blocks;
}

/** 真表格 widget（豆包同款观感）：点击=光标进块内（→源码态） */
class GfmTableWidget extends WidgetType {
  constructor(readonly block: GfmTableBlock, readonly onEnterEdit: (view: EditorView) => void) { super(); }

  eq(other: GfmTableWidget): boolean {
    return other.block.from === this.block.from && other.block.to === this.block.to
      && JSON.stringify(other.block.header) === JSON.stringify(this.block.header)
      && JSON.stringify(other.block.rows) === JSON.stringify(this.block.rows);
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'om-cm-table-wrap';
    wrap.contentEditable = 'false';
    const table = document.createElement('table');
    table.className = 'om-cm-table';
    const thead = document.createElement('thead');
    const trh = document.createElement('tr');
    for (const c of this.block.header) {
      const th = document.createElement('th');
      th.textContent = c;
      trh.appendChild(th);
    }
    thead.appendChild(trh);
    table.appendChild(thead);
    if (this.block.rows.length) {
      const tbody = document.createElement('tbody');
      for (const r of this.block.rows) {
        const tr = document.createElement('tr');
        for (let k = 0; k < this.block.header.length; k++) {
          const td = document.createElement('td');
          td.textContent = r[k] ?? '';
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
    }
    wrap.appendChild(table);
    // 点击/按下=回源码（光标进块内；选区与块相交→装饰撤除露源码）
    wrap.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.onEnterEdit(view);
    });
    return wrap;
  }

  ignoreEvent(): boolean { return true; }
}

function buildDecos(state: EditorState): DecorationSet {
  const decos: { from: number; to: number; value: Decoration }[] = [];
  const sel = state.selection;
  for (const block of parseGfmTableBlocks(state.doc)) {
    // 选区触碰表格块=编辑态（点击/键盘进入都走这）→ 露源码
    const editing = sel.ranges.some((r) => r.from <= block.to && r.to >= block.from);
    if (editing) continue;
    const widget = new GfmTableWidget(block, (view) => {
      view.dispatch({ selection: { anchor: block.from }, scrollIntoView: true });
      view.focus();
    });
    decos.push({
      from: block.from,
      to: block.to,
      value: Decoration.replace({ widget, block: true, atomic: true }),
    });
  }
  return Decoration.set(decos, true);
}

const tablePreviewField = StateField.define<DecorationSet>({
  create(state) { return buildDecos(state); },
  update(decos, tr) {
    return tr.docChanged || tr.selection ? buildDecos(tr.state) : decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * CM6 扩展：输入框 Markdown 表格实时可视化（app 端只接线这一件，样式全在
 * openface styles/cm-table.css，禁消费端另写样式）。
 */
export function markdownTablePreview(): Extension {
  return tablePreviewField;
}

/**
 * 表格 Markdown 就地插入（粘贴链唯一入口）——返回是否已接管插入。
 * ① CM6 槽：EditorView.findFromDOM 取 view，事务直插（状态同步零风险）；
 *   ② 非 CM 槽（textarea/普通 contenteditable）：execCommand 兜底；
 *   ③ 两种通道同款行隔离：前后有既有文字时补空行，末尾保证光标落在新行。
 */
export function insertTableMarkdown(el: HTMLElement, md: string): boolean {
  const view = EditorView.findFromDOM(el.closest('.cm-editor') || el);
  if (view) {
    const { state } = view;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.from);
    const prefix = line.text.slice(0, sel.from - line.from);
    const suffix = line.text.slice(sel.to - line.from);
    const before = prefix.trim() ? '\n\n' : '';
    const after = suffix.trim() ? '\n\n' : '\n';
    const insert = before + md + after;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + before.length + md.length + 1 },
      scrollIntoView: true,
    });
    view.focus();
    return true;
  }
  // 非 CM 编辑器兜底：textarea 语义（value/selectionStart）
  const ta = el as HTMLTextAreaElement;
  if (typeof ta.focus === 'function') {
    ta.focus();
    const val = typeof ta.value === 'string' ? ta.value : (ta.textContent || '');
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : val.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : start;
    const before = val.slice(0, start).split('\n').pop()?.trim() ? '\n\n' : '';
    const after = val.slice(end).split('\n')[0]?.trim() ? '\n\n' : '\n';
    const insert = before + md + after;
    if (typeof ta.setRangeText === 'function') {
      ta.setRangeText(insert, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return document.execCommand('insertText', false, insert);
  }
  return false;
}
