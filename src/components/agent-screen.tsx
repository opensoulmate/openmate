'use client';

// agent-screen — Agent Screen（可视远程屏+接管交还）。参考 Hermes bot-screen：
// agent 执行环境的画面实时串流到客户端屏幕窗；遇登录/2FA/CAPTCHA 用户接管（鼠标键盘
// 直达），交还后 agent 续用同会话（会话不重建）。分层落位：显示侧=本屏幕窗（OpenMate
// 桌面壳/浏览器），执行侧=acp-proxy /api/agent-screen/*（状态真源+远程 relay）。画面复用
// 既有 webviewCapture（不另起 VNC/串流平行设施）。
//
// 铁律：接管中转发的鼠标键盘只送 webview 真实键鼠，凭据/密码不在本层读取、记录或留存。

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Monitor, Hand, Play, X, Radio, Eye, MousePointer2 } from 'lucide-react';
import { AgentScreenViewer, normFromBox } from '@opensoulmate/openface/lib/agent-screen-rtc';

type Mode = 'view' | 'control';

function getCtl(): any {
  return (window as any).__omAgentScreenCtl;
}

function isDesktopShell(): boolean {
  return !!(window as any).openmateDesktop?.webviewCapture;
}

function acpBase(): string {
  const host = typeof location !== 'undefined' ? location.hostname || '127.0.0.1' : '127.0.0.1';
  return `http://${host}:8092`;
}

/** 相对图片/视频盒归一化坐标（0..1）——本地/远程两种输入映射共用，规避 DPR/缩放差异。 */
function normFromEvent(e: { clientX: number; clientY: number }, img: HTMLElement | null) {
  return normFromBox(e, img);
}

