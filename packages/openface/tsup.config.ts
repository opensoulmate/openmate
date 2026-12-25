import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/lib/theme.ts', 'src/lib/theme-core.ts', 'src/lib/general-settings.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  // 品牌 logo（assets/app-icon-512.png）以 data URI 内嵌进 dist——消费方零配置同脸
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  // @codemirror/* 必须 external（禁打进 dist）：装饰插件与宿主编辑器必须同一模块实例
  // （Decoration/WidgetType 跨实例 instanceof 会碎），宿主端自带同版本即同源
  external: ['react', 'react-dom', 'next', 'react-i18next', 'echarts', 'zustand', '@codemirror/view', '@codemirror/state'],
});
