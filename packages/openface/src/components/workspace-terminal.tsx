'use client';
/**
 * 工作区终端 —— 终端唯一实现（L 终端归一）：真源 terminal-panel.tsx 的终端面
 * （xterm + 主题色取 CSS 变量 + ResizeObserver 重排 + 连接指示点）沉入 openface，
 * 形态=工作区内嵌终端（WorkspacePanel 终端标签/工作区终端钮落点）；独立浮动面板
 * 形态已删除（不再两套终端）。执行面走注入缝（真源 executeCommand 同思路）：
 * - connect?: 完整 PTY 传输缝（真源 ws://…/ws/terminal 语义由产品接，onData/onResize 上行、
 *   write 下行）；
 * - executeCommand?: 行模式执行缝（缺省=POST {apiBase}/api/execute {cmd, cwd} 真源端点）；
 *   demo 假 shell 走它；
 * - statusBar?: 状态栏槽（真源 GitStatusBar 位置，git 状态等产品绑定）。
 */
import { useRef, useState, useCallback, type ReactNode } from 'react';
import { Terminal as TerminalIcon, RotateCw, Unplug } from 'lucide-react';
import type { SshTransport, SshAuth } from './terminal-manager';

/** 终端传输缝（产品接真 PTY/WS；write=下行输出，onData/onResize=上行） */
export interface TerminalTransport {
  write: (data: string) => void;
  onData: (cb: (data: string) => void) => void;
  onResize?: (cb: (size: { cols: number; rows: number }) => void) => void;
}

export interface WorkspaceTerminalProps {
  /** API 基址（缺省 executeCommand 的真源端点用） */
  apiBase?: string;
  /** 行模式执行缝（缺省=POST {apiBase}/api/execute {cmd, cwd} 真源端点；demo 假 shell 注入） */
  executeCommand?: (cmd: string, cwd?: string) => Promise<{ output: string; exit_code: number }>;
  /** 完整 PTY 传输缝（传入即接管 I/O，行模式停用；返回断开函数） */
  connect?: (io: TerminalTransport) => () => void;
  /** 状态栏槽（真源 GitStatusBar 位） */
  statusBar?: ReactNode;
  /** 初始工作目录（行模式提示符/缺省执行 cwd） */
  cwd?: string;
  /** 文案（缺省中文，真源 terminal.* 同词） */
  labels?: { title?: string };
  /** X2-2：SSH 会话（Termora 类终端管理器）——传入即走 SSH 传输缝，行模式停用 */
  ssh?: {
    config: { host: string; port: number; user: string; auth: SshAuth };
    transport: SshTransport;
  };
  /** 额外 className（容器） */
  className?: string;
}

