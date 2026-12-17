import type { Metadata } from 'next';
import HudClient from './hud-client';

// 悬浮 HUD 迷你聊天窗路由（桌面壳专用；Web 直开同此页=镜像语义）
export const metadata: Metadata = {
  title: 'OpenMate HUD',
  robots: { index: false, follow: false },
};

export default function HudPage() {
  return <HudClient />;
}
