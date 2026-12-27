'use client';
// PetBootPublisher — 主窗常驻的桌宠形象发布器（2026-12-26 桌宠去加载过程）。
//
// 轻量宠物层 desktop/pet.html 只展示不渲染（静态页秒开零加载过程）；形象的唯一
// 真源仍是 PetSprite（参数化 SVG）。本组件在主窗隐形渲染当前款并自发布
// （broadcast + 持久化 pet-config.json）→ pet.html 冷启动即有形象可展示。
// 无桌面壳桥（纯 web）= 不发布（web 端没有宠物窗）。

import { useEffect, useState } from 'react';
import { PetSprite } from '@/components/pet/pet-sprite';
import { allPets, DEFAULT_PET_ID, type PetEntry } from '@/lib/pet-spec';

export function PetBootPublisher() {
  const [entry, setEntry] = useState<PetEntry | null>(null);

  useEffect(() => {
    const bridge = (window as unknown as {
      openmateDesktop?: { pet?: { getConfig: () => Promise<{ slug?: string; customPets?: PetEntry[] }>; setConfig: (p: { markup: string }) => Promise<unknown> } };
    }).openmateDesktop?.pet;
    if (!bridge) return;
    let alive = true;
    bridge.getConfig()
      .then((cfg) => {
        if (!alive) return;
        const pets = allPets(cfg?.customPets || []);
        setEntry(pets.find((p) => p.id === (cfg?.slug || DEFAULT_PET_ID)) || pets[0] || null);
      })
      .catch(() => { /* 配置读不到=不发布 */ });
    return () => { alive = false; };
  }, []);

  if (!entry) return null;
  return (
    <div aria-hidden style={{ position: 'fixed', left: -100000, top: 0, width: 120, height: 132 }}>
      <PetSprite
        spec={entry.spec}
        state="idle"
        size={120}
        publish
        render3d={entry.render === 'robot3d'}
        onPublish={(markup) => {
          const bridge = (window as unknown as {
            openmateDesktop?: { pet?: { setConfig: (p: { markup: string }) => Promise<unknown> } };
          }).openmateDesktop?.pet;
          bridge?.setConfig({ markup }).catch(() => {});
        }}
      />
    </div>
  );
}
