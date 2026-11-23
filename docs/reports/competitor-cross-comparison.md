# 三方横向对照表：我们 / Multica / VibeKanban / Squad × 调度 / 锁 / 心跳 / 预算 / 接入 / UI

> 2026-11-19 · 详证见 [[competitor-deepdive.md]]（每格断言都有 file:line 或〔文档/实测/静态〕出处）
> 「我们」= flow_engine + RBAC + Reflex/Pulse（现状基线：paperclip-control-plane-study.md §6，25✅/1◐/1❌）
> 图例：✅成熟 ◐有但弱/部分 ❌无 ⚠️有但有坑

## 总矩阵

| 维度 | 我们（flow_engine+Reflex/Pulse） | Multica | VibeKanban（已停运） | Squad/MissionControlHQ（托管） |
|---|---|---|---|---|
| **① 调度（派发/领取/优先级）** | ✅ 队列+条件 UPDATE CAS 领取（A1）；origin 三级派发序+aging/恢复名额（B2）；claim-decision 漏斗（A5）；defer/到期唤醒（B4） | ✅ 单语句 `ClaimAgentTask` `FOR UPDATE SKIP LOCKED`，`priority DESC, created_at ASC`；**wakeup revision gate**；deferred+fire_at 统一退避；漏斗 reason 证据边界（no_visible vs unclaimed） | ❌ **无队列无派发**：人点按钮/MCP 起 session；优先级仅排序展示 | ◐〔文档〕assignee=即刻启动、Anyone=等认领；chief of staff 路由；step 拆解；无公开派发算法 |
| **② 锁/幂等/防重复** | ✅ 开态唯一约束（A2）+前任未清场拒领（A3）+合并防重/交付回执 CAS（A4）+handed_off_at 防双发（C4） | ✅ per-(issue,agent) 串行化（不同 agent 可并行同 issue）+唯一索引 v2 + prepare lease 分段 + dispatched_at CAS（防陈旧回滚/陈旧确认） | ◐ 仅 worktree 创建锁；**follow-up 单槽替换**（一 session 最多一条待发消息） | ◐〔文档〕单 assignee+一任务一问；**@mention 抑制窗**（50 条/24h 全 agent 笔记→不唤醒）；领取锁未披露 |
| **③ 心跳/判死/恢复** | ✅ 15s 级心跳+**三拍判死**（B3）+有界回队+恢复账（requeue/defer/attention 不重建）+deadline 独立 timer（B4） | ✅ 15s 心跳（config.go:30）；**running 不以 wall-clock 杀、心跳缺席满 grace 才判死**；daemon 启动原子收割孤儿；queued 过期双条件；三态 readiness（waitable/blocked+修复命令） | ❌ 无心跳；进程退出即终态；启动只清孤儿（SIGKILL+删文件），**不续跑** | ✅〔文档〕心跳默认关（lead 15min/其余 1h 错峰）；15min 无进展杀 run（工具级只杀工具）；重启恢复续跑≤3 次、2h 内二次重启→熔断请示；**停滞两级检测**（2 天问 agent/7 天问人，每小时扫）；失败被同 turn 接续=Picked up 不计故障 |
| **④ 预算/成本** | ✅ 三档 BudgetPolicy+派发前拦截转人工（C1/C2）+暂停/豁免续跑（C3）+软超时只记账（C5） | ❌ 无闸仅记账（task_usage 覆盖式 upsert+小时滚动，cost_usd_ticks 1e-10 USD 客户端定价）；roadmap 自认要补 | ❌ 无任何成本表 | ◐〔文档〕**任务预算=真拒付**（但无仪表盘字段、agent 自设可改）；auto-recharge 月封顶是唯一可设硬顶；credits 只管 57 研究工具；每 run token 全记（含订阅制） |
| **⑤ 审批/权限** | ✅ RBAC（org 递归链+backup_for，D1/D2）+require_approval 转 human（F1）+tool_governance deny 优先 | ◐ owner/admin/member 三角色+席位/entitlement；审批=review 状态约定无独立审批表 | ✅ **工具级人审三态**（approval_id 即返+oneshot+timeout_at 兜底+is_question）；无 RBAC | ✅〔文档〕owner/Admin/Collaborator/Viewer+限人可见 teammate+**代人行事受该人角色约束**；per-connection 访问级别（人工逐动作归档）；购买逐笔审批+超时自动不付；**强制/劝导二分明示** |
| **⑥ Agent 接入** | ◐ SoulMate ACP+A2A；F3（受控 MCP 清单）未做 | ✅ ~30 protocol family 白名单+BuiltinRuntime 描述符单一声明点；MCP 配置注入三态+启动参数黑名单 | ◐ 10 后端+通用 ACP；MCP 集中配置（JSONC 保注释）；**自身=MCP server**（global/orchestrator 双模式作用域） | ✅〔文档+实测〕托管运行时 13 provider 有序 fallback+账户切换 continues-once；对外 MCP（Streamable HTTP+OAuth2.1 PKCE+动态注册，工具带人身份/角色）；shell 禁改调度面，能力走受控 API |
| **⑦ UI/看板 IA** | ◐ 收件箱「可看/可接管」权限矩阵候补（D4） | ✅ issues/agents/runtimes/chat/projects/autopilots 全套+移动/桌面+8 语言；wait_reason 上 UI | ✅ kanban+workspace（每 attempt 一 worktree/终端/dev server）+diff 行内评论回喂+浏览器预览；Team/Personal 页签 | ✅〔文档〕四列看板+**Needs you 一等列（tab 计数）**+Today/History/Health/Memory/公开分享看板；任务卡=Stuck 天数/步骤计数/等你计数 |
| **⑧ 上下文/记忆** | ✅ 任务包 full/compact（E1）+快照 diff（E2）+配置指纹（E3）+上下文卫生（E5） | ✅ task-context 组装+issue_snapshot 快照+配置指纹（session-fingerprint-inputs）+中毒会话永不复活 | ◐ 每 attempt 独立上下文（重置即新开 attempt） | ✅〔文档〕**记忆 load meter**（20k/文件，超限头 14k 尾 4k 中段每 run 跳过+可视化）；共享五件套按需加载；Recall before each turn |

