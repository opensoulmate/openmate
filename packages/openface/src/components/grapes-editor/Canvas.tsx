// Grapes Studio 画布：组件树 → 可点选/可放置的编辑态 DOM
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
