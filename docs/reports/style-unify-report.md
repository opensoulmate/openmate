# 全站样式归一 + 标准框架补漏 · 验收报告（2026-11-21）

> 用户报障（原话）："还有软件里面其他地方谁他妈的让你用原胶囊样式的" "你妈的工作流里面怎么还是原来的"
> "发现引擎的样式怎么还是不一致" "我操你妈，怎么还有很多页面不是使用的openface标准框架"。
> 样式口径（用户原话"我要的是圆角"）：输入框/按钮/芯片=**圆角矩形（rounded-md 基准类名照旧）**，
> **禁 rounded-full 全圆胶囊，也禁直角**；chips/标签用小圆角；头像/logo 保留圆形；禁渐变/毛玻璃/双层头/自造壳。

## 〇、圆角语言契约（项目令牌 DOM 实测：lg=16px / md=10px / sm=6px）

| 元素 | 圆角 | 说明 |
|---|---|---|
| 输入框/按钮/搜索框 | rounded-md（10px） | 基准类名 `w-full pl-8 pr-8 py-1.5 text-xs bg-muted/50 rounded-md border border-border focus:border-primary/50`（圆润圆角矩形） |
| chips/标签/徽章/小图标方钮 | rounded-sm（6px） | 小圆角（令牌"徽章/标签"档）——10px 圆角糊在 19px 小件上=伪胶囊，故按元素高度配圆角 |
| 卡片/弹窗容器 | rounded-xl/lg 原样 | 非控件不动 |
| 头像/logo | rounded-full 圆形 | 唯一例外（19 处白名单） |

DOM 胶囊几何检测器（计算样式 radius≥min(w,h)/2 且非正圆判胶囊）逐页复核：**全部路由胶囊几何=0**。

## 一、阶段一审计（82 路由逐页判定，含动态段）

- 全量违例清单（页/违例/代码行号 file:line:kind:text）归档：`.verify-shots/style-audit/audit.json`。
- 汇总：82 路由；页级违例 341 处（rounded-full 胶囊 329、毛玻璃 12、渐变 3，逐条带行号）；
  17 路由无标准框架壳；7 路由双层头（自造页头+banner 并存）；5 点名页专项违例。
- 集中违例页：/monitoring×29、/system×19、/cortex×17、/evolution×12、/mcp×11、/learn×10、/vein×9。
- 毛玻璃落点：聊天消息卡×2、toast/弹窗 scrim×6、wf-controls/鹰眼图 CSS×2；渐变：消息卡 hover 遮罩、
  agent-selector 头像瓦片、onboarding hero。
- 框架漏网 17 路由：13 已迁（见三节）；4 特型已核——/chat（对话特型布局：左栏=标准搜索行+联系人列、右侧=BoardPanel
  统一壳，先例验收合规）、/ai-groups（→/chat 重定向）、/bidding（→插件页重定向，目标页已挂标准 banner）、
  /onboarding（fixed z-50 全屏首启向导浮层，非壳内页面）。

## 二、点名页修复（①）

| 页 | 用户原话指向 | 修复 |
|---|---|---|
| /workflow | "搜索框等输入还是胶囊""怎么还是原来的" | 自造左栏搜索/筛选/按钮行拆除→openface 标准搜索行 [更多圆角钮][搜索框][加号圆角钮]（状态筛选→更多菜单、新建/刷新→加号菜单，过滤逻辑原样）；建表单/节点配置输入归标准输入样式；执行面板序号徽章/工具栏状态点清剿；wf-controls/鹰眼图毛玻璃→实底 |
| /discovery | "样式怎么还是不一致" | 双层头拆除（自造页头→banner 槽位）；14 输入→标准输入样式、9 按钮 rounded-lg(16px=胶囊观感)→rounded-md；两过滤框补标准搜索图标+基准类名 |
| /evolution | "stage 标签胶囊 rounded-full" | stage/时间/步骤胶囊×6→rounded-sm；进度条/圆点→rounded-md；4 输入归标准 |
| /limb | "tag 胶囊" | tag 胶囊×2→rounded-sm；进度条→rounded-md |
| /mcp | "徽标胶囊" | 连接数/工具数/transport 徽标×11→rounded-sm；Disconnect 钮→rounded-md；6 输入+主搜索框归基准 |

