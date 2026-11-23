// OpenForge 面板：块面板 / 图层面板 / 样式+动作绑定面板
'use client';

import React from 'react';
import type { StudioNode } from './model';
import { BLOCKS } from './blocks';

export interface StudioLabels {
  blocks: string; layers: string; content: string; style: string;
  action: string; actionHint: string; delete: string; up: string; down: string;
  [k: string]: string;
}

export const DEFAULT_LABELS: StudioLabels = {
  blocks: '组件', layers: '图层', content: '内容', style: '样式', action: '动作名',
  actionHint: '按钮点击时触发的插件动作（写入 data-action，运行时桥接到插件）',
  delete: '删除', up: '上移', down: '下移',
};

/* ── 块面板 ─────────────────────────────────────────── */
export function BlockPanel({ onAdd }: { onAdd: (type: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {BLOCKS.map(b => (
        <button
          key={b.type}
          data-studio-block={b.type}
          draggable
          onDragStart={e => { e.dataTransfer.setData('studio-block', b.type); e.dataTransfer.effectAllowed = 'copy'; }}
          onClick={() => onAdd(b.type)}
          title={b.hint}
          className="cursor-grab rounded-lg border border-border/60 bg-card/60 px-2 py-2 text-left text-xs hover:border-primary/50 hover:bg-primary/10 transition-colors"
        >
          <div className="font-medium text-foreground">{b.label}</div>
          <div className="text-[10px] text-muted-foreground truncate">{b.hint}</div>
        </button>
      ))}
    </div>
  );
}

/* ── 图层面板 ───────────────────────────────────────── */
function LayerRow({ node, depth, selectedId, onSelect, onMove, onRemove }: {
  node: StudioNode; depth: number; selectedId: string | null;
  onSelect: (id: string) => void; onMove: (id: string, dir: -1 | 1) => void; onRemove: (id: string) => void;
}) {
  const label = node.props.text || node.props.placeholder || node.props.alt || node.type;
  return (
    <>
      <div
        className={`group flex items-center gap-1 rounded px-1.5 py-1 cursor-pointer ${selectedId === node.id ? 'bg-primary/15 text-primary' : 'hover:bg-accent/50'}`}
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
        onClick={() => onSelect(node.id)}
      >
        <span className="text-[10px] text-muted-foreground w-10 shrink-0">{node.type}</span>
        <span className="flex-1 truncate text-xs">{label}</span>
        {node.id !== 'root' && (
          <span className="hidden group-hover:flex items-center gap-0.5">
            <button className="px-1 text-[10px] text-muted-foreground hover:text-foreground" title="上移" onClick={e => { e.stopPropagation(); onMove(node.id, -1); }}>↑</button>
            <button className="px-1 text-[10px] text-muted-foreground hover:text-foreground" title="下移" onClick={e => { e.stopPropagation(); onMove(node.id, 1); }}>↓</button>
            <button className="px-1 text-[10px] text-red-400 hover:text-red-300" title="删除" onClick={e => { e.stopPropagation(); onRemove(node.id); }}>✕</button>
          </span>
        )}
      </div>
      {node.children.map(c => (
        <LayerRow key={c.id} node={c} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} onMove={onMove} onRemove={onRemove} />
      ))}
    </>
  );
}

export function LayersPanel({ root, selectedId, onSelect, onMove, onRemove }: {
  root: StudioNode; selectedId: string | null;
  onSelect: (id: string) => void; onMove: (id: string, dir: -1 | 1) => void; onRemove: (id: string) => void;
}) {
  return (
    <div data-studio-layers>
      <LayerRow node={root} depth={0} selectedId={selectedId} onSelect={onSelect} onMove={onMove} onRemove={onRemove} />
    </div>
  );
}

/* ── 样式+动作面板 ──────────────────────────────────── */
const STYLE_FIELDS: Array<{ key: string; label: string; kind?: 'color' | 'number' }> = [
  { key: 'fontSize', label: '字号(px)', kind: 'number' },
  { key: 'fontWeight', label: '字重' },
  { key: 'color', label: '文字色', kind: 'color' },
  { key: 'backgroundColor', label: '背景色', kind: 'color' },
  { key: 'textAlign', label: '对齐(left/center/right)' },
  { key: 'padding', label: '内边距' },
  { key: 'margin', label: '外边距' },
  { key: 'borderRadius', label: '圆角' },
  { key: 'border', label: '边框' },
  { key: 'width', label: '宽度' },
  { key: 'height', label: '高度' },
  { key: 'gap', label: '间距' },
];

