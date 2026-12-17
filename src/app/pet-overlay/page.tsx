import type { Metadata } from 'next';
import PetClient from './pet-client';

// 桌面宠物窗路由（桌面壳专用；Web 直开同此页=预览语义）
export const metadata: Metadata = {
  title: 'OpenMate Pet',
  robots: { index: false, follow: false },
};

export default function PetOverlayPage() {
  return <PetClient />;
}
