# OpenMate 设计规范 v3.4（唯一规范）

> v3.4（2026-11-22 用户裁决）：**M3 字阶=梯度菜单按需取用，桌面软件锚定小端**——菜单12/导航14/正文14-16/标题16封顶/数据≤20；22px+ 禁入软件 UI（display 档仅样板页字面量可用）。§二 15 级表=梯度全集，非取用下限。
> v3.3（2026-11-22）：①一级标题裁决 20px（title 带 18/20/22，28+ 仅留 display/数据大字）②实现真源更正：Tailwind v4 不读 tailwind.config.ts，令牌唯一入口=globals.css @theme（类名直连 --radius-slot/--text-slot），附录 B 增补此坑。
> v3.2（2026-11-22）：增补图标系统（Lucide 实况）+ 治理条款（破例流程/版本纪律）+ 亮色与 Squircle 实现钩子。
> v3.1（2026-11-22）：按豆包审阅增补 9 项——亮色派生规则/Squircle 回退/状态层叠加判定/elevation 约束/emphasized 白名单/玻璃饱和度备注/气泡对比/命中区扩展/迁移口径。

> **本文件是 OpenMate/OpenFace 唯一设计标准**。v2、HyperOS4 tokens、多主题旧口径、M3 适配备忘与本文件冲突的，一律以本文件为准。
> 配方：**Apple 的骨 + Google M3 的神经 + Dracula 的皮 + 小米的点缀**。
> 标准本体三册（只装标准，不装项目）：`google-m3-design` / `xiaomi-hyperos-design` / `apple-design` skill。本文件=项目裁决（取舍+数值+禁令）。

## 〇、三源优势归属

| 取自 | 取什么 | 为什么 |
| --- | --- | --- |
| Apple HIG | Squircle 超椭圆（特殊件）、留白秩序（4/8 网格、16 边距、宽松行高）、镶边磨砂哲学（内容实色、镶边材质）、内容优先 | 桌面生产力长时盯屏：克制、安静、高级感 |
| Google M3 | 五级字级 15 样式、圆角阶梯 4/8/12/16/28、surface 分层、状态层 8/12/12、三线缓动、elevation、可走查 token 体系 | 交互纪律与可工程化：前端有章可循、评审有标尺 |
| 小米 HyperOS | 圆角=尺寸 1/4（图标类）、胶囊主 CTA 亲和感、信息密度分层、F/Z 阅读路径、安全区口径、磨砂随底色呼吸 | 亲和力点缀与信息效率方法论 |
| Dracula | 固定色板（#282a36/#f8f8f2/#bd93f9…） | 开发者社区共识暗色，适配代码/日志/Markdown |

## 一、色彩（Dracula 固定皮，角色制）

**锁死**：不引入 M3 tonal 自动取色、苹果动态色、小米多彩渐变、任何第二套色板。一切色彩角色从 Dracula 色板派生。

### 1.1 角色表（当前 dark 主题值）

| 角色 | 值 | 用途 |
| --- | --- | --- |
| primary | #bd93f9 | 主强调、主 CTA、焦点环、链接 |
| secondary | #6272a4 | 次强调、辅助图形 |
| accent | #ff79c6 | 亮点（用户气泡、特殊标记） |
| success / warning / error / info | #50fa7b / #f1fa8c / #ff5555 / #8be9fd | 语义状态（≤4 个语义色） |
| background | #282a36 | 页面底 |
| foreground | #f8f8f2 | 主文字 |
| muted-foreground | ≥4.5:1 派生灰 | 次级文字（**禁 40% 透明度替代**） |
| border | 派生描边 | 分隔 |

### 1.2 surface 五层（分层的唯一手段）

同色相 ±8~15 明度阶梯（Dracula 派生），**层级判断只靠颜色，不靠模糊/阴影**：

| 层 | 值（dark） | 职责 |
| --- | --- | --- |
| surface（页面） | #282a36 | 背景 |
| surface-container-low | #2b2d39 | 代码/日志/表格/输入区 |
| surface-container | #2f3140 | 卡片/列表容器/侧栏 |
| surface-container-high | #373a49 | 选中/激活面板/浮层底 |
| surface-container-highest | #44475a | 弹窗/Sheet/悬浮菜单（Dracula Current Line） |

### 1.3 状态层（叠加于任何表面）

