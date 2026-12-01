'use client';
/**
 * Termora 类终端管理器（X2-2）——openface 标准件：SSH 连接管理 + 会话发起。
 * - 连接管理：名称/主机/端口/用户/认证（密码|私钥）+分组，新建/编辑/删除；
 *   localStorage 持久化（『记住密码』勾选语义=勾选才持久化凭据）。
 * - 会话：每个连接=一个终端会话标签（SkirtTabs 体系，经 onOpenSession 交工作台开 'ssh' 标签）。
 * - SSH 传输注入缝：sshTransport.connect({host,port,user,auth}) => {stream, close, resize}；
 *   缺省实现 wsSshTransport=WebSocket 桥协议（JSON 握手→双向二进制字节流+PTY resize，
 *   与 openface-ssh-bridge/bridge.py 对齐）——产品可换自家后端。
 * - 终端渲染=WorkspaceTerminal xterm 现有实现（样式不动）。
 * 安全：token/密码只落本机 localStorage（用户勾选语义），不进代码库；界面 input type=password。
 */
import { useState, useMemo, type ReactNode } from 'react';
import { Plus, Pencil, Trash2, Plug, Server, KeyRound, Lock, ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '../lib/utils';

// ── 数据模型 ──────────────────────────────────────────────────────────────
export interface SshAuthPassword { type: 'password'; password: string }
export interface SshAuthKey { type: 'key'; key: string; passphrase?: string }
export type SshAuth = SshAuthPassword | SshAuthKey;

export interface SshConnection {
  id: string;
  name: string;
  group?: string;
  host: string;
  port: number;
  user: string;
  authType: 'password' | 'key';
  /** 仅在 rememberPassword=true 时持久化 */
  password?: string;
  privateKey?: string;
  passphrase?: string;
  rememberPassword: boolean;
}

export interface SshSessionStream {
  write(data: string | Uint8Array): void;
  onData(cb: (data: Uint8Array | string) => void): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

/** X2-2 SSH 传输注入缝 */
export interface SshTransport {
  connect(cfg: { host: string; port: number; user: string; auth: SshAuth }): Promise<SshSessionStream & { onClose?: (cb: (code: number) => void) => void; onStatus?: (cb: (s: string) => void) => void }>;
}

// ── 持久化（本机 localStorage；勾选语义）────────────────────────────────
const CONN_KEY = 'openface-ssh-connections';
const BRIDGE_KEY = 'openface-ssh-bridge-config';

export function loadConnections(): SshConnection[] {
  try { return JSON.parse(localStorage.getItem(CONN_KEY) || '[]'); } catch { return []; }
}
export function saveConnections(list: SshConnection[]) {
  // 「记住密码」勾选语义：未勾选的连接不持久化凭据
  const safe = list.map((c) => (c.rememberPassword ? c : { ...c, password: undefined, privateKey: undefined, passphrase: undefined }));
  localStorage.setItem(CONN_KEY, JSON.stringify(safe));
}
export function loadBridgeConfig(): { url: string; token: string } {
  try {
    const v = JSON.parse(localStorage.getItem(BRIDGE_KEY) || '{}') as Partial<{ url: string; token: string }>;
    return { url: v.url ?? '', token: v.token ?? '' };
  } catch { return { url: '', token: '' }; }
}
export function saveBridgeConfig(cfg: { url: string; token: string }) {
  localStorage.setItem(BRIDGE_KEY, JSON.stringify(cfg));
}

// ── 缺省传输：WebSocket 桥协议（见 bridge.py 协议注释）──────────────────
export function wsSshTransport(opts?: { url?: string; token?: string }): SshTransport {
  return {
    async connect(cfg) {
      const conf = loadBridgeConfig();
      // 缺省=页面主机的同机桥（浏览器里 127.0.0.1=用户自己的机器，必须用 location.hostname）；
      // 空配置用 ||（?? 对 '' 不生效 → url 会变相对路径 /ssh 打到静态服务器=必败）
      const defaultUrl = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.hostname}:8097`;
      let url = (opts?.url || conf.url || defaultUrl).replace(/\/+$/, '');
      // 迁移：历史配置把端点存成 127.0.0.1 而页面来自远程主机 → 自动改指页面主机
      try {
        const u = new URL(url);
        const loopbacks = ['127.0.0.1', 'localhost', '[::1]', '::1'];
        if (loopbacks.includes(u.hostname) && !loopbacks.includes(location.hostname)) {
          u.hostname = location.hostname;
          url = u.origin;
        }
      } catch { /* 非法 URL 保持原值，由 onerror 报清晰错误 */ }
      const token = opts?.token || conf.token || '';
      const ws = new WebSocket(url + '/ssh');
      ws.binaryType = 'arraybuffer';
      const dataCbs: ((d: Uint8Array | string) => void)[] = [];
      const closeCbs: ((code: number) => void)[] = [];
      const statusCbs: ((s: string) => void)[] = [];
      let pending: { resolve: (v: any) => void; reject: (e: any) => void } | null = null;

      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('桥接超时')), 6000);
        ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }));
        ws.onerror = () => { clearTimeout(t); reject(new Error(`桥接不可达（${url}）——确认 openface-ssh-bridge 在跑、端点=ws://页面主机:8097`)); };
        ws.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            let m: any; try { m = JSON.parse(ev.data); } catch { return; }
            if (m.t === 'ok') { clearTimeout(t); resolve(); return; }
            if (m.t === 'connected') { pending?.resolve(m); pending = null; return; }
            if (m.t === 'err') { if (pending) { pending.reject(new Error(m.msg)); pending = null; } else { statusCbs.forEach((c) => c('err:' + m.msg)); } if (t) { clearTimeout(t); reject(new Error(m.msg)); } return; }
            if (m.t === 'closed') { closeCbs.forEach((c) => c(m.code ?? 0)); return; }
          }
        };
      });

      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          let m: any; try { m = JSON.parse(ev.data); } catch { return; }
          if (m.t === 'connected') { pending?.resolve(m); pending = null; }
          else if (m.t === 'err') { statusCbs.forEach((c) => c('err:' + m.msg)); if (pending) { pending.reject(new Error(m.msg)); pending = null; } }
          else if (m.t === 'closed') { closeCbs.forEach((c) => c(m.code ?? 0)); try { ws.close(); } catch { /* noop */ } }
          return;
        }
        const buf = new Uint8Array(ev.data);
        dataCbs.forEach((c) => c(buf));
      };

      pending = { resolve: () => {}, reject: () => {} };
      ws.send(JSON.stringify({ t: 'connect', host: cfg.host, port: cfg.port, user: cfg.user, auth: cfg.auth }));
      await new Promise<void>((resolve, reject) => {
        const t2 = setTimeout(() => reject(new Error('SSH 连接超时')), 12000);
        pending = { resolve: () => { clearTimeout(t2); resolve(); }, reject: (e) => { clearTimeout(t2); reject(e); } };
      });

      return {
        write: (d: string | Uint8Array) => { if (ws.readyState === 1) ws.send(typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d)); },
        onData: (cb: (d: Uint8Array | string) => void) => { dataCbs.push(cb); },
        resize: (cols: number, rows: number) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'resize', cols, rows })); },
        close: () => {
          // 断开=发 disconnect 等服务端 closed 回帧（落『连接已关闭』标记）；800ms 兜底本地收口
          try { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'disconnect' })); } catch { /* noop */ }
          setTimeout(() => {
            if (ws.readyState === 1 || ws.readyState === 2) {
              closeCbs.forEach((c) => c(-1));
              try { ws.close(); } catch { /* noop */ }
            }
          }, 800);
        },
        onClose: (cb: (code: number) => void) => { closeCbs.push(cb); },
        onStatus: (cb: (s: string) => void) => { statusCbs.push(cb); },
      } as any;
    },
  };
}

