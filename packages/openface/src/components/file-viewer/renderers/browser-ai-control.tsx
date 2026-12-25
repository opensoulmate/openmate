'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import {
  Globe, Send, Loader2, X, MousePointer, Type, ArrowRight,
  ChevronLeft, ChevronRight, RotateCw, Home, Sparkles, Play,
} from 'lucide-react';
import {
  AgentScreenViewer, agentScreenCanonicalUrl, agentScreenHttpBase, fetchSnapshot,
  isAgentScreenRemoteUrl, isAgentScreenSnapshot, normFromBox,
} from '../../../lib/agent-screen-rtc';

interface BrowserAIControlProps {
  /** Initial URL to load */
  initialUrl?: string;
  /** AI callback: sends page context + instruction, returns actions to execute */
}

interface PageContext {
  url: string;
  title: string;
  /** Simplified DOM tree for AI */
  domSummary: string;
  /** Interactive elements */
  interactiveElements: InteractiveElement[];
}

interface InteractiveElement {
  tag: string;
  id: string;
  name: string;
  type: string;
  placeholder: string;
  text: string;
  href: string;
  selector: string;
  rect: { x: number; y: number; width: number; height: number };
}

interface AIAction {
  type: 'click' | 'type' | 'navigate' | 'scroll' | 'wait' | 'extract';
  selector?: string;
  value?: string;
  url?: string;
  description: string;
}

interface ActionLog {
  action: AIAction;
  status: 'pending' | 'success' | 'error';
  error?: string;
}

// ── Electron 内嵌真浏览器（<webview>）引擎 ──
// 同一扇窗双用途：人手动=真渲染真输入；AI=主进程直驱 webContents（页面本体 DOM+真实键鼠）。
const WebViewTag = 'webview' as any;

// 页面本体提取（跨域无碍——在页面自己肚子里执行）：返回与 iframe 版同构的 PageContext
const EXTRACT_SCRIPT = `(() => {
  const selectors = ['a','button','input','textarea','select','[role="button"]','[onclick]'];
  const els = [];
  selectors.forEach(function(sel) {
    document.querySelectorAll(sel).forEach(function(el, i) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      let s = el.tagName.toLowerCase();
      if (el.id) { s = '#' + el.id; }
      else if (el.name) { s = el.tagName.toLowerCase() + '[name="' + el.name + '"]'; }
      els.push({
        tag: el.tagName.toLowerCase(), id: el.id || '', name: el.name || '',
        type: el.type || '', placeholder: el.placeholder || '',
        text: (el.textContent || '').trim().slice(0, 50), href: el.href || '',
        selector: s, rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      });
    });
  });
  return {
    url: location.href, title: document.title || '',
    domSummary: (document.body ? document.body.innerText : '').slice(0, 2000),
    interactiveElements: els,
  };
})()`;

