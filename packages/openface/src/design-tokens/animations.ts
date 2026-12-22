export const barHeight = {
  topbar: 48,
  bottombar: 48,
  sidebar: 48,
  header: 48,
} as const;

/**
 * 动效 token——v3.6 拍板⑧「两曲线单轨」（design-spec §五）：
 *  - EASE_SPRING（Expressive 弹簧，350ms）：白名单仅 弹窗/抽屉/导航 三处；
 *  - EASE_FAST（无回弹快曲线，200ms）：高频小件（hover/按压/展开折叠/Tab/输入反馈）。
 * 禁 ease-in-out / ease-out / ease-in 野曲线（旧值已废）。
 */
export const EASE_SPRING = 'cubic-bezier(0.42, 1.67, 0.21, 0.90)';
export const EASE_FAST = 'cubic-bezier(0.34, 0.80, 0.34, 1.00)';
export const DURATION_SPRING = 350;
export const DURATION_FAST = 200;

export const animations = {
  fadeIn: { duration: DURATION_FAST, easing: EASE_FAST },
  fadeOut: { duration: DURATION_FAST, easing: EASE_FAST },
  slideIn: { duration: DURATION_SPRING, easing: EASE_SPRING },
  slideOut: { duration: DURATION_FAST, easing: EASE_FAST },
  scale: { duration: DURATION_FAST, easing: EASE_FAST },
} as const;

export type BarHeightToken = keyof typeof barHeight;
export type AnimationToken = keyof typeof animations;
