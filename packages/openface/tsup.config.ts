import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  // 品牌 logo（assets/app-icon-512.png）以 data URI 内嵌进 dist——消费方零配置同脸
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  external: ['react', 'react-dom', 'next', 'react-i18next', 'echarts', 'zustand'],
});
