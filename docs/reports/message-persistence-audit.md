# 消息持久化全类审计（病灶类："切页回来消息消失"，2026-11-20）

> 用户令：彻底排查，不许打地鼠。本审计逐环盘点"消息产生 → 切页回来重放"完整链路，
> 列出全部"写了但读不回"的洞 + 修复状态。回归钉：`acp-proxy/e2e_message_persistence.py`。

## 一、链路逐环盘点（乐观渲染态 vs 服务端真源）

| 环 | 通道 | 真源？ | 审计结论 |
|---|---|---|---|
| 1. 发送 | onSend 乐观气泡 → `sessionDataMap`（chat-client 组件 useState） | ❌ 内存 | **组件卸载即清零**（SwipeablePanels 不保活，Next 路由切换=卸载）——乐观气泡不是持久化，切走必丢，只许当"发送中"占位 |
| 2. 传输 | ws session/prompt → ws_acp → agent | — | cwd:'/' 归一前 mimo 必炸（已修：ws_acp route cwd 归一） |
| 3. 落库 user | relay observe_client → `POST /api/sessions/{sid}/messages` → agent_messages | ✅ 真源 | **洞①（病灶主根）**：acp_sid 只在 session/new 捕获，**session/load 续用路径 acp_sid=None → 记账全哑**（`if not s: return`）——切回重连后所有新消息零落库。pi 早发、hermes 复发即此 |
| 4. 落库 assistant | relay turn 收口 → 同上（完整文本，不走 trajectory 500 截断） | ✅ 真源 | 同洞①；另：收口前进程死=尾答丢（turn 未收口，边缘） |
| 5. soulmate 特例 | 引擎自写 agent_messages（291 行/70 会话实证） | ✅ 真源 | 无洞（DEFAULT route 无 relay，靠引擎，实证覆盖齐） |
| 6. 读回 | loadHistory → `GET /api/sessions/{sid}/messages` → hermes messages 面 → agent_messages 面 → trajectory 回落 | ✅ | **洞②**：`!r.ok`（404=会话行不存在）**静默吞**——空列表零提示，用户以为"消息丢了"没线索。**洞③**：temp 会话直接 return 不读回（迁移失败会话=永远只活在内存）。**洞④**：hermes 面 rows 非空即 return 不合并 agent 面（混合写入会丢半边；触发罕见）。**洞⑤**：loadHistory `[]` deps 陈旧闭包（"本地缓存先显示"从未生效）+ 写入用 updateCurrentSessionMessages 跟 activeSessionId 漂移（飞入中切会话写错目标） |
| 7. 重放渲染 | loadHistory 映射 role/content/choice/attachments | — | 映射完备（user/assistant→user/agent、choice 解析、空内容过滤合理） |

## 二、洞清单与修复状态

| 洞 | 症状 | 根修 | 状态 |
|---|---|---|---|
| ① load 路径 acp_sid=None，relay 记账全哑 | 对话当时显示、切走回来消失（pi 早发/hermes 复发） | ws_acp：session/load 入参 session_id 即 acp_sid，直接补记捕获 | ✅ 本提交 |
| ② GET messages 404/失败静默 | 读回为空零线索 | loadHistory 失败可见提示气泡（本地无缓存才提示）+ console | ✅ 本提交 |
| ③ temp 会话不读回 | 迁移失败会话切页必丢 | 迁移失败已当场报错（前提交）；temp 窗口=未持久化的诚实边界，列表审计明示 | ✅ 报错可见（边界明示） |
| ④ hermes 面非空不合并 agent 面 | 混合写入丢半边 | 触发罕见（relay 会话 id 不落 hermes messages），列审计不改，回归钉可暴露 | ⚠️ 明示不修 |
| ⑤ 陈旧闭包 + 写入漂移 | 本地缓存不显示/写错会话 | deps 补 sessionDataMap；写入绑定参数 sessionId | ✅ 本提交 |
| ⑥ cwd:'/' mimo 必炸（前提交） | 发送零落库 | ws_acp cwd 归一 | ✅ 前提交 |
| ⑦ relay 消息不进 agent_messages（前提交） | 扫 messages 零命中 | persist_chat_messages 记账 | ✅ 前提交 |
| ⑧ _post 熔断冷却窗记账丢 | 冷却期消息不落库 | _post 既有"可见丢弃"warning；冷却为 opensoul 故障时的保护，明示风险 | ⚠️ 明示不改（保护语义） |

## 三、真源口径（用户拍板落文档）

**消息唯一真源=服务端（agent_messages；soulmate 引擎自写；trajectory 为读回回落备份）。
UI 重载=从真源回放；乐观气泡≠持久化（组件卸载即弃）；一切读回失败必须可见。**

## 四、回归钉

`acp-proxy/e2e_message_persistence.py [agent...]`（默认抽查 6 个）：
① session/new 发 nonce-A → ② **断开重连 session/load 发 nonce-B**（病灶场景）→
③ GET messages 断言 A、B 双路径 user+assistant 读回命中 → ④ 会话行+agent 身份在。
退出码 0=全过；证据 JSON 落 `docs/reports/evidence/persist-check/`。
