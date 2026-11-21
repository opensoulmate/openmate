# 系统/监控 10 页归位标准 OpenFace 布局 — 逐页交付表

日期：2026-11-21。验证车道：`NEXT_DIST_DIR=.next-lane3013 npx next dev -p 3013`（用完即杀，未触碰生产 :3000 与 .next/）。
测试账号 e2e_spot_1120（token 注入，浏览器免输密码）。

## 标准契约（现行已归位形态）

- **三区固定**：LeftPanel（左栏）+ 主区 + 右列——右列宽 = **16rem/256px 与左栏等宽对称**（`--sidebar-width`/`SIDEBAR_WIDTH="16rem"` 同源；壳 `main-panel.tsx` aside `lg:w-[16rem]`，400px 作废）。真点实测（/monitoring 开详情，1512）：右列 x=1256 w=**256**，256==256 对称。
- **PanelShell 标题行同壳**：页内标题行一律 PanelTitleRow（h-12、icon 14px、title text-xs font-medium、subtitle/count text-[10px]、actions 槽），与 RightPanel/PanelShell 标题行同一组件。改前各页自成一派大头实测 44~218px 不等；改后统一 y=96 h=48（banner 下第一行，与左栏搜索行同一水平线族）。
- **bg-background 三区一体**：浮层/壳级面板 bg-card→bg-background；内容卡片（bg-card 分层）照旧。
- **内容照旧零删减**：标题/副签/徽标/按钮全部进壳 slots 原样保留；registry/healer 数据口径（28 组件、自愈统计）零触碰（改后真点复核 28/28、28 results 逐处一致）。
- **l2-layout 行 token**：左栏行样式归统一 token（L2_ROW_BASE/L2_ROW_ACTIVE），去各页彩色描边选中态。
- **分割线**：仅保留既有线（原 border-b 保留 → divider 沿用；原无线 → divider=false 不带新线）。

## 逐页表格

| 页 | 改前违例（真点指认） | 归位改动 | 改后验证 |
|---|---|---|---|
| /registry | 自成一派大头 218px 块（h1 text-xl+副签两行+视图/刷新钮，py-4）、无统一标题行 | 标题行→PanelTitleRow h-12（icon/title/subtitle/actions 槽）；统计/筛选/卡片**零触碰**（刚修 28 组件口径原样） | 真点：标题行 y=96 h=48；stats 28/28、core8/platform10/advanced9/system1、一期3/二期10/三期6/四期9、28 results 逐处原样 ✓ |
| /healer | 大头 67px（Stethoscope20px teal+h1+自动诊断徽标+4 按钮组，py-4） | →PanelTitleRow h-12（icon/title/count/actions 槽，teal 徽标与 4 按钮原样）；诊断内容**零触碰** | 真点：标题行 y=96 h=48；统计卡/页签/空态原样 ✓ |
| /topology | 大头 67px（Network20px violet+h1+Graph 徽标+刷新） | →PanelTitleRow h-12（同槽迁移，内容零删减） | 真点：标题行 y=96 h=48 ✓ |
| /intelligence | 大头 65px（Brain24px+h1+Score 徽标+Collect/Refresh，p-3 lg:p-4） | →PanelTitleRow h-12（Score 入 count 槽，按钮入 actions 槽） | 真点：标题行 y=96 h=48 ✓ |
| /ai-engine | 滚动容器内嵌大头 44px（Brain24px+h1 text-xl+副签两行+自动/手动/刷新，无分割线） | 提出为统一行位 PanelTitleRow h-12（divider=false 无既有线）；滚动容器 flex-1 min-h-0 适配 | 真点：标题行 y=96 h=48 ✓ |
| /permission | 大头 44px 带内（Shield24px+h1 text-2xl+副签） | →PanelTitleRow h-12 统一行位（divider=false）；内容容器 flex-1 min-h-0 | 真点：标题行 y=96 h=48 ✓ |
| /soma-admin | ①大头 61px（Bot18px cyan+h1+徽标+刷新）②连接器详情=自造移动浮层 w-full（bg-card 壳+自带头部）+桌面内联列（w-80 索引+flex-1 详情双份） | ①→PanelTitleRow h-12②详情归位**三区固定右列**：workspace=PanelShell（壳 16rem=左栏等宽对称，标题行同壳+关闭入壳槽，titleDivider=false），双份详情体并一零删减（字段/开关/配置/错误全保留），bg-card→bg-background | ①真点：标题行 y=96 h=48 ✓②右列代码位验证（本环境连接器数据为空"No connectors"，选中态真点待有数据补拍；monitoring 同款右列 256px 已实测） |
| /admin | 四 tab 各自大头（system 65px Shield+h1+Refresh；permission 同 /permission 款；enterprise 65px+副签+健康徽标+刷新；soma 同 /soma-admin 款+soma 详情浮层） | 四处标题行→PanelTitleRow h-12（内容零删减）；soma tab 详情归位右列（onWorkspace 通道上浮 PageLayout workspace=PanelShell，16rem 对称，切 tab 自动清列）；tab 条=内容导航照旧 | 真点：tab 内标题行 y=145 h=48（tab 条下统一行位）✓；soma 详情同 soma-admin 备注 |
| /dashboard | 左栏器官行自画一套（px-3 py-2 hover:bg-muted/50+激活 bg-muted/70，无 rounded/muted token） | 行样式→L2_ROW_BASE/L2_ROW_ACTIVE 统一 token；路由语义/状态点零变化 | 真点：左栏行样式同套 token ✓；图表/卡片/横幅已合标准形 |
| /monitoring | 左栏四套 sidebar 行各画一套（px-2 py-2 rounded-lg+橙/绿/primary 描边选中态） | 四处行样式→l2-layout 统一 token（rounded px-3 py-2 hover 同套+L2_ROW_ACTIVE），行结构/数据/交互零变化 | 真点：选中器官（Healer 行）右列 aside x=1256 **w=256**（16rem 与左栏等宽对称）✓；RightPanel 双详情本就统一壳 |

