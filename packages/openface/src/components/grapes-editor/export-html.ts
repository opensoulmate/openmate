// Grapes Studio 导出：组件树 → 静态 HTML（inline style + data-action 动作绑定）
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
