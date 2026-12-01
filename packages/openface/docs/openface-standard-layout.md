# openface 标准布局契约（最终版 · P）

> 2026-12 用户最终定稿：「以后的 openface 标准布局就变成了，上面 topbar，下面 bottombar，
> 左侧的是 leftpanel，右侧的是 rightpanel，中间部分为 mainpanel、mainheader，
> 工作区为共享功能，由右下角的圆形按钮弹出。」——本文件即权威形态，统领 I~Q 全部实现。

## 布局图（与实现逐项一致）

```
┌──────────── TopBar ────────────┐
│ Left  │ MainHeader        │ right│
│ Panel │ MainPanel         │panel │
│       │                   │(检查点列)│
├───────┴───────────────────┴──────┤
│            BottomBar             │
└──────────────────────────────────┘
   工作区=共享功能，右下角圆形按钮弹出
```

## 五件套（布局固定，全部由 openface 一份实现）

| 件 | 职责 | 组件 |
|---|---|---|
| TopBar | 上栏三槽：logo+名 / 导航 / 设置钮（超椭圆） | `top-bar.tsx` |
| BottomBar | 下栏：用户头像（弹层含个人资料/设置/检查更新/退出登录+版本）+ nav 导航 + 右下 workspace 圆形弹出钮 | `bottom-bar.tsx`、AppShell `resolvedBottomRight` |
| LeftPanel | 左列（256px 可折叠）：标准搜索行 [更多][搜索][加号] + 列表行；设置视图时=设置分区导航（I 标准用法） | `left-panel.tsx`、AppShell `settingsNav` 槽 |
| MainPanel + MainHeader | 中栏：标题行（title/badge/headerActions + left 弹出钮 + rightpanel 弹出钮）+ 主内容；设置视图=壳内切换主区内容（禁整页替换壳） | `main-panel.tsx`、`main-header.tsx` |
| rightpanel | **检查点列**（M 命名，256px，布局右列常驻区，Q 默认弹出）：列内自含四钮切换行（检查点/任务看板/群组设置/目录区，互斥）+ 视图内容 | `rightpanel-column.tsx`（RightPanelColumn/RightPanelSwitcher/CheckpointList）、`title-panel.tsx` |

## workspace（工作区=共享功能弹出，不是布局列）

- **唯一弹出入口=右下角圆形按钮**（N1，folder 图标，aria=workspace，title=工作区）；
  弹出形态=右侧滑出 overlay（50vw），收起回布局。
- 内容=WorkspaceFamily（`workspace-family.tsx`）：'cwd' 形态（TitlePanel「工作区|当前工作目录」
  + 注入的裸工作区客户端，真源 WorkspaceClient(bare) 位）+ 'preview' 形态（WorkspacePanel
  SkirtTabs 多标签预览流：文件/浏览器/终端/详情标签）。
- **终端唯一实现=工作区终端**（L 终端归一，`workspace-terminal.tsx`）：独立浮动面板形态已删除；
  入口=工作区内的终端按钮（WorkspacePanel 标签行）+ 新标签菜单终端项 + `openmate-terminal-toggle`
  事件桥（真源协议名不动）——全部幂等落到**同一终端标签**（同一实例，非双开）。
- 工作区内文件操作/IO 全走注入缝（listDir/executeCommand/saveFile/connect），产品绑端点即得完整工作区。

## 按钮职责（N）

| 按钮 | 职责 | 图标 | aria/title |
|---|---|---|---|
| BottomBar 右下圆形钮 | workspace 弹出/收起（P） | FolderOpen | aria=workspace，title=工作区 |
| MainPanel 标题行右钮 | rightpanel（检查点列）弹出/收起 | Bookmark | aria=rightpanel，title=rightpanel（检查点列） |
| 工作区内终端按钮 | 开/激活工作区终端（同一实例） | Terminal | aria=终端 |

## 命名统一（M）

- **rightpanel** = 检查点列（原「三按钮合并列」BoardColumn/boardView 通道）
- **workspace** = 原「rightpanel」（50vw 家族 RightPanelFamily/rightPanelOpen 通道）
- openmate 真源旧名只读不动；openface 自身 store/组件/槽位全用新名（映射表随任务 JSON `rename_map`）。
- `right-panel.tsx` 的 `RightPanel` 是**面板表单件（PanelShell 表单）≠ rightpanel 列**（概念勿混）。

## 设置视图（I）

齿轮点击→**壳内**设置：LeftPanel 切设置分区导航（settingsNav 槽）+ MainPanel 内容区切
SettingsShell（面包屑 设置›外观›主题 可回退）；TopBar/rightpanel/BottomBar 全程在场，
禁整页替换壳、禁裸壳设置页。

## 主题选择器（J/K）

设置›外观›主题，Hermes Desktop 参考图明暗双基准：每卡预览底色=该主题真实背景色（微型
UI mockup：侧栏条+上短下长代码条+accent 胶囊，全取主题真实变量）；明亮基准=暖米色
#f7f3e8 页底+深炭灰标题+浅灰描述，暗色基准=#2d2d2d 页底+暖米白标题+浅灰描述；
选中卡=该主题 accent 描边 2.5px；3 列网格列距 24px 行距 32px。

## 登录界面（R，标准件 `login-shell.tsx`）

- 真源逐字迁移 `openmate/src/components/login-page.tsx` 370-558 布局/样式：页面壳
  `flex items-center justify-center min-h-[var(--app-height,100dvh)] bg-background px-4 py-8`、
  卡片 `p-8 rounded-xl border bg-card w-full max-w-96 shadow-lg`、品牌区（w-16 圆 bg-primary/10 +
  h1 text-2xl + 副标题）、表单（输入框 px-4 py-3 pr-12 rounded-lg border、主按钮 min-h-[44px]
  bg-primary、勾选组、分割线、OAuth 行、设置行=服务器地址+SuperEllipse 36）。
- 注入缝：onLogin/onRegister/onVerify（鉴权）+ accountField/qrPanel/oauth/footer/extraFields/
  rememberRow 槽——产品绑自己的 auth API 只写内容；登录成功后跳转由产品决定。
- 与布局五件套的关系：登录页=独立整页标准件（认证 UI 整页铁律，禁渲染进 iframe/右列/workspace），
  登录成功后进五件套标准壳。
