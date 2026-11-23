// 块面板定义（插件前端子集：受控组件，不做任意 HTML）
import type { StudioNodeType } from './model';

export interface BlockDef {
  type: StudioNodeType;
  label: string;
  hint: string;
}

export const BLOCKS: BlockDef[] = [
  { type: 'container', label: '纵向容器', hint: '垂直排列子元素' },
  { type: 'row', label: '横向行', hint: '水平排列子元素' },
  { type: 'col', label: '列', hint: '行内弹性列' },
  { type: 'card', label: '卡片', hint: '带边框圆角容器' },
  { type: 'heading', label: '标题', hint: '段落标题' },
  { type: 'text', label: '正文', hint: '文字段落' },
  { type: 'button', label: '按钮', hint: '可绑定动作' },
  { type: 'image', label: '图片', hint: 'src 可填 URL' },
  { type: 'input', label: '输入框', hint: '表单输入' },
  { type: 'divider', label: '分割线', hint: '水平分隔' },
  { type: 'spacer', label: '留白', hint: '垂直间距' },
  { type: 'list', label: '列表', hint: '数据件：吃 {{items}}' },
  { type: 'table', label: '表格', hint: '数据件：吃 {{rows}}' },
  { type: 'chart', label: '柱图', hint: '数据件：吃 {{series}}' },
];