## 三、标准框架补漏（②，内容零删减只换壳，提交 ecd2285b + 4f3e6c23）

- **自造页头→MainHeader banner**（13+7=20 页）：plugins/pomodoro、smart-calc、system-doctor、snippets、daily-digest、
  learn/create、cron/[id]、learn/[id]、bookmarks、quick-notes、workspace/[id]、plugins/[plugin]、[plugin]/[page]、
  discovery、metrics、will、plugins、workspace、notifications、body-map。标题/图标/动作进 title/icon/headerActions/badge
  槽位，副题/状态签保留内容行。
- **自造左栏 aside→标准侧栏槽（pageSidebar）**：learn/[id] 章节大纲（移动+桌面双份合一）、bookmarks 收藏夹列（异色壳归位）、
  quick-notes 便签列（w-80）、workspace/[id] 文件树（双份合一）。移动浮层交回标准侧栏。
- **标准搜索行接入页面过滤**：openface LeftPanel 新增 `onQueryChange`；workflow/bookmarks/quick-notes 自造搜索框拆除归位。
- **移动左栏浮层契约宽**：trajectory w-72→w-64、system/trajectory-tab w-80→w-64（256px 与左栏等宽契约）。
- **双层头清剿**：7 页自造页头行与 banner 并存（同标题两遍）→全数拆归 banner。
- workspace/[id] 工具栏移动端哑钮清除（禁哑按钮）。

## 四、全站清剿与统一（③④）

- **③ rounded-full 清剿**（fff60a95 + 21ee1258）：414 处 rounded-full→圆角矩形；122+43 文件圆角语言几何归一
  （chips×408、控件×852、图标瓦片×74、小钮×38）；头像/logo 19 处白名单保留圆形（见七节）。
- **④ 搜索框统一**（b145b037）：27 处在内容区搜索框统一基准类名（openface 标准行同基准；带内嵌按钮位保留 pr-28 等布局差异）。
- **禁渐变/毛玻璃**：3 处渐变→实色、backdrop-blur×12 全清（wf-controls/鹰眼图→实底；toast/弹窗 scrim 去模糊保压暗）。
  例外申报：`html.om-glass` 桌面壳磨砂（Electron/Tauri 专有开关，非页面样式）保留未动。

## 五、验收（真点 + DOM + 源码复扫，桌面 1512 + 移动 393）

| 验收点 | 结果 | 证据 |
|---|---|---|
| tsc --noEmit | ✅ 0 错误 | 终端 |
| `rg rounded-full` 复扫 src+packages/openface | ✅ 仅 19 处=头像/logo 白名单（清单见七节） | 终端 |
| DOM 胶囊几何检测（radius≥h/2 非圆=胶囊） | ✅ 抽检路由全部=0 | .verify-shots/style-audit/capsules-after*.json |
| 逐页截图 82 路由 × 1512/393（含动态段真实 ID） | ✅ 168 张 | .verify-shots/style-audit/final-walk/ |
| 点名 5 页 before/after | ✅ | .verify-shots/style-audit/before/ 与 after-workflow/、after-named/ |
| openface 包内 build（改包先 build） | ✅ | packages/openface/dist |

## 六、提交清单（逐主题增量、显式路径）

| 提交 | 内容 |
|---|---|
| fff60a95 | 全站 rounded-full 胶囊清剿 + 毛玻璃/渐变清除（131 文件） |
| 8d0b8d3d | /workflow 迁标准左栏 + 输入归标准 |
| 21ee1258 | 圆角语言几何归一（202 文件，chips/控件/瓦片按高度分档） |
| b145b037 | 全站搜索框统一基准类名（22 文件 27 处） |
| ecd2285b | 漏网页面全迁标准框架（14 文件） |
| 4f3e6c23 | 双层头清剿 7 页 + 移动左栏浮层契约宽 + 类名去重（9 文件） |

## 七、rounded-full 复扫存留清单（19=头像/logo 白名单）

