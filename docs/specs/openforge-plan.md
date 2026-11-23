# OpenForge 方案：插件前端可视化生产线

> 2026-11-23 · 用户定位原话："利用这个可以方便的开发插件的前端"
> 分层裁定（已与用户对齐方向）：openface 管"编辑器长什么样"，OpenMate 管"用它干什么活"
> **技术裁定（2026-11-23 用户拍板）**：不用 GrapesJS，**自研 OpenForge 内核**——
> 只做"插件前端编辑器"子集（组件树+画布+拖拽+样式面板+序列化+undo），零依赖授权
> 风险、产物天生带 data-action、~80KB、皮肤直吃 openface 令牌。照 build-from-the-best
> 路子吃透 GrapesJS 架构取其精华，锁死场景=插件前端，永不追全功能（野 HTML 往返/
> 模板生态/多输出目标/代码模式/选择器管理器全砍）。

## 一句话

OpenForge = 拖拽式插件前端工作台：在 OpenMate 里可视化设计插件 UI →
一键导出为插件 `ui/` 包 → 插件系统渲染（iframe 沙箱 + postMessage 动作桥）。

## 三层架构

### 1. 编辑层（openface，公共 UI 件唯一实现）
- `@opensoulmate/openface` 新增 `ForgeEditor` 组件：GrapesJS 画布 + 块面板 +
  样式面板 + 图层树，样式全部走 openface 设计令牌（自动跟 Dracula 主题）
- grapesjs 以 **peerDependency** 声明，库本体不拖累
- 复用前景：OpenSoul 管理后台/其他产品要页面搭建能力时零二次实现

### 2. 工作台层（OpenMate /studio）
- 路由 `/studio` + 一级导航入口（OpenForge）
- 左列：插件前端项目管理（列表/新建/复制/删除，存服务端 `data/studio/`）
- 中列：ForgeEditor 画布（桌面/移动断点预览）
- 右列：属性面板 + **动作绑定面板**（见下）
- 底部：与 SoulMate 的"所想即所见"生成桥（文本描述→AI 生成 HTML→GrapesJS 解析
  进画布→手动微调）——二期接，一期先做手工拖拽

### 3. 渲染层（插件系统，运行时）
- 导出物 = 插件 `ui/index.html`（GrapesJS 静态导出）+ `ui/gjs-project.json`
  （工程源文件，供再次编辑）+ `ui/manifest.json`（UI 声明）
- 渲染器：插件面板用 **sandboxed iframe** 加载 `index.html`，注入桥脚本：
  - `data-action="动作名"` 的元素点击 → postMessage → 宿主按插件 IO schema
    调用动作（含"工作流可调用单元"——按钮触发 flow）
  - 宿主 → iframe：`set-data` 填充模板变量（`{{变量}}`）
- 与既有插件规范咬合：manifest 校验闸门加一条 `ui/` 合法性（index.html 存在 +
  动作名全部在 IO schema 内）

## 动作绑定约定（GrapesJS 扩展的核心）

在组件属性里加自定义 Trait「动作名」：
- 选中任意元素 → 属性面板填 `action` → 导出时写成 `data-action`
- 运行时桥把点击路由到插件 `onAction(name, payload)`
- 无动作绑定的元素=纯静态展示（导出默认）

## 导出/发布链

```
Studio 画布 → [导出为插件前端] → 选目标插件（或新建）→
  写入插件包 ui/{index.html, gjs-project.json, manifest.json}
→ manifest 双侧校验（创建+安装闸门）→ 安装后动态菜单出现 → 点开即渲染
```

## 里程碑（逐步开发，每步验证）

1. **M1 编辑器可跑** ✅ 2026-11-23（openface ForgeEditor + /studio）
2. **M2 项目持久化** ✅ 2026-11-23（opensoul /api/studio CRUD + 12 测试）
3. **M3 导出到插件** ✅ 2026-11-23（export-plugin 产包 + StudioFrame iframe 渲染）
4. **M4 动作桥** ✅ 2026-11-23（/plugin-action 双路派发：插件动作端点/工作流绑定，e2e 实证）
5. **M5 所想即所见**：SoulMate 文本生成→组件树落画布→手动微调

## 终局路线（2026-11-23 用户定调：类低代码平台=AI+拖拽快速扩展系统）

1. **M5 说话生成页面**（见效最快）：描述需求→AI 生成组件树→画布微调
2. **动作绑定可视化**：面板下拉选工作流/填 API 端点（替代手配 manifest action_bindings）
3. **数据绑定件**：列表/表格/图表吃 `{{变量}}`，从插件 API 实时填数（静态面→活应用）
4. **AI 生成后端逻辑**：动作端点从 echo 桩→AI 按意图写 backend.py，生成即安装即生效
5. **闭环**：已安装插件一键载回画布（ui/project.json）→改→重发布=版本迭代不断链

四级全通=扩展系统只靠"说话+拖拽+点按钮"。

## 风险与红线
- 自研内核~80KB 零依赖，无授权/体积风险（grapesjs 路线已废弃）
- iframe 沙箱必须 `sandbox="allow-scripts"` 不给 `allow-same-origin`（插件 UI 不可信）
- 插件 UI 只是"面"，逻辑仍在插件 index.ts——不把业务逻辑导进 HTML
- 全部 UI 文字走 i18n（全局强制约束）
- 样式禁自造色：grapesjs 自带面板皮肤用 CSS 变量映射到 openface 令牌
