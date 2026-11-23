// OpenForge 编辑器 —— openface 公共组件（唯一实现）
// 用法：<ForgeEditor onChange={(root) => ...} labels={...} />
'use client';

import React, { useCallback, useEffect, useReducer, useRef } from 'react';
import type { StudioNode, StudioNodeType } from './model';
import {
  createNode, createRoot, findNode, insertChild, moveNode, patchNode,
  removeNode, resolveDropParent,
} from './model';
import { Canvas } from './Canvas';
import { BlockPanel, LayersPanel, StylePanel, DEFAULT_LABELS } from './panels';
import type { StudioLabels } from './panels';
import { exportHtml } from './export-html';

export interface ForgeEditorProps {
  /** 受控模式：外部传入组件树；不传则内部自持 */
  value?: StudioNode;
  onChange?: (root: StudioNode) => void;
  labels?: Partial<StudioLabels>;
  projectTitle?: string;
  /** 动作名联想（datalist） */
  actionOptions?: string[];
  /** 可绑定工作流（终局2 动作绑定可视化） */
  workflows?: { id: string; name: string }[];
}

interface EditorState {
  root: StudioNode;
  selectedId: string | null;
  hoverId: string | null;
  past: StudioNode[];
  future: StudioNode[];
}

type Action =
  | { kind: 'commit'; root: StudioNode; select?: string | null }
  | { kind: 'select'; id: string | null }
  | { kind: 'hover'; id: string | null }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'replace'; root: StudioNode };

function reducer(state: EditorState, action: Action): EditorState {
  switch (action.kind) {
    case 'commit':
      return {
        root: action.root,
        selectedId: action.select !== undefined ? action.select : state.selectedId,
        hoverId: null,
        past: [...state.past.slice(-49), state.root],
        future: [],
      };
    case 'select': return { ...state, selectedId: action.id };
    case 'hover': return { ...state, hoverId: action.id };
    case 'undo': {
      if (!state.past.length) return state;
      const prev = state.past[state.past.length - 1];
      return { ...state, root: prev, past: state.past.slice(0, -1), future: [state.root, ...state.future].slice(0, 50), selectedId: null };
    }
    case 'redo': {
      if (!state.future.length) return state;
      const next = state.future[0];
      return { ...state, root: next, future: state.future.slice(1), past: [...state.past, state.root], selectedId: null };
    }
    case 'replace': return { root: action.root, selectedId: null, hoverId: null, past: [], future: [] };
    default: return state;
  }
}

export function ForgeEditor({ value, onChange, labels, projectTitle, actionOptions, workflows }: ForgeEditorProps) {
  const L: StudioLabels = { ...DEFAULT_LABELS, ...(labels || {}) } as StudioLabels;
  const [state, dispatch] = useReducer(reducer, undefined, (): EditorState => ({
    root: value || createRoot(), selectedId: null, hoverId: null, past: [], future: [],
  }));
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmitted = useRef<StudioNode | null>(null);

  // 受控同步：外部换树（新建/打开项目）→整体替换。value === lastEmitted 是自家
  // onChange 的回声（同步/外抛两效应赛跑会把树打回去再装回来=元素闪烁丢失，
  // 2026-11-23 M2 假绿+闪烁根修），跳过；真外部树才替换
  useEffect(() => {
    if (value && value !== state.root && value !== lastEmitted.current) {
      dispatch({ kind: 'replace', root: value });
    }
  }, [value, state.root]);

  // 变更外抛（受控宿主拿树做持久化）
  useEffect(() => {
    if (lastEmitted.current !== state.root) {
      lastEmitted.current = state.root;
      onChangeRef.current?.(state.root);
    }
  }, [state.root]);

  // Ctrl+Z / Ctrl+Shift+Z
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ kind: e.shiftKey ? 'redo' : 'undo' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const commit = useCallback((root: StudioNode, select?: string | null) => {
    dispatch({ kind: 'commit', root, select });
  }, []);

  const addBlock = useCallback((type: string, parentId?: string) => {
    const node = createNode(type as StudioNodeType);
    const pid = parentId || resolveDropParent(state.root, state.selectedId);
    commit(insertChild(state.root, pid, node), node.id);
  }, [state.root, state.selectedId, commit]);

  const patchSel = useCallback((id: string, patch: { styles?: Record<string, string>; props?: Record<string, string> }) => {
    commit(patchNode(state.root, id, patch));
  }, [state.root, commit]);

  const moveSel = useCallback((id: string, dir: -1 | 1) => {
    commit(moveNode(state.root, id, dir));
  }, [state.root, commit]);

  const removeSel = useCallback((id: string) => {
    commit(removeNode(state.root, id), null);
  }, [state.root, commit]);

  const selectedNode = state.selectedId ? findNode(state.root, state.selectedId) : null;

  const exportNow = () => {
    const html = exportHtml(state.root, projectTitle || '插件页面');
    const blob = new Blob([html], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${projectTitle || 'plugin-page'}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div data-forge-editor className="flex h-full min-h-0 w-full overflow-hidden">
      {/* 左列：组件/图层 */}
      <div className="flex w-56 shrink-0 flex-col border-r border-border/60">
        <div className="border-b border-border/60 p-3">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{L.blocks}</div>
          <BlockPanel onAdd={t => addBlock(t)} />
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{L.layers}</div>
          <LayersPanel root={state.root} selectedId={state.selectedId} onSelect={id => dispatch({ kind: 'select', id })} onMove={moveSel} onRemove={removeSel} />
        </div>
      </div>

      {/* 中列：画布 + 工具栏 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
          <button
            className="rounded border border-border/60 px-2 py-1 text-xs hover:bg-accent/50 disabled:opacity-40"
            disabled={!state.past.length}
            onClick={() => dispatch({ kind: 'undo' })}
          >↶ 撤销</button>
          <button
            className="rounded border border-border/60 px-2 py-1 text-xs hover:bg-accent/50 disabled:opacity-40"
            disabled={!state.future.length}
            onClick={() => dispatch({ kind: 'redo' })}
          >↷ 重做</button>
          <div className="flex-1" />
          <button
            data-studio-export
            className="rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
            onClick={exportNow}
          >导出 HTML</button>
        </div>
        <div className="flex-1 overflow-y-auto bg-muted/20 p-4">
          <Canvas
            root={state.root}
            selectedId={state.selectedId}
            hoverId={state.hoverId}
            onSelect={id => dispatch({ kind: 'select', id })}
            onHover={id => dispatch({ kind: 'hover', id })}
            onDropBlock={(type, parentId) => addBlock(type, parentId)}
          />
        </div>
      </div>

      {/* 右列：样式/动作 */}
      <div className="w-64 shrink-0 overflow-y-auto border-l border-border/60">
        <StylePanel node={selectedNode} onPatch={patchSel} labels={L} actionOptions={actionOptions} workflows={workflows} />
      </div>
    </div>
  );
}

export { exportHtml } from './export-html';
export type { StudioNode, StudioNodeType, StudioProject } from './model';
export {
  createNode, createRoot, deserializeProject, serializeProject,
} from './model';