export function AgentScreen() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [frame, setFrame] = useState('');
  const [live, setLive] = useState(false);
  const [mode, setMode] = useState<Mode>('view');
  const [paused, setPaused] = useState(false);
  const [action, setAction] = useState('');
  const [source, setSource] = useState<'local' | 'remote'>('local');
  const imgRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewerRef = useRef<AgentScreenViewer | null>(null);
  const [rtcLive, setRtcLive] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const metaRef = useRef<{ tabId: number; vw: number; vh: number }>({ tabId: 0, vw: 0, vh: 0 });
  const moveThrottle = useRef(0);

  // 状态镜像：runner 广播（自动执行/接管）→ 屏幕窗徽标
  useEffect(() => {
    const onState = (e: any) => {
      setPaused(!!e?.detail?.paused);
      setAction(String(e?.detail?.action || ''));
    };
    window.addEventListener('om-runner-state', onState);
    return () => window.removeEventListener('om-runner-state', onState);
  }, []);

  // 取一帧：桌面壳走本地 webviewCapture（低延迟）；web/远程客户端走 acp-proxy relay。
  const grab = useCallback(async () => {
    const ctl = getCtl();
    if (isDesktopShell() && ctl?.captureFrame) {
      setSource('local');
      const r = await ctl.captureFrame();
      if (r?.ok && r.dataUrl) {
        setFrame(r.dataUrl);
        metaRef.current = { tabId: r.tabId || 0, vw: r.vw || 0, vh: r.vh || 0 };
        setLive(true);
      } else setLive(false);
      return;
    }
    setSource('remote');
    try {
      const r = await fetch(`${acpBase()}/api/agent-screen/frame?timeout=5`);
      const d = await r.json();
      if (d?.ok && d.data_url) { setFrame(d.data_url); setLive(true); }
      else setLive(false);
    } catch { setLive(false); }
  }, []);

  // 屏幕流：WebRTC 30fps 视频流（治卡定案「来回传图片当然卡啊」：2fps 拉 PNG→
  // webviewCapture 帧→canvas→captureStream(30fps)→视频轨，<video> 硬解，输入走
  // DataChannel 同连接）；信令 6s 未通=兜底快照模式（旧 2fps PNG 拉帧，仅兜底）。
  useEffect(() => {
    if (!open) return;
    setSource(isDesktopShell() ? 'local' : 'remote');
    let stop = false;
    let timer: any;
    let viewer: AgentScreenViewer | null = null;
    const startSnapshot = () => {
      if (timer || stop) return;
      const tick = async () => {
        if (stop) return;
        await grab();
        timer = setTimeout(tick, 500);
      };
      tick();
    };
    if (videoRef.current) {
      viewer = new AgentScreenViewer({
        onState: (s) => {
          if (stop) return;
          setRtcLive(s.live);
          setLive(s.live);
        },
      });
      viewer.start(videoRef.current);
      viewerRef.current = viewer;
      (window as any).__omAgentScreenViewer = viewer; // harness/诊断观测口（与 __omAgentScreenCtl 同约定）
    } else {
      startSnapshot();
    }
    // 兜底判定：信令都没连上（acp-proxy 不在/旧版）→ 快照模式；连上但画源暂无帧=继续等
    const fallbackTimer = setTimeout(() => {
      const st = viewer?.stats();
      if (!st || (!st.live && !st.connected)) startSnapshot();
    }, 6000);
    return () => {
      stop = true;
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      viewerRef.current = null;
      if ((window as any).__omAgentScreenViewer === viewer) delete (window as any).__omAgentScreenViewer;
      viewer?.stop();
      setRtcLive(false);
    };
  }, [open, grab]);

  // 接管/交还（单一入口：acp-proxy 状态真源 + 本地 ctl 即时生效）
  const takeover = useCallback(async () => {
    setMode('control');
    setPaused(true);
    try { await fetch(`${acpBase()}/api/agent-screen/takeover`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: 'user' }) }); } catch { /* 本地兜底 */ }
    getCtl()?.takeover?.();
    boxRef.current?.focus?.();
  }, []);

  const handback = useCallback(async () => {
    setMode('view');
    setPaused(false);
    try { await fetch(`${acpBase()}/api/agent-screen/handback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: 'user' }) }); } catch { /* 本地兜底 */ }
    getCtl()?.handback?.();
  }, []);

  // 鼠标键盘直达（仅接管中）：WebRTC DataChannel 回传（同连接，禁 HTTP 往返）优先；
  // 兜底快照模式才走旧路——本地=webviewInput(x,y)；远程=acp-proxy input(u,v) 由应用映射。
  const sendInput = useCallback((event: Record<string, unknown>) => {
    if (mode !== 'control') return;
    if (viewerRef.current?.sendInput(event)) return;
    if (isDesktopShell()) {
      const { tabId, vw, vh } = metaRef.current;
      if (!tabId || !vw || !vh) return;
      const ev: any = { ...event };
      if (typeof ev.u === 'number' && typeof ev.v === 'number') {
        ev.x = Math.round(ev.u * vw); ev.y = Math.round(ev.v * vh);
        delete ev.u; delete ev.v;
      }
      (window as any).openmateDesktop?.webviewInput?.(tabId, ev);
    } else {
      fetch(`${acpBase()}/api/agent-screen/input`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event }) }).catch(() => {});
    }
  }, [mode]);

  const onDown = (e: React.MouseEvent) => {
    const n = normFromEvent(e, rtcLive ? videoRef.current : imgRef.current); if (!n) return;
    sendInput({ type: 'mouseMove', u: n.u, v: n.v });
    sendInput({ type: 'mouseDown', u: n.u, v: n.v, button: 'left', clickCount: 1 });
    sendInput({ type: 'mouseUp', u: n.u, v: n.v, button: 'left', clickCount: 1 });
    boxRef.current?.focus?.();
  };
  const onMove = (e: React.MouseEvent) => {
    if (mode !== 'control') return;
    const now = Date.now(); if (now - moveThrottle.current < 40) return; moveThrottle.current = now;
    const n = normFromEvent(e, rtcLive ? videoRef.current : imgRef.current); if (!n) return;
    sendInput({ type: 'mouseMove', u: n.u, v: n.v });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (mode !== 'control') return;
    // 阻断面板自身快捷键，把键直送 webview（凭据/密码不在此读取或留存）
    e.preventDefault();
    const key = e.key;
    if (key.length === 1) sendInput({ type: 'char', keyCode: key });
    else { sendInput({ type: 'keyDown', keyCode: key }); sendInput({ type: 'keyUp', keyCode: key }); }
  };

  // 滚轮直达（仅接管中）：原生非被动监听直送（React onWheel 被动拦不了页面滚动）
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (mode !== 'control') return;
      e.preventDefault();
      const n = normFromEvent(e, rtcLive ? videoRef.current : imgRef.current);
      if (n) sendInput({ type: 'mouseWheel', u: n.u, v: n.v, deltaX: e.deltaX, deltaY: e.deltaY });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sendInput, rtcLive]);

  // 悬浮开关按钮（打开/收起屏幕窗）+ 常驻屏幕窗
  return (
    <>
      <button
        data-testid="agent-screen-toggle"
        onClick={() => setOpen((o) => !o)}
        title={t('agentScreen.title', 'Agent 屏幕（可视远程屏）')}
        className="fixed bottom-20 right-4 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-border bg-background/95 shadow-lg transition-colors hover:bg-muted/60"
      >
        <Monitor className="h-5 w-5 text-foreground" />
        {paused && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-500" />}
        {!paused && action && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-500" />}
      </button>

      {open && (
        <div
          data-testid="agent-screen-panel"
          className="fixed bottom-36 right-4 z-40 flex w-[380px] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        >
          {/* 头：标题 + 实况徽标 + 模式 + 关闭 */}
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <Monitor className="h-4 w-4 text-primary" />
            <span className="text-sm font-medium">{t('agentScreen.title', 'Agent 屏幕')}</span>
            <span className={`ml-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${live ? 'bg-emerald-500/15 text-emerald-600' : 'bg-muted text-muted-foreground'}`}>
              <Radio className="h-3 w-3" />{live ? t('agentScreen.live', '实况') : t('agentScreen.off', '无画面')}
            </span>
            <span className={`rounded px-1.5 py-0.5 text-[10px] ${paused ? 'bg-amber-500/15 text-amber-600' : 'bg-primary/10 text-primary'}`}>
              {paused ? t('agentScreen.paused', '已接管') : t('agentScreen.running', '自动执行')}
            </span>
            <span className="ml-auto flex items-center gap-1">
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{source === 'local' ? t('agentScreen.local', '本地屏') : t('agentScreen.remote', '远程屏')}</span>
              <button data-testid="agent-screen-close" onClick={() => setOpen(false)} className="rounded p-1 hover:bg-muted/50">
                <X className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            </span>
          </div>

          {/* 屏幕流：远程屏画面（agent 执行环境实时可见）；接管中=鼠标键盘直达 */}
          <div
            ref={boxRef}
            tabIndex={0}
            onKeyDown={onKey}
            onMouseDown={onDown}
            onMouseMove={onMove}
            className={`relative aspect-video w-full bg-black/90 outline-none ${mode === 'control' ? 'cursor-crosshair ring-2 ring-inset ring-amber-500/60' : 'cursor-default'}`}
          >
            {/* WebRTC 视频（30fps <video> 硬解）常驻挂载；兜底快照模式=<img> 覆盖显示 */}
            <video ref={videoRef} autoPlay playsInline muted className="h-full w-full select-none object-fill" />
            {!rtcLive && (frame ? (
              <img ref={imgRef} src={frame} alt="agent screen" draggable={false} className="absolute inset-0 h-full w-full select-none object-fill" />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-white/60">
                {live ? t('agentScreen.loading', '加载中…') : t('agentScreen.noSurface', '暂无画面（需桌面壳内置浏览器就绪）')}
              </div>
            ))}
            {mode === 'control' && (
              <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded bg-amber-500/90 px-2 py-1 text-[10px] font-medium text-black">
                <MousePointer2 className="h-3 w-3" />{t('agentScreen.controlling', '接管中 · 鼠标键盘直达')}
              </div>
            )}
          </div>

          {/* 底：当前动作 + 接管/交还 */}
          <div className="flex items-center gap-2 border-t border-border px-3 py-2">
            <Eye className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate text-xs text-muted-foreground">
              {action ? `${t('agentScreen.action', '当前动作')}: ${action}` : t('agentScreen.idle', '空闲')}
            </span>
            {mode === 'view' ? (
              <button
                data-testid="agent-screen-takeover"
                onClick={takeover}
                className="flex items-center gap-1 rounded-md bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-600 hover:bg-amber-500/25"
              >
                <Hand className="h-3.5 w-3.5" />{t('agentScreen.takeover', '接管')}
              </button>
            ) : (
              <button
                data-testid="agent-screen-handback"
                onClick={handback}
                className="flex items-center gap-1 rounded-md bg-primary/15 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/25"
              >
                <Play className="h-3.5 w-3.5" />{t('agentScreen.handback', '交还')}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
