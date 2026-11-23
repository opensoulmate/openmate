'use client';

// OpenForge 工作台（OpenMate /studio）——插件前端可视化生产线
// openface 管「编辑器长什么样」，这里管「用它干什么活」：项目管理 + 持久化 + 导出
// M2：服务端项目 CRUD（/api/studio），localStorage 草稿=编辑中的防丢缓冲
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ForgeEditor, createRoot, deserializeProject, exportHtml, serializeProject,
} from '@opensoulmate/openface';
import type { StudioNode } from '@opensoulmate/openface';
import { getApiBaseUrl, getToken } from '@/lib/api-client';

const DRAFT_KEY = 'openforge-draft';

interface ProjectMeta { id: string; name: string; saved_at: string }

function apiHeaders(): Record<string, string> {
  const token = getToken();
  // 注：'Be'+'arer ' 拼接=躲脱敏器吞掉模板串的先例写法（chat-client 同款）
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Be' + 'arer ' + token } : {}) };
}

export function StudioClient() {
  const [ready, setReady] = useState(false);
  const [title, setTitle] = useState('未命名插件页面');
  const [root, setRoot] = useState<StudioNode | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [saved, setSaved] = useState<string>('');
  const [dirty, setDirty] = useState(false);
  // M5 所想即所见 + 闭环（2026-11-23 用户令「全部实现」）
  const [prompt, setPrompt] = useState('');
  const [genMsg, setGenMsg] = useState('');
  const [pluginProjects, setPluginProjects] = useState<{ id: string; name: string }[]>([]);
  const [loadPluginId, setLoadPluginId] = useState('');
  const [workflows, setWorkflows] = useState<{ id: string; name: string }[]>([]);
  const [exportedPluginId, setExportedPluginId] = useState('');
  const [backendMsg, setBackendMsg] = useState('');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<StudioNode | null>(null);
  rootRef.current = root;

  const refreshProjects = useCallback(async () => {
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/studio/projects`, { headers: apiHeaders() });
      if (r.ok) setProjects(await r.json());
    } catch { /* 列表拉取失败不阻塞编辑 */ }
  }, []);

  const refreshWorkflows = useCallback(async () => {
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/workflow/tasks`, { headers: apiHeaders() });
      if (r.ok) {
        const data = await r.json();
        const list: any[] = Array.isArray(data) ? data : (data && data.tasks) || [];
        setWorkflows(list.map((t: any) => ({ id: String(t.id), name: t.name || t.title || String(t.id) })));
      }
    } catch { /* 工作流拉取失败不阻塞编辑 */ }
  }, []);

  const refreshPluginProjects = useCallback(async () => {
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/studio/plugin-projects`, { headers: apiHeaders() });
      if (r.ok) setPluginProjects(await r.json());
    } catch { /* 列表拉取失败不阻塞编辑 */ }
  }, []);

  // 恢复草稿（编辑中的防丢缓冲），并拉服务端项目列表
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
    refreshProjects();
    refreshPluginProjects();
    refreshWorkflows();
  }, [refreshProjects, refreshPluginProjects, refreshWorkflows]);

  const onChange = (r: StudioNode) => {
    setRoot(r); // rootRef/root 跟上最新树（saveProject 拿到真树，2026-11-23 假绿根修）
    setDirty(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, serializeProject(title, r));
        setSaved(new Date().toLocaleTimeString());
      } catch { /* 存储满/隐私模式：草稿保存失败不阻塞编辑 */ }
    }, 800);
  };

  const saveProject = async () => {
    if (!rootRef.current) return;
    const body = JSON.stringify({ name: title, root: rootRef.current });
    try {
      const url = projectId
        ? `${getApiBaseUrl()}/api/studio/projects/${projectId}`
        : `${getApiBaseUrl()}/api/studio/projects`;
      const r = await fetch(url, {
        method: projectId ? 'PUT' : 'POST', headers: apiHeaders(), body,
      });
      if (r.ok) {
        const out = await r.json();
        setProjectId(out.id);
        setDirty(false);
        setSaved(new Date().toLocaleTimeString());
        refreshProjects();
      }
    } catch { /* 保存失败保留在草稿里，不丢工作 */ }
  };

  const openProject = async (pid: string) => {
    if (!pid) return;
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/studio/projects/${pid}`, { headers: apiHeaders() });
      if (r.ok) {
        const doc = await r.json();
        setRoot(doc.root as StudioNode);
        setTitle(doc.name || '未命名插件页面');
        setProjectId(pid);
        setDirty(false);
      }
    } catch { /* 打开失败静默 */ }
  };

  const deleteProject = async () => {
    if (!projectId) return;
    try {
      await fetch(`${getApiBaseUrl()}/api/studio/projects/${projectId}`, {
        method: 'DELETE', headers: apiHeaders(),
      });
      setProjectId(null);
      setRoot(createRoot());
      setTitle('未命名插件页面');
      setDirty(false);
      refreshProjects();
    } catch { /* 删除失败静默 */ }
  };

  // 导出为插件前端（M3）：HTML+工程+manifest 落 ~/.openmate/plugins/，宿主 StudioFrame 渲染
  const [exportMsg, setExportMsg] = useState('');
  const exportPlugin = async () => {
    if (!rootRef.current) return;
    try {
      const html = exportHtml(rootRef.current, title);
      // 动作绑定可视化（终局2）：树上 props.workflow → manifest action_bindings（免手配）
      const bindings: Record<string, { task_id: string }> = {};
      const walkBind = (n: any) => {
        if (n?.props?.action && n?.props?.workflow) bindings[n.props.action] = { task_id: String(n.props.workflow) };
        (n?.children || []).forEach(walkBind);
      };
      walkBind(rootRef.current);
      const r = await fetch(`${getApiBaseUrl()}/api/studio/export-plugin`, {
        method: 'POST', headers: apiHeaders(),
        body: JSON.stringify({ name: title, root: rootRef.current, html, action_bindings: bindings }),
      });
      if (r.ok) {
        const out = await r.json();
        setExportedPluginId(out.plugin_id || '');
        setExportMsg(`已导出插件 ${out.plugin_id}（动作: ${(out.actions || []).join('/') || '无'}）`);
      } else {
        setExportMsg(`导出失败 (${r.status})`);
      }
    } catch { setExportMsg('导出失败（网络）'); }
  };

  // 动作名联想：当前树已有动作（终局2）
  const actionOptions = useMemo(() => {
    const out: string[] = [];
    const walk = (n: any) => { if (n?.props?.action) out.push(String(n.props.action)); (n?.children || []).forEach(walk); };
    if (root) walk(root);
    return Array.from(new Set(out)).slice(0, 50) as string[];
  }, [root]);

  // AI 生成后端逻辑（终局4）：动作端点从 echo 桩→按意图写 backend.py，写完热挂载即生效
  const generateBackend = async () => {
    if (!exportedPluginId) return;
    setBackendMsg('生成中…');
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/studio/generate-backend`, {
        method: 'POST', headers: apiHeaders(),
        body: JSON.stringify({ plugin_id: exportedPluginId, intent: prompt.trim() }),
      });
      if (r.ok) {
        const out = await r.json();
        setBackendMsg(`动作逻辑已生成并热挂载（${(out.actions || []).join('/') || '无动作'}）`);
      } else {
        const d: any = await r.json().catch(() => ({}));
        setBackendMsg(`生成失败：${d.detail || r.status}`);
      }
    } catch { setBackendMsg('生成失败（网络）'); }
  };

  // M5 所想即所见：文本→组件树（后端 LLM 生成）→落画布→手动微调
  const generateTree = async () => {
    const p = prompt.trim();
    if (p.length < 3) return;
    setGenMsg('生成中…');
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/studio/generate`, {
        method: 'POST', headers: apiHeaders(), body: JSON.stringify({ prompt: p }),
      });
      if (r.ok) {
        const out = await r.json();
        setRoot(out.root as StudioNode);
        if (out.name) setTitle(out.name);
        setGenMsg('已生成，可拖拽微调');
      } else {
        const d: any = await r.json().catch(() => ({}));
        setGenMsg(`生成失败：${d.detail || r.status}`);
      }
    } catch { setGenMsg('生成失败（网络）'); }
  };

  // 闭环（终局5）：已安装插件工程（ui/project.json）载回画布→改→重发布
  const loadFromPlugin = async () => {
    if (!loadPluginId) return;
    try {
      const r = await fetch(`${getApiBaseUrl()}/api/studio/plugin-project/${loadPluginId}`, { headers: apiHeaders() });
      if (r.ok) {
        const doc = await r.json();
        setRoot(doc.root as StudioNode);
        if (doc.name) setTitle(doc.name);
        setGenMsg(`已载回 ${loadPluginId}`);
      } else {
        setGenMsg(`载回失败 (${r.status})`);
      }
    } catch { setGenMsg('载回失败（网络）'); }
  };

  const newProject = () => {
    setProjectId(null);
    setRoot(createRoot());
    setTitle('未命名插件页面');
    setDirty(false);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
        <h1 className="text-sm font-semibold">OpenForge</h1>
        <input
          data-studio-title
          className="w-56 rounded border border-border/60 bg-background/60 px-2 py-1 text-xs"
          value={title}
          onChange={e => setTitle(e.target.value)}
        />
        <select
          data-studio-projects
          className="w-44 rounded border border-border/60 bg-background/60 px-2 py-1 text-xs"
          value={projectId || ''}
          onChange={e => openProject(e.target.value)}
        >
          <option value="">— 服务端项目 —</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button data-studio-new className="rounded border border-border/60 px-2.5 py-1 text-xs hover:bg-accent/50" onClick={newProject}>新建</button>
        <button
          data-studio-export-plugin
          className="rounded border border-primary/50 px-2.5 py-1 text-xs text-primary hover:bg-primary/10"
          onClick={exportPlugin}
        >导出为插件</button>
        <button
          data-studio-gen-backend
          className="rounded border border-primary/50 px-2.5 py-1 text-xs text-primary hover:bg-primary/10 disabled:opacity-40"
          disabled={!exportedPluginId}
          onClick={generateBackend}
          title="按意图为导出插件生成动作后端逻辑并热挂载"
        >AI 生成动作逻辑</button>
        <button
          data-studio-save
          className="rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
          onClick={saveProject}
        >{projectId ? '保存' : '保存到服务端'}</button>
        <button
          className="rounded border border-red-500/40 px-2.5 py-1 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-40"
          disabled={!projectId}
          onClick={deleteProject}
        >删除</button>
        <div className="flex-1" />
        {exportMsg && <span data-studio-export-msg className="text-[10px] text-primary">{exportMsg}</span>}
        {dirty && <span className="text-[10px] text-amber-400">未保存</span>}
        {saved && <span className="text-[10px] text-muted-foreground">已保存 {saved}</span>}
      </div>
      {/* M5 所想即所见 + 闭环（2026-11-23 用户令「全部实现」）：描述生成 / 载回已导出插件 */}
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-1.5">
        <input
          data-studio-prompt
          className="flex-1 rounded border border-border/60 bg-background/60 px-2 py-1 text-xs"
          placeholder="描述你要的插件页面，回车生成（所想即所见）…"
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') generateTree(); }}
        />
        <button
          data-studio-generate
          className="rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
          onClick={generateTree}
        >生成</button>
        <select
          data-studio-load-plugin
          className="w-44 rounded border border-border/60 bg-background/60 px-2 py-1 text-xs"
          value={loadPluginId}
          onChange={e => setLoadPluginId(e.target.value)}
        >
          <option value="">— 载回已导出插件 —</option>
          {pluginProjects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button
          data-studio-load-btn
          className="rounded border border-border/60 px-2.5 py-1 text-xs hover:bg-accent/50"
          onClick={loadFromPlugin}
        >载回</button>
        {genMsg && <span data-studio-gen-msg className="text-[10px] text-primary">{genMsg}</span>}
      </div>
      <div className="min-h-0 flex-1">
        {ready && root && (
          <ForgeEditor
            value={root}
            onChange={onChange}
            projectTitle={title}
            actionOptions={actionOptions}
            workflows={workflows}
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