export function StylePanel({ node, onPatch, labels, actionOptions, workflows }: {
  node: StudioNode | null;
  onPatch: (id: string, patch: { styles?: Record<string, string>; props?: Record<string, string> }) => void;
  labels: StudioLabels;
  /** 已知动作名（联想）：datalist 提示，仍可自由输入 */
  actionOptions?: string[];
  /** 可绑定工作流（终局2 动作绑定可视化）：下拉替代手配 manifest action_bindings */
  workflows?: { id: string; name: string }[];
}) {
  if (!node) return <div className="p-3 text-xs text-muted-foreground">选中画布中的元素以编辑</div>;
  return (
    <div data-studio-style className="space-y-4 p-3">
      {/* 内容区（按类型显示） */}
      {'text' in node.props && (
        <Field label={labels.content}>
          <textarea
            className="w-full rounded border border-border/60 bg-background/60 px-2 py-1.5 text-xs"
            rows={3}
            value={node.props.text || ''}
            onChange={e => onPatch(node.id, { props: { text: e.target.value } })}
          />
        </Field>
      )}
      {node.type === 'image' && (
        <>
          <Field label="图片地址"><TextInput value={node.props.src || ''} onChange={v => onPatch(node.id, { props: { src: v } })} /></Field>
          <Field label="替代文本"><TextInput value={node.props.alt || ''} onChange={v => onPatch(node.id, { props: { alt: v } })} /></Field>
        </>
      )}
      {node.type === 'input' && (
        <Field label="占位提示"><TextInput value={node.props.placeholder || ''} onChange={v => onPatch(node.id, { props: { placeholder: v } })} /></Field>
      )}

      {/* 动作绑定（按钮/卡片/图片/输入框等皆可挂）+ 可视化绑定（终局2） */}
      <Field label={labels.action} hint={labels.actionHint}>
        <input
          className="w-full rounded border border-border/60 bg-background/60 px-2 py-1.5 text-xs"
          value={node.props.action || ''}
          placeholder="如 submit-form / call-workflow"
          list="forge-action-options"
          onChange={e => onPatch(node.id, { props: { action: e.target.value } })}
        />
        {(actionOptions || []).length > 0 && (
          <datalist id="forge-action-options">
            {(actionOptions || []).map(a => <option key={a} value={a} />)}
          </datalist>
        )}
      </Field>
      {node.props.action && (workflows || []).length > 0 && (
        <Field label="绑定目标" hint="选工作流=触发任务（导出写入 action_bindings）；默认=插件动作端点">
          <select
            className="w-full rounded border border-border/60 bg-background/60 px-2 py-1.5 text-xs"
            value={node.props.workflow || ''}
            onChange={e => onPatch(node.id, { props: { workflow: e.target.value } })}
          >
            <option value="">插件动作端点（默认）</option>
            {(workflows || []).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </Field>
      )}

      {/* 样式区 */}
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{labels.style}</div>
      <div className="grid grid-cols-2 gap-2">
        {STYLE_FIELDS.map(f => (
          <Field key={f.key} label={f.label}>
            {f.kind === 'color' ? (
              <input
                type="color"
                className="h-7 w-full cursor-pointer rounded border border-border/60 bg-transparent"
                value={normalizeColor(node.styles[f.key])}
                onChange={e => onPatch(node.id, { styles: { [f.key]: e.target.value } })}
              />
            ) : (
              <TextInput value={node.styles[f.key] || ''} onChange={v => onPatch(node.id, { styles: { [f.key]: v } })} />
            )}
          </Field>
        ))}
      </div>
    </div>
  );
}

function normalizeColor(v?: string): string {
  if (!v) return '#000000';
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
  if (/^#[0-9a-fA-F]{3}$/.test(v)) return '#' + v.slice(1).split('').map(c => c + c).join('');
  return '#000000';
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      {children}
      {hint && <div className="text-[10px] text-muted-foreground/70 leading-tight">{hint}</div>}
    </label>
  );
}

function TextInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      className="w-full rounded border border-border/60 bg-background/60 px-2 py-1.5 text-xs"
      value={value}
      placeholder={placeholder}
      onChange={e => onChange(e.target.value)}
    />
  );
}
