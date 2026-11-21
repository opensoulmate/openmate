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

## 九、LeftPanel 容器链清剿 + 三面/四面四角同色（2026-11-21 追加令）

> 用户报障："leftpanel的右侧和底部颜色为什么还是不对"→"是不是还有什么容器"→
> "为什么要套这么多容器，如果不是必要就删掉"（不许只改色糊弄，纯装饰/重复嵌套整层删掉，结构拍平）

### 容器链逐层判定（Sidebar→SidebarContent→LeftPanel 及外层）

**已删 5 层：**
| # | 层 | 删除理由 |
|---|---|---|
| ① | `sidebar-inner`（ui/sidebar.tsx） | 纯装饰壳：自带 `bg-sidebar` 异色=右/底透底主源；floating 变体圆角/边框/阴影全未用（app 只用 offcanvas） |
| ② | `SidebarFooter`（组件+app-shell 空用法 `<SidebarFooter />`） | 空壳纯装饰层：底部旧色 #21222c 透底条即此层 |
| ③ | `SidebarRail`（组件+用法） | 边缘悬停折叠条=用户已判死的"边缘折叠钮/悬停唤出条"模式（"太复杂了…整删"），且与顶栏切换钮重复 |
| ④ | app-shell `L2_SHELL_CLASS` 包装 div | 与 SidebarContent 滚动容器**重复嵌套**（双滚动区）；整栏单滚动区由 SidebarContent 承担 |
| ⑤ | app-shell main 区中间包装 div | 与 SidebarInset 自带 `flex flex-1 flex-col` 重复，children 直落 |

**留 6 层（功能理由）：**
| # | 层 | 功能 |
|---|---|---|
| ① | `sidebar-wrapper` | offcanvas 布局上下文 + overflow-hidden 裁剪（滑出部分必须剪掉） |
| ② | peer 根（data-state/data-collapsible） | 状态机：驱动全部 offcanvas CSS（收起/展开的真源） |
| ③ | `sidebar-gap` | 桌面宽度占位 + 收起归零（主区被挤开/回填的机制本体） |
| ④ | `sidebar-container` | offcanvas 平移行为（left 过渡）+ border-r 分界线（统一 border 色） |
| ⑤ | `SidebarContent` | 整栏单滚动区（滚动容器=明令保留的功能层） |
| ⑥ | `LeftPanel` | 搜索行+列表+header/内容 slots（内容壳本体） |

**右面板/主区包装链（app-shell）审查：** 全留（各带真功能）：右面板 gap 宽度占位 div（面板宽度动画预留）、
滑动容器（webview VizSurface 隐藏态约束——注释在案的硬约束）、SidebarInset（inset 变体布局）、SwipeablePanels（滑动翻页）。
**同类杂项：** 六个未用 import（SidebarHeader/Menu/MenuItem/MenuButton/Footer/Rail）随层删除；om-glass 磨砂规则
（globals.css `[data-sidebar]` !important 基色）从 `--color-sidebar` 旧色对齐为 `--color-card`（防磨砂模式透回旧色）。

### 验收：取色器四面+四角逐处同色（dev 1512 实测）

| 取样点 | 改前 | 改后 | 判定 |
|---|---|---|---|
| 左面 (2,120)/(2,450)/(2,845) | 面 #2d2f3d（上轮已修） | **#2d2f3d** | ✅ |
| 顶边 (127,50) | — | **#2d2f3d** | ✅ |
| 底边 (127,848)/(30,845)（原透底区 y=834-852） | **#21222c/#22222c（旧色透底）** | **#2d2f3d** | ✅ 透底清零 |
| 右面 (250,300)/(250,700)（原滚动条透底杂色 #2b2d3a~#2f313e） | 杂色 | **#2d2f3d** | ✅ |
| 右分界线 (255,y) | #454756 | **#44475a**（=统一 border token，同全站面板分割线） | ✅ 同源 |
| 四角 (3,52)/(252,52)/(3,848)/(252,848) | 底部两角旧色 | **全 #2d2f3d** | ✅ 无圆角透底（radius=0） |

