'use client';
// Pet3DPreview — 桌宠 3D 预览（2026-12-28 用户令「2D 代码全撤，即使预览也使用 3D 模型」）。
//
// 与桌宠窗同一造型真源：public/pet3d/pets3d.js 的 PetSpec3D.build（词表 → 3D 体块），
// 预览与实物零口径差。单例离屏渲染器 + preserveDrawingBuffer 回读（WebGL 缓冲 swap
// 后 toDataURL=全空白——showcase.html 文档头同款坑），多处预览共享一个 GL 上下文
// （浏览器上下文上限 ~16，选单 7 款+预览框+本体不可一款一个）。
//
// 取景与 showcase.html 同款（已目检正面朝镜头）：相机 (0.75,1.35,2.55) 看 (0,0.72,0)。

import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { PetSpec } from '@/lib/pet-spec';

type AnyWin = Window & { THREE?: unknown; PetSpec3D?: { build: (t: unknown, s: PetSpec) => { group: unknown } } };

let libsP: Promise<void> | null = null;
function loadLibs(): Promise<void> {
  if (!libsP) {
    libsP = (async () => {
      const inject = (src: string) => new Promise<void>((res, rej) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => res();
        s.onerror = () => rej(new Error('load fail: ' + src));
        document.head.appendChild(s);
      });
      await inject('/pet3d/three.min.js');
      await inject('/pet3d/pets3d.js');
    })();
  }
  return libsP;
}

// 预览缓存（同 spec+size 终身只渲染一次；菜单反复开=秒开）
const previewCache = new Map<string, string>();

// 离屏渲染器单例（THREE 进页面后才建）
interface GlRenderer {
  setSize: (w: number, h: number, flag: boolean) => void;
  setPixelRatio: (r: number) => void;
  render: (scene: unknown, camera: unknown) => void;
  domElement: HTMLCanvasElement;
}
let gl: GlRenderer | null = null;

function shot(spec: PetSpec, size: number, dpr: number): string | null {
  const w = window as AnyWin;
  const THREE = w.THREE as Record<string, unknown> | undefined;
  const build = w.PetSpec3D?.build;
  if (!THREE || !build) return null;
  if (!gl) {
    const Ctor = (THREE as unknown as { WebGLRenderer: new (o: object) => GlRenderer }).WebGLRenderer;
    gl = new Ctor({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    gl.setPixelRatio(Math.min(2, dpr || 1));
  }
  const px = Math.round(size * Math.min(2, dpr || 1));
  const ph = Math.round(px * 1.2);
  gl.setSize(px, ph, false);
  const T = THREE as unknown as {
    Scene: new () => unknown;
    HemisphereLight: new (a: number, b: number, c: number) => unknown;
    DirectionalLight: new (a: number, b: number) => { position: { set: (x: number, y: number, z: number) => void }; castShadow: boolean };
    PerspectiveCamera: new (a: number, b: number, c: number, d: number) => {
      position: { set: (x: number, y: number, z: number) => void };
      lookAt: (x: number, y: number, z: number) => void;
    };
  };
  const scene = new T.Scene();
  scene_add(scene, new T.HemisphereLight(0xffffff, 0x8d93a6, 0.62));
  const key = new T.DirectionalLight(0xffffff, 0.58);
  key.position.set(3, 6, 4);
  scene_add(scene, key);
  const built = build(THREE, spec);
  scene_add(scene, built.group);
  const camera = new T.PerspectiveCamera(34, px / ph, 0.1, 100);
  camera.position.set(0.75, 1.35, 2.55);
  camera.lookAt(0, 0.72, 0);
  gl.render(scene, camera);
  return gl.domElement.toDataURL('image/png');
}
// scene.add 透传（类型隔离）
function scene_add(scene: unknown, obj: unknown): void {
  (scene as { add: (o: unknown) => void }).add(obj);
}

export function Pet3DPreview({
  spec,
  size = 120,
  className,
  style,
  alt,
}: {
  spec: PetSpec;
  size?: number;
  className?: string;
  style?: CSSProperties;
  alt?: string;
}) {
  const specKey = JSON.stringify(spec);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    // 预览缓存（2026-12-29 用户报「菜单点击开后经常卡死」根修之一）：开菜单=宠物窗
    // 加载整个应用页+7 只预览同步建模型+PNG 编码=老 U 上连环卡死。缓存命中=秒开；
    // 未命中=空闲渲染（首屏先开出来，预览渐进补上），不再阻塞菜单打开。
    const cacheKey = specKey + '@' + size;
    const hit = previewCache.get(cacheKey);
    if (hit) { setUrl(hit); return () => { alive = false; }; }
    setUrl(null);
    const run = () => {
      loadLibs()
        .then(() => {
          const u = shot(spec, size, window.devicePixelRatio || 1);
          if (u) previewCache.set(cacheKey, u);
          if (alive) setUrl(u);
        })
        .catch(() => { /* 3D 资源缺失=留空位，不假画 */ });
    };
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: object) => number }).requestIdleCallback;
    const timer = ric ? ric(run, { timeout: 400 }) : window.setTimeout(run, 120);
    return () => { alive = false; };
    // specKey=结构化依赖（对象字面量每渲染新引用，直接依赖会无限重渲）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, size]);
  return (
    <img
      src={url || ''}
      alt={alt || ''}
      draggable={false}
      width={size}
      height={Math.round(size * 1.2)}
      className={className}
      style={{ display: 'block', ...style }}
    />
  );
}
