// agent-screen-rtc-producer — Agent Screen WebRTC 画源端装配（OpenMate 桌面壳侧）。
//
// 画面源=既有 webviewCapture（不另起 VNC/串流平行设施）：__omAgentScreenCtl.captureFrame
// 帧→canvas→captureStream(30fps)→RTCPeerConnection 视频轨（管线在 openface
// lib/agent-screen-rtc）；输入（点击/真键鼠/滚轮）DataChannel 回传→webviewInput
// 真实键鼠（u,v 归一坐标按帧元数据映射到 CSS px；凭据/密码不在本层读取、记录或留存）。
//
// 启动点：browser-task-runner.start()（有内置浏览器桥才起；纯 web 客户端只当观看端）。

import {
  AgentScreenProducer,
  type AgentScreenInputEvent,
} from '@opensoulmate/openface/lib/agent-screen-rtc';

type Ctl = {
  captureFrame: () => Promise<{ ok: boolean; dataUrl?: string; tabId?: number; vw?: number; vh?: number; error?: string }>;
  input?: (event: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
};

function ctl(): Ctl | null {
  return ((window as any).__omAgentScreenCtl as Ctl) || null;
}

/** DataChannel 回传事件 → webview 真实键鼠坐标（归一 u,v → CSS px x,y，同 agent-screen 本地口径）。 */
function mapInput(ev: AgentScreenInputEvent, meta: { tabId: number; vw: number; vh: number }): Record<string, unknown> | null {
  const out: any = { ...ev };
  if (typeof out.u === 'number' && typeof out.v === 'number') {
    const { vw, vh } = meta;
    if (!vw || !vh) return null; // 视口不明=不发（禁发无主坐标）
    out.x = Math.round(out.u * vw);
    out.y = Math.round(out.v * vh);
    delete out.u;
    delete out.v;
  }
  return out;
}

export function startAgentScreenRtcProducer(): AgentScreenProducer | null {
  const g = window as any;
  // 画源只在桌面壳（webviewCapture 真键鼠 IPC 在场）；web 客户端=纯观看端
  if (!g.openmateDesktop?.webviewCapture || !ctl()?.captureFrame) return null;
  if (g.__omAgentScreenRtc) return g.__omAgentScreenRtc; // 单例
  const producer = new AgentScreenProducer({
    captureFrame: () => ctl()!.captureFrame(),
    onInput: async (ev, meta) => {
      const mapped = mapInput(ev, meta);
      if (!mapped) return;
      await ctl()?.input?.(mapped);
    },
  });
  producer.start();
  g.__omAgentScreenRtc = producer; // harness/诊断观测口（与 __omAgentScreenCtl 同约定）
  return producer;
}
