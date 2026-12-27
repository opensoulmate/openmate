'use client';
// 桌面宠物形象唯一渲染实现（Hermes 借鉴清单第 8 件）
//
// 参数化 SVG 渲染：内置款与 AI 生成款共用 PetSpec 词表（lib/pet-spec.ts），
// 这里是唯一画法。设计语言=openface 超椭圆（n=3 squircle，genRectPath 同源公式），
// 配色=宠物自带三色（body/belly/accent）+ 全局墨色（眼睛/嘴）。
//
// 状态动画（data-state 驱动，CSS keyframes 在组件内一份实现）：
//   idle    呼吸起伏 + 定时眨眼
//   thinking 头部轻晃 + 头顶思考点
//   working  厩跳 + 摆臂 + 速度线
//   done     跳跃欢呼 + 星星迸发 + 手臂上举
//   error    抖动 + 红闪 + × 眼

import { useEffect, useMemo, useRef } from 'react';
import { genRectPath } from '@/components/ui/super-ellipse';
import { broadcastPetEvent } from '@/lib/pet-sync';
import type { PetActivityState } from '@/lib/pet-activity';
import type { PetSpec } from '@/lib/pet-spec';

const INK = '#282a36';

interface PetSpriteProps {
  spec: PetSpec;
  state: PetActivityState;
  /** 渲染像素宽（viewBox 200×220 等比缩放） */
  size?: number;
  className?: string;
  /** 拖拽/点击把手挂点（事件冒泡由调用方处理） */
  style?: React.CSSProperties;
  /**
   * 自发布渲染 markup（轻量宠物层 pet.html 只展示不渲染，2026-12-26 桌宠去加载过程）：
   * 本体实例（size 120 那只）开；预览小图禁开（防抢发）。
   */
  publish?: boolean;
  /** 发布回调（持久化到 pet-config.json = 冷启动可用） */
  onPublish?: (markup: string) => void;
  /**
   * 3D 渲染模式（2026-12-27 用户令：3D 桌宠加进来，2D 保留）：
   * 本体不发 SVG，发改标记 → 轻量层切 pet3d 引擎（three.js + 机器人骨架）；
   * 本页预览仍画 2D 图（选择列表里的头像就是 2D 形象）。
   */
  render3d?: boolean;
}

/** 3D 桌宠渲染标记（pet-lite 见此标记=boot pet3d 引擎） */
export const ROBOT3D_MARKUP = '<div data-pet3d="robot"></div>';

