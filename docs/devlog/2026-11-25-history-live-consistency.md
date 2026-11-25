# 2026-11-25 「历史≠直播」根修：输出格式化器禁改写 + 消息时间戳同源 + 字母选项制

用户报障两连：①查看历史信息和当时显示的内容不一致（正文被砍成只剩图）；
②历史时间与直播时间差一点（22:02:38.046 vs 22:02:39.176）。
全局铁律（用户定稿）：**一条消息只有一个时间戳，实时和历史同源同显；所见即所得。**

## 病灶①：落库前输出改写（内容被砍）

- 模型流式输出"分析正文+架构图+结论"（406 chunk 全推给客户端=直播完整）
- 收尾 `output_formatter.format()` 的 code 分支把**整段回复替换成第一个代码块内文**
  （散文+图+结论→只剩图 370 字）才落库 → 历史残稿
- 语义缓存同样存了残稿（相似提问会重放残稿）——已换全文
- 根修：format() **只分类永不改写**（content 恒=原文；JSON 不再缩进美化、代码不抽内文）；
  消费方不再替换正文；回归测试 tests/test_output_formatter.py 锁契约
- 数据修复：agent_messages id=7801 从三源拼回全文 1769 字（轨迹行前500字节级精确+
  SQLite页残片前440字+日志LLM片段全文；正文逐字有据，段落空行/缩进按行文惯例复原，
  metadata 留 restored_2026_11_25 审计注记）

## 病灶②：时间戳=写库时刻≠显示时刻

- 直播气泡时间=客户端收首块建气泡（本地钟）；历史=DB timestamp=进度行节流首次落库
  （写库钟，晚1s+）→ 两面两个钟
- 根修（同源契约）：
  - `_msg_stamp()` 一次定格消息起始时刻；assistant 行落库 timestamp=定格值
  - 随帧下发 `_meta.ts`（ACP 标准 _meta 扩展），客户端气泡创建即用服务端值
  - 用户消息收 `_meta.client_ts`（发端时刻，合法窗口7天~未来5分钟，坏钟回落服务端收件时刻）
  - 群组/任务/流程消息本就是服务端一行真源两面同读，天然合规
- 回归 tests/test_message_timestamps.py（4例，当场抓反过一次窗口判断）
- **e2e 真实链路逐帧对表 PASS**（ts_sync_probe.py：真WS→真LLM→真入库，
  用户行=发端client_ts 精确、助手行=随帧_meta.ts 精确；冒烟会话已清理）

## 附：字母选项制（2026-11-25 用户定稿）

选择题一律选项 A/B/C/D：能点选的界面点选、微信等文本面回复字母，禁逼打字。
task_triage 选择卡 A/B/C（长文本含字母绝不误判，新增回归）、
flow_notify 审批/催办「A.批准 B.驳回 C.稍后再催」、
flow_api 新增 POST /flows/approvals/letter 字母裁决端点（已实测 C=A/B 路由同源）。

## 补：字母卡可点选（用户报障"不能鼠标选择"）

产品卡（task_triage/flow_notify）发的是纯文本 A/B/C 卡，没进 TaskChoiceMenu 可点
菜单（菜单只吃结构化 JSON 选项消息）——用户在界面点不了只能打字。
修复：src/lib/letter-card.ts 解析纯文本卡→可点菜单（点击=回字母，与微信同路由；
严格防误判：A 起连续、标签≤60 字、选项后禁正文行，普通长文本含字母不误判，
esbuild 实测三例）。chat-client 流式+历史两条路径同解，LLM 提问卡行为不变。
群组页现无此类选项卡场景，出现时接同款解析器。

## 补2：选项制全量落地（用户："所有选择性问题都应该是菜单式的"）

- 模型侧铁律入 _build_base_system_prompt「重要规则」首条：选择题一律 A/B/C/D 字母卡
  （首行问句+选项行），优先 clarify/ask_user 交互卡；禁「回复「1」」逼字问法。
  出字母卡→聊天界面自动渲染可点菜单（letter-card 解析器），文字渠道回字母同路由。
- 产品卡出口盘点：task_triage/flow_notify 全部 A/B/C 格式 ✓；「回复「N」」旧式卡
  只在微信 cron 机器人（文本面，本就字母作答），应用面无此形态。
- 群组回合复用同一人设（ACP session/prompt 同一 prompt）✓ 无需另改。

## 补3：图片"名称后面多了一行字"（微信文件卡名污染）

病灶链：模型执行旁白轮把路径和说明挤在一行（"…ai-basics-mindmap.png这两个检索…"），
UI 提取器 `MEDIA:(\S+)` 把整段粘连文本吞成文件名（截到第一个空格："…png这两个检索…
需求项"）——文件卡名后面多出一行字；浏览器 /api/file?path= 请求实锤污染路径。
微信正则（MEDIA_TAG_CLEANUP_RE）自带扩展名边界+CJK 终止符，两形态实测均安全（粘连=不提取）。
修复：UI 两处提取器（markdown-content extractMediaSegments / message-views）路径在
已知扩展名处收口（负向断言防目录穿越），node 实测三例（干净/裸路径粘连/MEDIA粘连）全过。
遗留：旁白混流本身是 narration_splitter 分类缺口（fail-safe 归正文），另行收敛。

## 补4：任务看板=群组设置同款样式 + 上看板/下执行过程

用户令：任务看板样式与群组设置一致，布局=上半任务看板、下半执行过程。
依据=群组设置（GroupManagePanel）既有结构语言：1:1 上下分区（flex-1 + border-t）、
标准头行（px-4 pt-3 pb-1 + h-7 w-7 rounded-full 圆钮）、行语言（px-4 py-2 +
hover:bg-muted/50、无边框、36px 图块对齐 SuperAvatar 行节奏）。
改动：AIGroupsTaskBoard 分上下两半（卡列表区/执行过程时间线区）；卡内两处内联
时间线（主任务/子任务）上移至下半统一面板（卡上「执行过程」按钮改为选中下半目标）；
去卡边框、行距对齐、刷新钮改标准圆钮、去说明性 helper 文案；组件体零删减
（TaskReviewPanel/重试/卡死黄条全保留）。
续（用户纠偏"规划/执行/验证/审查就是执行过程"）：阶段子任务行随时间线整体下移
——下半=阶段行（规划/执行/验证/审查）+时间线+任务评审；上半=纯任务卡头。
点卡=选中（bg-primary/15 纯填充），子任务「执行过程」钮=切时间线目标（非开关）；
首次开面板自动选中首个任务，手动清空后不自动跳。

## 涉及文件

agent/output_formatter.py（只分类）、agent/soulmate_agent.py（_msg_stamp/_text_update/
_valid_client_ts/_save_message(ts=)）、chat-client.tsx（_meta.client_ts、气泡用 _meta.ts）、
tests/test_output_formatter.py、tests/test_message_timestamps.py、ts_sync_probe.py