hover 8% / pressed 12% / focus 12%（alpha 值指叠加色透明度），focus 环=primary 2px offset 2。

**叠加色判定（硬规则）**：surface 底色亮度 <50%（暗色）→ 叠加**白色**；≥50%（亮色）→ 叠加**黑色**。

### 1.4 Light 模式派生规则

不维护独立新色板，亮色由 Dracula 色相整体明度偏移派生，**禁引入 M3 tonal、系统动态色、第三方色板**：
- surface 五层保持相同明度差（±8~15），方向反转
- 语义色保持原色相，调明度适配亮底
- muted-foreground 仍算派生实色，**禁透明度当次级文字**
- glass blur 不变；alpha、saturate 可小幅下调
- （实现亮色后回填一套经对比度校验的参考色值表到本节）

## 二、字体与字级（唯一字阶 = M3 五级 15 样式）

### 2.1 字体栈（开源优先）

- 中文正文：**Noto Sans SC**（SIL OFL 开源）；拉丁/数字：**Inter**（OFL）；备选 MiSans（免费商用非开源，换用需拍板）
- 代码/等宽数字：**JetBrains Mono**（OFL）；所有数字 tabular-nums
- **禁引入其他字体**（品牌超椭圆 logo 字除外）

### 2.2 字级表（display/headline/title/body/label × 3 = 15 级）

| 样式 | 字号/行高 | 字重 | 字距 | 用途 |
| --- | --- | --- | --- | --- |
| display-large/medium/small | 57/64 · 45/52 · 36/44 | 400 | -0.25 · 0 · 0 | 空状态/营销位/巨型数据 |
| headline-large/medium/small | 32/40 · 28/36 · 24/32 | 400 | 0 | 页面主标题/区域标题 |
| title-large/medium/small | 22/28 · 16/24 · 14/20 | 500 | 0 · 0.15 · 0.1 | 卡片/面板标题、弹窗标题、表头 |
| body-large/medium/small | 16/24 · 14/20 · 12/16 | 400 | 0.5/0.25/0.4 | 正文/次级正文/辅助文字 |
| label-large/medium/small | 14/20 · 12/16 · 11/16 | 500 | 0.1/0.5/0.5 | 按钮/导航项、标签、极小标签 |

排版节奏（Apple）：段落宽≤72ch、留白宁大勿挤。
**emphasized 变体白名单仅两处**：✅页面 headline 主标题、主 CTA 按钮文案；❌卡片标题/列表标题/tab/标签/次级按钮全部禁用 emphasized。

## 三、形状（唯一阶梯 + 一个特殊 token + 一条比例规则）

### 3.1 唯一组件阶梯（M3）

**4 / 8 / 12 / 16 / 28 / full** —— 禁任何随手圆角值：

| token | 值 | 用途 |
| --- | --- | --- |
| radius-xs | 4 | chips/徽章/小标签 |
| radius-sm | 8 | 按钮/输入框/下拉项 |
| radius-md | 12 | 卡片/列表容器/下拉面板 |
| radius-lg | 16 | 大卡片/FAB/工具面板 |
| radius-xl | 28 | 弹窗/Sheet |
| radius-full | 9999 | 胶囊/圆形头像 |

### 3.2 特殊 token：Squircle 超椭圆（Apple）

`--radius-squircle`（实现：优先 CSS `corner-shape`→降级 SVG mask→**环境不支持自动回退 `var(--radius-lg, 16px)`**；openface 一份封装，全站引用）。
白名单：头像、logo、主 CTA 大按钮、大卡外框。**禁**：chips/输入框/下拉/普通按钮。
> Web 端留意 mask 性能与裁剪溢出（overflow clip 同步），实现后做性能抽查。

### 3.3 比例规则（小米）

图标类容器圆角 = **尺寸 1/4**（48px 图→12px）；此规则仅用于图标/图片小件，组件仍走 3.1 阶梯。

### 3.4 旧值迁移映射（v2 → v3）

| 旧 | 新 | 说明 |
| --- | --- | --- |
| --radius-xs 4 | 4 | 不变 |
| --radius-sm 6 | 8 | 小件升 xs 4 或 sm 8 |
| --radius-md 10 | 8（按钮）/ 12（卡片） | 按角色拆 |
| --radius-nav 8 | 8 | 不变 |
| --radius-bubble 12 | 12 | 不变 |
| --radius-lg 16 | 16（卡片）/ 28（弹窗） | 弹窗升 xl |
| --radius-sheet 20 | 28 | 并入 xl |