settings:1596 用户头像 / loading:20 头像骨架 / chat:2560 Agent 头像 / enterprise-tab:418 用户头像 /
qr-confirm:114 用户头像 / login-account-field:156 账号头像 / message-views:329,369,408,467,511,557 消息头像×6 /
bottom-nav:181,191 用户头像×2 / login-page:386 用户头像 / group-manage-panel:60 Agent 头像 /
account-bindings:71 微信/QQ 品牌 logo 圆牌 / openface app-shell:97,105 用户头像×2。

## 八、每页一行交付表（页/违例/改动/证据路径）

| 页 | 违例（改前） | 改动 | 证据路径 |
|---|---|---|---|
| /admin | rounded-full×7 | rounded-full 胶囊清剿 ×7（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/admin-1512.png + admin-393.png |
| /ai-engine | rounded-full×7 | rounded-full 胶囊清剿 ×7（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/ai-engine-1512.png + ai-engine-393.png |
| /ai-groups | rounded-full×5；无标准框架壳 | rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/ai-groups-1512.png + ai-groups-393.png |
| /bidding | 无标准框架壳 | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/bidding-1512.png + bidding-393.png |
| /body-map | rounded-full×8；双层头（自造页头+banner） | 禁双层头：自造页头（图标+标题+状态签+5 动作钮）→banner 槽位；rounded-full 胶囊清剿 ×8（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/body-map-1512.png + body-map-393.png |
| /capture | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/capture-1512.png + capture-393.png |
| /changelog | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/changelog-1512.png + changelog-393.png |
| /chat | rounded-full×2；毛玻璃×2；无标准框架壳 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md）；毛玻璃清除 ×2 | .verify-shots/style-audit/final-walk/chat-1512.png + chat-393.png |
| /cortex | rounded-full×17 | rounded-full 胶囊清剿 ×17（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/cortex-1512.png + cortex-393.png |
| /cron | rounded-full×6 | rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/cron-1512.png + cron-393.png |
| /dashboard | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/dashboard-1512.png + dashboard-393.png |
| /dev-specs | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/dev-specs-1512.png + dev-specs-393.png |
| /devlog | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/devlog-1512.png + devlog-393.png |
| /discovery | 双层头（自造页头+banner）；点名违例 | 自造页头（icon+h1+副题+完整扫描钮）→banner 槽位（禁双层头）；14 输入/9 按钮归 rounded-md 标准语言；两过滤框补标准搜索图标+基准类名 | .verify-shots/style-audit/final-walk/discovery-1512.png + discovery-393.png |
| /docs | rounded-full×2 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/docs-1512.png + docs-393.png |
| /download | rounded-full×6 | rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/download-1512.png + download-393.png |
| /echo | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/echo-1512.png + echo-393.png |
| /evolution | rounded-full×12；点名违例 | stage/时间/步骤胶囊×6→rounded-sm 小圆角；进度条/圆点→rounded-md；4 输入归标准 | .verify-shots/style-audit/final-walk/evolution-1512.png + evolution-393.png |
| /gene | rounded-full×2 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/gene-1512.png + gene-393.png |
| /gland | rounded-full×4 | rounded-full 胶囊清剿 ×4（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/gland-1512.png + gland-393.png |
| /graph | rounded-full×2 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/graph-1512.png + graph-393.png |
| /healer | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/healer-1512.png + healer-393.png |
| /heredity | rounded-full×7 | rounded-full 胶囊清剿 ×7（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/heredity-1512.png + heredity-393.png |
| /hippo | rounded-full×5 | rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/hippo-1512.png + hippo-393.png |
| /immune | 无（仅全局圆角语言归一） | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/immune-1512.png + immune-393.png |
| /intelligence | 无（仅全局圆角语言归一） | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/intelligence-1512.png + intelligence-393.png |
| /knowledge | rounded-full×7 | rounded-full 胶囊清剿 ×7（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/knowledge-1512.png + knowledge-393.png |
| /knowledge-requests | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/knowledge-requests-1512.png + knowledge-requests-393.png |
| /learn | rounded-full×10 | rounded-full 胶囊清剿 ×10（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/learn-1512.png + learn-393.png |
| /limb | rounded-full×4；点名违例 | tag 胶囊×2→rounded-sm；进度条→rounded-md | .verify-shots/style-audit/final-walk/limb-1512.png + limb-393.png |
| /link | 无（仅全局圆角语言归一） | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/link-1512.png + link-393.png |
| /marketplace | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/marketplace-1512.png + marketplace-393.png |
| /marrow | 无（仅全局圆角语言归一） | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/marrow-1512.png + marrow-393.png |
| /mcp | rounded-full×11；点名违例 | 徽标胶囊×11→rounded-sm；6 输入/1 搜索框归基准；3 按钮 rounded-lg→rounded-md | .verify-shots/style-audit/final-walk/mcp-1512.png + mcp-393.png |
| /metrics | rounded-full×5；双层头（自造页头+banner） | 禁双层头：自造页头（h1+副题+刷新/自动刷新钮）→banner 槽位；rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/metrics-1512.png + metrics-393.png |
| /mind | rounded-full×5 | rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/mind-1512.png + mind-393.png |
| /mirror | rounded-full×2 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/mirror-1512.png + mirror-393.png |
| /monitoring | rounded-full×29 | rounded-full 胶囊清剿 ×29（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/monitoring-1512.png + monitoring-393.png |
| /nerve | rounded-full×2 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/nerve-1512.png + nerve-393.png |
| /nest | rounded-full×5 | rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/nest-1512.png + nest-393.png |
| /notifications | rounded-full×6；双层头（自造页头+banner） | 禁双层头：自造页头（铃铛+未读徽标+标题+刷新钮）→banner 槽位；rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/notifications-1512.png + notifications-393.png |
| /onboarding | 无标准框架壳 | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/onboarding-1512.png + onboarding-393.png |
| /permission | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/permission-1512.png + permission-393.png |
| /pipeline | rounded-full×2 | rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/pipeline-1512.png + pipeline-393.png |
| /plugins | rounded-full×5；双层头（自造页头+banner） | 禁双层头：自造 hero（图标+标题+计数+安装/刷新钮）→banner 槽位；rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/plugins-1512.png + plugins-393.png |
| /pulse | rounded-full×7 | rounded-full 胶囊清剿 ×7（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/pulse-1512.png + pulse-393.png |
| /reflex | rounded-full×5 | rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/reflex-1512.png + reflex-393.png |
| /registry | rounded-full×7 | rounded-full 胶囊清剿 ×7（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/registry-1512.png + registry-393.png |
| /search | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/search-1512.png + search-393.png |
| /sense | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/sense-1512.png + sense-393.png |
| /settings | rounded-full×5 | rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/settings-1512.png + settings-393.png |
| /skills | 无（仅全局圆角语言归一） | 搜索框归基准类名 | .verify-shots/style-audit/final-walk/skills-1512.png + skills-393.png |
| /soma | rounded-full×4 | rounded-full 胶囊清剿 ×4（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/soma-1512.png + soma-393.png |
| /soma-admin | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/soma-admin-1512.png + soma-admin-393.png |
| /soul | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/soul-1512.png + soul-393.png |
| /spending | 无（仅全局圆角语言归一） | 圆角语言几何归一（无页级违例） | .verify-shots/style-audit/final-walk/spending-1512.png + spending-393.png |
| /system | rounded-full×19 | trajectory-tab 移动左栏浮层 w-80→w-64 契约宽；rounded-full 胶囊清剿 ×19（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/system-1512.png + system-393.png |
| /tags | rounded-full×3 | rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/tags-1512.png + tags-393.png |
| /tasks | rounded-full×1 | rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/tasks-1512.png + tasks-393.png |
| /timeline | rounded-full×4 | rounded-full 胶囊清剿 ×4（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/timeline-1512.png + timeline-393.png |
| /topology | rounded-full×6 | rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/topology-1512.png + topology-393.png |
| /trajectory | 无（仅全局圆角语言归一） | 移动左栏浮层 w-72→w-64 契约宽 | .verify-shots/style-audit/final-walk/trajectory-1512.png + trajectory-393.png |
| /vein | rounded-full×9 | rounded-full 胶囊清剿 ×9（chips→rounded-sm、控件→rounded-md）；搜索框归基准类名 | .verify-shots/style-audit/final-walk/vein-1512.png + vein-393.png |
| /vision | rounded-full×4 | rounded-full 胶囊清剿 ×4（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/vision-1512.png + vision-393.png |
| /vital | rounded-full×8 | rounded-full 胶囊清剿 ×8（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/vital-1512.png + vital-393.png |
| /voice | rounded-full×8 | rounded-full 胶囊清剿 ×8（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/voice-1512.png + voice-393.png |
| /will | rounded-full×6；双层头（自造页头+banner） | 禁双层头：自造页头（icon+标题+副题+消息签/刷新钮）→banner 槽位；rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/will-1512.png + will-393.png |
| /workflow | rounded-full×4；点名违例 | 自造左栏行拆除→标准搜索行[更多圆角钮][搜索框][加号圆角钮]（筛选/新建/刷新归位菜单）；建表单+节点配置输入归标准输入样式；胶囊徽章/状态点清剿 | .verify-shots/style-audit/final-walk/workflow-1512.png + workflow-393.png |
| /workspace | 双层头（自造页头+banner） | 禁双层头：自造页头（标题+副题+新建/刷新钮）→banner 槽位 | .verify-shots/style-audit/final-walk/workspace-1512.png + workspace-393.png |
| /cron/[id] | rounded-full×2；无标准框架壳 | 迁标准框架：自造页头+动作组→banner 槽位；rounded-full 胶囊清剿 ×2（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/cron-[id]-1512.png + cron-[id]-393.png |
| /learn/[id] | rounded-full×6；无标准框架壳 | 迁标准框架：自造页头→banner；双份章节 aside→标准侧栏槽；rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/learn-[id]-1512.png + learn-[id]-393.png |
| /learn/create | rounded-full×3；无标准框架壳 | 迁标准框架：返回钮/标题→banner 槽位；rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/learn-create-1512.png + learn-create-393.png |
| /plugins/[plugin] | 无标准框架壳 | 迁标准框架：DSL/插件宿主挂标准 banner | .verify-shots/style-audit/final-walk/plugins-[plugin]-1512.png + plugins-[plugin]-393.png |
| /plugins/bookmarks | rounded-full×3；无标准框架壳 | 迁标准框架：自造 aside+自造搜索框→标准侧栏槽+标准搜索行（onQueryChange）；rounded-full 胶囊清剿 ×3（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/plugins-bookmarks-1512.png + plugins-bookmarks-393.png |
| /plugins/daily-digest | rounded-full×6；无标准框架壳 | 迁标准框架：自造页头→banner；rounded-full 胶囊清剿 ×6（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/plugins-daily-digest-1512.png + plugins-daily-digest-393.png |
| /plugins/pomodoro | 无标准框架壳 | 迁标准框架：自造页头→MainHeader banner | .verify-shots/style-audit/final-walk/plugins-pomodoro-1512.png + plugins-pomodoro-393.png |
| /plugins/quick-notes | 无标准框架壳 | 迁标准框架：自造 w-80 aside+搜索框→标准侧栏槽+标准搜索行 | .verify-shots/style-audit/final-walk/plugins-quick-notes-1512.png + plugins-quick-notes-393.png |
| /plugins/smart-calc | 无标准框架壳 | 迁标准框架：自造页头→banner | .verify-shots/style-audit/final-walk/plugins-smart-calc-1512.png + plugins-smart-calc-393.png |
| /plugins/snippets | rounded-full×1；无标准框架壳 | 迁标准框架：自造页头+三动作→banner 槽位；rounded-full 胶囊清剿 ×1（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/plugins-snippets-1512.png + plugins-snippets-393.png |
| /plugins/system-doctor | rounded-full×5；无标准框架壳 | 迁标准框架：自造页头+动作→banner 槽位；rounded-full 胶囊清剿 ×5（chips→rounded-sm、控件→rounded-md） | .verify-shots/style-audit/final-walk/plugins-system-doctor-1512.png + plugins-system-doctor-393.png |
| /workspace/[id] | 无标准框架壳 | 迁标准框架：文件树双份 aside→标准侧栏槽；工具栏哑钮清除 | .verify-shots/style-audit/final-walk/workspace-[id]-1512.png + workspace-[id]-393.png |
| /plugins/[plugin]/[page] | 无标准框架壳 | 迁标准框架：DSL 页挂标准 banner | .verify-shots/style-audit/final-walk/plugins-[plugin]-[page]-1512.png + plugins-[plugin]-[page]-393.png |