### 回归（全真点）
R1 侧栏收起/展开（顶栏钮）PASS（x=-256↔0，pixel+hit-test 双证）；R2 左栏滚动 PASS（scrollTop 0→200）；
R3 移动端 offcanvas 开→x=0、background 遮罩点击关→x=-256 PASS；R4 会话树展开/选中 PASS（含改名持久会话仍在）。
证据：`docs/reports/right-panel-unify-shots/sidebar-flatten-1512.png`、`sidebar-colors-4sides.json`、`regression-results.json`。

---

## 2026-11-21 续①：Teamily 搜索行模式（AI 群组左栏）

搜索行重排 = **[更多按钮] [搜索框] [加号]**（对图 Teamily 两张参考图：菜单浮层形态/行高/图标位/高亮态，配色走本主题）。
组件命名跟视觉位置一致：`GroupMoreButton`（搜索框左）/`GroupAddButton`（搜索框右）/`GroupFilterMenu`/`GroupAddMenu`/`GroupCreateButton`/`GroupCancelButton`/`GroupMemberPicker`。
LeftPanel（openface）只做壳：新增 `searchLeft`/`searchRight` 两个 slots，搜索行契约（h-12+分割线 y=96 同线）不动。

### 更多菜单·筛选六项（诚实映射，禁发明；每项真点出对应列表）

| 项 | 真实过滤器（实测） | 真点结果（1512） |
|---|---|---|
| 全部 | 不过滤 | 6 组全出 |
| 智能体 | 含智能体成员（`agents[].role ≠ human`） | 6 组（测试数据全含 AI 成员） |
| 未读 | 最近消息 `created_at` 晚于本机已读水位（`/messages?limit=5` 真数据 + localStorage last-seen，选中群组即记水位） | 6 组（首次运行=从未打开即未读，真实语义） |
| 提及 | **无 @提及数据源**（消息接口无 target/mention 字段）——**如实报：不转假筛选** | 诚实空态："无 @提及数据源（消息接口无提及字段），未提供假筛选" |
| 个人 | 单成员群组（`agents ≤ 1`，1对1 形态） | 0 组（测试数据无单成员组，诚实空列表） |
| 群组 | 多成员群组（`agents > 1`） | 6 组 |

映射说明：Teamily 六项本为会话列表分类；我们左栏列表=群组会话，按真实字段如上映射（个人/群组=按成员数分档）。
若语义应改为其他口径（如 个人=含 human 成员），点名即改。

### 加号菜单（只上有真功能的）

| 菜单项 | 状态 | 接口/入口 |
|---|---|---|
| 新建群组 | ✅ 上 | 入口层→向下展开建组表单（群组成员名称/描述/参与成员列表 + 创建/取消钮=确认层） |
| 创建智能体 | ✅ 上 | 现有 agent 管理/注册真入口 `/settings#agentManage`（AgentsManager，原 /agents 页） |
| 添加联系人 | ❌ 不上 | 好友功能已立项未动工——**随好友项目上线**（禁哑按钮） |
| 创建Artifacts / 创建自动化 / 创建第三方智能体 / 发起视频会议 / 加入视频会议 / 积分中心 | ❌ 一个不发明 | **待用户点名立项**清单（Teamily 有我们无的真功能） |

**两层理解（报告注明）：** 加号菜单=入口层、展开表单创建/取消=确认层；常驻[创建][取消]按钮（搜索框下）与加号入口并存。
**若本意"加号取代独立创建按钮"（默认态只留搜索行），请纠正——一行改动即换。**

### 真点验收（双端，dev 3271，用完即杀）
默认行（更多/搜索/加号）→ 更多菜单六项（当前项高亮+勾）→ 提及诚实空态 → 全部回列表 → 加号菜单（新建群组/创建智能体）→ 新建群组展开表单（名称/描述/参与成员+创建/取消）→ 取消收起：桌面 1512+移动 393 全链截图 PASS。
（首跑发现 LeftPanel 空查询跳过 filter() 的壳契约→类目筛选移到 items 侧；按钮 aria-label=创建/取消 补齐；教训：dev 验收必须带登录注入。）
证据：`teamily-default-1512/393.png`、`teamily-filter-menu-*.png`、`teamily-mention-empty-*.png`、`teamily-add-menu-*.png`、`teamily-form-expanded-*.png`、`teamily-collapsed-*.png`、`teamily-filter-未读-1512.png`（同目录）。

