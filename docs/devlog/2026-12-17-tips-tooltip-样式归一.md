# 2026-12-17 Tips/Tooltip 全站样式归一（唯一 .om-tip 标准）

## 用户令（原话钉死）

- 「你看看 tips 的样式你都没有统一，应该以好看的 tips 样式为标准啊」
- 「刚才压缩线那个挺好看的，旁边清空输入的 tips 样式是最难看的……你可以统一一个样式，这样即使后面需要更改也可以一次性全部调整」

拍板：①标准=压缩线（ContextRing）那款 tooltip；②最难看反面教材=清空输入按钮 tips（原生 title）；③单一共享 tooltip 组件/类，改一处全站生效。

## 唯一定义处（改这里=全站生效）

- **样式类**：`src/app/globals.css` 的 `.om-tip / .om-tip-arrow / --tip-*` 令牌块（bg=--color-card、fg=--color-foreground、border=--color-border、radius=--radius-lg 12、shadow-lg、12px 字、8/12 内边距、菱形箭头、200ms standard 线微滑入）。openface `src/styles.css` 末尾同名规则镜像（真源=本块，禁漂移）。
- **组件**：`packages/openface/src/components/tip.tsx`（`Tip`：悬停 250ms/聚焦/点按切换、空间不足翻面、asChild 零 DOM 注入；`TipBubble`/`placeTip` 公用件）。`TitleTips`（`title-tips.tsx`）=原生 title 提示整类归一适配器（悬停时 title 属性挪进 `data-om-title-tip`，原生 OS 提示不再出现），挂 `src/app/layout.tsx` 全站唯一实例。
- **图表**：`packages/openface/src/charts/tip-style.ts` 的 `CHART_TIP`（取值全走 --tip-* 令牌），所有 ECharts tooltip 只准 spread。

## 盘库（改前真机采证，:3000 admin JWT）

7 族各写各的样式：

| 族 | 改前样式 | 归一后 |
| --- | --- | --- |
| ContextRing 压缩线 tooltip | 自造 portal：bg-card/border/rounded-lg/shadow-lg/菱形箭头（=拍板标准） | `Tip`（标准源） |
| 清空输入 + ChatToolButton 全家（表情/收藏/文件/✨/发送键设置等 15 处） | 原生 `title`（OS 丑提示，最难看） | `Tip` 内建（title 文案即内容） |
| shadcn radix ui/tooltip（sidebar 用） | bg-foreground 药丸 + 方箭头 | **文件删除**，sidebar 改用 `Tip` |
| chat-timeline 悬停预览 | 自造 bg-card/px-2.5 py-1.5/max-w-260 | `.om-tip` |
| 原生 title= 全站 726 处 | OS 提示 | `TitleTips` → `.om-tip` |
| ECharts tooltip 4 套硬编码（echarts-theme rgba(15,23,42,.95)、provider 重复一份、evolution rgba(15,20,30,.95)、evolution-timeline #1a1f2e）+ openface 图表未设默认白泡 | 各写各的 | `CHART_TIP` ×10 配置点 |
| CodeMirror .cm-tooltip | popover 色 | `--tip-*` 令牌 |

## 实测证据（新构建真机回测，CDP 悬停+DOM 计算值）

- 清空输入：`.om-tip` 悬停气泡=bg rgb(47,49,64) / fg rgb(248,248,242) / border rgb(68,71,90) / radius 12px / shadow-lg / 12px / pad 8 12 / 菱形箭头 / 动效 om-tip-in-top 200ms——与改前 ContextRing 标准逐值相同（新旧同款）。
- ContextRing：`om-tip` 同款气泡，文案「35.3K / 131.1K（27% · 压缩线 98.3K）」不变。
- TitleTips：悬停 `title="System Health"` 按钮 → 同款 `.om-tip`（自动翻面 side=bottom，`data-om-title-tip` 暂存 title、离开归还）。
- ECharts（/dashboard 实例）：tooltip 计算值=同款 bg/border/radius 12/12px/同 shadow。
- 主题呼吸：dark=rgb(47,49,64)、切 .theme-light=rgb(250,250,250)/fg #18181b——随主题令牌。
- 16 主题对比度 AA：--color-foreground on --color-card 逐主题计算，最差 6.57:1（cream-mocha-light）全部 ≥4.5 PASS。
- `npx tsc --noEmit` = 0 错误；`next build` = BUILD_OK（stop→build→start 停服构建链）；openmate-web `active`，:3000 HTTP 200。

## 清垃圾

- 删 `src/components/ui/tooltip.tsx`（shadcn 深色药丸自造样式，仅 sidebar 引用）。
- 删 context-ring 自造 portal/箭头/定位代码（~40 行）、chat-timeline 自造浮层样式串、echarts 4 套硬编码配色、codemirror popover 提示色。
- ChatToolButton 原生 `title` 属性移除（防双提示），aria-label 保留。

## 边界待办

- `packages/openface` package.json 的 `./charts` 子路径导出无 dist 产物（改动前即如此）；本次消费方统一走根导出 `@opensoulmate/openface`。若要修子路径需给 tsup 加 charts 入口。
- `@radix-ui/react-tooltip` 依赖已无代码引用（随 ui/tooltip.tsx 删除），可下次 `pnpm install` 清理依赖。
- 样式镜像纪律：改 `.om-tip` 必须同步 openface `src/styles.css` 镜像块。