export function PetSprite({ spec, state, size = 120, className, style, publish, onPublish, render3d }: PetSpriteProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const bodyD = useMemo(() => genRectPath(118, 110), []);
  const bellyD = useMemo(() => genRectPath(64, 58), []);
  const { kind, ears, eyes, mouth, accessory, colors } = spec;
  const doneState = state === 'done';
  const errState = state === 'error';

  // 眼睛（状态可覆盖基础形：done=眯眯笑眼、error=× 眼、thinking=瞳孔上飘）
  const renderEye = (cx: number, cy: number, mirror: number) => {
    if (errState) {
      return (
        <g stroke={INK} strokeWidth={5} strokeLinecap="round">
          <line x1={cx - 9} y1={cy - 9} x2={cx + 9} y2={cy + 9} />
          <line x1={cx + 9} y1={cy - 9} x2={cx - 9} y2={cy + 9} />
        </g>
      );
    }
    if (doneState) {
      return <path d={`M ${cx - 11} ${cy + 3} Q ${cx} ${cy - 9} ${cx + 11} ${cy + 3}`} stroke={INK} strokeWidth={5} fill="none" strokeLinecap="round" />;
    }
    const glanceY = state === 'thinking' ? -4 : 0;
    switch (eyes) {
      case 'dot':
        return <circle cx={cx} cy={cy + glanceY} r={6} fill={INK} />;
      case 'happy':
        return <path d={`M ${cx - 11} ${cy + 3} Q ${cx} ${cy - 9} ${cx + 11} ${cy + 3}`} stroke={INK} strokeWidth={5} fill="none" strokeLinecap="round" />;
      case 'sleepy':
        return (
          <g>
            <circle cx={cx} cy={cy + glanceY} r={8} fill={INK} />
            <path d={`M ${cx - 11} ${cy - 4 + glanceY} L ${cx + 11} ${cy - 4 + glanceY}`} stroke={colors.body} strokeWidth={9} strokeLinecap="round" />
          </g>
        );
      case 'star':
        return (
          <path
            d={`M ${cx} ${cy - 12} L ${cx + 3.5} ${cy - 3.5} L ${cx + 12} ${cy} L ${cx + 3.5} ${cy + 3.5} L ${cx} ${cy + 12} L ${cx - 3.5} ${cy + 3.5} L ${cx - 12} ${cy} L ${cx - 3.5} ${cy - 3.5} Z`}
            fill={INK}
          />
        );
      case 'round':
      default:
        return (
          <g>
            <circle cx={cx} cy={cy} r={13} fill="#f8f8f2" />
            <circle cx={cx + glanceY * 0.6} cy={cy + glanceY} r={6.5} fill={INK} />
            <circle cx={cx + 4.5} cy={cy - 5 + glanceY} r={2.6} fill="#f8f8f2" />
          </g>
        );
    }
  };

  const renderMouth = () => {
    if (errState) {
      return <path d="M 88 154 Q 94 148 100 154 Q 106 160 112 154" stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />;
    }
    if (doneState) {
      return <path d="M 86 146 Q 100 166 114 146 Z" fill={INK} />;
    }
    switch (mouth) {
      case 'o':
        return <ellipse cx={100} cy={151} rx={6} ry={7.5} fill={INK} />;
      case 'cat':
        return <path d="M 87 147 Q 93.5 155 100 147 Q 106.5 155 113 147" stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />;
      case 'flat':
        return <path d="M 90 151 L 110 151" stroke={INK} strokeWidth={4} strokeLinecap="round" />;
      case 'smile':
      default:
        return <path d="M 86 147 Q 100 160 114 147" stroke={INK} strokeWidth={4.5} fill="none" strokeLinecap="round" />;
    }
  };

  const renderEars = () => {
    switch (ears) {
      case 'round':
        return (
          <g>
            <circle cx={60} cy={82} r={17} fill={colors.body} />
            <circle cx={140} cy={82} r={17} fill={colors.body} />
            <circle cx={60} cy={82} r={8} fill={colors.accent} opacity={0.5} />
            <circle cx={140} cy={82} r={8} fill={colors.accent} opacity={0.5} />
          </g>
        );
      case 'pointy':
        return (
          <g strokeLinejoin="round">
            <path d="M 50 96 L 58 54 L 88 78 Z" fill={colors.body} />
            <path d="M 150 96 L 142 54 L 112 78 Z" fill={colors.body} />
            <path d="M 57 88 L 62 64 L 80 80 Z" fill={colors.accent} opacity={0.55} />
            <path d="M 143 88 L 138 64 L 120 80 Z" fill={colors.accent} opacity={0.55} />
          </g>
        );
      case 'leaf':
        return (
          <g>
            <path d="M 66 84 C 48 66 52 42 64 34 C 76 44 78 68 66 84 Z" fill={colors.accent} />
            <path d="M 134 84 C 152 66 148 42 136 34 C 124 44 122 68 134 84 Z" fill={colors.accent} />
          </g>
        );
      case 'antenna':
        return (
          <g>
            <path d="M 100 88 L 100 58" stroke={INK} strokeWidth={5} strokeLinecap="round" />
            <circle cx={100} cy={52} r={9} fill={colors.accent} />
          </g>
        );
      case 'long':
        return (
          <g>
            <rect x={66} y={30} width={25} height={62} rx={12.5} fill={colors.body} transform="rotate(-7 78 61)" />
            <rect x={109} y={30} width={25} height={62} rx={12.5} fill={colors.body} transform="rotate(7 121 61)" />
            <rect x={72} y={40} width={12} height={42} rx={6} fill={colors.accent} opacity={0.45} transform="rotate(-7 78 61)" />
            <rect x={115} y={40} width={12} height={42} rx={6} fill={colors.accent} opacity={0.45} transform="rotate(7 121 61)" />
          </g>
        );
      case 'none':
      default:
        return null;
    }
  };

  const renderAccessory = () => {
    switch (accessory) {
      case 'bow':
        return (
          <g>
            <path d="M 148 82 L 166 70 L 166 94 Z" fill={colors.accent} />
            <path d="M 148 82 L 130 70 L 130 94 Z" fill={colors.accent} />
            <circle cx={148} cy={82} r={6} fill={INK} opacity={0.85} />
          </g>
        );
      case 'scarf':
        return (
          <g>
            <rect x={52} y={98} width={96} height={17} rx={8.5} fill={colors.accent} />
            <rect x={116} y={110} width={15} height={30} rx={7.5} fill={colors.accent} transform="rotate(14 123 125)" />
          </g>
        );
      case 'glasses':
        return (
          <g stroke={INK} strokeWidth={4} fill="none">
            <circle cx={76} cy={124} r={16} fill="#f8f8f2" fillOpacity={0.18} />
            <circle cx={124} cy={124} r={16} fill="#f8f8f2" fillOpacity={0.18} />
            <path d="M 92 124 L 108 124" />
            <path d="M 60 120 L 46 114" strokeLinecap="round" />
            <path d="M 140 120 L 154 114" strokeLinecap="round" />
          </g>
        );
      case 'cap':
        return (
          <g>
            <path d="M 58 90 A 42 32 0 0 1 142 90 Z" fill={colors.accent} />
            <rect x={112} y={82} width={50} height={11} rx={5.5} fill={INK} opacity={0.8} transform="rotate(-5 137 87)" />
          </g>
        );
      case 'bell':
        return (
          <g>
            <path d="M 88 102 Q 100 94 112 102" stroke={INK} strokeWidth={3.5} fill="none" strokeLinecap="round" />
            <circle cx={100} cy={110} r={9} fill={colors.accent} />
            <path d="M 100 106 L 100 114" stroke={INK} strokeWidth={2.5} strokeLinecap="round" />
          </g>
        );
      case 'none':
      default:
        return null;
    }
  };

  const renderKindExtras = () => {
    switch (kind) {
      case 'cat':
        return (
          <g stroke={INK} strokeWidth={2.5} opacity={0.55} strokeLinecap="round">
            <path d="M 44 132 L 22 126" /><path d="M 44 140 L 22 142" />
            <path d="M 156 132 L 178 126" /><path d="M 156 140 L 178 142" />
          </g>
        );
      case 'robot':
        return (
          <g>
            <path d="M 56 106 L 144 106" stroke={INK} strokeWidth={2.5} opacity={0.35} strokeLinecap="round" />
            <circle cx={48} cy={132} r={7} fill={colors.accent} />
            <circle cx={152} cy={132} r={7} fill={colors.accent} />
          </g>
        );
      case 'ghost':
        return (
          <g fill={colors.body}>
            <circle cx={74} cy={192} r={13} />
            <circle cx={100} cy={194} r={13} />
            <circle cx={126} cy={192} r={13} />
            <rect x={74} y={180} width={52} height={14} />
          </g>
        );
      case 'sprout':
        return (
          <g opacity={0.8}>
            <circle cx={82} cy={172} r={3.5} fill={colors.accent} />
            <circle cx={100} cy={180} r={3.5} fill={colors.accent} />
            <circle cx={118} cy={172} r={3.5} fill={colors.accent} />
          </g>
        );
      default:
        return null;
    }
  };

  // 自发布（轻量宠物层展示源）：把渲染产物（<style>+<svg> 一体）广播出去并可持久化。
  // 依赖串化 spec 防对象引用抖动误发。
  const specKey = JSON.stringify(spec);
  useEffect(() => {
    if (!publish) return;
    // 3D 款：标记+内嵌 2D 兜底形象（WebGL 起不来的环境仍有形象，3D 成功后引擎自清）
    const markup = render3d
      ? `<div data-pet3d="robot">${wrapRef.current?.innerHTML || ''}</div>`
      : (wrapRef.current?.innerHTML || '');
    if (!markup) return;
    broadcastPetEvent({ t: 'sprite-markup', markup });
    onPublish?.(markup);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publish, specKey, size, render3d]);

  return (
    <div ref={wrapRef} className={className} style={{ width: size, height: (size * 220) / 200, position: 'relative', ...style }}>
      <style>{SPRITE_CSS}</style>
      <svg
        className="om-pet-svg"
        data-state={state}
        viewBox="0 0 200 220"
        width={size}
        height={(size * 220) / 200}
        style={{ display: 'block', overflow: 'visible' }}
        aria-hidden="true"
      >
        {/* 软接触阴影（随弹跳缩放） */}
        <ellipse className="om-pet-shadow" cx={100} cy={206} rx={44} ry={8} fill="#000" opacity={0.18} />

        <g className="om-pet-creature">
          {renderEars()}

          {/* 身体=超椭圆（openface n=3 squircle） */}
          <g transform="translate(41 88)">
            <path d={bodyD} fill={colors.body} />
          </g>
          {/* 肚皮 */}
          <g transform="translate(68 131)">
            <path d={bellyD} fill={colors.belly} opacity={0.9} />
          </g>

          {/* 手臂（done 时上举） */}
          <ellipse className="om-pet-arm om-pet-arm-l" cx={44} cy={152} rx={11} ry={17} fill={colors.body} />
          <ellipse className="om-pet-arm om-pet-arm-r" cx={156} cy={152} rx={11} ry={17} fill={colors.body} />
          {/* 脚 */}
          <ellipse cx={78} cy={196} rx={14} ry={8} fill={colors.body} />
          <ellipse cx={122} cy={196} rx={14} ry={8} fill={colors.body} />

          {renderKindExtras()}

          {/* 腮红 */}
          <ellipse cx={62} cy={143} rx={10} ry={6} fill={colors.accent} opacity={0.35} />
          <ellipse cx={138} cy={143} rx={10} ry={6} fill={colors.accent} opacity={0.35} />

          {/* 眨眼帘（idle 动画） */}
          <g className="om-pet-lids">
            <rect x={62} y={110} width={28} height={28} rx={12} fill={colors.body} />
            <rect x={110} y={110} width={28} height={28} rx={12} fill={colors.body} />
          </g>

          {/* 说话层钩子（2026-12-26 数字人化）：嘴型/表情由轻量层按音频驱动 */}
          <g className="om-pet-eyes">
            {renderEye(76, 124, -1)}
            {renderEye(124, 124, 1)}
            {/* 工作态=眉头压低 */}
            {state === 'working' && (
              <g stroke={INK} strokeWidth={4} strokeLinecap="round">
                <path d="M 65 105 L 87 110" />
                <path d="M 135 105 L 113 110" />
              </g>
            )}
          </g>
          <g className="om-pet-mouth">{renderMouth()}</g>
          {renderAccessory()}

          {/* error 红闪 */}
          {errState && <rect className="om-pet-flash" x={41} y={88} width={118} height={110} rx={28} fill="#ff5555" opacity={0.22} />}
        </g>

        {/* thinking：头顶思考点 */}
        {state === 'thinking' && (
          <g className="om-pet-dots">
            <circle className="om-pet-dot om-pet-dot-1" cx={76} cy={44} r={6} fill={colors.accent} />
            <circle className="om-pet-dot om-pet-dot-2" cx={100} cy={36} r={6} fill={colors.accent} />
            <circle className="om-pet-dot om-pet-dot-3" cx={124} cy={44} r={6} fill={colors.accent} />
          </g>
        )}

        {/* working：速度线 */}
        {state === 'working' && (
          <g className="om-pet-arcs" stroke={colors.accent} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.85}>
            <path d="M 22 130 Q 12 146 22 162" />
            <path d="M 178 130 Q 188 146 178 162" />
          </g>
        )}

        {/* done：星星迸发 */}
        {doneState && (
          <g className="om-pet-stars" fill={colors.accent}>
            <path className="om-pet-star om-pet-star-1" d="M 40 70 l 4 9 9 4 -9 4 -4 9 -4 -9 -9 -4 9 -4 Z" />
            <path className="om-pet-star om-pet-star-2" d="M 160 70 l 4 9 9 4 -9 4 -4 9 -4 -9 -9 -4 9 -4 Z" />
            <path className="om-pet-star om-pet-star-3" d="M 28 130 l 3.5 8 8 3.5 -8 3.5 -3.5 8 -3.5 -8 -8 -3.5 8 -3.5 Z" />
            <path className="om-pet-star om-pet-star-4" d="M 172 130 l 3.5 8 8 3.5 -8 3.5 -3.5 8 -3.5 -8 -8 -3.5 8 -3.5 Z" />
            <path className="om-pet-star om-pet-star-5" d="M 100 22 l 4 9 9 4 -9 4 -4 9 -4 -9 -9 -4 9 -4 Z" />
          </g>
        )}
      </svg>
    </div>
  );
}

