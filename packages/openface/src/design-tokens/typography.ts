/**
 * 字阶 token——openface 换皮引擎（design-spec v3.6 拍板④）：参数化，默认表=示例皮。
 * 工艺条款（v3.6 拍板②③）已落进示例表：
 *  - ③ 11px 封底：caption 10px 废除并入 11px，7/8/9px 禁。
 *  - ② 字重=暗底上移一档+全站统一+禁随手加粗：body 400→500、caption 400→500、标题统一 600（禁 700 随手加粗）。
 */

export interface TypeToken {
  size: number;
  weight: number;
  family: string;
}

export type TypeScale = Record<'h1' | 'h2' | 'h3' | 'body' | 'caption', TypeToken>;

/** 示例字阶（默认）：v3.6 工艺条款对齐；产品可 makeTypography() 传自家字阶 */
export const EXAMPLE_TYPOGRAPHY: TypeScale = {
  h1: { size: 20, weight: 600, family: 'system-ui' },
  h2: { size: 16, weight: 600, family: 'system-ui' },
  h3: { size: 14, weight: 600, family: 'system-ui' },
  body: { size: 12, weight: 500, family: 'system-ui' },
  caption: { size: 11, weight: 500, family: 'system-ui' },
};

/** 活动字阶（默认=示例） */
export const typography: TypeScale = { ...EXAMPLE_TYPOGRAPHY };

/** 换皮入口：产品侧注入自家字阶（部分覆写亦可） */
export function applyTypography(scale: Partial<TypeScale>): void {
  for (const k of Object.keys(scale) as (keyof TypeScale)[]) {
    if (scale[k]) typography[k] = { ...typography[k], ...scale[k] };
  }
}

export function makeTypography(scale: Partial<TypeScale> = {}): TypeScale {
  return { ...EXAMPLE_TYPOGRAPHY, ...scale };
}

export type TypographyToken = keyof TypeScale;