async function executeActionElectron(
  action: AIAction, bridge: any, wv: any,
): Promise<{ success: boolean; error?: string }> {
  const tabId = wv.getWebContentsId?.();
  if (!tabId) return { success: false, error: 'webview 未就绪' };
  const exec = (code: string) => bridge.webviewExec(tabId, code);
  switch (action.type) {
    case 'click': {
      if (!action.selector) return { success: false, error: '缺少selector' };
      // 元素中心坐标 → 真实鼠标事件（可信输入，风控识别不出是机器）
      const r = await exec(`(() => { const el = document.querySelector(${JSON.stringify(action.selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`);
      if (!r.ok) return { success: false, error: r.error };
      if (!r.result) return { success: false, error: '未找到元素: ' + action.selector };
      const { x, y } = r.result;
      await bridge.webviewInput(tabId, { type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      await bridge.webviewInput(tabId, { type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      return { success: true };
    }
    case 'type': {
      if (!action.selector || !action.value) return { success: false, error: '缺少selector或value' };
      const f = await exec(`!!(document.querySelector(${JSON.stringify(action.selector)}) || {}).focus`);
      if (!f.ok) return { success: false, error: f.error };
      await exec(`document.querySelector(${JSON.stringify(action.selector)})?.focus()`);
      await bridge.webviewInput(tabId, { type: 'char', keyCode: action.value });
      return { success: true };
    }
    case 'navigate': {
      if (!action.url) return { success: false, error: '缺少URL' };
      await bridge.webviewNav(tabId, action.url);
      return { success: true };
    }
    case 'scroll': {
      const scrollY = parseInt(action.value || '500') || 500;
      await exec(`window.scrollBy(0, ${scrollY})`);
      return { success: true };
    }
    case 'wait': {
      const ms = parseInt(action.value || '1000') || 1000;
      await new Promise((r) => setTimeout(r, ms));
      return { success: true };
    }
    case 'extract':
      return { success: true };
    default:
      return { success: false, error: '未知操作类型: ' + action.type };
  }
}

// ── Agent Screen 远程模式（工作台浏览器内容=远程真浏览器）────────────────
// 画面=WebRTC 视频流（<video> 硬解，H.264/VP8 硬编 10-20Mbps）；输入=DataChannel
// 回传（点击/真键鼠/滚轮，同连接禁 HTTP 往返）；接管/交还=执行侧状态真源（acp-proxy
// /api/agent-screen/takeover|handback，agent 同会话续用）。?snapshot=1 或 RTC 不通
// =兜底快照模式（旧 2fps PNG 拉帧，仅兕底）。样式全部沿用本件/工作台既有 token。
function AgentScreenRemotePane({ url }: { url: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<AgentScreenViewer | null>(null);
  const moveThrottle = useRef(0);
  const [live, setLive] = useState(false);
  const [mode, setMode] = useState<'view' | 'control'>('view');
  const [error, setError] = useState('');
  const [fps, setFps] = useState(0);
  const [snap, setSnap] = useState(''); // 兕底快照（2fps PNG）画面
  const [action, setAction] = useState('');
  const forceSnapshot = isAgentScreenSnapshot(url);
  const httpBase = agentScreenHttpBase(url);

  // 执行侧状态镜像（自动执行/接管徽标）
  useEffect(() => {
    const onState = (e: any) => {
      setAction(String(e?.detail?.action || ''));
    };
    window.addEventListener('om-runner-state', onState);
    return () => window.removeEventListener('om-runner-state', onState);
  }, []);

  // WebRTC 观看端：30fps <video> 硬解 + DataChannel 输入回传（治卡点：2fps 拉 PNG→视频流）
  useEffect(() => {
    if (forceSnapshot) return;
    const v = videoRef.current;
    if (!v) return;
    const viewer = new AgentScreenViewer({
      url,
      onState: (s) => { setLive(s.live); setError(s.error); },
    });
    viewer.start(v);
    viewerRef.current = viewer;
    (window as any).__omAgentScreenViewer = viewer; // harness/诊断观测口（与 __omAgentScreenCtl 同约定）
    const t = window.setInterval(async () => {
      await viewer.refreshPcStats();
      setFps(viewer.stats().fps);
    }, 1000);
    return () => {
      window.clearInterval(t);
      viewer.stop();
      viewerRef.current = null;
      if ((window as any).__omAgentScreenViewer === viewer) delete (window as any).__omAgentScreenViewer;
    };
  }, [url, forceSnapshot]);

  // 兕底快照模式（旧 2fps PNG 拉帧）：WebRTC 不可用时的有界观视兕底
  useEffect(() => {
    if (!forceSnapshot) return;
    let stop = false;
    let timer: any;
    const tick = async () => {
      if (stop) return;
      const r = await fetchSnapshot(httpBase);
      if (!stop) { setSnap(r.ok && r.dataUrl ? r.dataUrl : ''); setLive(!!(r.ok && r.dataUrl)); if (r.error) setError(r.error); }
      timer = setTimeout(tick, 500);
    };
    tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [forceSnapshot, httpBase]);

  // 接管/交还（单一入口：acp-proxy 状态真源）；接管中=鼠标键盘直达（DataChannel 同连接）
  const takeover = useCallback(async () => {
    setMode('control');
    try { await fetch(`${httpBase}/api/agent-screen/takeover`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: 'user' }) }); } catch { /* 状态镜像兕底 */ }
    boxRef.current?.focus?.();
  }, [httpBase]);
  const handback = useCallback(async () => {
    setMode('view');
    try { await fetch(`${httpBase}/api/agent-screen/handback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: 'user' }) }); } catch { /* 状态镜像兕底 */ }
  }, [httpBase]);

  // 输入转发：DataChannel 回传（同连接，禁 HTTP 往返）；兕底快照模式无通道=旧 HTTP relay
  const sendInput = useCallback((event: Record<string, unknown>) => {
    if (mode !== 'control') return;
    if (viewerRef.current?.sendInput(event)) return;
    if (forceSnapshot) {
      fetch(`${httpBase}/api/agent-screen/input`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event }) }).catch(() => {});
    }
  }, [mode, forceSnapshot, httpBase]);

  const onDown = (e: React.MouseEvent) => {
    const n = normFromBox(e, videoRef.current); if (!n) return;
    sendInput({ type: 'mouseMove', u: n.u, v: n.v });
    sendInput({ type: 'mouseDown', u: n.u, v: n.v, button: 'left', clickCount: 1 });
    sendInput({ type: 'mouseUp', u: n.u, v: n.v, button: 'left', clickCount: 1 });
    boxRef.current?.focus?.();
  };
  const onMove = (e: React.MouseEvent) => {
    if (mode !== 'control') return;
    const now = Date.now(); if (now - moveThrottle.current < 40) return; moveThrottle.current = now;
    const n = normFromBox(e, videoRef.current); if (!n) return;
    sendInput({ type: 'mouseMove', u: n.u, v: n.v });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (mode !== 'control') return;
    e.preventDefault(); // 阻断面板自身快捷键，把键直送远程浏览器（凭据/密码不在此读取或留存）
    const key = e.key;
    if (key.length === 1) sendInput({ type: 'char', keyCode: key });
    else { sendInput({ type: 'keyDown', keyCode: key }); sendInput({ type: 'keyUp', keyCode: key }); }
  };
  // 滚轮：React onWheel 被动监听拦不了页面滚动——原生非被动监听直送（真滚轮=mouseWheel）
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (mode !== 'control') return;
      e.preventDefault();
      const n = normFromBox(e, videoRef.current);
      if (n) sendInput({ type: 'mouseWheel', u: n.u, v: n.v, deltaX: e.deltaX, deltaY: e.deltaY });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sendInput]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 屏幕流：远程真浏览器画面（WebRTC <video> 硬解）；接管中=鼠标键盘直达 */}
      <div
        ref={boxRef}
        tabIndex={0}
        onKeyDown={onKey}
        onMouseDown={onDown}
        onMouseMove={onMove}
        className={`relative flex-1 bg-black outline-none ${mode === 'control' ? 'cursor-crosshair ring-2 ring-inset ring-amber-500/60' : 'cursor-default'}`}
      >
        {forceSnapshot ? (
          snap ? (
            <img src={snap} alt="agent screen snapshot" draggable={false} className="h-full w-full select-none object-fill" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-white/60">{live ? '加载中…' : '暂无画面'}</div>
          )
        ) : (
          <video ref={videoRef} autoPlay playsInline muted className="h-full w-full select-none object-fill" />
        )}
        {mode === 'control' && (
          <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded bg-amber-500/90 px-2 py-1 text-[10px] font-medium text-black">
            <MousePointer className="h-3 w-3" />接管中 · 鼠标键盘直达
          </div>
        )}
        {!live && !error && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-white/60" />
          </div>
        )}
      </div>
      {/* 底：当前动作 + 接管/交还（执行侧状态真源） */}
      <div className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-xs">
        <span className="flex-1 truncate text-muted-foreground">
          {error ? <span className="text-red-400">{error}</span>
            : action ? `当前动作: ${action}`
            : `远程真浏览器 · ${live ? `${fps} fps` : '连接中'}`}
        </span>
        {mode === 'view' ? (
          <button
            data-testid="agent-screen-takeover"
            onClick={takeover}
            className="flex items-center gap-1 rounded-md bg-amber-500/15 px-2.5 py-1 font-medium text-amber-600 hover:bg-amber-500/25 transition-colors"
          >
            <MousePointer className="w-3 h-3" />接管
          </button>
        ) : (
          <button
            data-testid="agent-screen-handback"
            onClick={handback}
            className="flex items-center gap-1 rounded-md bg-primary/15 px-2.5 py-1 font-medium text-primary hover:bg-primary/25 transition-colors"
          >
            <Play className="w-3 h-3" />交还
          </button>
        )}
      </div>
    </div>
  );
}

export function BrowserAIControl({ initialUrl }: BrowserAIControlProps) {
  const [url, setUrl] = useState(initialUrl || 'about:blank');
  const [inputUrl, setInputUrl] = useState(initialUrl || '');
  const [loading, setLoading] = useState(false);
  const [actionLog, setActionLog] = useState<ActionLog[]>([]);
  const [showLog, setShowLog] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const webviewRef = useRef<any>(null);
  const isElectron = typeof window !== 'undefined' && !!(window as any).openmateDesktop?.webviewExec;
  const [runnerState, setRunnerState] = useState<{ action: string; paused: boolean; at: number } | null>(null);
  // ── ⏺ 录制业务流程（录制→沉淀为配方→SoulMate replay 回放）──
  const [recording, setRecording] = useState(false);
  const [recCount, setRecCount] = useState(0);
  const [flowName, setFlowName] = useState('');
  const [flowNotes, setFlowNotes] = useState('');
  const [showSaveBar, setShowSaveBar] = useState(false);
  const recOnRef = useRef(false);
  const recStepsRef = useRef<any[]>([]);
  const recTimerRef = useRef<any>(null);
  const webviewIdRef = useRef<number | null>(null);
  // Y3：web 无桌面壳时用合成 id（桌面壳=webContentsId）——⏺ 链路全环境可用
  const rid = () => webviewIdRef.current ?? 1;
  // ── 流程清单（Y3：录制→沉淀可回放流程）：真源保存口 :8092/api/browser/flows 不可达时
  //    落本地 localStorage（demo/web 兜底）；条目=可回放（▶ 回放=步骤重放进当前页面）──
  const [flows, setFlows] = useState<any[]>(() => {
    try { return JSON.parse(localStorage.getItem('openface-browser-flows') || '[]'); } catch { return []; }
  });

  const navigate = useCallback((targetUrl: string) => {
    let finalUrl = targetUrl;
    // Agent Screen 远程模式（「说白了就跟浏览器是一样的」）：输远程屏地址即进——
    // 内容=WebRTC 视频流远程真浏览器+DataChannel 输入转发+接管/交还（网页样式一字不动）
    if (isAgentScreenRemoteUrl(targetUrl)) {
      const u = agentScreenCanonicalUrl(targetUrl);
      setUrl(u);
      setInputUrl(u);
      return;
    }
    if (!finalUrl.startsWith('http') && !finalUrl.startsWith('about:')) {
      finalUrl = 'https://' + finalUrl;
    }
    setUrl(finalUrl);
    setInputUrl(finalUrl);
    setLoading(true);
  }, []);

  // initialUrl 变化即跳转（tab 切换/外部驱动的 URL 更新都要生效——防实例复用吃掉新地址）
  useEffect(() => {
    if (initialUrl && initialUrl !== url) navigate(initialUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUrl]);

  // webview 加载状态/URL 同步（Electron 真浏览器的事件流，替代 iframe 的 onLoad）
  useEffect(() => {
    const wv = webviewRef.current;
    if (!isElectron || !wv?.addEventListener) return;
    const onNav = (e: any) => {
      const u = e?.url || wv.getAttribute?.('src');
      if (u) { setUrl(u); setInputUrl(u); }
      setLoading(false);
      // 录制：导航=goto 步骤（与页内步骤同一时间轴）
      if (recOnRef.current && u) {
        const steps = recStepsRef.current;
        const last = steps[steps.length - 1];
        if (!last || last.action !== 'goto' || last.url !== u) {
          steps.push({ action: 'goto', url: u });
          setRecCount(steps.length);
        }
      }
    };
    wv.addEventListener('did-stop-loading', onNav);
    wv.addEventListener('did-navigate', onNav);
    wv.addEventListener('did-navigate-in-page', onNav);
    return () => {
      wv.removeEventListener?.('did-stop-loading', onNav);
      wv.removeEventListener?.('did-navigate', onNav);
      wv.removeEventListener?.('did-navigate-in-page', onNav);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isElectron]);

  // ⑩ 媒体全屏基础：页内 requestFullscreen → webview 面板铺满应用窗（enter/leave-html-full-screen
  // 是 Electron webview 真事件）；退出即回落原布局。无新增控件（用户令：没点名的 UI 一律不加）。
  const [mediaFs, setMediaFs] = useState(false);
  useEffect(() => {
    const wv = webviewRef.current;
    if (!isElectron || !wv?.addEventListener) return;
    const on = () => setMediaFs(true);
    const off = () => setMediaFs(false);
    wv.addEventListener('enter-html-full-screen', on);
    wv.addEventListener('leave-html-full-screen', off);
    return () => {
      wv.removeEventListener?.('enter-html-full-screen', on);
      wv.removeEventListener?.('leave-html-full-screen', off);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isElectron]);

  // SoulMate 自动执行状态（接管可见性：▶ 自动执行中 / ⏸ 已接管+继续按钮）
  useEffect(() => {
    const onState = (e: any) => setRunnerState(e?.detail || null);
    window.addEventListener('om-runner-state', onState);
    return () => window.removeEventListener('om-runner-state', onState);
  }, []);

  // ── ⏺ 录制控制（页内步骤 300ms 收取 + 导航 goto 步骤同轴合并）──
  const recCtl = () => (window as any).__omRecordingCtl;
  const startRecording = async () => {
    const id = rid();
    if (!recCtl()) return;
    recStepsRef.current = [];
    setRecCount(0);
    recOnRef.current = true;
    setRecording(true);
    await recCtl().start(id);
    recTimerRef.current = window.setInterval(async () => {
      const id2 = rid();
      if (!recCtl()) return;
      const evs: any[] = (await recCtl().take(id2).catch(() => [])) || [];
      if (evs.length) {
        recStepsRef.current.push(...evs);
        setRecCount(recStepsRef.current.length);
      }
    }, 300);
  };
  const stopRecording = async () => {
    recOnRef.current = false;
    setRecording(false);
    if (recTimerRef.current) { window.clearInterval(recTimerRef.current); recTimerRef.current = null; }
    const id = rid();
    if (recCtl()) {
      const left: any[] = (await recCtl().stop(id).catch(() => [])) || [];
      if (left.length) recStepsRef.current.push(...left);
    }
    setRecCount(recStepsRef.current.length);
    if (recStepsRef.current.length > 0) setShowSaveBar(true);
  };
  const saveFlow = async () => {
    const name = flowName.trim();
    if (!name) return;
    const entry = { id: `flow-${Date.now()}`, name, notes: flowNotes.trim(), steps: recStepsRef.current, ts: Date.now() };
    try {
      // 真源保存口（browser-task-runner 侧 :8092 流程库）优先
      const host = location.hostname || '127.0.0.1';
      await fetch(`http://${host}:8092/api/browser/flows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, notes: entry.notes, steps: entry.steps }),
      });
    } catch { /* 保存口不可达 → 本地兜底 */ }
    // Y3：流程清单沉淀（本地库=web/demo 兜底；条目可回放）
    setFlows((prev) => {
      const next = [entry, ...prev];
      try { localStorage.setItem('openface-browser-flows', JSON.stringify(next)); } catch { /* 隐私模式 */ }
      return next;
    });
    recStepsRef.current = [];
    setRecCount(0);
    setShowSaveBar(false);
    setFlowName('');
    setFlowNotes('');
  };

  // ⏺ 录制开关桥：按钮上移顶排（workspace-panel 裙摆标签行），此处注册开关+广播状态。
  // Y3 根修：原三处 if (!isElectron) return; 使 web 下 recUI.mounted 恒 false → ⏺ 永不出现——
  // 状态桥/开关不再绑桌面壳（捕获走 __omRecordingCtl 控制口缝，web 由下方 shim 实现同契约）
  useEffect(() => {
    (window as any).__omRecordToggle = () => (recording ? stopRecording() : startRecording());
  }, [recording, startRecording, stopRecording]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('om-record-state', { detail: { mounted: true, recording, count: recCount } }));
  }, [recording, recCount]);
  useEffect(() => {
    return () => {
      delete (window as any).__omRecordToggle;
      window.dispatchEvent(new CustomEvent('om-record-state', { detail: { mounted: false, recording: false, count: 0 } }));
    };
  }, []);

  // ── Y3 web 录制控制口 shim：桌面壳注入 window.__omRecordingCtl（真源 browser-task-runner.ts
  //    258『录制控制口：浏览器标签的 ⏺ 录制按钮经它驱动页内步骤捕获』）；无壳（demo/web）时以
  //    同源 iframe 页内事件实现同一契约（start/take/stop）——密码字段参数化 {{password}} 永不落盘 ──
  useEffect(() => {
    const g = window as any;
    if (g.__omRecordingCtl) return; // 桌面壳真控制口优先
    const queues = new Map<number, any[]>();
    const active = new Set<number>();
    const push = (step: any) => {
      if (!active.size) return;
      // 密码参数化（真源语义：密码字段永不落盘）
      if (step?.value && step.type === 'input' && /password/i.test(step.selector || '')) step = { ...step, value: '{{password}}' };
      for (const id of active) { const q = queues.get(id)!; q.push(step); }
    };
    const cssPath = (el: Element): string => {
      if (el.id) return `#${el.id}`;
      const parts: string[] = [];
      let cur: Element | null = el;
      while (cur && cur.nodeType === 1 && parts.length < 6) {
        const tag = cur.tagName.toLowerCase();
        const idx = cur.parentElement ? Array.from(cur.parentElement.children).indexOf(cur) + 1 : 1;
        parts.unshift(`${tag}:nth-child(${idx})`);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    };
    const bind = () => {
      const doc = iframeRef.current?.contentDocument;
      if (!doc || (doc as any).__omRecBound) return;
      (doc as any).__omRecBound = true;
      doc.addEventListener('click', (e: any) => {
        const t = e.target as Element;
        if (t) push({ type: 'click', selector: cssPath(t), text: (t.textContent || '').trim().slice(0, 24) });
      }, true);
      doc.addEventListener('input', (e: any) => {
        const t = e.target as HTMLInputElement;
        if (t) push({ type: 'input', selector: cssPath(t), value: t.value });
      }, true);
    };
    bind();
    const timer = window.setInterval(bind, 1000); // iframe 重载后重绑
    g.__omRecordingCtl = {
      __shim: true,
      start: (id: number) => { active.add(id); queues.set(id, []); return Promise.resolve(); },
      take: (id: number) => { const q = queues.get(id) || []; queues.set(id, []); return Promise.resolve(q); },
      stop: (id: number) => { active.delete(id); const q = queues.get(id) || []; queues.set(id, []); return Promise.resolve(q); },
    };
    return () => { window.clearInterval(timer); if (g.__omRecordingCtl?.__shim) delete g.__omRecordingCtl; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Y3：回放一条流程（步骤重放进当前 iframe——demo 假页面回放同链；桌面壳可换 SoulMate replay）
  const replayFlow = useCallback((flow: any) => {
    (flow.steps || []).forEach((s: any, i: number) => window.setTimeout(() => {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return;
      if (s.type === 'goto' && s.url) { navigate(s.url); return; }
      const el = s.selector ? doc.querySelector(s.selector) : null;
      if (!el) return;
      if (s.type === 'click') el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      if (s.type === 'input') {
        (el as HTMLInputElement).value = s.value ?? '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      (el as HTMLElement).scrollIntoView?.({ block: 'center' });
    }, 260 * i));
  }, [navigate]);

  // webview 注册进全局标签注册表（SoulMate 自动化执行器经它定位内置浏览器）
  useEffect(() => {
    if (!isElectron) return;
    const wv = webviewRef.current;
    const g = window as any;
    g.__omWebviews = g.__omWebviews || {};
    const register = () => {
      try {
        const id = wv?.getWebContentsId?.();
        if (id) { g.__omWebviews[id] = wv; webviewIdRef.current = id; }
      } catch { /* webview 未就绪 */ }
    };
    register();
    wv?.addEventListener?.('dom-ready', register);
    return () => {
      // 卸载时用注册期 id 清理：卸载后再调 getWebContentsId 会抛 → catch 吞掉 →
      // 幽灵注册越积越多（活表被污染的根因）。id 以注册时为准。
      try {
        const id = webviewIdRef.current;
        if (id && g.__omWebviews[id] === wv) delete g.__omWebviews[id];
      } catch { /* 已销毁 */ }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isElectron]);

  // Extract page context from iframe
      return (
    <div className="flex flex-col h-full min-h-0">
      {/* ── Navigation bar ── */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border bg-muted/30">
        <button onClick={() => iframeRef.current?.contentWindow?.history.back()}
          className="p-1.5 rounded hover:bg-muted/50 text-muted-foreground transition-colors" title="后退">
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
        <button onClick={() => iframeRef.current?.contentWindow?.history.forward()}
          className="p-1.5 rounded hover:bg-muted/50 text-muted-foreground transition-colors" title="前进">
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
        <button onClick={() => { iframeRef.current?.contentWindow?.location.reload(); setLoading(true); }}
          className="p-1.5 rounded hover:bg-muted/50 text-muted-foreground transition-colors" title="刷新">
          <RotateCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button onClick={() => navigate(initialUrl || 'about:blank')}
          className="p-1.5 rounded hover:bg-muted/50 text-muted-foreground transition-colors" title="首页">
          <Home className="w-3.5 h-3.5" />
        </button>

        <div className="flex-1 flex items-center bg-[var(--color-background)] border border-border rounded px-2 py-1 gap-1.5">
          <Globe className="w-3 h-3 text-muted-foreground shrink-0" />
          <input
            value={inputUrl}
            onChange={e => setInputUrl(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && navigate(inputUrl)}
            placeholder="输入网址..."
            className="flex-1 bg-transparent text-xs text-foreground outline-none"
          />
        </div>

        <button onClick={() => navigate(inputUrl)}
          className="p-1.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 transition-colors">
          <ArrowRight className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-border mx-0.5" />

        {/* ⏺ 录制业务流程：红点钮上移顶排（workspace-panel 裙摆标签行）——此处只保留开关/状态桥 */}
      </div>

      {/* ── Y3 流程清单（录制沉淀→可回放）：真源 :8092 流程库不可达时本地库兜底 ── */}
      {flows.length > 0 && (
        <div className="border-b border-border bg-muted/20 px-2 py-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-muted-foreground font-medium">流程清单</span>
            <button
              onClick={() => { setFlows([]); try { localStorage.removeItem('openface-browser-flows'); } catch { /* noop */ } }}
              className="text-[10px] text-muted-foreground hover:text-foreground transition-colors"
            >清空</button>
          </div>
          <div className="mt-1 space-y-0.5">
            {flows.map((f) => (
              <div key={f.id} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-muted/40">
                <button
                  onClick={() => replayFlow(f)}
                  title="回放流程"
                  className="shrink-0 w-5 h-5 rounded bg-primary/15 text-primary flex items-center justify-center hover:bg-primary/25 transition-colors"
                >
                  <Play className="w-2.5 h-2.5" />
                </button>
                <span className="text-[11px] text-foreground truncate">{f.name}</span>
                <span className="text-[10px] text-muted-foreground shrink-0">{f.steps.length} 步</span>
              </div>
            ))}
          </div>
        </div>
      )}

      

      {/* ── Action log ── */}
      {showLog && actionLog.length > 0 && (
        <div className="border-b border-border bg-[var(--color-secondary)] max-h-[120px] overflow-auto">
          <div className="flex items-center justify-between px-2 py-1 border-b border-border/30">
            <span className="text-[10px] text-muted-foreground font-medium">AI操作日志</span>
            <button onClick={() => setShowLog(false)} className="p-0.5 rounded hover:bg-muted/30">
              <X className="w-3 h-3 text-muted-foreground" />
            </button>
          </div>
          {actionLog.map((log, i) => (
            <div key={i} className="flex items-center gap-2 px-2 py-1 text-xs">
              {log.status === 'pending' && <Loader2 className="w-3 h-3 animate-spin text-blue-400" />}
              {log.status === 'success' && <span className="w-3 h-3 text-green-400">✓</span>}
              {log.status === 'error' && <span className="w-3 h-3 text-red-400">✗</span>}
              <span className="text-muted-foreground">
                {log.action.type === 'click' && <MousePointer className="w-3 h-3 inline mr-1" />}
                {log.action.type === 'type' && <Type className="w-3 h-3 inline mr-1" />}
                {log.action.type === 'navigate' && <Globe className="w-3 h-3 inline mr-1" />}
                {log.action.description}
              </span>
              {log.error && <span className="text-red-400 text-[10px] ml-auto">{log.error}</span>}
            </div>
          ))}
        </div>
      )}

      {/* ⏺ 录制钮已并入地址栏（红点钮不占常驻行）；此行仅在保存流程名的瞬间出现 */}
      {showSaveBar && (
        <div className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-xs">
              <input
                value={flowName}
                onChange={(e) => setFlowName(e.target.value)}
                placeholder={`流程名称（已录 ${recCount} 步，如：录入订单）`}
                className="flex-1 rounded-md border border-border bg-transparent px-2 py-1 outline-none focus:border-primary"
              />
              <input
                value={flowNotes}
                onChange={(e) => setFlowNotes(e.target.value)}
                placeholder="注意事项（可选）例：第3步要等页面加载完，密码框用{{password}}"
                className="flex-1 rounded-md border border-border bg-transparent px-2 py-1 outline-none focus:border-primary"
              />
              <button
                onClick={saveFlow}
                disabled={!flowName.trim()}
                className="rounded-md bg-primary/10 px-2.5 py-1 text-primary hover:bg-primary/20 transition-colors disabled:opacity-40"
              >
                保存流程
              </button>
              <button
                onClick={() => { recStepsRef.current = []; setRecCount(0); setShowSaveBar(false); }}
                className="rounded-md px-2 py-1 hover:bg-primary/10 transition-colors"
              >
                丢弃
              </button>
        </div>
      )}

      {/* SoulMate 自动执行状态条：接管时冻结可见+一键交还 */}
      {isElectron && runnerState && (runnerState.paused || Date.now() - runnerState.at < 15000) && (
        <div className={`flex items-center gap-2 border-t border-border px-3 py-1.5 text-xs ${runnerState.paused ? 'bg-amber-500/10 text-amber-600' : 'bg-primary/10 text-primary'}`}>
          {runnerState.paused ? (
            <>
              <span>⏸ 已接管浏览器（SoulMate 已停手，随时说"继续"或点按钮）</span>
              <button
                onClick={() => (window as any).__omBrowserRunnerResume?.()}
                className="ml-auto rounded-md bg-amber-500/15 px-2.5 py-1 font-medium hover:bg-amber-500/25 transition-colors"
              >
                继续自动执行
              </button>
            </>
          ) : (
            <span>▶ SoulMate 自动执行中（{runnerState.action}）——你现在也能直接操作</span>
          )}
        </div>
      )}

      {/* ── Page content ── */}
      <div className={`flex-1 relative ${mediaFs ? 'fixed inset-0 z-[100] bg-background' : ''}`}>
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/80 z-10">
            <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
          </div>
        )}
        {isAgentScreenRemoteUrl(url) ? (
          /* Agent Screen 远程模式：内容=WebRTC 视频流远程真浏览器（Web 视/接管交还） */
          <AgentScreenRemotePane url={url} />
        ) : isElectron ? (
          <WebViewTag
            ref={webviewRef}
            src={url}
            allowpopups="true"
            // ①持久会话：独立持久分区（cookies/localStorage/登录态落盘，重启壳仍在）；
            // ②UA=Chrome 常规 UA 由 desktop/main.js web-contents-created 统一换（唯一真源）
            partition="persist:openmate-web"
            className="w-full h-full border-0"
          />
        ) : (
          <iframe
            ref={iframeRef}
            src={url}
            className="w-full h-full border-0"
            title="浏览器"
            sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
            onLoad={() => setLoading(false)}
          />
        )}
      </div>
    </div>
  );
}