// 状态动画一份实现（组件内 <style>，类名 om-pet-* 前缀防全站污染）
const SPRITE_CSS = `
.om-pet-svg { transform-box: fill-box; }
.om-pet-creature, .om-pet-arm, .om-pet-shadow, .om-pet-lids, .om-pet-dot, .om-pet-star, .om-pet-arcs, .om-pet-flash {
  transform-box: fill-box; transform-origin: center;
}
.om-pet-svg[data-state="idle"] .om-pet-creature { animation: omPetBreathe 3.6s ease-in-out infinite; }
.om-pet-svg[data-state="idle"] .om-pet-lids { animation: omPetBlink 5.2s ease-in-out infinite; }
.om-pet-svg[data-state="idle"] .om-pet-shadow { animation: omPetShadowBreathe 3.6s ease-in-out infinite; }
.om-pet-svg[data-state="thinking"] .om-pet-creature { animation: omPetTilt 1.9s ease-in-out infinite; }
.om-pet-svg[data-state="thinking"] .om-pet-dot { animation: omPetDot 1.2s ease-in-out infinite; }
.om-pet-svg[data-state="thinking"] .om-pet-dot-2 { animation-delay: 0.18s; }
.om-pet-svg[data-state="thinking"] .om-pet-dot-3 { animation-delay: 0.36s; }
.om-pet-svg[data-state="working"] .om-pet-creature { animation: omPetBounce 0.55s ease-in-out infinite; }
.om-pet-svg[data-state="working"] .om-pet-shadow { animation: omPetShadowBounce 0.55s ease-in-out infinite; }
.om-pet-svg[data-state="working"] .om-pet-arcs { animation: omPetArcPulse 0.55s ease-in-out infinite; }
.om-pet-svg[data-state="done"] .om-pet-creature { animation: omPetJump 0.68s ease-out 2; }
.om-pet-svg[data-state="done"] .om-pet-arm-l { transform: rotate(-42deg) translate(-4px, -12px); }
.om-pet-svg[data-state="done"] .om-pet-arm-r { transform: rotate(42deg) translate(4px, -12px); }
.om-pet-svg[data-state="done"] .om-pet-star { animation: omPetStar 0.9s ease-out both; }
.om-pet-svg[data-state="done"] .om-pet-star-2 { animation-delay: 0.08s; }
.om-pet-svg[data-state="done"] .om-pet-star-3 { animation-delay: 0.16s; }
.om-pet-svg[data-state="done"] .om-pet-star-4 { animation-delay: 0.24s; }
.om-pet-svg[data-state="done"] .om-pet-star-5 { animation-delay: 0.32s; }
.om-pet-svg[data-state="error"] .om-pet-creature { animation: omPetShake 0.15s linear infinite; }
.om-pet-svg[data-state="error"] .om-pet-flash { animation: omPetFlash 0.8s ease-in-out infinite; }
@keyframes omPetBreathe {
  0%, 100% { transform: scaleY(1) translateY(0); }
  50% { transform: scaleY(0.972) translateY(2px); }
}
@keyframes omPetShadowBreathe {
  0%, 100% { transform: scaleX(1); }
  50% { transform: scaleX(0.94); }
}
@keyframes omPetBlink {
  0%, 91%, 100% { opacity: 0; }
  94%, 97% { opacity: 1; }
}
@keyframes omPetTilt {
  0%, 100% { transform: rotate(-4deg); }
  50% { transform: rotate(4deg); }
}
@keyframes omPetDot {
  0%, 100% { transform: translateY(0); opacity: 0.55; }
  50% { transform: translateY(-7px); opacity: 1; }
}
@keyframes omPetBounce {
  0%, 100% { transform: translateY(0) scaleY(1); }
  35% { transform: translateY(-9px) scaleY(1.03); }
  70% { transform: translateY(0) scaleY(0.96); }
}
@keyframes omPetShadowBounce {
  0%, 100% { transform: scaleX(1); }
  35% { transform: scaleX(0.82); }
}
@keyframes omPetArcPulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}
@keyframes omPetJump {
  0% { transform: translateY(0) scaleY(1); }
  18% { transform: translateY(2px) scaleY(0.9); }
  55% { transform: translateY(-26px) scaleY(1.05); }
  100% { transform: translateY(0) scaleY(1); }
}
@keyframes omPetStar {
  0% { transform: scale(0.2); opacity: 0; }
  45% { transform: scale(1.15); opacity: 1; }
  100% { transform: scale(0.9); opacity: 0; }
}
@keyframes omPetShake {
  0% { transform: translateX(-4px); }
  50% { transform: translateX(4px); }
  100% { transform: translateX(-4px); }
}
@keyframes omPetFlash {
  0%, 100% { opacity: 0.1; }
  50% { opacity: 0.3; }
}
@media (prefers-reduced-motion: reduce) {
  .om-pet-svg * { animation: none !important; }
}
`;