**迁移口径**：新组件禁止再写 10px 等旧值；存量组件按上表按角色二选一迁移（按钮→8 / 卡片→12）。

## 四、材质（镶边磨砂 = 装饰层，不参与分层）

### 4.1 玻璃三级（Apple 哲学 + 小米随底色呼吸）

| token | 参数 | 用途 |
| --- | --- | --- |
| glass-low | blur 16 · 白 10% · 描边白 25% · saturate 150 | 顶栏/工具条 |
| glass-mid | blur 24 · 白 20% · 描边白 35% | 侧栏/命令面板/浮层 |
| glass-high | blur 40 · 白 30% · 描边白 45% | 弹窗外框/Sheet/Toast/Tooltip |

> 备注：底层存在高饱和彩色内容时，saturate 可下调至 120，避免镶边染色失真。

### 4.2 铁律

- **内容区（正文/代码/日志/表格/输入区）永远实色 surface**，禁磨砂
- 磨砂只糊最外层表皮；层级判断仍靠 1.2 surface 色栈
- 浮层玻璃随底色取色呼吸（小米），但不引入多彩渐变当主色

## 五、动效（M3 三线 + Expressive 白名单）

| 线 | 曲线 | 时长 | 用途 |
| --- | --- | --- | --- |
| emphasized | cubic-bezier(0.2,0,0,1) | 300-500ms | 滑出/展开/大转场 |
| standard | cubic-bezier(0.2,0,0,1) 减速段 | 200-300ms | 常规过渡 |
| accelerate | cubic-bezier(0.3,0,0.8,0.15) | 150-200ms | 收起/退出 |

- **Expressive 弹簧（overshoot）白名单**：核心 CTA 按压挤压、空状态引导、FAB 形变——仅此三处
- 高频区（表格滚动/输入/Tab 切换/代码折叠）一律无回弹
- 尊重 prefers-reduced-motion（全局收敛）

## 六、布局与间距

- 网格 4/8；页边距 16（桌面）；卡片内距 16-24
- 点击目标：鼠标 32px / 触屏 44pt（视觉可小、命中区必大）；命中区用透明 padding 扩展，**禁放大视觉图形尺寸**
- 安全区：面板边缘 ≥12px，禁内容贴边
- 阅读路径 F/Z 型；信息密度分层：密度服从效率，渐进式表达
- 大屏：Navigation rail/drawer 取代底部条；组件禁拉伸满宽（按钮/输入/弹窗均设最大宽）

## 七、组件映射表

| 组件 | 形状 | 表面 | 状态层 | 动效 | 材质 |
| --- | --- | --- | --- | --- | --- |
| 主 CTA | full 胶囊（小米点缀）或 sm 8 | primary | hover 8/press 12 | Expressive 按压（白名单） | — |
| 次级按钮 | sm 8 | transparent+border | 标准 | standard | — |
| 图标按钮 | sm 8 | transparent | 标准 | standard | — |
| chip/徽章 | xs 4 或 full | surface-high | 标准 | standard | — |
| 输入框 | sm 8 | container-low | focus 环 | standard | — |
| 下拉/菜单 | md 12 | highest | 标准 | emphasized 滑出 | glass-mid 允许 |
| 弹窗 | xl 28 | highest | — | emphasized | glass-high 外框 |
| Sheet | xl 28 | highest | — | emphasized | glass-high |
| 卡片 | md 12/lg 16/squircle 外框 | container | hover 8 | standard | — |
| 列表行 | sm 8 | container | hover 8/press 12 | standard | — |
| 导航项 | sm 8 | container | hover 8 | standard | — |
| 顶栏/侧栏 | — | container | — | — | glass-low/mid |
| 消息气泡 | md 12 | 用户=accent 系/AI=container 系（完全不同色系；accent 做背景时内文必须 ≥4.5:1） | — | standard | — |
| 代码/日志块 | md 12 | container-low | — | — | 禁磨砂 |
| Toast/Tooltip | sm 8 | highest | — | standard | glass-high |

## 八、禁止清单（红线）

