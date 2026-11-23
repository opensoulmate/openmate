// OpenForge 画布：组件树 → 可点选/可放置的编辑态 DOM
'use client';

import React from 'react';
import type { StudioNode } from './model';
import { CONTAINER_TYPES } from './model';

const TAG: Record<string, string> = {
  container: 'div', row: 'div', col: 'div', card: 'div',
  heading: 'h2', text: 'p', button: 'button', image: 'img',
  input: 'input', divider: 'hr', spacer: 'div',
};

interface CanvasProps {
  root: StudioNode;
  selectedId: string | null;
  hoverId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onDropBlock: (type: string, parentId: string) => void;
}

export function Canvas({ root, selectedId, hoverId, onSelect, onHover, onDropBlock }: CanvasProps) {
  const renderNode = (n: StudioNode): React.ReactNode => {
    const isSel = n.id === selectedId;
    const isHov = n.id === hoverId && !isSel;
    const canDrop = CONTAINER_TYPES.includes(n.type as never);
    const chrome: React.CSSProperties = {
      outline: isSel ? '2px solid var(--color-primary, #bd93f9)' : isHov ? '1px dashed rgba(189,147,249,0.6)' : undefined,
      outlineOffset: '2px',
    };
    const handlers = {
      onClick: (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); onSelect(n.id); },
      onMouseOver: (e: React.MouseEvent) => { e.stopPropagation(); onHover(n.id); },
      onDragOver: canDrop ? (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; onSelect(n.id); } : undefined,
      onDrop: canDrop ? (e: React.DragEvent) => {
        e.preventDefault(); e.stopPropagation();
        const type = e.dataTransfer.getData('studio-block');
        if (type) onDropBlock(type, n.id);
      } : undefined,
    };

    const style = { ...n.styles, ...chrome } as React.CSSProperties;
    const tag = TAG[n.type] || 'div';
    const actionAttr = n.props.action ? { 'data-action': n.props.action } : {};

    if (n.type === 'image') {
      return React.createElement('img', {
        key: n.id, style, ...handlers, ...actionAttr,
        src: n.props.src || 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="%2344475a"/><text x="160" y="95" fill="%23888" font-size="14" text-anchor="middle">图片占位</text></svg>',
        alt: n.props.alt || '',
      });
    }
    if (n.type === 'input') {
      return React.createElement('input', {
        key: n.id, style, ...handlers,
        placeholder: n.props.placeholder || '', readOnly: true,
      });
    }
    // 数据绑定件（终局3）：静态示例预览 + data-forge-bind 运行时水合锚点
    if (n.type === 'list') {
      const rows = [{ label: '示例项 A', value: '42' }, { label: '示例项 B', value: '17' }];
      return React.createElement('div', {
        key: n.id, style, ...handlers, ...actionAttr,
        'data-forge-bind': `list:${n.props.items || '{{items}}'}`,
      }, ...rows.map((r, i) => React.createElement('div', {
        key: i,
        style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.08)' },
      }, r.label, React.createElement('span', null, r.value))));
    }
    if (n.type === 'table') {
      const cols = (n.props.columns || '名称,状态').split(',').map(s => s.trim()).filter(Boolean);
      const cell: React.CSSProperties = { border: '1px solid rgba(255,255,255,0.12)', padding: '4px 8px', textAlign: 'left' };
      return React.createElement('table', {
        key: n.id, style: { ...style, borderCollapse: 'collapse', width: (n.styles.width as string) || '100%' }, ...handlers,
        'data-forge-bind': `table:${n.props.rows || '{{rows}}'}`,
        'data-forge-cols': cols.join(','),
      },
        React.createElement('thead', null, React.createElement('tr', null,
          ...cols.map((c, i) => React.createElement('th', { key: i, style: { ...cell, color: '#f8f8f2', fontWeight: '600' } }, c)))),
        React.createElement('tbody', null,
          ...[0, 1].map(ri => React.createElement('tr', { key: ri },
            ...cols.map((_, ci) => React.createElement('td', { key: ci, style: { ...cell, color: '#c8c8d0' } }, `值${ci + 1}`))))),
      );
    }
    if (n.type === 'chart') {
      const series = [{ label: '一', value: 60 }, { label: '二', value: 90 }, { label: '三', value: 40 }];
      return React.createElement('div', {
        key: n.id,
        style: { ...style, display: 'flex', alignItems: 'flex-end', gap: '8px' } as React.CSSProperties, ...handlers, ...actionAttr,
        'data-forge-bind': `chart:${n.props.series || '{{series}}'}`,
      }, ...series.map((s, i) => React.createElement('div', {
        key: i, style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', flex: '1', minWidth: '24px' },
      },
        React.createElement('div', { style: { width: '100%', height: `${s.value}%`, minHeight: '4px', background: 'rgba(189,147,249,0.7)', borderRadius: '4px 4px 0 0' } }),
        React.createElement('span', { style: { fontSize: '10px', color: '#c8c8d0' } }, s.label),
      )));
    }
    const inner: React.ReactNode[] = n.children.length
      ? n.children.map(renderNode)
      : [n.props.text || (n.type === 'spacer' ? '' : '')];
    return React.createElement(tag, { key: n.id, style, ...handlers, ...actionAttr }, ...inner);
  };

  return (
    <div
      data-studio-canvas
      className="min-h-full rounded-lg border border-border/60 bg-background/40 p-4"
      onClick={() => onSelect(root.id)}
      onDragOver={(e) => { e.preventDefault(); }}
      onDrop={(e) => {
        e.preventDefault();
        const type = e.dataTransfer.getData('studio-block');
        if (type) onDropBlock(type, root.id);
      }}
    >
      {renderNode(root)}
    </div>
  );
}
