/**
 * CHART_TIP —— ECharts tooltip 全站统一标准，唯一定义处（2026-12-17 样式归一）。
 *
 * 视觉同 .om-tip 气泡（用户拍板基准=ContextRing 压缩线 tooltip）：取值全部走
 * globals.css 的 --tip-* 令牌（bg=card / border / radius 12 / shadow-lg / 12px 字），
 * 主题切换/改令牌=图表 tooltip 与 DOM 气泡同步变。所有图表 tooltip 只准
 * `tooltip: { trigger, ...CHART_TIP }`，禁任何页面硬编码 backgroundColor/borderColor。
 */
export const CHART_TIP = {
  backgroundColor: 'var(--tip-bg)',
  borderColor: 'var(--tip-border)',
  borderWidth: 1,
  padding: [8, 12] as [number, number],
  textStyle: {
    color: 'var(--tip-fg)',
    fontSize: 12,
    lineHeight: 16,
  },
  extraCssText:
    'border-radius: var(--tip-radius, 12px); box-shadow: var(--tip-shadow); backdrop-filter: none;',
};
