/**
 * 色彩 token——openface 换皮引擎（design-spec v3.6 拍板④）：
 * token 全参数化，默认皮=**示例皮**（EXAMPLE_SKIN，零业务含义，仅供样板/测试）。
 * 产品侧必须显式 `applySkin(自家皮值)` 注入真源：OpenMate=Dracula 皮（src/lib/openface-skin.ts）。
 * 取色纪律：只写角色，禁组件里写色值字面量（design-spec §一/§八）。
 */

/** 皮值形状（角色制）：一张皮=一组角色值，三端同引擎换皮 */
export interface ColorSkin {
  border: string;
  borderHover: string;
  primary: string;
  success: string;
  warning: string;
  error: string;
  info: string;
  background: string;
  foreground: string;
  muted: string;
  mutedForeground: string;
  card: string;
  cardForeground: string;
}

/** 示例皮（默认）：zinc/violet 样板值——仅示例，产品禁直接消费 */
export const EXAMPLE_SKIN: ColorSkin = {
  border: '#27272a',
  borderHover: '#3f3f46',
  primary: '#7c3aed',
  success: '#22c55e',
  warning: '#f59e0b',
  error: '#ef4444',
  info: '#3b82f6',
  background: '#09090b',
  foreground: '#fafafa',
  muted: '#27272a',
  mutedForeground: '#a1a1aa',
  card: '#0a0a0a',
  cardForeground: '#fafafa',
};

/** 活动皮（默认=示例皮；applySkin 注入产品皮后全包联动） */
export const colors: ColorSkin = { ...EXAMPLE_SKIN };

/** 换皮入口：产品侧传自家皮值（部分覆写亦可），组件读 `colors` 即联动 */
export function applySkin(skin: Partial<ColorSkin>): void {
  Object.assign(colors, skin);
}

/** 纯函数取皮：给需要显式传参的消费者（图表实例等） */
export function makeColors(skin: Partial<ColorSkin> = {}): ColorSkin {
  return { ...EXAMPLE_SKIN, ...skin };
}

export type ColorToken = keyof ColorSkin;