## 2026-11-21 续②：工作区撤一级菜单，并入检查点/任务看板面板家族（功能零删减）

**挂哪/怎么切：** 工作区=统一面板族一员（与检查点、任务看板同一面板位/互斥切换体系）：
- **/chat 顶栏**：[检查点][切换工作区] 同簇（开检查点关工作区、反之亦然，互斥）——真点 `panel-chat-checkpoints-1512.png`→`panel-chat-workspace-1512.png`；
- **/ai-groups 顶栏**：[任务看板][群组管理][切换工作区] 同簇（三者互斥，开一关二）——真点 `panel-aig-tasks-1512.png`→`panel-aig-workspace-1512.png`。

**一级菜单撤下：** 底栏 /workspace 项、⌘K 工作区项均删（真点：底栏无 /workspace 链接，`b-menu-no-workspace-1512.png`）；
菜单审计基线同步：AUDIT_53 53→52、TOOLS_11 11→10、menu-baseline.json（desktop/mobile bottombar 35→34、layout items 同步）。
**功能零删减：** /workspace、/workspace/[id] 直达保留，真点回归 PASS（`workspace-page-1512.png`）。

## 2026-11-21 续③：/discovery 归位 + 35 页清单二次扫漏

**/discovery 归位（同文档中心款流程）：** 改前真点指认违例=自造双层头（bg-card/50 毛玻璃壳+渐变 icon 块+font-bold+渐变扫描钮）、全宽无栅格留白、
方角 metric 卡（bg-card/50 半透明）、自造 tab 条（cyan 渐变高亮）、bg-card/30 面板、thead 毛玻璃、动态 `text-${color}` 类（Tailwind 不生成=真 bug）。
归位=标准页头条（icon 块 h-8 w-8 rounded-lg+font-semibold+truncate）、扫描钮标准 border 钮、卡片 rounded-xl bg-card、面板 bg-card、
色值字面量化（text-cyan-500/emerald/violet/amber）。改后真点：无渐变/无毛玻璃/无半透明壳残留，双端 1512+393 逐处过基准（`discovery-before-*.png`→`discovery-after-*.png`）。

**二次扫描 N 页新发现违例（N=14，除 discovery）：** 自成一派 chrome 模式（bg-gradient-to-*/backdrop-blur/bg-card/50//30/shadow-lg）命中 15 文件，
discovery 判违例已归位；其余 14 按车道交办（本轮 53 页大部队=器官×2/系统监控/工具知识四路，各自消费）：
- 器官强调渐变（6）：gene(6 处)/sense(6)/gland(3)/immune(3)/nerve(2)/marrow(2)；
- 插件页（3）：daily-digest(7)/bookmarks(2 backdrop)/plugins(1 backdrop)；
- 功能页（4）：learn(2)/search(1)/tags(1)/settings(1 backdrop+bg-card/50)；
- chat-client(2 backdrop)：既有 Doubao 内容设计风（消息气泡内容级），非布局违例，不动。
以上为清单级如实登记；配色规范（低饱和/层级色 ±8~15 明度）裁决同步留给各车道。

## 2026-11-21 续④：右列宽度=与左栏等宽对称（新标准，400px 作废）

**钉值：右列宽 = `16rem`（256px）= 与左栏同度量（`--sidebar-width`/`SIDEBAR_WIDTH="16rem"` 同源），高度不动。**
壳改：openface `main-panel.tsx` 固定布局 aside `lg:w-[400px]`→`lg:w-[16rem]`；workspace-detail 内列 2 处同步 16rem。
真点实测（/docs 开详情，1512）：左栏 x=0 w=**256**，右列 x=1256 w=**256** right=1512 —— **256==256 对称**（`symmetry-docs-1512.png`）。
待消费：body-map-client(1)/graph-client(1) 仍 `lg:w-[400px]`——器官车道按新值 16rem 消费。

## 2026-11-21 续⑤：chat/AI 群组页归位验证

/chat、/ai-groups 面板族同簇互斥（见续②截图）；输入条同款（此前轮次已对齐 px-3 lg:px-4 pt-3 pb-6）；
检查点/任务看板/群组管理面板=BoardPanel（PanelShell 同壳）家族。真点全过，无自造右面板残留。