// ── 连接管理器 UI ─────────────────────────────────────────────────────────
export interface TerminalManagerProps {
  /** 会话发起：每个连接=一个终端会话标签（SkirtTabs 'ssh' 标签） */
  onOpenSession: (conn: SshConnection) => void;
  /** 桥接配置编辑（缺省展示；产品可隐藏） */
  showBridgeConfig?: boolean;
  className?: string;
}

const emptyConn = (): SshConnection => ({
  id: `conn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  name: '', group: '', host: '127.0.0.1', port: 22, user: '',
  authType: 'password', rememberPassword: true,
});

export function TerminalManager({ onOpenSession, showBridgeConfig = true, className }: TerminalManagerProps) {
  const [conns, setConns] = useState<SshConnection[]>(() => loadConnections());
  const [editing, setEditing] = useState<SshConnection | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [bridge, setBridge] = useState(() => loadBridgeConfig());

  const persist = (next: SshConnection[]) => { setConns(next); saveConnections(next); };

  const groups = useMemo(() => {
    const map = new Map<string, SshConnection[]>();
    for (const c of conns) {
      const g = c.group?.trim() || '未分组';
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(c);
    }
    return [...map.entries()];
  }, [conns]);

  return (
    <div className={cn('flex h-full min-h-0', className)} data-testid="terminal-manager">
      {/* 连接列表 */}
      <div className="flex w-60 shrink-0 flex-col border-r border-border">
        <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
          <Server className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-medium text-foreground">连接管理</span>
          <div className="flex-1" />
          <button
            onClick={() => { setEditing(emptyConn()); setShowForm(true); }}
            title="新建连接"
            className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-primary hover:bg-primary/10 transition-colors"
          >
            <Plus className="h-3 w-3" />新建
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-1.5 space-y-1.5">
          {conns.length === 0 && (
            <div className="px-2 py-6 text-center text-[11px] text-muted-foreground">
              还没有连接——点右上『新建』添加 SSH 连接
            </div>
          )}
          {groups.map(([g, list]) => (
            <div key={g}>
              <button
                onClick={() => setCollapsed((p) => ({ ...p, [g]: !p[g] }))}
                className="flex w-full items-center gap-1 px-1.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors"
              >
                {collapsed[g] ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                {g}
                <span className="ml-auto normal-case">{list.length}</span>
              </button>
              {!collapsed[g] && list.map((c) => (
                <div
                  key={c.id}
                  className="group flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-muted/50 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-foreground">{c.name || c.host}</div>
                    <div className="truncate text-[10px] text-muted-foreground">{c.user}@{c.host}:{c.port}</div>
                  </div>
                  <button
                    onClick={() => onOpenSession(c)}
                    title="连接（开会话标签）"
                    className="shrink-0 rounded bg-primary/12 px-1.5 py-1 text-[10px] text-primary hover:bg-primary/20 transition-colors"
                  >
                    <Plug className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => { setEditing({ ...c }); setShowForm(true); }}
                    title="编辑"
                    className="shrink-0 rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted transition-all"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => { if (confirm(`删除连接「${c.name || c.host}」？`)) persist(conns.filter((x) => x.id !== c.id)); }}
                    title="删除"
                    className="shrink-0 rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-red-500/10 hover:text-red-500 transition-all"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
        {/* 桥接配置（token 只落本机） */}
        {showBridgeConfig && (
          <div className="border-t border-border px-2 py-2 space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">SSH 桥接</div>
            <input
              value={bridge.url}
              onChange={(e) => { const b = { ...bridge, url: e.target.value }; setBridge(b); saveBridgeConfig(b); }}
              placeholder="ws://127.0.0.1:8097"
              className="w-full rounded border border-border bg-transparent px-1.5 py-1 text-[10px] text-foreground outline-none focus:border-primary/50"
            />
            <input
              type="password"
              value={bridge.token}
              onChange={(e) => { const b = { ...bridge, token: e.target.value }; setBridge(b); saveBridgeConfig(b); }}
              placeholder="桥接 token（只存本机）"
              className="w-full rounded border border-border bg-transparent px-1.5 py-1 text-[10px] text-foreground outline-none focus:border-primary/50"
            />
          </div>
        )}
      </div>

      {/* 右侧说明/空态 */}
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
        <Server className="h-8 w-8 opacity-30" />
        <div className="text-xs">选择左侧连接发起 SSH 会话</div>
        <div className="max-w-xs text-center text-[10px] leading-relaxed">
          每个连接=一个终端会话标签（可多会话并存/切换）；认证支持密码或私钥，勾选『记住密码』才在本机持久化凭据。
        </div>
      </div>

      {/* 连接表单（真源对话框语义，S 铁律=token 样式） */}
      {showForm && editing && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowForm(false)} />
          <div className="relative z-50 w-full max-w-md rounded-xl border border-border bg-card p-4 shadow-2xl" data-testid="ssh-conn-form">
            <div className="mb-3 text-sm font-medium text-foreground">{editing.name ? '编辑连接' : '新建连接'}</div>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="col-span-2 block">
                <span className="mb-1 block text-[10px] text-muted-foreground">名称</span>
                <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" placeholder="如：生产跳板机" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-muted-foreground">主机</span>
                <input value={editing.host} onChange={(e) => setEditing({ ...editing, host: e.target.value })}
                  className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-muted-foreground">端口</span>
                <input type="number" value={editing.port} onChange={(e) => setEditing({ ...editing, port: Number(e.target.value) || 22 })}
                  className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-muted-foreground">用户</span>
                <input value={editing.user} onChange={(e) => setEditing({ ...editing, user: e.target.value })}
                  className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-muted-foreground">分组（可选）</span>
                <input value={editing.group ?? ''} onChange={(e) => setEditing({ ...editing, group: e.target.value })}
                  className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" placeholder="默认" />
              </label>
              <div className="col-span-2">
                <span className="mb-1 block text-[10px] text-muted-foreground">认证方式</span>
                <div className="flex gap-2">
                  {(['password', 'key'] as const).map((t) => (
                    <button key={t} onClick={() => setEditing({ ...editing, authType: t })}
                      className={cn('flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-[11px] transition-colors',
                        editing.authType === t ? 'border-primary/60 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-muted/50')}>
                      {t === 'password' ? <Lock className="h-3 w-3" /> : <KeyRound className="h-3 w-3" />}
                      {t === 'password' ? '密码' : '私钥'}
                    </button>
                  ))}
                </div>
              </div>
              {editing.authType === 'password' ? (
                <label className="col-span-2 block">
                  <span className="mb-1 block text-[10px] text-muted-foreground">密码</span>
                  <input type="password" value={editing.password ?? ''} onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" />
                </label>
              ) : (
                <>
                  <label className="col-span-2 block">
                    <span className="mb-1 block text-[10px] text-muted-foreground">私钥（PEM，只存本机）</span>
                    <textarea value={editing.privateKey ?? ''} onChange={(e) => setEditing({ ...editing, privateKey: e.target.value })} rows={4}
                      className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 font-mono text-[10px] text-foreground outline-none focus:border-primary/50" />
                  </label>
                  <label className="col-span-2 block">
                    <span className="mb-1 block text-[10px] text-muted-foreground">私钥口令（可选）</span>
                    <input type="password" value={editing.passphrase ?? ''} onChange={(e) => setEditing({ ...editing, passphrase: e.target.value })}
                      className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50" />
                  </label>
                </>
              )}
              <label className="col-span-2 flex items-center gap-2">
                <input type="checkbox" checked={editing.rememberPassword}
                  onChange={(e) => setEditing({ ...editing, rememberPassword: e.target.checked })} className="accent-[var(--color-primary)]" />
                <span className="text-[11px] text-muted-foreground">记住密码/密钥（勾选才在本机持久化凭据）</span>
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowForm(false)}
                className="rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 transition-colors">取消</button>
              <button
                onClick={() => {
                  const next = conns.some((c) => c.id === editing.id) ? conns.map((c) => (c.id === editing.id ? editing : c)) : [...conns, editing];
                  persist(next);
                  setShowForm(false);
                }}
                className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:bg-primary/90 transition-colors">保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
