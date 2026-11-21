# 器官页一批归位标准 OpenFace 布局（13 页）交付报告

**日期：** 2026-11-21 · **车道：** 器官一批（/soul /cortex /nerve /vein /sense /immune /vital /marrow /gland /gene /echo /mirror /link）
**标准：** docs/page-layout-plan.md 统一模式 + src/components/l2-layout.tsx + openface PanelShell/PanelTitleRow（现行已归位形态）+ right-panel-unify-report.md 验收先例。
**右列宽度（新规格，400px 作废）：** `16rem`（256px）= 与左栏同度量（`--sidebar-width`/`SIDEBAR_WIDTH="16rem"` 同源），左右对称。壳宽度由主布局线改（openface main-panel.tsx aside `lg:w-[16rem]`），本车道消费新值。
**色值真源：** `#282a36`（bg-background）三区一体；改前面板面色 `#2d2f3d`（bg-card）为违例色。
**验证：** 自有 dev（:3011，NEXT_DIST_DIR 隔离，验证完即杀，未碰 .next/ 生产目录与 :3000）；改前=git worktree 433e28bd 真点复现；桌面 1512 + 移动 393；测试账号 e2e_spot_1120。tsc --noEmit 零错。

## 一、改前违例真点量化（13 页同构 + 4 页右列专项）

全部 13 页改前同构违例（`before/*.png` 实测）：

| 违例 | 实测（改前） |
|---|---|
| 结构/标题行：自造头双层标题 | banner（MainHeader h-12，y=48–96）下再叠自造标题条 `[256,96,1256,81]`（81px，`border-b px-3 lg:px-6 py-4`+色块 icon+h1+副签），`h1count=1` 页名二次重复——违「PanelShell 标题行同壳/标题行走统一实现」 |
| 配色：自造 chrome 色 | 自造头彩色 icon 块（`bg-*-500/10`/`bg-gradient-to-br from-*/to-*`）；渲染实测渐变数：soul 0 / cortex 0 / nerve 1 / vein 0 / sense 2 / immune 1 / vital 0 / marrow 5 / gland 5 / gene 1 / echo 0 / mirror 0 / link 0（含内容区渐变提交钮，后续扫漏项由器官二车道清） |
| 留白 | 自造头 81px 双头占用标题带；列表侧栏列 `w-80` 固定宽（echo/mirror/link）挤压主区 |
| 右列（vein/echo/mirror/link 专项） | 文件/模板/沙盒/连接器详情=自造双变体（移动端 `absolute inset-y-0 right-0` 浮层+自造 `h-12` 头+`bg-card #2d2f3d` 面色；桌面端内联列/内联卡）——非 PanelShell、非固定右列、非三区一体。真点：before 移动浮层 `[0,48,393,756]` bg=`rgb(45,47,61)`=#2d2f3d（`vein-detail-393.png`） |

## 二、逐页交付表（违例点 / 改动 / 证据路径）

证据根目录：`~/openmate/.verify-shots/organ-layout/`（before/ after/）。

| 页 | 违例点（改前） | 改动 | 证据（before → after） | 提交 |
|---|---|---|---|---|
| /soul | 双层标题（自造头 81px+h1 重复）；violet 色块 icon | 头内容→banner slots（title=t(soul.title)/icon=Brain/badge=organTag/刷新钮=headerActions，零删减） | before/soul-1512.png → after/soul-1512.png（banner `[256,48,1256,48]` h-12，h1count 0） | e6cc34f6 |
| /cortex | 双层标题（同构）；primary 色块 icon | 同上（title=OpenCortex/icon=Brain/badge=organTag.cortex） | before/cortex-1512.png → after/cortex-1512.png | 32d63b03 |
| /nerve | 双层标题；渐变 icon 块（gradient×1） | 同上（title=⚡ Nerve — …/icon=Zap）；事件展开=内容行为原样留主区 | before/nerve-1512.png → after/nerve-1512.png | 68a66bbe |
| /vein | 双层标题；文件详情自造双变体（移动浮层 bg-card+自造 h-12 头 / 桌面内联卡） | 头→banner slots（含上传+隐藏 file input+刷新，零删减）；详情→workspace+PanelShell（icon/名称/类型签/关闭入壳 slots；移动 49 行紧凑正文+桌面 182 行全量正文（哈希/文件ID/版本史/更新版/操作条）**各自原样保留零删减**） | before/vein-1512.png、before/vein-detail-1512.png、before/vein-detail-393.png → after/vein-1512.png、after/vein-detail-1512.png、after/vein-detail-393.png | 9dfcb924 |
| /sense | 双层标题；渐变 icon 块（gradient×2 含内容钮） | 头→banner slots（title=👁️ Sense — …/icon=Eye） | before/sense-1512.png → after/sense-1512.png | b4f9ab4e |
| /immune | 双层标题；渐变 icon 块（gradient×1） | 头→banner slots（title=t(immune.t05460)/icon=Shield） | before/immune-1512.png → after/immune-1512.png | b07758fb |
| /vital | 双层标题；emerald 色块 icon；时间戳+刷新钮混入自造头 | 头→banner slots（时间戳+刷新钮→headerActions 原样） | before/vital-1512.png → after/vital-1512.png | e45f89ac |
| /marrow | 双层标题；渐变 icon 块（渲染 gradient×5 含统计卡渐变底） | 头→banner slots（title=Marrow — …/icon=Bone）；统计卡渐变底由器官二车道扫漏清（326fc46d） | before/marrow-1512.png → after/marrow-1512.png | dbf41d33 |
| /gland | 双层标题；渐变 icon 块（gradient×5 含统计卡渐变底） | 头→banner slots（title=Gland — …/icon=Zap）；统计卡渐变→平面色阶（03eae2f9 器官二车道） | before/gland-1512.png → after/gland-1512.png | 90016096 |
| /gene | 双层标题；渐变 icon 块（gradient×1 头+5 渐变提交钮） | 头→banner slots（title=🧬 Gene — …/icon=Dna）；渐变提交钮→实色（82f00ec6 器官二车道）；技能历史展开=内容行为留主区 | before/gene-1512.png → after/gene-1512.png | f8e518df |
| /echo | 双层标题；模板详情自造双变体（移动浮层/桌面内联列）；列表 w-80 | 头→banner slots（title/icon/badge+刷新钮）；模板详情→workspace+PanelShell（icon=模板图标/名称/分类签/删除入壳 slots）；正文 87 行移动/桌面逐行核对等同原样迁移；列表 w-80→全宽；⚠ 曾误吞创建模板弹窗→已补回 | before/echo-1512.png、before/echo-detail-1512.png → after/echo-1512.png、after/echo-detail-1512.png、after/echo-393.png、after/echo-detail-393.png | c449d652 + 8c0a63e1（补弹窗） |
| /mirror | 双层标题；沙盒详情自造双变体；列表 w-80 | 头→banner slots（清理+建沙盒+刷新钮 tab 条件原样）；沙盒详情→workspace+PanelShell（名称/状态签/暂停+快照+销毁 actions）；列表 w-80→全宽；模板动作卡=内容表单非面板，留主区 | before/mirror-1512.png → after/mirror-1512.png、after/mirror-detail-1512.png、after/mirror-template-panel-1512.png | c94359c3 |
| /link | 双层标题；连接器详情自造双变体；列表 w-80 | 头→banner slots（事件日志+新建+刷新钮）；连接器详情→workspace+PanelShell（名称/测试/发送/删除 actions）；列表 w-80→全宽 | before/link-1512.png、before/link-detail-1512.png → after/link-1512.png、after/link-detail-1512.png、after/link-393.png、after/link-detail-393.png | 381ebdc1 |

