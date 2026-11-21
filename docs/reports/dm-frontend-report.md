# DM 前端接线验收报告（用户私聊 → OpenMate UI）

日期：2026-11-21　验收窗口：d1–d36（桌面 1512）+ m1–m8b（移动 393）+ v1–v4（同款对比）
证据目录：`docs/reports/dm-frontend-shots/`（52 张真点截图，d/m/v 编号与本报告对应）
后端基线：opensoul 提交 `4f7112ab`（DM 8 API 全绿 54 测试）——本报告只覆盖前端。

## 一、交付物与布局标准

- **布局照现行标准**：右列 256px 与左栏对称、PanelShell 统一壳（packages/openface）、
  bg-background 三区一体、面板家族同簇互斥（/chat [检查点][工作区]、/ai-groups→/chat?view=groups
  [任务看板][群组管理][工作区]）。组件命名跟视觉位置。
- **DM 会话进现有会话树/聊天窗**，不开新页、不发明结构。会话树 DM 行（kind='dm'）：
  peer 头像+昵称+未读徽标，与 agent 会话同列表共存（`conversation-tree.tsx`）。
- **DM 聊天窗复用现有消息链 UI**：气泡=MessageBubble+MarkdownContent 同款；流式无需
  （人↔人直聊）；WS 实时收发（`/api/dm/ws`，connected/dm_message/dm_read/pong 帧，
  dm_message.mine 按收方视角）；已读回执=对方 dm_read 事件覆盖我最后一条消息时展示「已读」。
- **入口**：搜索/用户目录选人发起会话（GET /api/users/directory?q=&limit=&offset= 搜索联想，
  三键 id/昵称/头像）；加号菜单仅 [新建会话][新建群组][创建智能体]——「添加联系人」**不上**
  （好友未立项）。
- **未读计数接入现有徽标体系**：会话树行徽标（RowUnreadBadge 真服色）、过滤条徽标、
  底栏总数——数据源=wsUnread（WS 自增）与服务端 unread_count 取大；点开清零、
  WS 来信复红（微信语义，提交 `fc5fdd52`）。

## 二、openface 聊天共用脸（一处实现，三消费方）

2026-11-21 用户令「输入框/预览/工具条抽 openface 共用组件，DM 禁另起一套」执行（提交
`refactor(openface)` 三件套）：

| 组件（packages/openface/src/components/） | 职责 | 消费方 |
|---|---|---|
| `chat-composer.tsx` — ChatComposer + ChatToolButton | 输入框统一壳（圆角卡片+编辑器槽+展开区槽+单行工具条）+ 工具条统一按钮 | SmartPrompt（=agent 会话/群组/DM 的输入框本体） |
| `chat-timeline.tsx` — MessageTimelineRail + deriveTimelineEntries/useTimelineActiveIndex | 竖轨预览（刻度+悬停浮层+点击跳转；原 message-timeline 忠实迁入，96% rename） | chat-client、ai-groups-client、dm-chat-view |
| `chat-stream.tsx` — ChatStream + ChatEmptyState | 消息流壳（滚动/间距/左右竖轨槽统一只此一份）+ 空态统一脸 | chat-client、ai-groups-client、dm-chat-view |

- DM 窗输入框=**SmartPrompt 同一组件**（v1/v2 并排对比同款：CodeMirror+表情/收藏/✨/清空
  工具条一致）；竖轨预览 DM 补齐（左轨=对方消息、右轨=我的消息，v2/v3 在场）。
- 滚动差异消除：ai-groups 的 `pl-3 pr-11` 特例边距并入 ChatStream 统一值。
- 气泡=既有 MessageBubble（本来就共用）；空态=ChatEmptyState（DM 消费）。
- **零删减边界**：输入框上方的 preview 态（文件/网页预览）属预览流专用，非按钮簇，未动。
- `src/components/message-timeline.tsx` 删除（实现已迁 openface，全部消费者改引
  `@opensoulmate/openface`；tsconfig paths 直映 src，无需包内 build）。
- SmartPrompt 工具条按钮改用 ChatToolButton（同款样式字节不变）；「文件」按钮改为
  onFileClick 未传即不渲染（禁哑钮，与 MessageBubble 动作钮同规则）。

