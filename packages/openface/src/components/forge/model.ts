// OpenForge 内核 —— 组件树模型（纯函数操作，全部不可变更新）
// 2026-11-23 自研替代 GrapesJS（用户拍板）：只做插件前端子集，永不追全功能

export type StudioNodeType =
  | 'container' | 'row' | 'col' | 'card'
  | 'heading' | 'text' | 'button' | 'image'
  | 'input' | 'divider' | 'spacer'
  | 'list' | 'table' | 'chart';

export interface StudioNode {
  id: string;
  type: StudioNodeType;
  /** CSS 属性（camelCase → 字符串值），导出时转 inline style */
  styles: Record<string, string>;
  /** 内容属性：text/src/alt/action/placeholder 等 */
  props: Record<string, string>;
  children: StudioNode[];
}

let seq = 0;
export function uid(): string {
  return `n${Date.now().toString(36)}${(seq++).toString(36)}`;
}

const DEFAULT_STYLES: Record<StudioNodeType, Record<string, string>> = {
  container: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', minHeight: '48px' },
  row: { display: 'flex', flexDirection: 'row', gap: '8px', padding: '8px', minHeight: '40px' },
  col: { display: 'flex', flexDirection: 'column', gap: '8px', flex: '1', padding: '8px', minHeight: '32px' },
  card: {
    display: 'flex', flexDirection: 'column', gap: '8px', padding: '16px',
    backgroundColor: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '12px', minHeight: '48px',
  },
  heading: { fontSize: '20px', fontWeight: '600', color: '#f8f8f2', margin: '0' },
  text: { fontSize: '14px', color: '#c8c8d0', margin: '0', lineHeight: '1.6' },
  button: {
    fontSize: '14px', fontWeight: '500', color: '#ffffff', backgroundColor: '#bd93f9',
    border: 'none', borderRadius: '8px', padding: '8px 16px', cursor: 'pointer',
    alignSelf: 'flex-start',
  },
  image: { width: '100%', borderRadius: '8px', display: 'block' },
  input: {
    fontSize: '14px', color: '#f8f8f2', backgroundColor: 'rgba(255,255,255,0.06)',
    border: '1px solid rgba(255,255,255,0.15)', borderRadius: '8px', padding: '8px 12px',
  },
  divider: { border: 'none', borderTop: '1px solid rgba(255,255,255,0.12)', margin: '8px 0' },
  spacer: { height: '24px' },
  list: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '8px', minHeight: '48px' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
  chart: { display: 'flex', alignItems: 'flex-end', gap: '8px', padding: '8px', minHeight: '120px' },
};

const DEFAULT_PROPS: Record<StudioNodeType, Record<string, string>> = {
  container: {},
  row: {},
  col: {},
  card: {},
  heading: { text: '标题' },
  text: { text: '这是一段正文文字，点右侧内容区修改。' },
  button: { text: '按钮', action: '' },
  image: { src: '', alt: '图片' },
  input: { placeholder: '请输入…' },
  divider: {},
  spacer: {},
  // 数据绑定件（终局3）：吃 {{变量}}，运行时 set-data 水合；columns 为表头
  list: { items: '{{items}}' },
  table: { columns: '名称,状态', rows: '{{rows}}' },
  chart: { series: '{{series}}', unit: '' },
};

/** 可含子节点的类型（画布渲染时允许 drop 进入） */
export const CONTAINER_TYPES: StudioNodeType[] = ['container', 'row', 'col', 'card'];

export function createNode(type: StudioNodeType): StudioNode {
  return {
    id: uid(),
    type,
    styles: { ...DEFAULT_STYLES[type] },
    props: { ...DEFAULT_PROPS[type] },
    children: [],
  };
}

export function createRoot(): StudioNode {
  return createNode('container');
}

function mapTree(node: StudioNode, fn: (n: StudioNode) => StudioNode): StudioNode {
  const next = fn(node);
  return next.children.length
    ? { ...next, children: next.children.map(c => mapTree(c, fn)) }
    : next;
}

export function findNode(root: StudioNode, id: string): StudioNode | null {
  if (root.id === id) return root;
  for (const c of root.children) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

export function insertChild(root: StudioNode, parentId: string, child: StudioNode, index?: number): StudioNode {
  return mapTree(root, n => {
    if (n.id !== parentId) return n;
    const kids = [...n.children];
    kids.splice(index ?? kids.length, 0, child);
    return { ...n, children: kids };
  });
}

export function removeNode(root: StudioNode, id: string): StudioNode {
  return {
    ...root,
    children: root.children.filter(c => c.id !== id).map(c => removeNode(c, id)),
  };
}

/** 同级上下移动（目录树用） */
export function moveNode(root: StudioNode, id: string, dir: -1 | 1): StudioNode {
  return mapTree(root, n => {
    const i = n.children.findIndex(c => c.id === id);
    if (i < 0) return n;
    const j = i + dir;
    if (j < 0 || j >= n.children.length) return n;
    const kids = [...n.children];
    [kids[i], kids[j]] = [kids[j], kids[i]];
    return { ...n, children: kids };
  });
}

export function patchNode(
  root: StudioNode,
  id: string,
  patch: { styles?: Record<string, string>; props?: Record<string, string> },
): StudioNode {
  return mapTree(root, n => {
    if (n.id !== id) return n;
    return {
      ...n,
      styles: { ...n.styles, ...(patch.styles || {}) },
      props: { ...n.props, ...(patch.props || {}) },
    };
  });
}

/** 找到第一个可放置容器（含 root）的 id——点击添加的落点 */
export function resolveDropParent(root: StudioNode, selectedId: string | null): string {
  if (selectedId) {
    const sel = findNode(root, selectedId);
    if (sel && CONTAINER_TYPES.includes(sel.type)) return sel.id;
    // 选中的是叶子 → 落到其父容器（root 兜底）
  }
  return root.id;
}

export interface StudioProject {
  name: string;
  root: StudioNode;
  savedAt: string;
}

export function serializeProject(name: string, root: StudioNode): string {
  return JSON.stringify({ name, root, savedAt: new Date().toISOString() } satisfies StudioProject);
}

export function deserializeProject(json: string): StudioProject {
  const d = JSON.parse(json);
  if (!d || !d.root || !d.root.id) throw new Error('invalid project');
  return d as StudioProject;
}
