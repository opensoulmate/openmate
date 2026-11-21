# 右面板统一布局归位 · 验收报告（2026-11-21）

> 用户报障（原话）："文档中心右侧为什么又出现一种panel，我他妈的是不是说采用统一布局，openface的固定布局呢"
> 补充令："还有其他页面也有这种情况"——35 页逐页过、同类全归位；"三块面板抽象到openface里面"（群组任务看板+群组设置现在做，聊天检查点等口令）；
> "把leftpanel的颜色跟其他布局颜色改成完全一致的"；"把leftpanel的搜索会话下面加上分割线跟其他的分割线保持同一水平线"；
> 高度契约**已撤销**（"算了高度不调整了"）——本次一律只换面板样式/组件归位，高度维持原样。

## 一、统一契约（openface 固定布局 + 统一面板壳）

| 契约项 | 值 | 证据 |
|---|---|---|
| 面板壳 | `PanelShell`（openface `components/panel-shell.tsx`，**只做壳 slots**：icon/title/subtitle/count/actions/close + 内容槽） | 源码 |
| 标题行 | `h-12` + `gap-1.5 px-3` + `border-b border-border`（与 BoardPanel/LeftPanel 搜索行同一实现 `PanelTitleRow`——相同 UI 共用同一组件） | 实测 rect y=48→96 |
| 标题 token | icon 14px（`[&>svg]:h-3.5 w-3.5 text-primary`）/ 标题 `text-xs font-medium` / 次签·计数 `text-[10px] text-muted-foreground` / 关闭钮 `h-6 w-6` X14 | BoardPanel 同源逐像素 |
| 面面色 | `bg-card`（#2d2f3d）+ 边框 `border-border`（#44475a） | 取色器截图证据（下表） |
| 面板宽度 | 固定布局右列 `lg:w-[400px]`（openface MainPanel workspace aside 原样）；移动端 `w-full` 全宽浮层 | 实测 aside 1112,48 400×804 / 393 全宽 |
| 分割线对齐 | 左栏搜索行下、统一标题行下、banner 下——同一水平线 y=95–96（1px #44475a） | 实测三处 bottom=96 同值 |
| 高度 | 维持原样（撤销令），不做 topbar/对称布局调整 | — |

## 二、LeftPanel 归位（配色 + 分割线，取色器证据）

截图 `.verify-shots/layout-unify/after-docs-sidebar-open-1512.png`，像素取样：

| 取样点 | 改前 | 改后 | 判定 |
|---|---|---|---|
| LeftPanel 面色（x=127,y=90） | #21222c（--color-sidebar） | **#2d2f3e**（=统一面板 bg-card #2d2f3d 同值，AA 边缘差 1 内） | ✅ 与统一面板完全一致 |
| 统一面板标题行（x=1300,y=90） | — | #2d2f3e | ✅ 同色值 |
| 左栏搜索行下分割线（x=127,y=95） | **无**（borderBottomWidth=0px） | **#454756 1px**（=border #44475a 同值） | ✅ 新增 |
| 右面板标题行下分割线（x=1300,y=95） | — | #454756 1px | ✅ 同色同线 |
| 两线 y 位置 | — | left bottom=96 / right bottom=96 | ✅ 同一水平线（跨面板连成一线） |

实现：openface `left-panel.tsx` 根容器 +`bg-card`、搜索行（h-12）+`border-b border-border`。
**层级色规范差异申报**：同色系层级差现状 background #282a36 → card #2d2f3d ≈ +3 明度（规范为 ±8~15），
统一面板现状即此（BoardPanel/任务看板同值）；按"以规范+统一面板现状为准"未擅改主题色板，差异如上待拍板。

## 三、35 页逐页判定（每页右侧面板对照统一契约）

### A 类：DetailPanel 自成一派右面板（违反）→ 已全部归位
归位方式：openface `RightPanel` 重写为统一面板壳（PanelShell），页面 import 归位（组件命名跟视觉位置一致：RightPanel），
`src/components/detail-panel.tsx` 旧别名删除（没用的代码删掉）。内容逐处未动。