## 三、检查点面板真 bug（根修，提交 `ebd2c8ad`）

- 症状：点「切换检查点」右列不出面板。
- 根因：`chat-client.tsx` 移动互斥判据 `(sidebarOpen || rightPanelOpen)` ——面板家族入右列后
  `rightPanelOpen` 含检查点面板自身，面板打开瞬间判据恒真**自关**（移动端必现；
  桌面首测失败为 dev 进程当次崩溃所致的独立事故，见披露③）。
- 修复：判据只认 `sidebarOpen`（右列家族互斥由 rightPanelView 单一真源接管）。
- 验证：m8/m8b 移动端开→关→重开全绿；v4 桌面回归绿；d30–d36 桌面全环
  （保存检查点→1 个检查点→回滚→面板收起）绿。

## 四、真点验收表（真鼠标点击，全部证据在 shots/）

| 批 | 内容 | 结果 |
|---|---|---|
| d1–d28 | DM 全链路：好友列→DM 窗→实发消息→B 回复 WS 实时到达→「已读」回执→跨端未读归零→徽标复红→筛选六项（提及=诚实空态）→加号三项无「添加联系人」→新建群组表单→群组行→群组会话入聊天窗→面板互斥→工作区文件树→底栏无 AI群 | 全过 |
| d29–d36 | 检查点面板：全状态路径（含群组视图→会话切换→checkpoints）、开/关/重开、与工作区互斥、保存→条目→回滚 | 全过 |
| m1–m8b | 移动 393：好友列/DM 窗（SmartPrompt+竖轨同款在场）/群组列/群组视图/四面板（任务看板·群组管理·工作区·检查点，互斥切换） | 全过 |
| v1–v4 | 同款对比：agent 窗与 DM 窗并排（输入框组件同款、竖轨 2 条在场、零错误）；DM 实发消息 12→13 条 | 全过 |

## 五、测试数据清理（2026-11-21，opensoul `data/opensoul.db`）

- 删 `e2e_dmpeer_1121`（166d317d-…）、`e2e_dmprobe_tmp`（e786edc2-…）两账号（users、user_identities）。
- 删 DM 会话 `dm:e1bb8759-…`、`dm:0905e146-…`（探测残留）及全部消息 15 条（含 7411–7422）+ session_reads 4 条。
- 复核：目标消息/会话/账号均 0 行残留；e2e_spot_1120（A 主测试号）及其余 e2e 账号按令保留。

## 六、披露与遗留（如实）

1. **三列未读徽标（好友|AI|群组）暂停**：用户「三列未读提醒」令执行到 ContactsTabs 加了
   `badges` 可选 prop + 徽标 span 后，紧急冻结令下达（搜索框/ContactsTabs 样式不许碰）。
   该文件随后已被回退至验收版（工作树与 `2efdbfe6` 一致，我的 badges 改动已不在树上）。
   徽标数据源方案（好友=DM 未读和、AI=agent 会话未读和、群组=未读水位群数）未接线，
   待回退令明确后再定做否。
2. **:3000 孤儿实例**：发现一个非本车道启动的 `next-server`（cwd=openmate，16:41 起，
   供给旧编译——DM 窗仍渲染旧输入框）。未动它；本报告验收全部走自起 :3271 dev
   （用完即杀）。
3. d29 桌面首测「点不出」当次为 dev 进程崩溃事故（随后进程消失、tab 入 about:blank）；
   其后全状态路径复测均绿，代码层唯一真 bug 即第三节的移动端自关。
4. 构建按令留给用户统一执行（我方未跑 build、未碰 .next/）；收尾构建 BUILD_ID 时戳需 ≥
   `ebd2c8ad`（本轮最新提交）。

## 七、提交清单（本轮，显式路径）

- `fc5fdd52` fix(badge): 徽标再点亮（WS 来信复红）
- `542abdd4` fix(dm,groups): WS StrictMode ref 中毒根修 + fetchGroups 自动选中移除
- `refactor(openface)` 聊天共用脸三件套 + SmartPrompt/群组/DM 消费（含 message-timeline 迁出删除）
- `ebd2c8ad` fix(chat): 检查点面板移动端自关根修 + 消费 ChatStream
