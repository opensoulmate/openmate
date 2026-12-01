# OpenFace 设计规则（导读）

> 本文是 **openmate/docs/design-spec.md（v3.4，唯一设计标准）** 的执行导读：把散在规范里的
> 硬规则按「openface 一份实现」的落点组织，数值一律引用 design-spec 真值（章节号即出处），
> **不新造数**。冲突时以 design-spec.md 为准；28-UI 规范（docs/specs/28-UI-v2.0）为工程附册。
> 实现落点全部在本包：`styles/themes.css`（主题变量块）、`src/styles.css`（token @theme）、
> `components/super-ellipse.tsx`（超椭圆）、`components/*`（组件）。

## 1. 色彩：Dracula 固定皮，角色制（design-spec §一）

- **锁死单一色板**：不引入 M3 tonal 自动取色、苹果动态色、小米多彩渐变、第二套色板（§一开篇 / §八.4）。
- 角色表（dark 真值，§1.1）：primary `#bd93f9` / secondary `#6272a4` / accent `#ff79c6` /
  success `#50fa7b` / warning `#f1fa8c` / error `#ff5555` / info `#8be9fd` /
  background `#282a36` / foreground `#f8f8f2`。
- **主强调色 1 个 + 语义色 ≤4 个**（§1.1 / §八.8）：语义状态只用 success/warning/error/info，禁增。
- muted-foreground = ≥4.5:1 派生灰，**禁 40% 透明度替代**（§1.1 / §八.3）。

## 2. 分层：surface 五层，层级只靠颜色（design-spec §1.2 / §八.9）

- 同色相 **±8~15 明度阶梯**（§1.2 开篇）：surface `#282a36` → container-low `#2b2d39` →
  container `#2f3140` → container-high `#373a49` → container-highest `#44475a`。
- **底色非纯黑纯白**（§1.2 色值即证：#282a36/#f8f8f2 系）；亮色由 Dracula 色相整体明度偏移派生（§1.4）。
- **禁磨砂承担分层职责**（§八.9）：玻璃（§四 glass-low/mid/high）只是镶边装饰层；内容区永远实色（§4.2）。

## 3. 状态层与对比度（design-spec §1.3 / §八.3）

- hover 8% / pressed 12% / focus 12%；focus 环 = primary 2px offset 2（§1.3；实现 `:focus-visible`，src/styles.css）。
- 叠加色判定：底色亮度 <50% 叠白、≥50% 叠黑（§1.3 硬规则）。
- **一切可读文本 ≥4.5:1（WCAG AA）**（§八.3）；用户/AI 气泡不同色系，accent 做背景时内文必须 ≥4.5:1（§七 消息气泡行）。

## 4. 形状：唯一阶梯 + squircle 特殊件（design-spec §三）

- 组件圆角只许 **4 / 8 / 12 / 16 / 28 / full**（§3.1），禁随手圆角值（§八.5）。
- **超椭圆 = 全局设计语言特殊件**（§3.2）：`components/super-ellipse.tsx`（n=3，|x/a|³+|y/b|³=1）一份封装，
  白名单=头像/logo/主 CTA/大卡外框；**禁**用于 chips/输入框/下拉/普通按钮（§3.2 / §八.2）。
- 图标类容器圆角 = 尺寸 1/4（§3.3，小米规则）。

## 5. 字体与字阶（design-spec §二）

- 字体栈：Noto Sans SC（中文）+ Inter（拉丁/数字）+ JetBrains Mono（代码/等宽数字，tabular-nums）；禁新字体（§2.1 / §八.8）。
- 唯一字阶 = M3 五级 15 样式（§2.2 表）；**桌面锚定小端**：菜单 12/导航 14/正文 14-16/标题 16 封顶/数据 ≤20，22px+ 禁入软件 UI（§头 v3.4 裁决）。
- emphasized 变体白名单仅两处：页面 headline 主标题、主 CTA 文案（§2.2）。

## 6. 动效与布局（design-spec §五 / §六）

- 三线缓动：emphasized/standard/accelerate，时长 300-500 / 200-300 / 150-200ms（§五表）；
  Expressive 弹簧白名单仅：核心 CTA 按压、空状态引导、FAB 形变（§五）。
- 网格 4/8、页边距 16、命中区 鼠标 32px/触屏 44pt（透明 padding 扩展，禁放大视觉件）（§六）。
- reduced-motion 全局收敛（§五；实现 src/styles.css）。

## 7. 图标（design-spec §十）

- 统一 **Lucide**，禁第二套图标库（品牌 logo 除外）；尺寸阶梯 `--icon-xs 12 / sm 14 / md 16 / lg 20 / xl 24`；
  线宽默认 2、≤14px 用 1.5（§十）。

## 8. 一个软件一个 logo（design-spec §八.8）

- 品牌资产唯一实现：`assets/app-icon-512.png`（真源 ~/openmate/public 同哈希），AppShell 默认
  36×36 超椭圆 logo 即此资产（`components/brand.ts` data URI 内嵌）；消费方非必要不覆盖，**禁两色 logo**。

## 9. Token 总表落点（design-spec 附录 A）

- 形状/状态/缓动/阴影/表面/材质/图标/字阶 token 全量在 `src/styles.css` 的 `@theme`
  （真源 globals.css @theme 逐字复制）；主题变量块（15 主题）在 `styles/themes.css`。
- **Tailwind v4 坑**（附录 B）：令牌唯一入口 = @theme，改令牌后必须 getComputedStyle 断言实值。

## 10. 走查（design-spec §九 checklist 摘录）

字级落 15 级表 / 圆角落阶梯 / 分层只靠 surface 色差 / 文本对比 ≥4.5:1 / 磨砂只在白名单 /
状态层 8/12/12 + focus 环齐 / 动效三线内 / 用户-AI 气泡不同色系·语义色 ≤4 / 数字 tabular-nums / 命中区 ≥32px。