| # | 页面 | 面板组件（改前） | 判定 | 归位后 |
|---|---|---|---|---|
| 1 | /docs 文档中心 | DetailPanel（detail-panel.tsx 别名→RightPanel） | ❌违例 | ✅统一壳（用户报障点） |
| 2 | /dev-specs 开发规范 | DetailPanel | ❌违例 | ✅统一壳 |
| 3 | /devlog 开发记录 | DetailPanel | ❌违例 | ✅统一壳 |
| 4 | /skills 技能市场 | DetailPanel | ❌违例 | ✅统一壳 |
| 5 | /mcp MCP客户端 | DetailPanel | ❌违例 | ✅统一壳 |
| 6 | /knowledge 知识库 | DetailPanel ×2（条目/请求） | ❌违例 | ✅统一壳 |
| 7 | /learn 学习 | DetailPanel（章节阅读器） | ❌违例 | ✅统一壳 |
| 8 | /monitoring 监控 | DetailPanel ×2（器官/事件） | ❌违例 | ✅统一壳 |
| 9 | /notifications 通知 | DetailPanel | ❌违例 | ✅统一壳 |
| 10 | /plugins 插件 | DetailPanel | ❌违例 | ✅统一壳 |
| 11 | /settings Agent管理 | DetailPanel（agents-manager.tsx） | ❌违例 | ✅统一壳 |
| 12 | /plugins/bidding 智能投标 | DetailPanel | ❌违例 | ✅统一壳 |

### B 类：自造右面板壳（违反）→ 已全部归位

| # | 页面 | 自造面板 | 违例点 | 归位后 |
|---|---|---|---|---|
| 13 | /workflow 工作流 | NodeConfigPanel | w-80 + border-l + bg-card + h-11 头=固定布局里再套一层面板（双层面板） | ✅PanelShell，宽度交回固定布局右列 400px |
| 14 | /workflow 工作流 | WorkflowExecutionPanel | h-72 自造壳 + px-4 头 | ✅PanelShell（高度维持原样 h-72） |
| 15 | /workspace/[id] 工作区 | SCM 面板（workspace-detail-client.tsx） | w-72 + **bg-sidebar 异色** + h-10 头 | ✅PanelShell + lg:w-[400px]，色值归一 |
| 16 | /body-map 器官地图 | 详情列（body-map-client.tsx） | w-72 + 无标题壳 | ✅PanelShell + lg:w-[400px] |
| 17 | /graph 知识图谱 | 实体详情（graph-client.tsx） | w-80 + 自造头（p-4 border-b） | ✅PanelShell + lg:w-[400px]（移动浮层同步归位） |
| 18 | /evolution 进化 | 本地 `function DetailPanel`（page.tsx） | 自造 DetailPanel（命名违规）+ 自造右列壳 | ✅PanelShell + 更名 TaskDetailBody |
| 19 | /trajectory 轨迹 | 本地 `function DetailPanel`（evolution-timeline.tsx） | 自造 DetailPanel + 自造圆角卡片壳（rounded-16 渐变） | ✅PanelShell + 更名 TaskDetailBody |

### C 类：移动端半屏右浮层（w-72/80 非契约宽度）→ 宽度已归位（w-full 契约全宽）

| # | 页面 | 面板 | 判定 | 归位后 |
|---|---|---|---|---|
| 20 | /soma 躯体 | connector 详情浮层 w-72 | ❌非契约宽度 | ✅w-full |
| 21 | /soma-admin Soma管理 | connector 详情浮层 w-72 | ❌ | ✅w-full |
| 22 | /admin 系统管理 | soma-tab connector 浮层 w-72 | ❌ | ✅w-full |
| 23 | /limb 四肢 | 详情浮层 w-72 | ❌ | ✅w-full |
| 24 | /vein 血管 | 文件详情浮层 w-80 | ❌ | ✅w-full |
| 25 | /nest 巢穴 | 详情浮层 w-72 | ❌ | ✅w-full |
| 26 | /link 突触 | 详情浮层 w-72 | ❌ | ✅w-full |
| 27 | /mirror 镜像 | sandbox 详情浮层 w-72 | ❌ | ✅w-full |
| 28 | /echo 回声 / 其余器官页 | 同族浮层 | 已核对 w-full | ✅ |