1. ❌ 内容区（正文/代码/日志/表格/输入）磨砂/模糊
2. ❌ Squircle 用在 chips/输入框/下拉/普通按钮
3. ❌ 40% 透明度当次级文字（AA 不达标）；一切可读文本 <4.5:1
4. ❌ M3 tonal 自动取色 / 苹果动态色 / 小米渐变当主色 / 第二套色板
5. ❌ 随手圆角值（必须走阶梯或 squircle/1-4 规则）
6. ❌ emphasized 字级/字重满屏滥用
7. ❌ Expressive 弹簧入高频区（表格/输入/Tab/折叠）
8. ❌ 新字体、新语义色（>4）、两色 logo
9. ❌ 磨砂承担分层职责（分层只靠 surface 色栈）
10. ❌ 触控/点击命中区 <32px（桌面）

## 九、走查项（UI 评审 checklist）

- [ ] 字级是否全部落在 15 级表内（无自由字号）
- [ ] 圆角是否全部落在 4/8/12/16/28/full（或白名单 squircle/1-4）
- [ ] 分层是否只靠 surface 五层色差（±8~15 明度可辨）
- [ ] 所有文本对比 ≥4.5:1（muted 文字抽测）
- [ ] 磨砂只出现在镶边白名单
- [ ] 状态层 8/12/12 + focus 环齐全
- [ ] 动效在三线内、弹簧只在白名单
- [ ] 用户/AI 气泡不同色系；语义色 ≤4
- [ ] 数字 tabular-nums；代码 JetBrains Mono
- [ ] 点击命中 ≥32px；禁拉伸满宽组件有 max-width

## 十、图标系统

- **图标库统一 Lucide**（实况 127 处引用），禁混入第二套图标库；特殊品牌件（logo）除外
- 尺寸阶梯：`--icon-xs 12 / --icon-sm 14 / --icon-md 16 / --icon-lg 20 / --icon-xl 24`（现状以 10-16 为主，新件取阶梯值）
- 线宽：默认 stroke 2；≤14px 用 stroke 1.5（防糊）；同一区域线宽一致
- 颜色=currentColor 跟随语义角色；语义状态图标用 success/warning/error
- 图标按钮命中区 ≥32px（透明 padding 扩展，禁放大图标）；图标容器圆角=尺寸 1/4（小米规则）

## 十一、治理（破例与版本）

- **破例流程**：本规范未覆盖场景或确需破例，必须在 `design-m3-adaptation.md` 备注缘由+拍板人，**禁私下绕过规范**
- **版本纪律**：本文件任何改动必须升版本号+写变更摘要（如 v3.1→v3.2）；与三册 skill 冲突以本文件为准，但三册的事实错误应回改三册

## 附录 A：CSS Token 总表（与 globals.css 对齐）

- 形状：`--radius-xs/sm/md/lg/xl/full` + `--radius-squircle`
- 状态：`--state-hover .08 / --state-press .12 / --state-focus .12`
- 缓动：`--ease-emphasized / --ease-standard / --ease-accelerate` + `--duration-short 200 / medium 300 / long 500`
- 阴影：`--elevation-1/2/3`——仅作浮层视觉补强；**层级判断唯一依据=surface 色栈，禁止靠阴影拉开层级**
- 表面：`--surface-container-low/-/-high/-highest`
- 材质：`--glass-low/-mid/-high`（blur/alpha/border/saturate 四值组）

## 附录 B：踩坑（历史账）

- **Tailwind v4 不读 tailwind.config.ts 的 theme.extend**：fontSize/borderRadius 映射写进 config=空炮（build 不报错、样式照旧）。令牌唯一入口=globals.css 的 @theme（v4 类名直连 `--radius-<slot>`/`--text-<slot>`）；改令牌后必须 getComputedStyle 断言实值
- 宽度链：flex 内容层必须 `flex-1 min-w-0`（SidebarProvider 是 row flex，缺则内容缩成细条）
- 判 patch 写坏：ast.parse + chr(124) 探针
- 下载路径 `downloadsDir` 只存 `~/Downloads/`，无深子目录
- 禁整件 git checkout 恢复样式文件（拽回旧配色）；恢复=精准补丁
- 配色改动 = 红线级验收（"颜色为什么还变了"）

## 附录 C：与标准三册的关系

`google-m3-design` / `xiaomi-hyperos-design` / `apple-design` 三 skill = 标准本体（官方数值，零项目私货）。
**本文件 = 项目唯一裁决**：取谁、取什么、数值定多少、禁什么。冲突时项目内以本文件为准；本文件未覆盖处回查三册。
