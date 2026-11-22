# ⚠️ 已并入（2026-11-22）：内容收编进 [`design-spec.md`](design-spec.md) v3.0 附录 B 与令牌表，唯一规范以 design-spec.md 为准。

# OpenMate M3 适配备忘（项目私货，不进 google-m3-design skill）

> M3 标准本体见 `google-m3-design` skill。本文只记**本项目的适配规矩与落地令牌**。

## 适配铁律

1. **布局禁动**（用户令）——除非能证明更优并给对比再拍板
2. **配色禁换**——Dracula 即现主题（#282a36 底 / #f8f8f2 墨 / #bd93f9 主强调），只收状态层/动效/形状/间距/字级
3. 禁整件 git checkout 旧文件恢复（旧配色会连带回来）；恢复=精准补丁
4. 超椭圆=全局设计语言（头像/logo/适合处）；圆形件保留圆形（发送钮/终端钮）
5. 触控目标 ≥48px（bottombar `min-w-[48px]` 模式）
6. WCAG AA ≥4.5:1；用户/AI 气泡异色系；低饱和分层、层级色同色系 ±8~15 明度；主强调 1 + 语义色 ≤4
7. 增量 patch（old_string/new_string），禁全量重写；每改真点截图（1512+393）验
8. 禁在生产服务运行时 build：`systemctl --user stop openmate-web && npx next build && systemctl --user start openmate-web`

## 已落令牌（src/app/globals.css :root）

- 形状：`--radius-sm 6 / md 10 / lg 16 / nav 8 / bubble 12 / sheet 20 / full 50%`
- 动效：`--ease-emphasized|decelerate|accelerate`（M3 三线）、`--duration-short 200 / medium 300 / long 500`
- 状态层：`--state-hover 0.08 / --state-press 0.12 / --state-focus 0.12`
- 阴影：`--elevation-1|2|3` + 工具类 `.elev-1/2/3`（浮层/弹窗/抽屉）
- 尾部：`:focus-visible` 焦点环 + `prefers-reduced-motion` 全局收敛

## 踩坑实录（面板族）

- flex 内容层缺 `flex-1 min-w-0` → 被 row-flex 父级（SidebarProvider）缩成 20px 宽，内容全没——面板内容层必须吃满父宽
- 面板里套 PageLayout=「里面怎么还有容器」——嵌入式面板一律 bare 形制（BoardPanel 标题行下直出内容）
- `[container-type:inline-size]` 容器查询配 `@container(max/min-width)` 列断点：≤420 单列 / 421+ 三列
- 菜单审计锚定词必须取 zh.json 真渲染值；占位符（placeholder）不进 innerText，不能当锚