## 2026-11-21 续⑥：openface 全站左栏统一标准搜索行

**壳层一次传导：** LeftPanel（openface）搜索行统一为参考图同款形态 **[更多⋯圆钮 h-7 w-7 rounded-full][胶囊搜索框 h-7 rounded-full][加号+圆钮 h-7 w-7]**（gap-1.5、行 h-12+border-b 分割线契约不动）；
圆钮/浮层几何与 chat-search-row 基准逐像素一致（浮层 min-w-[184px] rounded-xl bg-popover 行 min-h-[48px] 图标 22px 高亮 bg-primary/10+勾）。壳新增 `moreItems`/`addItems`（菜单内容=页面真实功能归位，空=不摆按钮禁哑按钮）、`searchLeft`/`searchRight` 插槽保留（对话页自定义钮零改动）。
占位文案随页（搜索任务/技能/知识库/文档/事件/实体/课程/标签/服务器/组件/分类/器官/插件/源/请求/设置/全部）。

### 逐页表格（页 / 更多菜单内容 / 加号菜单内容）

| 页 | 更多菜单 | 加号菜单 | 说明 |
|---|---|---|---|
| cron 定时任务 | 无 | **新建任务**（挪移原 header 全宽钮） | 原钮删除，触发同一 setShowCreate |
| tags 标签 | 无 | **添加标签**（挪移原 headerActions 钮） | 同上 |
| knowledge-requests 知识请求 | 无 | **新建请求**（挪移原 headerActions 钮） | 表单原样 |
| mcp MCP 客户端 | 无 | **添加服务器**（挪移原 Add Server 钮） | 注册表单原样 |
| learn 学习 | 无 | **新建课程**（挪移工具栏触发钮） | 空态 CTA 保留（内容级引导） |
| graph 知识图谱 | 无 | **新建实体**（挪移原新建钮） | 建实体表单原样 |
| skills 技能 | **全部/已安装/可安装**（挪移筛选 chips，选中打勾） | 无 | chips 行删除 |
| notifications 通知 | **全部/未读/已读**（挪移筛选 chips） | 无 | 全部已读/清空动作钮保留 |
| capture 采集 | **全部/页面/选区**（挪移筛选 chips） | 无 | 刷新/搜索保留 |
| changelog 遗传 | **全部状态/激活/弃用**（挪移状态下拉） | 无 | 下拉删除 |
| search 全局搜索 | **全部来源+各来源动态项**（挪移来源筛选面板） | 无 | 面板/筛选钮删除；统一搜索开关为内容区模式开关保留 |
| settings 设置 | 无 | 无 | 仅表单页 |
| trajectory 轨迹 | 无 | 无 | 筛选内建 Span 树视图（视图内部状态，无独立可挪选项） |
| marketplace 市场源 | 无 | 无 | 同步为动作非筛选/新建 |
| spending 花费 | 无 | 无 | 列表只读 |
| dashboard 仪表盘 | 无 | 无 | 仅刷新 |
| monitoring 系统监控 | 无 | 无 | 筛选内建内容视图（诊断/指标/基准子视图） |
| timeline 时间线 | 无 | 无 | 器官/类型为内容区动态下拉 |
| knowledge 知识库 | 无 | 无 | 新建在 knowledge-requests 页，本页仅刷新 |
| plugins 插件 | 无 | 无 | 类型筛选/安装为注册式侧栏+列表内动作+模态（壳通道未接，见"待接"） |
| download 下载 | 无 | 无 | 左列为注册式自定义侧栏（迅雷列）：新建下载/任务视图项内建侧栏内容，搜索行属壳通道（见"待接"） |

**待接（如实报）：** plugins/download 为 setPageSidebar 注册式自定义侧栏——其新建/视图钮在侧栏内容块内，
需壳侧 pageSidebar 通道补 moreItems/addItems 注册口后再归位（本轮不碰 app-shell（对话车道文件））。
**零删减核对：** 所有挪移项=同一 state/setter 复用（setShowCreate/setFilter/setFilterStatus/setSourceFilter/setAdding/setView），
旧控件仅从原位删除、功能入口进菜单；learn 空态 CTA、notifications 动作钮、search 统一搜索开关=内容级保留项（非筛选/新建，不挪）。