export function WorkspaceTerminal({
  apiBase = '',
  executeCommand,
  connect,
  statusBar,
  cwd = '~',
  labels,
  ssh,
  className,
}: WorkspaceTerminalProps) {
  const title = labels?.title ?? '终端';
  const termRef = useRef<HTMLDivElement>(null);
  const [connected, setConnected] = useState(false);
  const fitAddonRef = useRef<any>(null);
  const termApiRef = useRef<any>(null);
  const connectRef = useRef(connect);
  connectRef.current = connect;
  const execRef = useRef(executeCommand);
  execRef.current = executeCommand;
  // GitStatusBar 快捷命令（status/diff/push…）落终端执行（真源 onRunCommand→handleRunCommand 同链）
  const runRef = useRef<((cmd: string) => void) | null>(null);
  // X2-2：SSH 会话（Termora 类）——传输缝实例/重连
  const sshRef = useRef(ssh);
  sshRef.current = ssh;
  const sshStreamRef = useRef<any>(null);
  const sshReconnectRef = useRef<(() => Promise<void>) | null>(null);

  const initTerminal = useCallback(async () => {
    if (!termRef.current || termApiRef.current) return; // 幂等守卫（真源同款）
    const { Terminal } = await import('@xterm/xterm');
    const { FitAddon } = await import('@xterm/addon-fit');
    const { WebLinksAddon } = await import('@xterm/addon-web-links');

    // 从 CSS 变量读取当前主题的颜色值，让终端配色跟随主题（真源逐字）
    const cs = getComputedStyle(document.documentElement);
    const bg = cs.getPropertyValue('--color-background').trim() || '#0a0a0f';
    const fg = cs.getPropertyValue('--color-foreground').trim() || '#e4e4e7';
    const cursor = cs.getPropertyValue('--color-primary').trim() || '#7c3aed';
    const selBg = cs.getPropertyValue('--color-primary').trim() || '#7c3aed';

    const term = new Terminal({
      theme: { background: bg, foreground: fg, cursor: cursor, selectionBackground: selBg + '33' },
      fontFamily: 'monospace',
      fontSize: 13,
      lineHeight: 1.4,
      cursorBlink: true,
    });
    const fitAddon = new FitAddon();
    const webLinks = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(webLinks);
    term.open(termRef.current);
    fitAddon.fit();
    // 渲染复活保险（xterm 已知态：打开瞬间渲染循环未启动→写入只进缓冲不绘制）：
    // 双步 resize 强制尺寸重算+全量重绘（实测需 >100ms 间隔才能越过 xterm resize 去抖；
    // 此处是渲染器 settle 修复，非 Y1 的 fit 时机问题）
    requestAnimationFrame(() => {
      try {
        term.resize(term.cols + 1, term.rows);
        window.setTimeout(() => {
          try { term.resize(term.cols - 1, term.rows); term.refresh(0, term.rows - 1); } catch { /* noop */ }
        }, 130);
      } catch { /* noop */ }
    });
    fitAddonRef.current = fitAddon;
    termApiRef.current = term;

    // ── X2-2：SSH 会话（Termora 类终端管理器）——sshTransport.connect({host,port,user,auth})
    //    => {stream(写/数据), close, resize}；双向字节流（binary 帧）+PTY resize；断开/重连 ──
    if (sshRef.current) {
      const { config, transport } = sshRef.current;
      const bind = async () => {
        setConnected(false);
        const s = await transport.connect(config);
        sshStreamRef.current = s;
        s.onData((d) => term.write(d as any));
        (s as any).onClose?.((code: number) => {
          term.write(`\r\n\x1b[31m[连接已关闭 exit=${code}]\x1b[0m\r\n`);
          setConnected(false);
        });
        setConnected(true);
        term.focus();
      };
      sshReconnectRef.current = bind;
      const disp = term.onData((d) => sshStreamRef.current?.write(d));
      const rdisp = term.onResize(({ cols, rows }) => sshStreamRef.current?.resize(cols, rows));
      term.write(`\x1b[2mSSH ${config.user}@${config.host}:${config.port} —— 连接中…\x1b[0m\r\n`);
      try {
        await bind();
      } catch (e) {
        term.write(`\x1b[31m${e instanceof Error ? e.message : '连接失败'}\x1b[0m\r\n`);
      }
      return () => {
        disp.dispose();
        rdisp.dispose();
        try { sshStreamRef.current?.close(); } catch { /* noop */ }
        term.dispose();
        termApiRef.current = null;
      };
    }

    const transport = connectRef.current;
    if (transport) {
      // ── 完整 PTY 传输缝：产品接真 WebSocket/PTY（真源 ws://…/ws/terminal 同语义）──
      const disconnect = transport({
        write: (d) => term.write(d),
        onData: (cb) => term.onData(cb),
        onResize: (cb) => term.onResize(({ cols, rows }) => cb({ cols, rows })),
      });
      setConnected(true);
      term.focus();
      return () => { disconnect(); term.dispose(); termApiRef.current = null; };
    }

    // ── 行模式（缺省）：executeCommand 执行缝——输入行回车执行、输出回显（demo 假 shell 同道）──
    const runCommand = execRef.current ?? (async (cmd: string, c?: string) => {
      const res = await fetch(`${apiBase}/api/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd, cwd: c }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json().catch(() => ({}));
      return { output: json.output ?? '', exit_code: json.exit_code ?? 0 };
    });
    let line = '';
    let busy = false;
    const prompt = () => term.write(`\x1b[32m${cwd}\x1b[0m $ `);
    term.write(`\x1b[2m行模式终端（executeCommand 注入缝）\x1b[0m\r\n`);
    prompt();
    const h = term.onData(async (data: string) => {
      if (busy) return;
      if (data === '\r') {
        term.write('\r\n');
        const cmd = line.trim();
        line = '';
        if (cmd) {
          busy = true;
          try {
            const r = await runCommand(cmd, cwd);
            if (r.output) term.write(r.output.replace(/\n/g, '\r\n') + (r.output.endsWith('\n') ? '' : '\r\n'));
          } catch (e) {
            term.write(`\x1b[31m${e instanceof Error ? e.message : 'error'}\x1b[0m\r\n`);
          }
          busy = false;
        }
        prompt();
      } else if (data === '\x7f') {
        if (line.length) { line = line.slice(0, -1); term.write('\b \b'); }
      } else if (data === '\x03') {
        line = '';
        term.write('^C\r\n');
        prompt();
      } else if (data >= ' ') {
        line += data;
        term.write(data);
      }
    });
    runRef.current = async (cmd: string) => {
      term.write(`\r\n\x1b[2m$ ${cmd}\x1b[0m\r\n`);
      try {
        const r = await runCommand(cmd, cwd);
        if (r.output) term.write(r.output.replace(/\n/g, '\r\n') + (r.output.endsWith('\n') ? '' : '\r\n'));
      } catch (e) {
        term.write(`\x1b[31m${e instanceof Error ? e.message : 'error'}\x1b[0m\r\n`);
      }
      prompt();
    };
    setConnected(true);
    term.focus();
    return () => { h.dispose(); term.dispose(); termApiRef.current = null; runRef.current = null; };
  }, [apiBase, cwd]);

  // 内嵌终端：挂载即初始化；容器尺寸变化 → xterm 重排（真源 ResizeObserver 逐字）。
  // Y1 根修：fit 时机=容器有真实宽高之后——面板 width 过渡期（0↔50vw）fit 会把终端量成
  // 1-2 字符宽（竖排方块/提示符逐字换行），之后必须在真实尺寸下重新 fit：
  // ① 最小宽高护栏（<120×40 不 fit，rAF 续量）② ResizeObserver 重 fit
  // ③ transitionend/animationend（capture，祖先 width 过渡结束）+window resize 重 fit
  // ④ 挂载后 rAF 连续校准到尺寸稳定（非 setTimeout 糊）。
  const containerCb = useCallback((node: HTMLDivElement | null) => {
    termRef.current = node;
    if (!node || termApiRef.current) return;
    let cleanup: (() => void) | void;
    let raf = 0;
    let invalidTries = 0;
    const safeFit = () => {
      const el = termRef.current;
      const fit = fitAddonRef.current;
      if (!el || !fit) return;
      // 护栏：容器尺寸未真实（过渡期/隐藏）→ 不 fit（防止量成 1-2 字符宽），rAF 续量
      if (el.clientWidth < 120 || el.clientHeight < 40) {
        if (invalidTries++ < 90) raf = requestAnimationFrame(safeFit);
        return;
      }
      invalidTries = 0;
      try { fit.fit(); } catch { /* 过渡帧抖动容错，下帧重试 */ }
    };
    initTerminal().then((c) => {
      cleanup = c;
      safeFit();
      // 挂载初期连续校准：覆盖 width 0→50vw 过渡全程，直到容器尺寸稳定
      for (let i = 0; i < 45; i++) requestAnimationFrame(safeFit);
    });
    const ro = new ResizeObserver(() => safeFit());
    ro.observe(node);
    // 祖先 width 过渡（workspace 停靠层 transition-[width]）结束/窗口变化 → 重排
    const onSettled = () => { safeFit(); requestAnimationFrame(safeFit); };
    node.addEventListener('transitionend', onSettled, true);
    node.addEventListener('animationend', onSettled, true);
    window.addEventListener('resize', onSettled);
    (node as any).__cleanup = () => {
      cancelAnimationFrame(raf);
      cleanup?.();
      ro.disconnect();
      node.removeEventListener('transitionend', onSettled, true);
      node.removeEventListener('animationend', onSettled, true);
      window.removeEventListener('resize', onSettled);
    };
  }, [initTerminal]);

  return (
    <div className={`flex h-full min-h-0 flex-col ${className ?? ''}`}>
      {/* 标题/连接指示点（真源面板标题条语义，内嵌形态=薄行）+ 状态栏槽（GitStatusBar 位） */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
        <TerminalIcon className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="text-xs text-muted-foreground">{title}</span>
        <span className={`h-2 w-2 rounded-full ${connected ? 'bg-green-500' : 'bg-red-500'}`} />
        {ssh && (
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => sshReconnectRef.current?.()}
              title="重连"
              data-testid="ssh-reconnect"
              className="rounded p-1 text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
            >
              <RotateCw className="h-3 w-3" />
            </button>
            <button
              onClick={() => { try { sshStreamRef.current?.close(); } catch { /* noop */ } }}
              title="断开"
              data-testid="ssh-disconnect"
              className="rounded p-1 text-muted-foreground hover:bg-muted/50 hover:text-foreground transition-colors"
            >
              <Unplug className="h-3 w-3" />
            </button>
          </div>
        )}
        <div className="flex-1" />
        {statusBar}
      </div>
      {/* 终端容器：flex-1 吃剩余高度 */}
      <div ref={containerCb} className="min-h-0 flex-1" data-testid="workspace-terminal" />
      {/* X2-1：GitStatusBar 已从终端卸载（组件保留在库，产品别处可用）——终端界面零 git 痕迹 */}
    </div>
  );
}

/** 真源事件协议名（openmate-terminal-toggle）——事件桥保留给真源消费方（如 openmate
 *  bottom-nav 终端钮）唤起工作区终端；openface 内部终端入口=工作区终端按钮（L 归一）。 */
export const TERMINAL_TOGGLE_EVENT = 'openmate-terminal-toggle';
