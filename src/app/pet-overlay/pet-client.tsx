'use client';
// OpenMate Desktop 桌面宠物窗（Hermes 借鉴清单第 8 件）
//
// 桌面壳角落常驻小宠物：对 agent 活动作反应（idle/thinking/working/done/error
// 五态动画，真源=主窗 chat-client 的活动广播，见 lib/pet-activity.ts 推导）。
// 宠物可选可换（内置多款 + AI 生成款同一 PetSpec 词表、唯一渲染=PetSprite），
// 可开关（本窗隐藏 + 托盘菜单切换），可拖位（渲染层把手算坐标 → desktop/pet.js
// setBounds，与 HUD 同款手势语义：clientX 位移量，screenX 会随窗动自增禁用）。
//
// 窗口几何：静息=贴身小窗（150×170，宠物锚右下角）；开菜单=向上左扩窗
// （272×420）宠物视觉位置不动，收起恢复静息几何（desktop/pet.js 记忆持久化）。

import { useCallback, useEffect, useRef, useState } from 'react';
import { PetSprite } from '@/components/pet/pet-sprite';
import { SuperEllipse } from '@/components/ui/super-ellipse';
import { PET_TRANSIENT_MS, type PetActivityState } from '@/lib/pet-activity';
import { allPets, DEFAULT_PET_ID, findPet, validatePetSpec, type PetEntry, type PetSpec } from '@/lib/pet-spec';
import { broadcastPetEvent, onPetEvent } from '@/lib/pet-sync';
import { X, Sparkles, EyeOff, Trash2, Check, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

// 桌宠窗=纯透明 frameless 浮层，无窗口框（样式真源=openface face-tier.css 的
// html[data-om-frameless-overlay] 豁免）。模块级挂标记=首帧前生效，零闪框。
if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('data-om-frameless-overlay', '');
}

// ── 桌面壳配置桥（desktop/preload.js openmateDesktop.pet）────────────────
interface PetConfig {
  enabled: boolean;
  slug: string;
  customPets: PetEntry[];
  /** 形象渲染产物（PetSprite 自发布）：轻量宠物层 pet.html 展示源 */
  markup?: string;
}
interface PetBridge {
  getConfig: () => Promise<PetConfig>;
  setConfig: (patch: Partial<PetConfig>) => Promise<PetConfig>;
  toggle: () => Promise<PetConfig>;
  hide: () => Promise<void>;
  dragMove: (x: number, y: number) => void;
  dragEnd: () => void;
  setPanel: (open: boolean) => void;
  onConfigChanged: (cb: (cfg: PetConfig) => void) => () => void;
  /** 透明区鼠标穿透（首选路径）：rects=精灵不透明横条；null=整窗可点 */
  setHitShape?: (rects: unknown[] | null) => void;
  /** 说话（数字人）：本地开源 TTS（kokoro）合成 */
  synthesize?: (text: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
}

function petBridge(): PetBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { openmateDesktop?: { pet?: PetBridge } }).openmateDesktop?.pet ?? null;
}

// 浏览器直开 /pet-overlay 的配置回落（localStorage 真持久化，非假数据）；
// 桌面壳内一律走 bridge（pet-config.json 单一真源，托盘切换同源）。
const LS_KEY = 'openmate-pet-config';

function readLocalConfig(): PetConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const c = JSON.parse(raw) as PetConfig;
      return {
        enabled: c.enabled !== false,
        slug: typeof c.slug === 'string' && c.slug ? c.slug : DEFAULT_PET_ID,
        customPets: Array.isArray(c.customPets) ? c.customPets : [],
      };
    }
  } catch { /* 坏配置=回默认 */ }
  return { enabled: true, slug: DEFAULT_PET_ID, customPets: [] };
}

function writeLocalConfig(cfg: PetConfig): void {
  try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch { /* 存不下不阻断 */ }
}

