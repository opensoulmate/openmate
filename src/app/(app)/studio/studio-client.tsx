'use client';

// Grapes Studio 工作台（OpenMate /studio）——插件前端可视化生产线
// openface 管「编辑器长什么样」，这里管「用它干什么活」：项目壳 + 持久化 + 导出
import React, { useEffect, useRef, useState } from 'react';
import {
  GrapesEditor, createRoot, deserializeProject, serializeProject,
} from '@opensoulmate/openface';
import type { StudioNode } from '@opensoulmate/openface';

const DRAFT_KEY = 'grapes-studio-draft';

export function StudioClient() {
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState('未命名插件页面');
  const [root, setRoot] = useState<StudioNode | null>(null);
  const [saved, setSaved] = useState<string>('');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 恢复草稿（M1 本地自动保存；M2 升级服务端项目管理）
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const p = deserializeProject(raw);
        setRoot(p.root);
        setTitle(p.name);
      } else {
        setRoot(createRoot());
      }
    } catch {
      setRoot(createRoot());
    }
    setReady(true);
  }, []);

  const onChange = (r: StudioNode) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, serializeProject(title, r));
        setSaved(new Date().toLocaleTimeString());
      } catch { /* 存储满/隐私模式：草稿保存失败不阻塞编辑 */ }
    }, 800);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5">
        <h1 className="text-sm font-semibold">Grapes Studio</h1>
        <input
          data-studio-title
          className="w-64 rounded border border-border/60 bg-background/60 px-2 py-1 text-xs"
          value={title}
          onChange={e => setTitle(e.target.value)}
        />
        <div className="flex-1" />
        {saved && <span className="text-[10px] text-muted-foreground">已自动保存 {saved}</span>}
      </div>
      <div className="min-h-0 flex-1">
        {ready && root && (
          <GrapesEditor
            value={root}
            onChange={onChange}
            projectTitle={title}
            labels={{
              blocks: '组件', layers: '图层', content: '内容', style: '样式',
              action: '动作名',
              actionHint: '按钮等元素点击时触发的插件动作（写入 data-action，运行时桥接到插件动作/工作流）',
            }}
          />
        )}
      </div>
    </div>
  );
}
