# 工具/知识 17 页归位标准 OpenFace 布局 · 逐页交付表（2026-11-21）

> 总令（用户原话）："你给我把openface仔细弄好了，openface是整个系统的门面" "还有很多页面没有使用标准openface布局" "全部给我调整"。
> 标准 = docs/page-layout-plan.md 统一模式 + l2-layout token + openface PanelShell/PanelTitleRow（现行归位形态）；
> 验收先例 = right-panel-unify-report.md（h-12 标题行、bg-background 三区一体、色值真源 #282a36）。
> **规格更新（本轮）**："右列宽度调整成跟左栏一致的吧""看起来对称的"——右列宽 = 与左栏等宽对称 **16rem(256px)**（400px 作废），
> 壳（openface main-panel aside）已由主布局线改 `lg:w-[16rem]`，本车道页面全部经 `workspace` prop 消费新值（零硬编码宽度）。
> UI 铁律：内容照旧零删减、布局组件只做壳 slots、禁建新页禁发明结构、高度不动。

## 一、统一契约（本轮归位形态）

| 契约项 | 值 | 验证 |
|---|---|---|
| 三区 | 左栏(LeftPanel 经 setPageSidebar) + 主区(PageLayout children) + 右列(workspace prop→RightPanel/PanelShell) | 17/17 左栏 x=0 w=256；右列 aside x=1256 w=256 |
| 右列宽 | **16rem = 256px = 与左栏同度量对称**（`--sidebar-width`/`SIDEBAR_WIDTH="16rem"` 同源；`workspace` prop 消费壳值，页面零硬编码） | /devlog 开详情实测：左 256 == 右 256，x=1256+256=1512 满宽对称 |
| banner | MainHeader h-12 单头（y=48→96），icon/title/badge/headerActions 槽承载页头全部文案/按钮（原样迁移零删减） | 17/17 分割线 y=95 一条水平线（trajectory 修复后同款） |
| 标题行/面板壳 | RightPanel=PanelShell 同壳（h-12 标题行 token 与 BoardPanel 同源） | 逐页 workspace 皆 RightPanel |
| 色值 | bg-background(#282a36) 三区一体；分区线 border #44475a 1px | 取样 x=100/756/1450 y=500：三区基底 #282a36 一致（浮动卡片 #2d2f3d 为内容色） |
| 移动 393 | 右列/浮层 max-lg 全宽 w-full；移动左栏浮层 18rem(SIDEBAR_WIDTH_MOBILE)+bg-background | 17/17 after-393 截图 |

## 二、17 页逐页交付表

改前证据：`.verify-shots/openface-17/before/{page}-1512.png`+`-393.png`（34 张）；改后：`…/after/`（34 张，1512×852/393×844 尺寸断言全过）。
违例行号=改前代码行（git 可溯）。"双头"= 内容区自造页头（h1+图标块+副签+按钮）与 banner 并存。

| # | 页面 | 改前违例（真点+代码） | 归位改动 | 改后（对基准） | commit |
|---|---|---|---|---|---|
| 1 | /spending 开销 | 无左栏无右列（像素 y=500 全宽无分栏）；标题 💰 emoji 混排（banner title="💰 花销统计"） | 左栏会话清单(LeftPanel) + 右列会话详情(RightPanel) + banner icon/title 双槽；表格行点击=选中联动 | 左 256/右 256 对称；bg 三区一体；内容（统计卡/表格）照旧 | 870554f4 |
| 2 | /capture 采集 | 双头（capture-client.tsx:127-141 自造 Header：图标块+h1+副签+刷新钮，banner title="采集" 又一头）；无左/右列 | 双头迁 banner 槽（icon/title/headerActions，文案/刷新钮原样）+左栏捕获记录列表+右列选中捕获详情（url/内容/描述/关键词）；卡片点击选中 | banner y=48-96 单头；三区 256 对称 | 6775192e |
| 3 | /changelog 版本日志 | 双头（changelog-client.tsx:110-125：GitBranch 图标+h1+版本 pill+刷新钮）；无左/右列 | 双头迁 banner 槽（icon/title/badge/headerActions）+左栏组件清单+右列选中组件详情（状态/依赖表/创建时间）；组件卡点击选中 | 同上 | 613816b6 |
| 4 | /knowledge-requests 知识库共享 | 双头（knowledge-requests-client.tsx:85-98：h1+描述句+新建钮）；无左/右列 | 双头迁 banner 槽+左栏请求清单（状态图标/徽标行）+右列选中请求详情（描述/申请人/审核备注）；卡片点击选中 | 同上 | 94312483 |
| 5 | /search 搜索 | 双头（search-client.tsx:124-135：渐变图标块 bg-gradient cyan→blue+h1+副签）；无左/右列 | 双头迁 banner 槽（渐变图标块随之归位为 banner icon 槽）+左栏结果清单+右列结果详情预览（摘要/内容/score）；结果卡点击选中 | 同上；二次扫漏 search(1 渐变)随本改动消灭 | 7f3d2ca4 |
| 6 | /tags 标签管理 | 双头（tags-client.tsx:127-155：渐变图标块 amber→orange+h1+副签+刷新/新建钮）；无左/右列 | 双头迁 banner 槽+左栏标签清单（色点行）+右列选中标签详情（用量/时间/编辑删除）；标签卡点击选中 | 同上；二次扫漏 tags(1 渐变)随本改动消灭 | 2dc8ae13 |
| 7 | /timeline 时间线 | 双头（timeline-client.tsx:215-251：Clock 图标+h1+统计 pill+同步/刷新/清理三钮）；无左/右列 | 双头迁 banner 槽+左栏事件清单（emoji 行）+右列选中事件详情（含 detail 记录展开）；事件行点击=选中+内联展开联动（EventsList onSelect prop） | 同上 | 27cff15d |
| 8 | /marketplace 市场 | 双头（marketplace-client.tsx:242-268：Store 图标+h1+副签+同步全部钮）；无左/右列 | 双头迁 banner 槽+左栏来源清单（类型图标行）+右列来源详情（url/开关/同步错误）；SourceGrid/SourceCard 加 onSelect/selected | 同上 | e8990597；hooks 顺序修复 e4eef481 |
| 9 | /tasks 任务收发台 | 无左栏无右列（像素全宽）；banner 缺 icon | 左栏工单清单（分桶/未验证行）+右列工单详情（指令/验收证据/交付物）；TaskTable 加 onSelect/selectedId 行选中 | 三区 256 对称；分流记录面板/表格照旧 | 37442bfb |
| 10 | /cron 定时任务 | 有左栏（早前归位）但无右列；banner 缺 icon；旧注释"selectedJobId 不进 workspace"=旧全局通道语义 | 右列选中任务摘要（agent/交付/下次运行/prompt+查看完整详情入口，/cron/[id] 整页路由保留=2026-11-19 根修语义不变）；左栏行点击=选中 | 左 256/右 256 对称 | 67c0cc3b |
| 11 | /graph 知识图谱 | 无左栏（计划:实体列表缺位）；右列自造壳曾 w-400px（宽度违例，主布局线 1f4f0711 已消费 16rem）；移动浮层底色 bg-card 异色 | 左栏实体清单（类型色点行，点击=画布同款 setSelected）+banner icon 槽+移动浮层 bg-card→bg-background；实体详情 PanelShell/画布交互照旧 | 三区齐；底色三区一体 | 551b2f2f（宽度消费 1f4f0711） |
| 12 | /trajectory 轨迹 | 双头（trajectory-client.tsx:285-320 Title bar：图标+h2+刷新/分析钮）；page 级 tab 条占 y=48-96 标准 banner 线（二级双头）；无左/右列；移动左栏浮层 w-80 bg-card 双违例 | Title bar 迁 banner 槽（返回钮=功能性留内容）+左栏会话清单（点击=既有 selectSession）+右列会话摘要（含查看轨迹详情入口）；tab 条下沉内容顶部（tabSlot，/knowledge 同款单头）；移动浮层 w-72(18rem) + bg-background | banner y=48-96 单头（分割线 y=95 全站同款）；三区 256 对称 | 685dee67；tab 条 f8c0804c |
| 13 | /skills 技能市场 | 双头二段（skills-client.tsx:285-300 内容区 h1+Puzzle 图标+描述+迁移/刷新钮；banner="技能" 又一头） | 内容区 h1 组原样迁 banner 槽（title/icon/headerActions）；左栏技能清单/右列技能详情（早前归位）不动 | banner 单头；三区维持 | 6401a98f |
| 14 | /mcp MCP客户端 | 双头二段（mcp-client.tsx:462-491 内容区 h1" MCP 服务器"+Plug 图标块+管理句+连接/工具徽标+刷新/添加钮） | h1 组原样迁 banner 槽（"MCP 客户端"/"MCP 服务器" 双标题文本均保留）；左栏/右列既有不动 | banner 单头；三区维持 | 1d937c62 |
| 15 | /learn 学习 | 三区已齐（早前归位）；二次扫漏 learn(2 渐变卡底)；before 截图被 boot 遮罩污染（"正在创建工作区"，像素 #262834 为遮罩非页面色） | 本车道核查判合规零改动；渐变 2 处由兄弟车道 8d26917c 消费（bg-primary/5 / bg-amber-50 平面化） | 三区 256 对称；bg #282a36（after 实测） | —（8d26917c 他车道） |
| 16 | /knowledge 知识库 | 三区已齐（A 类归位先例）；左栏行选中态 bg-violet 自定义色（L2 标准为 bg-primary/10，A 类验收已接受形态） | 本车道核查判合规零改动 | 三区 256 对称；分割线同款 | — |
| 17 | /devlog 开发记录 | 基准页（标准形态本体） | 零改动 | 基准：左 256==右 256，aside bg #282a36，border-l #44475a，标题行 y=48 h=48 三行一线 | — |

## 三、改后逐像素验收（桌面 1512 + 移动 393）

| 验收点 | 实测 | 判定 |
|---|---|---|
| 右列=左栏等宽对称 | /devlog 开详情：aside x=1256 **w=256** bg rgb(40,42,54) border-l 1px rgb(68,71,90)；左栏 x=0 **w=256** 同 bg —— 256==256，1256+256=1512 | ✅ |
| banner 单头 h-12 | 17/17 页面分割线 y=95 一条水平线（border #44475a 采样命中率 1.0）；trajectory 修复后同款 | ✅ |
| 三区 bg 一体 | 17/17 页 x=100 取样 #282a36（浮动内容卡 #2d2f3d 为内容色阶不动） | ✅ |
| 左栏分割线 | 17/17 x=255 = #44475a/#454754（1px，AA 边缘差 1 内） | ✅ |
| 移动 393 | 34 张尺寸断言 1512×852 / 393×844 全过；右列/浮层 max-lg 全宽；移动左栏 18rem | ✅ |
| 类型检查 | tsc --noEmit 0 错误（本车道文件逐次过；app-shell.tsx 报错为主布局线在途 WIP 非本车道） | ✅ |
| 回归 | 全部 17 路由 GET 200（after 会话日志）；/tags "Rendered more hooks" 崩溃已由 8fe1b422 热修，marketplace 同模式隐患 e4eef481 修 | ✅ |

## 四、损坏 Tailwind 类名 `h-[var(--app-heV…` 根修（肇因点名）

- **全仓扫描（rg -a --hidden --no-ignore，含被忽略文件）**：坏类名 `app-heV` 字节串**仅存在于生成物**——
  `.next-lane3011/`、`.next-lane3013/`、`.next-3014/` 三个车道 dev 目录（turbopack cache `*.sst`、`*.css.map`、`next-development.log`）。
  **所有源码文件零命中**（src/packages/scripts/docs 全量字节级 + UTF-8 合法性双查，无损坏文件）。
- **肇因**：`h-[var(--app-height,100vh)]` 类名家族（真源：`src/app/layout.tsx:82` + `src/components/app-shell.tsx:650`(100svh 变体) + `login-page.tsx`/`qr-confirm/page.tsx`(100dvh 变体)）在**并发车道写盘瞬间**被 Turbopack 类名提取器按有损 UTF-8 读入（`ight,`→`V␀\uFFFD,` 字节级损坏形态），坏候选灌入 transform 缓存后**跨重启自我复读**（缓存回放污染 CSS 生成→PostCSS 解析失败 500）。当时 3 个车道 dev 同时报同一 CSS parse error 即交叉印证。
- **修法**：①损坏期已过（源干净）②车道缓存物理清除（`.next-3014` 两次 wipe，**未触碰生产 `.next/`**）③`.gitignore` 已含 `.next-*/`（Tailwind 源扫描不读车道生成物）④清缓存后冷编译 17 路由全 200、CSS 错误清零（grep 'Parsing CSS source code failed' = 0）。
- **给各车道**：如本车道 dev 再报同款 CSS 500，`rm -rf .next-<lane>`（禁 .next/）+ 重启即愈。

## 五、hooks 顺序教训（消费知会）

用户知会 /tags 曾因"if(loading) 早返回位于 hooks 之前"崩 "Rendered more hooks"（8fe1b422 热修）。本车道逐文件复查：
marketplace 同模式隐患（早返回 line 230 < 新 hooks line 241/246）→ e4eef481 早返回移到全部 hooks 之后；其余 13 文件早返回均在 hooks 后或无早返回，graph 注册块曾短暂放错位、当轮即移回（hooks 全在 if(loading) 前）。

## 六、二次扫漏 14 页清单消费情况

本车道份额（功能页）：search(1 渐变图标块)、tags(1 渐变图标块)——均随本轮 banner 双头归位消灭；learn(2) 由兄弟车道 8d26917c 消费。
其余（器官 6 / 插件 3 / settings 1）由各车道消费完毕（gene 82f00ec6 / sense 7966c32f / immune ccdda92b / nerve 737af542 / marrow 326fc46d / gland 03eae2f9 / daily-digest 000078ca / bookmarks a449edda / plugins 256f1402 / settings eaa3d068）；chat-client(2 backdrop) 按登记"非布局违例不动"。

## 七、诚实边界

1. **before 截图 2 张被加载态污染**：/tags（数据 spinner）、/learn（boot 遮罩"正在创建工作区"，连带改前像素 #262834 系遮罩色非页面色——learn 判"色值违例"不成立，已更正）。违例指认以代码行为准（git 可溯），改前该 2 页如需纯净截图可由 `<commit>^` 工作树补拍。
2. **/spending 右列几何**为壳同源（workspace prop 同一 aside），其开态截图未取（测试账号无花销数据，无可点行）；对称证据取 /devlog 实测（同壳同宽）。
3. **/knowledge 左栏行选中态** bg-violet 系 A 类归位已验收形态，L2 标准 token 为 bg-primary/10——按"内容照旧"未擅改，待拍板。
4. **/timeline 内联展开+右列并存**：点击=选中(右列)+展开(内联) 双反馈，保留原展开交互不删；如要收敛为纯右列详情待拍板。
5. **/cron 右列=摘要+整页详情入口**：/cron/[id] 整页路由为 2026-11-19 根修语义，未删；右列摘要为标准三区补位（workspace prop=页面自身右列，非旧全局通道）。
6. **evolution-timeline 统计卡 inline-style 渐变**（linear-gradient 135deg）不在二次扫漏扫描口径（静态 class 扫描）未列入清单，未动；如需平面化待交办。
7. 生产构建：按令未做（父级统一收尾）；构建纪律 commit 后一次 build，BUILD_ID 由父级出。