## 三、改后验收实测（对基准 docs/monitoring 归位后形态）

| 验收项 | 基准 | 实测（改后） | 结果 |
|---|---|---|---|
| 标题行 | MainHeader banner h-12（y=48–96）唯一 | 13/13 页 banner `[256,48,1256,48]`，`h1count=0`（h1 重复清零） | PASS |
| 右列宽=左栏对称 | 16rem/256px（续④钉值） | vein/echo/link 开详情：aside `[1256,48,256,756]`，左栏 256 == 右列 256，right=1512 | PASS |
| PanelShell 标题行同壳 | PanelTitleRow h-12 + border-b（y=96 同水平线族） | `[1257,48,255,48]` h=48；slots：icon/标题/次签/动作/关闭（echo「✅｜任务完成通知｜task」、link「e2e_layout_check｜Test｜Delete」、vein「b.txt｜Text」） | PASS |
| bg-background 三区一体 | #282a36 | aside bg=`rgb(40,42,54)`=#282a36（1512+393 均测）；改前浮层 `rgb(45,47,61)`=#2d2f3d 违例色已灭 | PASS |
| 移动 393 | shell `max-lg:w-full` 全宽浮层 | vein/echo/link 详情 aside `[0,48,393,756]` 全宽，bg #282a36 | PASS |
| 内容照旧零删减 | 恢复令 | 迁移均为原样搬运：banner slots 文案/按钮全保留；echo 正文 87 行、vein 桌面 182 行/移动 49 行逐行核对；echo 误删弹窗已补回（8c0a63e1） | PASS（含 1 次已修复事故） |
| tsc --noEmit | 零错 | 零错 | PASS |

## 四、如实边界（非本车道/待拍板）

1. **无选中详情态的 7 页**（soul/cortex/sense/immune/vital/marrow/gland）：无「选中项详情」内容源，右列=选中触发空态（与 /docs 未选中同形，禁发明结构）；若要求常驻右列内容，需拍板内容源。
2. **主区内嵌展开行为**（nerve 事件展开、gene 技能历史展开）与 **mirror 模板动作卡**：内容级行为/表单非面板，按「内容照旧」留主区（同 C 类浮层内容自带头先例）；若要求也入右列，待用户拍板。
3. **mirror 沙盒详情右列**：测试环境无沙盒数据，右列态未真点（代码与 echo/vein/链接同壳同构）；模板动作卡真点见 `after/mirror-template-panel-1512.png`。
4. **二次扫漏清单（right-panel-unify-report 续③）**：器官强调渐变 6 页（gene/sense/gland/immune/nerve/marrow）已由**器官二车道**逐页清完（82f00ec6/7966c32f/03eae2f9/ccdda92b/737af542/326fc46d），本车道复核零残留（`bg-gradient-to` 计数 0）；body-map/graph 400px→16rem 消费亦已由器官二车道完成（a1476f38/1f4f0711/551b2f2f）。插件/功能页项归工具知识车道；余 `plugins/snippets`、`plugins/quick-notes` 各 1 处 `shadow-lg` 为浮动 toast 高光非面板 chrome，判非违例登记。
5. **dev 纪律**：:3011（NEXT_DIST_DIR 隔离）用完即杀；改前证据用 git worktree 433e28bd 独立 dev 复现（验证后已删）；未碰 .next/、:3000 生产与他人 dev（:3014）。