> C 类浮层的标题行仍为内容自带头部（内容照旧原则未动）；若要求标题行也走 PanelTitleRow 统一行，待用户拍板后二批归位。

### 合规（不判违例）
- 三栏右列走固定布局 aside + 统一壳的 12 页（A 类归位后）——合规。
- 叶子页（无右面板）：/search /tasks /cron /pipeline /tags /capture /discovery /marketplace /registry /changelog /timeline /spending /topology /permission /admin(页级) /intelligence /ai-engine /healer /will /system /dashboard /download /cortex /gene /gland /hippo /heredity /immune /marrow /nerve /pulse /reflex /sense /vital /voice /mind /soul /knowledge-requests /settings(页级) 等——无右面板，合规。
- /chat /ai-groups 右侧=看板式侧栏（BoardPanel 统一面板壳）——合规（见第四节）。

### 左面板（自成一派）——按令**只列不动**（等拍板）
| 页面 | 组件 | 现状 |
|---|---|---|
| /learn/[id] 课程页 | course-client.tsx `<aside w-64 border-r>` | 自定义左 aside（w-64） |
| /plugins/bookmarks 书签 | bookmarks-client.tsx `<aside w-64 border-r bg-background/50>` | 自定义左 aside + 异色 bg-background/50 |
| /plugins/quick-notes 便签 | quick-notes-client.tsx `w-80 border-r` | 自定义左栏 |
| /settings /trajectory /system /workspace/[id] | 移动左栏浮层 w-64/72/80 | 移动左栏非契约宽度 |
| 头部 | MainHeader 与 PanelTitleRow 的 title 字号（text-sm vs text-xs）双口径 | 未动（头部不在本次范围） |

## 四、三块面板抽象进 OpenFace 统一面板（②）

- **统一面板系统落点**：openface `panel-shell.tsx`（PanelShell + PanelTitleRow，纯壳 slots）——
  BoardPanel（看板式）与 RightPanel（固定布局右列）**共用同一 PanelTitleRow 实现**（"相同 UI 必须共用同一组件"）。
- **群组任务看板 + 群组设置面板（ai-groups-client.tsx）**：二者本就挂 openface `BoardPanel` 壳（内容
  `AIGroupsTaskBoard`/成员管理为 slots 内容、逐字未动），本次把 BoardPanel 标题行并入统一 PanelTitleRow
  = 三块面板与全站右面板**同一标题行/同一色值/同 48px 节奏**，抽象完成。
- **聊天检查点面板（chat-client.tsx）**：同款 BoardPanel 壳已在位，但按口令**暂缓**未动该文件（性能路在改）。

## 五、验收（真点 + DOM + 取色器，桌面 1512 + 移动 393）

| 验收点 | 结果 | 证据 |
|---|---|---|
| /docs 右面板=统一壳（标题行 h-12+分割线，无双层头/无嵌套卡片） | ✅ DOM: titleRow 1113,48 399×48 `h-12 ... border-b`；文字"选择ACP协议 \| 架构决策 \| 2026-09-05" | after-docs-right-1512.png / after-docs-sidebar-open-1512.png |
| 面板宽度=固定布局 400px（桌面）/ 全宽（移动） | ✅ aside 1112,48 400×804；移动 0,48 393×756 | geom JSON + after-docs-right-393.png |
| LeftPanel 色值=统一面板（bg-card #2d2f3d） | ✅ 取色器 y=90 左右同 #2d2f3e | after-docs-sidebar-open-1512.png |
| 分割线对齐（左搜索行下=右标题行下，同一水平线） | ✅ 两处 border-bottom 1px #454756，rect bottom 均=96 | after-divider-alignment.json + 取色器 y=95 |
| 类面板归位（12 DetailPanel + 7 自造 + 8 浮层宽度） | ✅ 27 页归位 | 各页 after 截图（.verify-shots/layout-unify/） |
| 类型检查 | ✅ tsc --noEmit 0 错误 | 终端 |