## 右列宽度（新规格）

- 标准：右列宽=左栏宽（同一度量 16rem/256px），左右对称；400px 作废。
- 壳值由主布局线交付（`packages/openface/src/components/main-panel.tsx` aside `lg:w-[16rem]`，工作树内已落地）；本车道页面全部经 `workspace=` 消费壳值、内容零硬编码宽度（soma-admin/admin 桌面索引列 w-80=内容栅格列非右列，既有判定保留）。
- 真点实测：/monitoring 开详情 1512 —— 左 256 / 右 256（x=1256，256+256+主区=1512）。

## 证据

- `docs/reports/openface-sys-shots/before-desktop/`（11 张：10 页+docs 基准，1512×852）
- `docs/reports/openface-sys-shots/before-mobile/`（11 张，393×852）
- `docs/reports/openface-sys-shots/after-desktop/`（10 页+monitoring-selected+soma-admin-selected）
- `docs/reports/openface-sys-shots/after-mobile/`（10 页+soma-admin-selected）
- 改后标题行探针（DOM 实测）：registry/healer/topology/intelligence/ai-engine/permission/soma-admin=**y=96 h=48**，admin tab 内=**y=145 h=48**（tab 条 96~145 后），banner 行=y=48 h=48。

## 2026-11-21 续：跨车道形态收敛（页头→banner slots）

主布局线交卷后全量对表：器官/功能车道（limb/nest/gene/sense/search/discovery 等）把自造头统一迁 **MainHeader banner slots**（标题/徽标/操作钮原样迁移零删减，页内无标题行，内容自 y=96 起=基准 /docs 同形）。为「整个系统的门面」全系统统一，本车道 6 张单头页（registry/healer/topology/intelligence/ai-engine/permission）+ soma-admin 页头按同款收敛：PanelTitleRow 位→banner `title/icon/badge/headerActions` 槽，文案逐字迁移零删减；registry/healer 数据口径继续零触碰（既有分割线随容器保留）。/admin 四 tab 内标题行保留为 **tab 段头**（PanelTitleRow 同壳；逐 tab 交互钮回调在 tab 组件内，body-map 现行归位形态同允内容段头）。改后真点复核：banner 承载标题/徽标/操作钮、内容区 y=96 起、右列 256px 对称维持。

**提交（二次归位逐页）：** registry(amend 合入原页提交)/healer/topology/intelligence/ai-engine/permission/soma-admin 各一条「页头二次归位 banner slots」。

## 遗留/备注

1. **soma-admin/admin-soma 连接器选中态真点**：本测试环境连接器数据为空（"No connectors"），右列详情代码位已按统一右列接线（workspace=PanelShell 16rem）；有数据后补拍选中态即可（monitoring 同款右列已实测 256px）。
2. ~~跨车道形态差异~~ **已收敛**：本车道已按器官/功能车道同款（MainHeader banner slots）二次归位 7 处页头（见上节）；admin tab 段头保留 PanelTitleRow 同壳（含逐 tab 交互钮，回调在 tab 组件内）。
3. **修复顺带根除的构建级故障**：Tailwind v4 自动扫描把未忽略的车道构建目录（.next-3012/.next-3014 陈旧 chunk 含损坏控制字符类名）当源码回灌 globals.css 产物致 dev 500——`.gitignore` 补 `.next-*` 断污染环（commit dc73cf97，.next/ 生产目录未触碰）。

## 提交清单（逐页增量，显式路径）

- dc73cf97 fix(build): .gitignore .next-*
- f90f96cc fix(registry) 标题行同壳（内容零触碰）
- 8d9da25a fix(healer) 标题行同壳（内容零触碰）
- 7efde029 fix(topology) 标题行同壳
- cc9cf7ff fix(intelligence) 标题行同壳
- fcca9c6c fix(ai-engine) 标题行同壳（内嵌头提出）
- 75408bab fix(permission) 标题行同壳
- d905909c fix(soma-admin) 标题行同壳+浮层 PanelShell
- 2acbd3a5 fix(admin) 四 tab 标题行同壳+浮层 PanelShell
- 40f3d97b fix(dashboard) 左栏 L2 token
- de38a188 fix(monitoring) 左栏 L2 token
- （本页续）fix(soma-admin) 连接器详情归位三区固定右列
- （本页续）fix(admin) soma tab 详情归位右列（onWorkspace 通道）
