/**
 * OpenMate × openface 换皮引擎——产品侧皮值注入（design-spec v3.6 拍板④）。
 *
 * openface 的 design-tokens 默认皮=示例皮（零业务含义）；本模块=OpenMate 的真源皮值：
 * **Dracula 皮**（与 src/app/globals.css @theme 角色表逐字一致，12 主题之默认暗色）。
 * 消费端（图表等 openface 组件）只需 `import { colors } from '@opensoulmate/openface'`，
 * 本模块 import 一次即完成换皮。
 */
import { applySkin, applyTypography, type ColorSkin } from '@opensoulmate/openface';

/** Dracula 皮（角色制，取值真源=globals.css @theme，改色先改真源再同步此处） */
export const DRACULA_SKIN: ColorSkin = {
  background: '#282a36',
  foreground: '#f8f8f2',
  card: '#2f3140',
  cardForeground: '#f8f8f2',
  primary: '#bd93f9',
  border: '#44475a',
  borderHover: '#5f6471', // 描边亮档（border 向 foreground 15% 派生）
  muted: '#373a49',
  mutedForeground: '#bebebd', // v3.6 墨阶 72% 实色（≥4.5:1）
  success: '#50fa7b',
  warning: '#e0af68',
  error: '#ff5555',
  info: '#8be9fd',
};

/** 字阶（v3.6 拍板②③：11px 封底、暗底字重上移一档 body 500/标题 600、禁随手加粗） */
applySkin(DRACULA_SKIN);
applyTypography({
  h1: { size: 20, weight: 600, family: 'system-ui' },
  h2: { size: 16, weight: 600, family: 'system-ui' },
  h3: { size: 14, weight: 600, family: 'system-ui' },
  body: { size: 12, weight: 500, family: 'system-ui' },
  caption: { size: 11, weight: 500, family: 'system-ui' },
});