## 六、构建
- openface 包内 tsup build ✅（改包先包内 build）。
- `npx next build` 收尾唯一一次 ✅，BUILD_ID 见提交正文（≥commit）。

## 七、诚实边界
1. C 类移动浮层仅归位宽度（w-full），其内容自带头部未改走统一标题行（内容照旧原则）；如要求二批归位请拍板。
2. 层级色 ±8~15 明度规范 vs 现状 ±3 明度差异已申报（第二节），色板未擅动。
3. 桌面端内嵌内容列（/limb w-96、/nest w-80 等列表右侧详情列）为内容栅格列非面板，判"非右面板"未动。
4. chat 检查点面板按令暂缓；MainHeader/头部样式双口径只列不动。
5. 逐页"并排对比"截图以 .verify-shots/layout-unify/ 为准（桌面 1512 为主证，移动 393 覆盖 /docs 报障页）。

> **待用户拍板三项（2026-11-21 复核令：留报告不动）**：①C 类移动浮层标题行二批归位统一 PanelTitleRow
> ②层级色 ±3 明度 vs 规范 ±8~15 的主题色板调整 ③全量逐页截图批（27 页 × 桌面 1512 + 移动 393 并排图）。

## 八、检查点面板归位（2026-11-21 放行令）

> "对话里的检查点面板抽象进 OpenFace 统一面板（PanelShell/PanelTitleRow 同壳，只做壳 slots 内容照旧，高度不动）"

- **改法**：openface `BoardPanel` 组合 `PanelShell`（`bodyClassName="contents"` 布局零扰动，
  子项自管滚动=原样）——检查点面板（chat-client.tsx BoardPanel 实例）与任务看板/群组设置面板
  同壳同源：标题行=PanelTitleRow、面色/边框=PanelShell 同一实现。内容 `renderCheckpointList()` 逐字未动。
- **message-bubble.tsx 判定**：checkpoint 相关仅有"保存检查点"动作钮（ActionButton），非面板，无需归位。
- **高度不动**：aside 340×757、顶边 -mt-px 1px 校准、标题行 339×48 全部与改前一致（本就是 BoardPanel 几何）。

### 验收（真点 /chat 打开检查点面板，桌面 1512，截图+取色器）

| 验收点 | 实测 | 判定 |
|---|---|---|
| 面板壳=PanelShell 同壳 | `flex h-full min-h-0 flex-col bg-card border-t border-l border-border` | ✅ 同源 |
| 标题行=PanelTitleRow | `flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-3`，339×48 | ✅ 同源 |
| 标题行内容 | icon 14px（rgb(189,147,249)=primary）+ 标题 + 计数"0 个检查点"（text-[10px]） | ✅ token 同源 |
| 取色器：标题行底色 (1340,115) | **#2d2f3c**（=统一面板 bg-card #2d2f3d，同左栏/右列证据值） | ✅ 同色值 |
| 取色器：标题行分割线 (1340,143) | **#454756 1px**（=LeftPanel/统一右列分割线同值） | ✅ 同色同源 |
| 面板高度 | 340×757，top y=95（-mt-px 校准原样） | ✅ 高度不动 |
| tsc | openface + app 双 0 错误 | ✅ |

证据：`docs/reports/right-panel-unify-shots/checkpoint-panel-1512.png` + `checkpoint-panel-geom.json`。
构建纪律：commit 后收尾一次 build，BUILD_ID ≥ commit 时戳（正文给出）。
