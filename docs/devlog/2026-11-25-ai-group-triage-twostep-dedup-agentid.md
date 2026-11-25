# 2026-11-25 AI 群组三病灶根修：分流两步确认 / 群消息去重 / SoulMate 群回合协议修复

用户实测反馈（11-24 晚画架构图任务）暴露三问题 + 一条新裁定，本次一并根修。

## 用户裁定升级（推翻 2026-11-19"自动转、不让用户选"）

- 判级中/大 → **先给选择项**征求同意（含"按建议自动"默认项，一键走完）
- 同意后 → SoulMate 先给**建议成员名单+每人角色职责**，可调整（"把 mimo 换成 claude"）
- 确认后才建群/发任务。两步确认、默认自动、零强迫。

## 三病灶与根因

| 病 | 现象 | 根因 | 修法 |
|---|---|---|---|
| ① 擅自建群 | SoulMate 直接建任务群 | conversation_triage 判级即 dispatch（旧裁定产物） | 状态机 proposed→members_proposed→dispatched；短回复=拍板、长消息=新任务（提议作废留痕防吞话题）；单字"行"贪婪匹配移除 |
| ② 群里两个 Hermes（logo 不同内容同） | 每条消息双胞胎 | 双写：execute 面 INSERT 'result'（agent_name=id）+ _notify_group_chat INSERT 'agent_reply'（agent_name=显示名）——"单一写入源"被自己人破了；UI 头像按 agent_name 解析，大小写两种写法命中不同头像 | 删 execute 面 INSERT，_notify_group_chat 成唯一写入源（执行事实 success/full_length 进 metadata）；UI 头像改按 agent_id 解析 |
| ③ 群里"任务失败"但私聊能拿到图 | soulmate 子任务秒死 | _run_soulmate_turn 的 session/new **漏带 agent_id**，撞上 acp-proxy"禁默认顶替"铁律（-32602），每次握手即死；错误还被吞成"未返回有效结果" | session/new 带 agent_id=soulmate；四处失败路径如实报因（握手/prompt/异常原文进结果） |

## 关键教训

- **测试固化 bug**：test_soulmate_turn_chunk_stream 旧断言要求 result+agent_reply 双行=把"两个 Hermes"写成了契约。测试断言异常行为=bug 的防波堤。已改单条契约。
- 协议两端各自演进（acp-proxy 加严 agent_id、opensoul 侧调用方没跟）→ 握手级死亡。跨服务协议变更必须全调用方过一遍。
- 群组 SoulMate 私聊正常+群内必死的"玄学"=通道差异（DM 带 agent_id、群组链路没带），查 journal 一击即中。

## 验证

- acp-proxy tests：test_task_triage 17/17（新增成员调整/拒绝建群/防吞新话题用例）；全套 269 过 1 挂（browser_tools=浏览器通道未接桌面端，预存环境依赖）
- opensoul tests：soulmate_turn_chunk_stream/confirm_gate 20/20；预存挂（advisory 禁用裁定旧断言、tenant 隔离、cd45 行号窗口）已 stash 对照实证与本次无关
- **e2e 真实路径（triage_implicit_probe，真 WS+真 LLM）10/10 PASS**：
  P1 小任务直接办零打扰 → P2 选择项卡→回"1"→建群 53c8b9e7（Hermes 顾问/SoulMate 执行/MiMo 验证+深链）→ P3 选择项卡→回"自动"→流程 weekly-release-reconciliation 真跑（run_20261125085951_51939de0）；
  证据 data/triage-implicit-acceptance-1795568327.json

## 涉及文件

- acp-proxy/plugin/task_triage.py（两步确认状态机+成员建议+答复解析）
- acp-proxy/agent/soulmate_agent.py（_implicit_triage 短回复放行+注释归正）
- opensoul/src/api/ai_groups.py（去重单一写入源+session/new agent_id+失败报因）
- openmate/src/app/(app)/ai-groups/ai-groups-client.tsx（头像按 agent_id）
- tests：test_task_triage.py（改写+新增）、test_soulmate_turn_chunk_stream.py（单条契约）、triage_implicit_probe.py（两步确认版）