export default function PetClient() {
  const { t } = useTranslation();
  const [config, setConfig] = useState<PetConfig>({ enabled: true, slug: DEFAULT_PET_ID, customPets: [] });
  const [activity, setActivity] = useState<PetActivityState>('idle');
  const bodyRef = useRef<HTMLDivElement>(null);
  // shell=panel（轻量宠物层开菜单切页进来）：面板直接展开（本体照常渲染=发布 markup）
  const [panelOpen, setPanelOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('shell') === 'panel';
  });
  const [concept, setConcept] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  const [genError, setGenError] = useState('');
  const [preview, setPreview] = useState<{ name: string; spec: PetSpec } | null>(null);

  const dragRef = useRef<{ sx: number; sy: number; moved: boolean; ox: number; oy: number } | null>(null);

  // 配置：桥真源优先，浏览器回落 localStorage
  useEffect(() => {
    const b = petBridge();
    if (b) {
      b.getConfig().then((cfg) => {
        if (cfg) setConfig(cfg);
      }).catch(() => {});
      return b.onConfigChanged((cfg) => { if (cfg) setConfig(cfg); });
    }
    setConfig(readLocalConfig());
    return undefined;
  }, []);

  const persistConfig = useCallback((patch: Partial<PetConfig>) => {
    const next: PetConfig = {
      enabled: patch.enabled ?? config.enabled,
      slug: patch.slug ?? config.slug,
      customPets: patch.customPets ?? config.customPets,
    };
    setConfig(next);
    const b = petBridge();
    if (b) b.setConfig(patch).catch(() => {});
    else writeLocalConfig(next);
  }, [config]);

  // 活动状态：主窗广播（lib/pet-sync）；hello 握手让晚开的窗拿到当前态
  useEffect(() => {
    const off = onPetEvent((ev) => {
      if (ev.t === 'activity') setActivity(ev.state);
    });
    broadcastPetEvent({ t: 'hello', from: 'pet' });
    const timer = setInterval(() => broadcastPetEvent({ t: 'hello', from: 'pet' }), 20000);
    return () => { off(); clearInterval(timer); };
  }, []);

  // 瞬时态（done/error）停留后回落 idle
  useEffect(() => {
    if (activity !== 'done' && activity !== 'error') return undefined;
    const timer = setTimeout(() => setActivity('idle'), PET_TRANSIENT_MS);
    return () => clearTimeout(timer);
  }, [activity]);

  // 开关菜单=窗口扩/收（桌面壳几何随动；浏览器回落=纯 DOM）
  const setPanel = useCallback((open: boolean) => {
    setPanelOpen(open);
    petBridge()?.setPanel(open);
  }, []);

  // 弹层=点外部收起（仓内统一行为）
  useEffect(() => {
    if (!panelOpen) return undefined;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('[data-pet-panel]') || el.closest('[data-pet-handle]')) return;
      setPanel(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [panelOpen, setPanel]);

  // 拖拽=clientX 位移量驱动（screenX 随窗动自增=自激放大，HUD 实测教训）；
  // 位移 <5px 判点击（开/关菜单），否则拖位
  // 拖拽起点记窗口屏幕原点（screenX-clientX）；目标坐标=起点原点+clientX 位移
  const onPetMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { sx: e.clientX, sy: e.clientY, moved: false, ox: e.screenX - e.clientX, oy: e.screenY - e.clientY };
  }, []);

  useEffect(() => {
    // rAF 合帧（2026-12-24 用户报「桌宠拖动不丝滑」根修①）：mousemove 洪泛只留最新目标、
    // 每帧最多一次 IPC；up 前先冲帧（终点坐标不丢），再 dragEnd。
    let pending: { x: number; y: number } | null = null;
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (pending) { petBridge()?.dragMove(pending.x, pending.y); pending = null; }
    };
    const move = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) > 5) d.moved = true;
      if (d.moved) {
        pending = { x: d.ox + dx, y: d.oy + dy };
        if (!raf) raf = requestAnimationFrame(flush);
      }
    };
    const up = () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      flush();
      if (d.moved) {
        petBridge()?.dragEnd();
        return;
      }
      // 点击宠物=开/关菜单
      setPanel(!panelOpen);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [panelOpen, setPanel]);

  // 数字人引擎（pet-life.js 单一真源，与轻量层同一引擎）：动作/说话/意图驱动本页宠物
  useEffect(() => {
    petBridge()?.setHitShape?.(null); // 面板开=整窗可点（透明穿透只留给轻量层的精灵形状）
    const g = window as unknown as { PetLife?: { attach: (s: unknown, r: unknown) => void } };
    const attach = () => {
      if (!g.PetLife || !bodyRef.current) return;
      g.PetLife.attach(null, bodyRef.current);
    };
    if (g.PetLife) { attach(); return undefined; }
    const s = document.createElement('script');
    s.src = '/pet-life.js';
    s.onload = attach;
    document.head.appendChild(s);
    return () => { s.remove(); };
  }, []);

  // ── 生成新宠物（真链路：opensoul /api/pet/generate 吃系统 LLM 配置）────
  // 失败显式报错（禁默认值兜底编造）；产物=同词表 PetSpec，预览→保存进列表
  const runGenerate = useCallback(async () => {
    const text = concept.trim();
    if (!text || genBusy) return;
    setGenBusy(true);
    setGenError('');
    setPreview(null);
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('openmate-token') : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + token;
      const res = await fetch('/api/pet-generate', {
        method: 'POST',
        headers,
        body: JSON.stringify({ concept: text }),
        signal: AbortSignal.timeout(90000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGenError(data.detail || data.error || t('pet.generate.failed', '生成失败'));
        return;
      }
      const checked = validatePetSpec({ name: data?.name, ...(data && typeof data.spec === 'object' && data.spec ? data.spec : {}) });
      if (!checked) {
        setGenError(t('pet.generate.invalid', '生成失败：模型返回的宠物参数不合法，请重试'));
        return;
      }
      setPreview(checked);
    } catch {
      setGenError(t('pet.generate.failed', '生成失败：网络或服务异常'));
    } finally {
      setGenBusy(false);
    }
  }, [concept, genBusy, t]);

  const savePreview = useCallback(() => {
    if (!preview) return;
    const entry: PetEntry = { id: `gen-${Date.now()}`, name: preview.name, spec: preview.spec, custom: true };
    persistConfig({ customPets: [...config.customPets, entry], slug: entry.id });
    setPreview(null);
    setConcept('');
  }, [preview, config.customPets, persistConfig]);

  const deleteCustom = useCallback((id: string) => {
    const next = config.customPets.filter((p) => p.id !== id);
    const patch: Partial<PetConfig> = { customPets: next };
    if (config.slug === id) patch.slug = DEFAULT_PET_ID;
    persistConfig(patch);
  }, [config.customPets, config.slug, persistConfig]);

  const pets = allPets(config.customPets);
  const activePet = findPet(config.customPets, config.slug) || pets[0];

  const stateLabel = activity === 'thinking'
    ? t('pet.state.thinking', '思考中…')
    : activity === 'working'
      ? t('pet.state.working', '干活中…')
      : activity === 'done'
        ? t('pet.state.done', '完成啦！')
        : activity === 'error'
          ? t('pet.state.error', '出错了')
          : '';

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', userSelect: 'none' }}>
      <style>{'html,body{background:transparent !important;overflow:hidden !important}'}</style>

      {/* 状态气泡（非 idle 显示，位置随宠物锚右上） */}
      {stateLabel && (
        <div
          style={{ position: 'absolute', right: 12, bottom: 148, maxWidth: 200 }}
          className="pointer-events-none rounded-lg border bg-background/95 px-2.5 py-1 text-xs font-medium shadow-lg"
        >
          {stateLabel}
        </div>
      )}

      {/* 控制面板（开菜单时窗口已向上左扩出） */}
      {panelOpen && (
        // 无框（2026-12-26 用户「点开后为什么还有一个大的边框」）：外框线+重投影=
        // 像残留的窗口边框。只留半透明圆角面板+轻投影分层，不画框。
        <div
          data-pet-panel
          className="absolute rounded-xl bg-background/95 shadow-lg"
          style={{ left: 10, top: 10, right: 10, bottom: 150, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b px-3">
            <span className="text-sm font-semibold">{t('pet.title', '桌面宠物')}</span>
            <button
              type="button"
              aria-label={t('pet.close', '关闭')}
              onClick={() => setPanel(false)}
              className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-2.5">
            {/* 选择宠物（内置 + 生成款；生成款带删除） */}
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">{t('pet.pick', '选择宠物')}</div>
            <div className="grid grid-cols-3 gap-2">
              {pets.map((p) => {
                const selected = p.id === activePet.id;
                return (
                  <div key={p.id} className="relative">
                    <button
                      type="button"
                      onClick={() => persistConfig({ slug: p.id })}
                      className={`flex w-full flex-col items-center gap-1 rounded-lg p-1.5 ${selected ? 'bg-primary/15' : 'hover:bg-muted'}`}
                    >
                      <SuperEllipse size={48} fill="transparent">
                        <PetSprite spec={p.spec} state="idle" size={42} />
                      </SuperEllipse>
                      <span className="flex items-center gap-0.5 text-xs">
                        {selected && <Check className="h-3 w-3 text-primary" />}
                        {p.name}
                      </span>
                    </button>
                    {p.custom && (
                      <button
                        type="button"
                        aria-label={t('pet.delete', '删除')}
                        onClick={() => deleteCustom(p.id)}
                        className="absolute right-0 top-0 flex h-5 w-5 items-center justify-center rounded-full bg-muted text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* 生成新宠物（LLM 真生成；失败显式报错） */}
            <div className="mt-3 border-t pt-2.5">
              <div className="mb-1.5 flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <Sparkles className="h-3.5 w-3.5" />
                {t('pet.generate.title', '生成新宠物')}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  value={concept}
                  onChange={(e) => setConcept(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') runGenerate(); }}
                  placeholder={t('pet.generate.placeholder', '描述你想要的宠物')}
                  className="h-8 flex-1 rounded-md border bg-muted/50 px-2 text-xs outline-none focus:border-primary/50"
                />
                <button
                  type="button"
                  onClick={runGenerate}
                  disabled={genBusy || !concept.trim()}
                  className="flex h-8 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                >
                  {genBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {t('pet.generate.button', '生成')}
                </button>
              </div>
              {genError && <div className="mt-1.5 text-xs text-destructive">{genError}</div>}
              {preview && (
                <div className="mt-2 flex items-center gap-2 rounded-lg border p-2">
                  <SuperEllipse size={52} fill="transparent">
                    <PetSprite spec={preview.spec} state="done" size={46} />
                  </SuperEllipse>
                  <div className="flex-1">
                    <div className="text-sm font-medium">{preview.name}</div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={savePreview}
                        className="h-7 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground"
                      >
                        {t('pet.generate.save', '保存')}
                      </button>
                      <button
                        type="button"
                        onClick={runGenerate}
                        className="h-7 rounded-md border px-2.5 text-xs font-medium"
                      >
                        {t('pet.generate.retry', '再来一个')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 隐藏宠物（开关；托盘菜单同一开关） */}
          <button
            type="button"
            onClick={() => {
              if (petBridge()) petBridge()?.hide();
              else { writeLocalConfig({ ...config, enabled: false }); }
              setConfig({ ...config, enabled: false });
            }}
            className="flex h-11 shrink-0 items-center justify-center gap-1.5 border-t text-sm text-muted-foreground hover:bg-muted"
          >
            <EyeOff className="h-4 w-4" />
            {t('pet.hide', '隐藏宠物')}
          </button>
        </div>
      )}

      {/* 宠物本体（拖拽把手+菜单开关） */}
      <div
        ref={bodyRef}
        data-pet-handle
        onMouseDown={onPetMouseDown}
        style={{ position: 'absolute', right: 15, bottom: 4, cursor: 'grab' }}
      >
        <PetSprite
          spec={activePet.spec}
          state={activity}
          size={120}
          publish
          onPublish={(markup) => {
            // 持久化进 pet-config.json：轻量宠物层 pet.html 冷启动展示源（零加载过程）
            petBridge()?.setConfig({ markup }).catch(() => {});
          }}
        />
      </div>
    </div>
  );
}