## 一句话定位

| | 一句话 | 调度哲学 |
|---|---|---|
| 我们 | 流程引擎里跑"人的 Agent 节点"，工单/锁/预算闸/角色路由自研 | **队列+锁+闸**：机器派发、CAS 抢占、预算拦在派发前 |
| Multica | "agent 上看板"的工单工作区，daemon 驱动你机器上的 CLI | **FIFO+串行化**：每 agent 一队列，同 issue 同 agent 不重复，不同 agent 可并行 |
| VibeKanban | 看板+worktree 隔离的执行托盘 | **人肉派发**：无队列无锁，隔离靠 git worktree，防重靠单槽消息 |
| Squad | 托管"AI 员工公司"，决策收件箱是核心 | **唤醒+阻塞**：assign 即跑、问人即停、停滞两级升级、恢复有熔断 |

## 可抄清单合并排序（深潜卷 M/V/S 表汇总，按优先级）

| 优先 | 项 | 出处 | 一句话 |
|---|---|---|---|
| P0 | wakeup revision gate | Multica ClaimAgentTask fence | 领取时复核唤醒单版本，改版即作废旧排队 |
| P0 | 工具级人审三态 | VibeKanban approvals.rs | approval_id 即返+oneshot+timeout 兜底 |
| P0 | Needs you 统一决策收件箱 | Squad tickets.md | 问题/审批/故障合流按紧急+等待时长排序，超期打标+Undo |
| P0 | 强制/劝导二分明示 | Squad control.md | 治理输出分"系统强制/提示词劝导"两栏 |
| P1 | prepare lease 分段+start CAS | Multica agent.sql:950/1060 | 准备期短租约，陈旧投递不得确认新领取 |
| P1 | running 判死改"心跳缺席"判据 | Multica FailStaleTasks | wall-clock 不杀，心跳缺席满 grace 才判 |
| P1 | 停滞两级检测（2/7 天） | Squad limits:56-59 | 无进展先问 agent 再问人，小时级扫描 |
| P1 | 恢复三次熔断 | Squad limits:197-198 | 续跑≤3、2h 内二次重启→停重型步骤请示 |
| P1 | @mention 抑制窗 | Squad limits:78 | 密集互唤（50 条/24h）挂起唤醒防互刷 |
| P1 | 记忆 load meter 头尾保全 | Squad memory.md:115-124 | 超预算保头 14k 尾 4k，中段跳过且可视化 |
| P2 | 单槽 follow-up 替换 | VibeKanban queued_message.rs | 同执行体待发消息只留最新 |
| P2 | MCP orchestrator 作用域 | VibeKanban mod.rs:50 | 子 agent 工具面按 workspace 收缩 |
| P2 | trigger 超限保留可补跑 | Squad triggers.md:94 | 背压保留而非丢弃 |
| P2 | readiness 三态+修复命令 | Multica agent_ready.go | 可等/不可等分档，不可等带修复指引留痕 |
| P2 | Picked up 不计故障 | Squad limits:219 | 被同任务接续的失败不进故障统计 |
| P2 | BuiltinRuntime 描述符 | Multica builtin_runtimes.go | 接入清单单一声明点派生 probe/显示/模型发现 |

**反面教材（不抄）**：Multica 无预算闸+timeout 扔成果；VibeKanban 无队列无心跳的"人肉调度"（停运结构性原因）；Squad 预算由执行者自设可改+无仪表盘字段。
