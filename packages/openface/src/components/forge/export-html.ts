// OpenForge 导出：组件树 → 静态 HTML（inline style + data-action 动作绑定）
// 导出物落插件 ui/index.html；逻辑留在插件 index.ts，HTML 只是「面」

import type { StudioNode } from './model';

const TAG: Record<string, string> = {
  container: 'div',
  row: 'div',
  col: 'div',
  card: 'div',
  heading: 'h2',
  text: 'p',
  button: 'button',
  image: 'img',
  input: 'input',
  divider: 'hr',
  spacer: 'div',
};

function styleCss(styles: Record<string, string>): string {
  return Object.entries(styles)
    .filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}:${v}`)
    .join(';');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function nodeHtml(n: StudioNode): string {
  const tag = TAG[n.type] || 'div';
  const attrs: string[] = [];
  const css = styleCss(n.styles);
  if (css) attrs.push(`style="${css}"`);
  const action = n.props.action;
  if (action) attrs.push(`data-action="${esc(action)}"`);
  if (n.type === 'image') {
    if (n.props.src) attrs.push(`src="${esc(n.props.src)}"`);
    if (n.props.alt) attrs.push(`alt="${esc(n.props.alt)}"`);
    return `<img ${attrs.join(' ')}>`;
  }
  if (n.type === 'input') {
    if (n.props.placeholder) attrs.push(`placeholder="${esc(n.props.placeholder)}"`);
    return `<input ${attrs.join(' ')}>`;
  }
  if (n.type === 'divider' || n.type === 'spacer') {
    return `<${tag} ${attrs.join(' ')}></${tag}>`;
  }
  // 数据绑定件（终局3）：示例内容 + data-forge-bind 锚点，运行时 set-data 水合
  if (n.type === 'list') {
    attrs.push(`data-forge-bind="list:${esc(n.props.items || '{{items}}')}"`);
    const rows = ['示例项 A|42', '示例项 B|17'].map(s => {
      const [l, v] = s.split('|');
      return `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.08)"><span>${l}</span><span>${v}</span></div>`;
    }).join('');
    return `<div ${attrs.join(' ')}>${rows}</div>`;
  }
  if (n.type === 'table') {
    const cols = (n.props.columns || '名称,状态').split(',').map(s => s.trim()).filter(Boolean);
    attrs.push(`data-forge-bind="table:${esc(n.props.rows || '{{rows}}')}"`);
    attrs.push(`data-forge-cols="${esc(cols.join(','))}"`);
    const cell = 'border:1px solid rgba(255,255,255,0.12);padding:4px 8px;text-align:left';
    const th = cols.map(c => `<th style="${cell};color:#f8f8f2;font-weight:600">${esc(c)}</th>`).join('');
    const tds = [0, 1].map(() => `<tr>${cols.map((_, i) => `<td style="${cell};color:#c8c8d0">值${i + 1}</td>`).join('')}</tr>`).join('');
    return `<table ${attrs.join(' ')}><thead><tr>${th}</tr></thead><tbody>${tds}</tbody></table>`;
  }
  if (n.type === 'chart') {
    attrs.push(`data-forge-bind="chart:${esc(n.props.series || '{{series}}')}"`);
    const bars = [['一', 60], ['二', 90], ['三', 40]].map(([l, v]) =>
      `<div style="display:flex;flex-direction:column;align-items:center;gap:4px;flex:1;min-width:24px"><div style="width:100%;height:${v}%;min-height:4px;background:rgba(189,147,249,0.7);border-radius:4px 4px 0 0"></div><span style="font-size:10px;color:#c8c8d0">${l}</span></div>`
    ).join('');
    return `<div ${attrs.join(' ')}>${bars}</div>`;
  }
  const inner = n.children.length
    ? n.children.map(nodeHtml).join('\n')
    : esc(n.props.text || '');
  return `<${tag} ${attrs.join(' ')}>${inner}</${tag}>`;
}

export function exportHtml(root: StudioNode, title = '插件页面'): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
</head>
<body style="margin:0;background:#282a36;font-family:system-ui,-apple-system,sans-serif;">
${nodeHtml(root)}
</body>
</html>`;
}
