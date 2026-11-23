# 竞品深潜卷：Multica / VibeKanban / Squad(MissionControlHQ) 源码级三章

> 调研日期：2026-11-19 · 前置：[[paperclip-control-plane-study.md]]（我方基线 = flow_engine + RBAC + Reflex/Pulse，A1–A5/B1–B4/C1–C5/D1–D5/E1–E5/F1–F3 已落 25/27）
> 证据纪律：Multica/VibeKanban = 克隆源码逐文件精读（codeload tarball，main 快照 2026-11-19，存 `~/research/competitors/{multica,vibe-kanban}/`），架构断言一律 file:line；Squad = 托管闭源，**三类证据分层标注**：〔文档〕squad.so/docs 官方文档（2026-11-19 抓取 14 页存 `~/research/competitors/squad-docs/`）〔实测〕线上协议探测（curl 真实响应）〔静态〕前端 bundle 字符串逆向（推断级，如实标注）。
> 产出对照表：[[competitor-cross-comparison.md]]（四方横向矩阵）；Wiki：[[multica]] · [[vibe-kanban]] · [[squad-missioncontrolhq]]

---

# 第一章 Multica（multica-ai/multica，source-available，Go server + daemon）

> "Agents that show up on the board" —— issue 派给 agent 像派给同事：领取、报进度、提 blocker、交回 review。server 管数据，**daemon 跑在你自己机器上**驱动本地 agent CLI。本章与前报 §2 的速览差异：全部断言重查到 SQL/函数级，并补 wakeup gate、prepare lease 分段、start CAS、quick-create 串行化、deferred/fire_at 退避、三态 readiness verdict 等速览未覆盖机制。

## 1.1 工单/任务调度（领取/锁/幂等/防重复/优先级）

**队列表** `agent_task_queue`（server/migrations/001_init.up.sql 起，字段 60+）：attempt/max_attempts/parent_task_id/failure_reason/prepare_lease_expires_at/coalesced_comment_ids/delivered_comment_ids/fire_at/originator_source/delegated_from_task_id/retry_of_task_id/rerun_of_task_id/issue_snapshot/workflow_step……任务的完整血统（重试/转派/重跑链）都在行上。

**原子领取** `ClaimAgentTask`（server/pkg/db/queries/agent.sql:816，生成码 server/pkg/db/generated/agent.sql.go:1543）——单语句 `UPDATE agent_task_queue SET status='dispatched', dispatched_at=now(), prepare_lease_expires_at=now()+lease WHERE id=(SELECT … FOR UPDATE SKIP LOCKED) RETURNING *`，排序 `ORDER BY priority DESC, created_at ASC, id ASC`。**四道 SQL fence**（都在同一 WHERE 里，任何一道不过即整行不可领）：

1. **wakeup gate**：`context->>'wakeup_id'` 存在时，须 `issue_wakeup.disabled_at IS NULL AND w.revision=(context->>'wakeup_revision')` ——领取时校验唤醒单**版本号**，唤醒单被禁用/被改版则旧任务自动不可领（速览未覆盖）。
2. **agent-runtime 重绑定 fence**：`a.runtime_id = atq.runtime_id`，注释原文 "A task's persisted runtime is not authority after an agent rebind"——agent 换绑机器后，旧 runtime 上的排队任务不可被幽灵领取。
3. **runtime 存活 fence**：`r.status='online' AND COALESCE(r.last_seen_at,r.updated_at) >= now()-runtime_stale_secs`。
4. **per-(issue, agent) 串行化**（agent.sql.go:1588-1596 注释为权威语义）："a task is only claimable when no other task for the same issue AND same agent is already dispatched or running. This allows **different agents to work on the same issue in parallel** while preventing a single agent from running duplicate tasks."——NOT EXISTS 子查询按 issue_id / chat_session_id / **四 FK 全 NULL 的 quick-create 形状**（防用户狂点创建按钮并发）三种串行域。另加 private runtime owner fence（`r.visibility='public' OR private`，queued 行放宽让 handler 走 FailTask 结算 owner mismatch）。

**唯一索引兜底**：`idx_one_pending_task_per_issue_agent_v2`（migration 257）`ON (issue_id, agent_id) WHERE status IN ('queued','dispatched') OR (deferred AND media-pending)`；v1→v2 先建后删（257/258）保证滚动迁移中唯一性不空窗。

**分段租约（速览未覆盖）**：领取即写 `prepare_lease_expires_at`（prepare lease，秒级）；daemon 在 claim→StartTask 之间每 15s `ExtendAgentTaskPrepareLease`（agent.sql:1047，status IN dispatched/waiting_local_directory 才续）；**StartAgentTask 用 `LockAgentTaskStartClaim`**（agent.sql:1060，`WHERE id AND runtime_id AND dispatched_at=? FOR UPDATE`）注释 "A stale delivery must never start or acknowledge a newer claim"——陈旧投递凭 dispatched_at CAS 无法确认新领取。

**领取失败回滚**：`RequeueAgentTaskAfterClaimFailure`（agent.sql:920）——`dispatched_at=@dispatched_at` CAS 防旧 handler 回滚新领取；锁序注释 "Lock the agent before the task, as the binding transaction does"。

**stale-dispatched 重投**：`ReclaimStaleDispatchedTaskForRuntime`（agent.sql:950）+ 批量变体（agent.sql:996，MUL-4257）：dispatched ∧ started_at IS NULL ∧ 超 claim_recovery_secs ∧ prepare lease 过期 → 刷新 `dispatched_at=now()` 重新投递（而不是失败），owner fence 比 queued 领取更严（private 须 owner/shared_with 匹配）。

**并发额度**：per-agent `max_concurrent_tasks` 默认 **6**（migration 023；001 原为 1）；per-runtime 上限（migration 605 `GetAgentRuntimeMaxConcurrentTasks`，task.go:3810）双层取紧；daemon 侧 task_slot.go channel 租约模型。running>=cap → outcome `no_capacity`（task.go:3787）。

**deferred/fire_at 统一退避**：PromoteDueDeferredTasksForRuntime(s)/NextDeferredTaskFireAtForRuntimes/CancelSupersededDeferredRetriesForRuntimes（agent.sql:2282-2438）——定时、重试退避、runtime_offline 等待全走 `status='deferred' + fire_at`，到期由 daemon poll 提升。

**防重复输入**：`coalesced_comment_ids`（批量评论合成一个任务）；`delivered_comment_ids` 投递回执（CancelAgentTaskByUser 内对 recovery-signal 评论做回执聚合，agent.sql:1520+，防旧 handler 覆盖）；dispatch 词汇 `queued/coalesced/deferred/steered`（server/internal/dispatch/reason.go:18-22，steered=评论直接进在跑 turn）。

**领取决策漏斗**：server/internal/service/task_claim_decision.go（#8551）——`recordClaimDecision` 单一入口，outcome 枚举 claimed/no_tasks/no_capacity/runtime_no_capacity/no_runtime/runtime_mismatch/error_*，reason 枚举 **no_visible_candidates vs candidates_unclaimed**（文件头注释明言证据边界："an empty result only proves no visible candidates — never that the queue holds no tasks"），claim_path=agent/runtime/batch 三条轮询路径。排队等待可归因到"候选查询没看到"还是"看到了没抢到"。

**admission 词汇表**：dispatch/reason.go（MUL-4525）leaf 包供 service/handler 共享：runtime_offline vs **runtime_unusable** vs **runtime_profile_missing** vs **agent_runtime_required** vs runtime_access_denied vs attribution_blocked vs already_active vs self_trigger_suppressed vs issue_in_triage……设计原则："waiting changes nothing here"——可等（机器睡着）与不可等（CLI 坏了/根本没绑定机器）用不同 code，客户端不会让用户去找一台不存在的离线电脑。

## 1.2 心跳/判死/恢复

- daemon `DefaultHeartbeatInterval = 15s`（server/internal/daemon/config.go:30）；server 活性源 Redis 为主、`agent_runtime.last_seen_at` 兜底批写（handler/daemon.go:1488 注释：flush+heartbeat+batchTick=60+15+30=105s 留 45s buffer）。
- **判死不是单一阈值**——`FailStaleTasks`（agent.sql:1317）注释是全仓最权威语义：
  - **dispatched**：靠 prepare lease 判活（daemon 15s 一续）；lease 过期且 runtime 健康→立即 fail；runtime 断线→给与 running 相同的 reconnect grace；
  - **running**：无 per-task 租约，key off daemon 级心跳 last_seen_at；**wall-clock 超时也不杀**——注释原文 "A running task is not killed until that heartbeat has been absent for the full reconnect grace, even when its own wall-clock timeout elapsed earlier. This keeps healthy multi-hour work alive through a network partition."（与我方"软预算禁硬杀"铁律同向，且给出了精确判据）；
  - **waiting_local_directory** 显式排除（等待归 daemon 管）。
- **启动自愈**：`RecoverOrphanedTasksForRuntime`（agent.sql:1300）daemon 启动原子 fail 前一世代未收尾任务（failure_reason='runtime_recovery'，含 waiting_local_directory），返回行喂 auto-retry。
- **queued 过期**：`ExpireStaleQueuedTasks`（agent.sql:1394）**双条件**（任务等待年龄 AND runtime 心跳年龄都超 reconnect grace）才 fail（queued_expired）；"Busy but heartbeating runtimes keep their queues regardless of length"；runtime_offline 重试行豁免；SKIP LOCKED 有界收割+update 内复核。
- **runtime_offline 重试的有界退出**：`FailExpiredRuntimeReconnectRetries`（agent.sql:1455）deferred 等一个 grace 周期后 fail（runtime_reconnect_timeout）；健康 runtime 竞速获胜则保持 deferred。
- **带外心跳**：pending_work hint → 15s 超时即时心跳（daemon.go:98-121），hint 间隔 ≥1s floor 防 "heartbeat amplifier"（MUL-5444）；WS hub（daemonws/hub.go）wsHBLastAck + runtime_gone ack。
- **readiness 三态**（service/agent_ready.go:25-32）：AgentAvailable / **AgentWaitable**（机器离线，排队等它回来是对的——"WAITING is a plan"）/ **AgentBlocked**（CLI 坏/无绑定，等也没用，拒绝触发并留痕 MUL-6164）。每种 blocked 带 daemon 上报的 RuntimeRepair（重装命令+shell 方言）。

## 1.3 预算/审批/权限

- **无预算闸**（维持前报结论，本轮查实到行级）：只有记账——`UpsertTaskUsage`（server/pkg/db/queries/task_usage.sql:1）per (task, provider, model)：四类 token + `cost_usd_ticks`（**1e-10 USD，provider 自报，NULL=没报**）+ credits_micros，**覆盖式 upsert**（注释："a corrected report replaces the previous figure rather than accumulating"）；定价在客户端按 per-model 费率表（ListIssueTaskUsage 注释）。`task_usage_hourly` 5m 滚动聚合（scheduler/jobs_task_usage.go，SQL advisory lock 4246，catch_up latest_only）。
- **RBAC**：workspace_members.role CHECK `('owner','admin','member')`（migration 001:30）；auth 包=JWT/session/PAT/daemon_token/membership cache；另有 projectaccess、seatcapacity（席位）、entitlement（云授权 feature gate + overage 记账）。
- **审批**：无独立 approval 表——治理=issue workflow 状态机（issueworkflow.go：Default workflow=状态快照，workspace 自定义状态）+ "work lands in review, not in main" 的 review 状态约定。autopilot_quota 是唯一带配额的执行域（自动飞行）。

## 1.4 Agent 接入（runtime 抽象/协议/MCP）

- **protocol family 白名单** `SupportedTypes`（server/pkg/agent/agent.go:423-455）：claude/codebuddy/codex/copilot/opencode/codearts/deveco/openclaw/hermes/pi/cursor/kimi/reasonix/dsh/kiro/antigravity/qoder/qoderclicn/traecli/grok/qwen/qwenpaw/droid/amp/mcode/muse/dim/devin/zeroclaw/museapp/zcode——**约 30 个后端**，与 `runtime_profile.protocol_family` CHECK（migration 120 起 20+ 次放宽）锁步。
- **BuiltinRuntime 描述符**（server/pkg/agent/builtin_runtimes.go:6-80）：**runtime identity ≠ protocol family**（omp 共享 pi 后端），单一声明点派生 probe/display/skills/EnvPrefix/ModelDiscoveryFunc——"Adding a new compatible fork of an existing runtime is a descriptor entry, not a cross-stack change"。
- 执行抽象：per-family backend（claude.go/codex.go/cursor.go/hermes.go/opencode_acp.go…）+ ACP 通用层（acp_session/acp_usage/acp_deliverable）。
- **MCP 配置注入**：`hasManagedMcpConfig`（server/pkg/agent/mcp_config.go:8）三态语义——JSON NULL=继承 runtime 配置，**任何对象（含空对象）=托管集合+strict 模式**；runtime_mcp/remote_mcp_broker/browser_mcp_config；launch.go:537 `launchPrefixBlockedArgs` 按 protocol family 黑名单拦启动参数（`--mcp-config` 在列，防绕过）。无调用时策略（与 Paperclip 治理网关相反，够用主义）。
- 会话恢复安全：GetLastTaskSession 注释（agent.sql:1108+）——中毒会话永不复活、显式 retired 的 session 即使有干净旧记录也不复活、triage 会话不得流入执行。

## 1.5 UI/看板信息架构

packages/views/*：issues（89 组件）、agents（33，tabs/inspector）、runtimes（30）、chat（26）、projects（21）、autopilots（schedule-editor）、dashboard、members、settings、plugins、editor、voice、rich-content；apps/mobile + apps/desktop（Tauri）+ apps/docs；8 语言 locale。`wait_reason` 直接上 UI（waiting_local_directory 的挂起原因给人看）；usage 面板按模型拆、execution log 按任务和（ListIssueTaskUsage 注释）。

## 1.6 对我方逐项差距 + 可抄函数级细节

| # | Multica 机制 | 我方现状（flow_engine/Pulse） | 动作 |
|---|---|---|---|
| M1 | **wakeup revision gate**：领取时校验唤醒单 revision/disabled_at（ClaimAgentTask fence 1） | wake_decision 三态已有，但领取时不复核唤醒单版本 | ✅可抄：WorkOrderStore.claim 的 WHERE 加"唤醒单 revision 匹配且未禁用"，唤醒单改版即自动作废旧排队 |
| M2 | **prepare lease 分段租约**：claim→start 间 15s 短租约+续租（agent.sql:1047） | A1 租约是整段单租约 | ✅可抄：派发后"准备期"独立短租约，启动确认用 dispatched_at CAS（=LockAgentTaskStartClaim），陈旧投递不能确认新领取 |
| M3 | **quick-create 形状串行化**（四 FK 全 NULL 也串行） | (run_id,node_id,kind) 锁内查重已有 | ◐ 可选：无归属的裸下发也按"同形互斥"防狂点 |
| M4 | **running 不以 wall-clock 杀，心跳缺席满 grace 才判死**（FailStaleTasks 注释） | 三拍判死已有（B3），软超时只记账（C5） | ✅补判据：running 判死条件改为"心跳缺席 N 拍"而非任务时长 |
| M5 | **三态 readiness verdict**（waitable vs blocked + 修复命令回传） | claim-decision 漏斗有拒绝原因 | ✅可抄：拒绝原因分"可等/不可等"两档，不可等的带修复指引落工单留痕 |
| M6 | **queued 过期双条件**（任务年龄∧心跳年龄）+ 有界 SKIP LOCKED 收割 | liveness_sweep 有界回队已有 | ◐ 对齐：过期收割也用"双条件"防误杀排队 |
| M7 | deferred+fire_at 统一退避/定时 | deadline timer（B4）+ defer 已有 | ◐ 可合并成一张"到期表" |
| M8 | 领取漏斗 reason 证据边界（no_visible_candidates vs candidates_unclaimed） | claim-decision/skipped 留痕已有 | ✅抄措辞：把"没看到候选"与"看到没抢到"分成两个 reason |
| M9 | task_usage 覆盖式 upsert+小时滚动（校正可覆盖） | 记账已有 | ◐ 覆盖式语义防"重复上报双扣" |
| M10 | BuiltinRuntime 描述符单一声明点 | SoulMate worker 接入清单 | ✅可抄：接入表一处声明派生 probe/display/模型发现 |
| — | 无预算闸、timeout 直接扔成果 | C1–C5 真闸已落 | ❌不抄（反面教材，维持前报判断） |

---

# 第二章 VibeKanban（BloopAI/vibe-kanban，Apache-2.0，Rust monorepo；**已停运**）

> README.md:19 明示 "Vibe Kanban is sunsetting"（公告链接 vibekanban.com/blog/shutdown）——只抄模式不依赖。25.8k★ 时代的定位：看板式多 coding agent 调度，每任务独立 git worktree+终端+dev server，MCP 让 agent 自报状态。**本章新发现：其内核根本没有队列/领取/心跳——调度是"人点按钮"，这正是它与 Multica/Paperclip 的本质分野。**

## 2.1 数据模型（一切机制的根）

- init（crates/db/migrations/20250617183714_init.sql）：projects → tasks（status CHECK todo/inprogress/done/cancelled/inreview）→ task_attempts（worktree_path/merge_commit/executor/stdout/stderr）→ task_attempt_activities（init/setuprunning/setupcomplete/setupfailed/executorrunning/executorcomplete/executorfailed/paused）。
- **2025-12-16 大重构**（20251216142123_refactor_task_attempts_to_workspaces_sessions.sql，全文件读毕）：task_attempts→**workspaces**（保留 worktree 字段）；新增 **sessions**（executor 迁入）；execution_processes 重建挂 session_id（run_reason: setupscript/codingagent/devserver/cleanupscript；status: running/completed/failed/killed + exit_code + dropped）；executor_sessions→**coding_agent_turns**（agent_session_id/prompt/summary）。**现行层级：Project → Task → Workspace(=原 attempt，一个 git worktree) → Session(执行器配置) → ExecutionProcess(一次进程) → CodingAgentTurn(一轮对话)**。
- 新一代 Issue（crates/api-types/src/issue.rs:17-35）：issue_number/simple_id/**status_id per-project 自定义状态**/priority(Urgent/High/Medium/Low)/start_date/target_date/sort_order/parent_issue_id（子问题）/extension_metadata；IssueRelationshipType=**Blocking/Related/HasDuplicate**（issue_relationship.rs:11-16）。
- shared_tasks + shared_activity_cursors（20251114000000，云共享）；merges 表（PR 跟踪）。

## 2.2 ①任务调度（领取/抢占/锁/幂等/防重复/优先级）——**无队列范本**

- **全库无 claim/queue/assign 原语**。执行发起=人（UI）或 agent（MCP `start_workspace_session`）显式创建 workspace 并启动 session；状态推进靠 UI 点击或 MCP 更新。没有"谁该领这个活"的机器决策。
- **每任务多 attempt 替代重试**（docs/core-features/new-task-attempts.mdx）："A task attempt represents a single session with a coding agent against a task"——换 agent/换 base branch/重置上下文→新开 attempt，旧的留档。
- **唯一并发锁**：git worktree 创建锁（crates/worktree-manager/src/worktree_manager.rs:16-18，`WORKTREE_CREATION_LOCKS: Mutex<HashMap<repo, Arc<Mutex>>>` per-repo 防创建竞态）。无执行级互斥、无幂等键。
- **follow-up 单槽替换**（crates/services/src/services/queued_message.rs:31-52）："One queued message per session"——DashMap 内存队列，`queue_message` **直接替换**已有排队消息（注释 "Replaces any existing queued message"）；QueueStatus=Empty|Queued 上 WS 前端。这是它最接近"防重复/合并"的机制：一 session 至多一条待发消息。
- **依赖先行=社区工作流非内核**：ericblue/claude-vibekanban（README 实读）用 MCP 的 issue_relationships(Blocking) 建依赖图，`/sync-plan` 检测"依赖未完就开跑"违规，**以 VK 状态为唯一真源**做 drift detection。
- 优先级：IssuePriority 四级+sort_order 手工排序，无自动派发消费优先级。

## 2.3 ②心跳/判死/恢复——**进程即真源，分布式语义空白**

- execution_processes 的 status 由 server 直接管理本地子进程（crates/local-deployment/src/container.rs）；进程退出=completed/failed/killed。
- 恢复=**清理而非续跑**：启动 `cleanup_orphan_workspaces()`（container.rs:303）、`delete_orphaned_files()`（lib.rs:153）、SIGKILL 孤儿子进程（container.rs:803，"e.g. MCP servers"）。
- 全库无 heartbeat/liveness 判死语义（grep 实证）；stale 只有 debounce 清理（container.rs:1171）。**跨机即失效——反面教材。**

## 2.4 ③预算/审批/权限

- **无预算**：无 cost/token 表。
- **工具级人工审批（全场亮点）**：crates/services/src/services/approvals.rs:21-40 `PendingApproval{execution_process_id, tool_name, is_question, created_at, **timeout_at**, response_tx: oneshot}`——运行中的 agent 每次要调工具/问问题，挂一个 approval 经 WS 推 `ApprovalInfo` 给前端，人 approve/deny/answer 或超时后 oneshot 唤醒执行继续；抽象成 `ExecutorApprovalService` trait（crates/executors/src/approvals.rs:28-50：create_tool_approval/wait_tool_approval/wait_question_answer + CancellationToken）。**approve/deny/timeout 三态、可超时兜底**。
- 权限：trusted-key-auth/relay_auth（远程接入）、organizations（云版）；本地单用户，无细粒度 RBAC。

## 2.5 ④Agent 接入

- executors（crates/executors/src/executors/）：acp（通用 ACP 后端）+ amp/claude/codex/copilot/cursor/droid/gemini/opencode/qwen + qa_mock；`BaseCodingAgent` 是字符串 newtype（"CLAUDE_CODE"/"GEMINI"/"CURSOR_AGENT"…，mod.rs:139-168）。
- **MCP 集中配置**（crates/executors/src/mcp_config.rs:1-30）：读写各 agent **外部配置文件**（JSON/JSONC/TOML，JSONC 用 CST 保留注释）；`PRECONFIGURED_MCP_SERVERS` = default_mcp.json 内置模板——把 N 个 agent 的 MCP 配置收敛到一处管理。
- **自身暴露为 MCP server**（crates/mcp/src/task_server/tools/）：**global_mode vs orchestrator_mode 双路由**（mod.rs:50-96）——orchestrator 模式只暴露 scoped workflow 工具、强制 workspace 作用域（`scope_allows_workspace`，mod.rs:187）；工具面=issues/issue_assignees/issue_relationships/issue_tags/organizations/repos/sessions/task_attempts/workspaces（tools/ 目录）。**agent 用 MCP 自建任务、起 workspace、自报状态**——调度面被 agent 自己驱动。
- executors/actions/ExecutorAction 序列化进 execution_processes.executor_action（可回放）；acp_server.rs 把自身注册成 ACP 服务端。

## 2.6 ⑤UI/看板信息架构

packages/web-core：features/{kanban,workspace,workspace-chat,create-mode,onboarding,export} + pages/{kanban,workspaces,root}；local-web/remote-web 双壳。docs/issue-management.mdx：列头+新建、**Team/Personal 页签**、右滑 issue 面板（priority/assignee/tags/富文本描述=agent prompt）；docs/core-features/ 十篇围绕 attempt 生命周期（monitoring/reviewing/completing/subtasks/rebase-conflicts/testing）——diff 行内评论回喂 agent、浏览器预览（preview crate）。实时性：services/events.rs broadcast+WS。

## 2.7 对我方逐项差距 + 可抄函数级细节

| # | VibeKanban 机制 | 我方现状 | 动作 |
|---|---|---|---|
| V1 | **工具调用人审三态**（approvals.rs：approval_id 即返 + oneshot 等待 + timeout_at 兜底 + is_question 区分） | tool_governance 的 require_approval 转 human_node 已有（F1），但无"运行中工具级审批"粒度 | ✅可抄：human_node 之外加"工具级微审批"（带超时默认动作），协议形状照抄 PendingApproval |
| V2 | **单槽 follow-up 替换**（queued_message.rs） | wake_decision coalesce 已有 | ✅抄极简实现：同一执行体未完成时的新消息只留最新一条（替换而非排队） |
| V3 | **MCP 双模式路由**（global/orchestrator scope 隔离） | A2A/MCP 通道规划中 | ✅可抄：orchestrator 模式工具面按 workspace 收缩，防子 agent 越权 |
| V4 | **attempt=workspace=worktree 隔离单元** + 重试=新 attempt 留档 | 我方重试走 retry_of 血统 | ◐ 空间隔离可抄（每执行体独立工作目录/分支），血统语义我方已有 |
| V5 | JSONC 保注释的 MCP 配置集中管理（mcp_config.rs） | F3（受控 MCP 清单）未做 | ✅实现素材：配置文件读写层直接参考其格式探测+CST 注释保留 |
| V6 | ExecutorAction 序列化落库可回放 | flow_receipts 凭证已有 | ◐ 执行动作序列化留档可补 |
| — | 无队列/无锁/无心跳/无预算 | 我方全套已有 | ❌不抄（其停运的结构性原因之一：调度全靠人） |

---

# 第三章 Squad / MissionControlHQ（squad.so，托管闭源，$99/月 + 自带 AI 订阅）

> MissionControlHQ 2026 年改名 Squad。**无源码可克隆**——本章证据分三层，逐条标注：
> 〔文档〕squad.so/docs 官方文档 .md 端点（2026-11-19 抓取 14 页，存 `~/research/competitors/squad-docs/`；引注"文件:行"即本地存档行号）
> 〔实测〕线上协议探测：curl 真实响应（2026-11-19）
> 〔静态〕前端 bundle 字符串逆向（`/assets/index-BSbHq-VF.js` 7.6MB，下载于 2026-11-19）——此层是**推断级证据**，仅用于印证文档说法与技术栈，不作机制断言。
> 另注：GitHub 上的 github/squad（repo-as-files 的 `.squad/` 方案）与前报"bradygaster/squad"是**不同东西**，不在本章范围；MissionControlHQ≠github/squad，勿混。

## 3.1 调度模型（工单/领取/防重复/优先级）〔文档〕

- **看板四列**（missions.md）：**Not started / Needs you / Working on it / Done**——"Needs you" 是一等公民列（橙点），不是过滤器。单 assignee："A task is one piece of work that **a teammate owns**"；无主任务显示 Unassigned+Waiting for pickup。
- **派发即启动**（delegate.md:17,72）：`New task` 指定 assignee → "that teammate starts at once"；留 **Anyone** → "no teammate is told about the task. It waits in Not started until it is assigned. **An @mention in the description does not wake the teammate either**"（防"写了就当派了"）。跨领域工作路由给 chief of staff 协调（delegate.md:22,163）。
- **步骤拆解**（missions.md "Break a task into steps"）：step=独立子任务（自带 teammate/notes/questions），挂在父任务下、看板上不单独立卡（"A step has no card of its own"）；拆分者建父任务并**自任 owner "because it sees the task through"**（agent-capabilities.md:50）。
- **@mention=唤醒信号 + 抑制规则**（limits-and-defaults.md:78）：任务/活动线程里**最近 50 条全是 24h 内 teammate 笔记**（且 <4MB）时，@mention **不唤醒**被点名者——"The note posts… They read it on their next run"；人发的笔记终止该计数。防 agent 互刷唤醒。
- **一任务一问**（agent-capabilities.md:80）："A task has at most one open question"，question 阻塞任务直到人回答；question 可指名问某人（"Waiting on X"，进那人的 Needs you）；可"Set for later"（1 分钟–60 天，到点回 Needs you，limits:69）。
- **优先级**：Urgent/High/Normal/Low（新建默认 Normal）；Urgent 带橙点全链路标记。
- **防重复**：未见领取锁（托管方内部机制不公开）；公开可证的是 **stall detection**（见 3.2）与"每个 teammate 各自 owner"的单归属。〔如实标注：领取/幂等细节文档未披露，不推断〕

## 3.2 心跳/判死/恢复〔文档〕

- **心跳默认关闭**（limits:242）："Teammates run on a timer only after you turn the heartbeat on"；开启后 **chief of staff 每 15 分钟**（lead-heartbeat，"about 96 runs a day… even when nothing needs attention"，limits:243）、**其他 teammate 每小时各自错峰分钟**（limits:244）。暂停 teammate 连心跳一起关，恢复时"把心跳恢复原状"（control.md Pause 节）。
- **停滞检测（判活的反面）**（limits:56-59）：**2 天无更新** → 看板贴 "Stuck for N days · no progress" + Squad 先问 owner teammate 要进度；再 2 天没动静 → 给人出题进 Needs you；**7 天无状态变化** → 直接问人。检查**每小时一次**，覆盖 Not started(已分配)/Working on it 的 AI 任务，Ongoing 标记的任务豁免。
- **无进展判死**（limits:201-202）："15 minutes with no progress signal → The run is stopped"（Claude Code 账户的 run 例外不杀）；工具调用级：**15 分钟无进展征兆（每 30s 检查）→ 只终止该工具调用，run 继续**，并告知 teammate 工具停了。
- **并发与排队**（limits:203-207）：单云机 **16 个 run 并行**，超出排队；Claude Code 账户的 run 走**内存门**（1536MB 起步+512MB/近 30s 内其他 CC run，每 5s 重查、无限等、15s 后 UI 显示"Waiting for memory"）；同会话新消息等在途 run（至多 24h，超时其 run 失败）。
- **崩溃/重启恢复**（limits:197-198, 215）：云机重启→在途 run 标 Interrupted；**chat 消息续跑至多 3 次**（每次需 ≥5 分钟新进展）；任务/请求/routine 工作**重启后约 2 分钟被唤醒一次捡回**；**2 小时内第二次重启→不再重跑重步骤，告知提问人并请示**；第三次→不再动作。"Squad does not start heartbeats, trigger runs, or helpers again"——恢复有明确边界。
- **自动重试**（limits:212）：仅临时性 AI provider 错误，**1 次、2 分钟后**；rate-limit/quota/login 错不重试；teammate 被暂停/routine 被暂停/已有新 run/期间人插话→不重试。
- **订阅额度降级**（limits:216-219）：Claude Code 账户到用量上限→按**账户顺序表**切下家，"the run that hit the limit **continues once** on the new account, also when it had already done work"；登出同理（8 天上限）；**失败尝试被同 turn 后续尝试（10 分钟内）接完 → 记 "Picked up" 不计入故障**（2026-11-01 起）。
- 触发器（triggers.md）：webhook（Stripe/Shopify/Standard Webhooks HMAC 签名，没签名就拒绝一切请求）+ 连接应用事件（Gmail/GitHub）；**"Most runs per day" 限额，超限事件保留不跑**（"Events past the limit are kept, not run"，可手动补跑）——背压保留而非丢弃。

## 3.3 预算/审批/权限〔文档〕

- **计费四分**（costs.md:13-19）：$99/mo 平台费 + **AI 订阅自理**（13 家 provider，零加价）+ credits（只供 57 个内置研究工具：1,000/月免费，后 $5/5,000）+ 付费件（邮箱 $10/个、人类席位 $9/人）。
- **任务预算**（costs.md:121-129）：对 teammate 说"此任务别花超 50 credits"→ teammate 用工具把预算记在任务上，**Squad 拒绝任何会把该任务花超的研究调用**（真闸）。但注明三点：**没有仪表盘字段**（看不到/改不了）、**预算由 teammate 设所以它也能改**、任务预算是唯一的 per-task 限额。硬顶要靠 auto-recharge 月封顶（"Cap it each month"，costs.md:101："The monthly cap is the only spending limit that you set in the dashboard"）或关研究工具（owner 专属开关）。
- **拒付语义**（costs.md:107-116）：余额不够→拒调用并告知 teammate 缺多少（台词模板："We've hit the budget you set for this task. Continue with what we have, or raise the limit?"）；余额 0 时缓存结果仍可用、其余 squad 照常工作——**只停研究工具**。
- **审批矩阵**〔文档〕：
  - **Needs you 队列**（tickets.md）=问题+邮件草稿+购买审批+故障卡+无问悬停任务的统一收件箱；问题按 urgent 优先、超一天贴 "Over a day"、可 Undo（45s 内）。
  - **购买**：teammate 用卡库里的卡付款，**每笔须持卡人设备上审批**，过时（卡库自定或默认 15 分钟）自动 "Not approved in time, nothing was paid"（limits:407）。
  - **邮件发送限额**：per teammate 日帽（默认 100/滚动 24h，可调，0=无帽）+ squad 日帽 500 不可调 + 速率限制（limits:166-168）。
- **权限模型**〔文档〕：
  - 人：owner / **Administrator**（管人管设置可接管电脑，不能碰 billing/secrets）/ **Collaborator**（聊+干活+答题，只读设置）/ **Viewer**（纯看）（teammates.md:56-64）；可把某人**限制到部分 teammate**；"Squad also checks the Squad actions that a teammate takes for a person against the same role"（control.md）——**teammate 代人行事也受该人角色约束**。
  - 连接应用：**per-connection 访问级别**（Read-only/Read+send/Full…），"Squad reviewed every action of every app **by hand** and filed it in the lowest level"（control.md），可 per-teammate 降级/禁用；账户私有直到共享。
  - MCP：服务器卡带开关、工具级开关、**部分工具 "Always off" 不可开**；teammate 不可见/改 key 值。
- **"强制 vs 劝导"二分**（control.md 标题结构本身即设计）："Teammates cannot"（系统强制）与 "Teammates are told not to"（只是指令）**分栏明示**——例：问题"要不要问人"是指令（不问也能自己干），draft-first 是指令；发送上限、访问级别、预算是强制。
- **记忆即预算**（memory.md:115-124）：About you/Notes/Personality/Identity **每次 run 都加载，各带 load budget（默认 20,000 字符）**，超了只给**头 14,000+尾 4,000，中段每次运行都跳过**（编辑器带 load meter"12,480 / 20,000"+跳过段高亮+Preview 标注"never reach the teammate"）；共享五件套（COMPANY/CONTACTS/GLOSSARY/SQUAD/VOICE.md，`~/clawd/context/`）按需加载无预算。

## 3.4 Agent 接入方式〔文档〕〔实测〕

- **运行时=托管云机**〔文档〕：每客户一台隔离云机（真浏览器），每个 teammate **自带浏览器会话**（登录态独立）；13 provider（ChatGPT/Claude Code/Grok/Z.ai/Kimi/MiniMax/Gemini/Copilot/OpenRouter/Qwen Cloud/Cloudflare Workers AI/OpenCode/Claude）走**有序 fallback 列表**+per-agent 模型覆盖；同套餐可挂多账户扩容。
- **被拒命令清单**〔文档〕（agent-capabilities.md:392-394）：不能用 shell 命令改 teammate 软件版本（Squad 统一升级）、不能用命令建 routine（须走 Routines）、不能用命令启动别的 teammate 的活（改发 DM）——**能力走受控 API，shell 是二等公民**。
- **对外 MCP**〔文档+实测〕：`https://squad.so/mcp`，Streamable HTTP（无长连接），OAuth 2.1 + PKCE(S256) + 动态客户端注册，**工具以连接者的身份+角色+可见 teammate 集执行**（squad-mcp-tools.md）。工具面：list_squads/whats_waiting/list_teammates/**message_teammate**（可 wait_seconds 同步等回复）/message_squad/list_conversations/read_conversation/list_tasks/get_task/create_task/comment_on_task/**answer_question**（按 kind 解析 approve/decline/skip/选项/自由文本）/find_dashboard_action/**run_dashboard_read**/**run_dashboard_change**（通用仪表盘动作代理）。
  - 〔实测 2026-11-19〕`GET /mcp` → **405**（allow: POST, OPTIONS）；`POST /mcp` 无令牌 → **401** `{"error":"unauthorized"}` + `WWW-Authenticate: Bearer resource_metadata="https://squad.so/.well-known/oauth-protected-resource/mcp"`；CORS 暴露 `Mcp-Session-Id, WWW-Authenticate`，允许头含 `MCP-Protocol-Version`——与文档声明的 Streamable HTTP MCP 完全一致。
  - 〔实测〕OAuth 元数据：`/.well-known/oauth-authorization-server` = issuer squad.so，authorization/token/**registration** 三端点，PKCE 仅 S256，token 认证 `none`（公共客户端），scope 仅 `squad`，支持 iss 参数；`/.well-known/oauth-protected-resource` = resource `https://squad.so/mcp`、bearer 进 header。
- **接入面逆向补充**〔静态，推断级〕：全站响应头 `convex-usher: usher`；bundle 内含 `https://happy-otter-123.convex.cloud` / `https://quaint-hippopotamus-955.convex.cloud` 两个 **Convex** 部署地址与 `https://www.convex.dev/claw` 链接（与记忆文件路径 `~/clawd/` 同源命名）；本地持久化键 `mchq:navlog:`/`mchq:pins:`/`mcDraft:`（**MissionControlHQ 旧命名空间残留**，印证改品牌血缘）；provider 标识 `anthropic:personal`/`cerebras:personal`/`google:personal`/`minimax:personal`/`opencode:personal`/`openrouter:personal`/`xai:personal`（":personal"≈自带订阅账户类型，与文档 13 provider 呼应）；Slack 集成 scopes（channels/groups/im/mpim history+write、pins、reactions）；Paddle 支付。〔标注：以上为 bundle 字符串证据，函数行为未逆向，不外推〕

## 3.5 UI/看板信息架构〔文档〕

侧栏 = Today / Tasks / Needs you（不在侧栏，⌘K 或 Today 进，**tab 标题带计数 "(3)"**）/ Docs / Email inboxes / Routines / Activity / History / Health / Memory / Squad / Settings。任务页=主列（marks→This task needs you→What's happening→Steps→Progress→Activity(50 条窗口)→Files(来源标注)）+ 详情列（Owned by/Watchers/**Your call** 动作区）；卡片信息=Urgent 点/Stuck 天数/Ongoing/owner+时间/步骤计数/橙色"等你"计数。History=每 run 一条（触发类型/模型/provider/**token 用量**）；Health=当日失败+provider 限额；公开分享看板（访客视角脱敏：Needs you→"Waiting on the owner"）。Mac 原生 app + iOS(TestFlight) 同构。

## 3.6 对我方逐项差距 + 可抄函数级细节

| # | Squad 机制 | 我方现状 | 动作 |
|---|---|---|---|
| S1 | **"强制 vs 劝导"二分明示**（control.md 分栏） | tool_governance 四动作是强制面；指令面未分级 | ✅可抄：能力文档/治理输出分"系统强制"与"提示词劝导"两栏，缺口显性化 |
| S2 | **Needs you 统一决策收件箱**（问题/审批/购买/故障卡/无问悬停合流，urgent 先、超一天标、45s Undo） | human_node 审批+收件箱"可看/可接管"（D4 候补） | ✅可抄：收件箱做成"按等待时长+紧急度排序的统一队列"，超期打标，带 Undo 窗口 |
| S3 | **一任务一问+阻塞语义**（question 不答任务不动；可指名问/可延后定时回归） | approval 节点有 form/timeout_hours/on_timeout | ✅可抄：agent_node 的人工交互收成"单开放问题"模型，支持"问指定人"与"定时回归" |
| S4 | **停滞两级检测**（2 天问 agent、+2 天问人、7 天直问；每小时扫；Ongoing 豁免） | 无对应 | ✅可抄：工单无进展 2/7 两级升级，例行扫描 |
| S5 | **重启恢复三次上限**（续跑≤3 次；2h 内二次重启→停重型步骤请示人；三次→停） | Pulse _recover_task 恢复账已有 | ✅可抄：给恢复计数加"2h 窗口 N 次熔断+转人工"分支 |
| S6 | **账户级 fallback + continues-once**（切下家账户把 run 接完，已干活不作废） | 预算豁免 grant/take_waiver 有 | ◐ 模型/账户降级时"续一次"语义可仿 |
| S7 | **失败尝试被同 turn 接续=Picked up 不计故障** | over_budget 记账 | ✅可抄：故障统计里排除"被同一任务后续尝试接完"的失败 |
| S8 | **@mention 唤醒抑制**（50 条/24h 全 agent 笔记→唤醒挂起，人发言即清零） | wake coalesce 已有 | ✅可抄：防互刷的"密集互唤抑制窗" |
| S9 | **记忆 load meter**（20k 预算、头 14k 尾 4k、中段永久跳过并可视化） | build_task_package full/compact 两档（E1） | ✅可抄：超预算文件"保头尾跳中段"策略+跳过段落可视化（比整包降档更透明） |
| S10 | **任务预算=真拒付但无仪表盘+agent 可改** | BudgetPolicy 三档+派发前拦截（C1/C2）优于它 | ⚠️我们更强，保持；反学其"预算由执行者自设"的软肋 |
| S11 | **trigger 超限保留不丢**（kept, not run） | cron trigger | ✅可抄：webhook 背压用"保留可补跑"而非丢弃 |
| S12 | **每 run token 用量含订阅制**（Runs log 全量记） | 记账已有 | ◐ 订阅制/配额制来源也记 token 数（不只记钱） |
| S13 | shell 能力降权（改版本/建 routine/启动他人任务的命令一律拒，改走受控 API） | F3 未做 | ✅与 F3 合并实现：SoulMate worker 的 shell 禁改调度面配置 |

---

# 附：证据索引

- Multica：`~/research/competitors/multica/`（main tarball 2026-11-19）。核心引证：server/pkg/db/queries/agent.sql:816/920/950/1047/1060/1068/1300/1317/1394/1455；server/pkg/db/generated/agent.sql.go:1543-1596；migrations 001:30/023/257/605；server/internal/service/task_claim_decision.go、agent_ready.go；server/internal/dispatch/reason.go；server/internal/daemon/config.go:30、daemon.go:98-121；server/pkg/agent/{agent.go:423-455,builtin_runtimes.go,mcp_config.go:8,launch.go:537}；server/pkg/db/queries/task_usage.sql。
- VibeKanban：`~/research/competitors/vibe-kanban/`（main tarball 2026-11-19）。核心引证：crates/db/migrations/{20250617183714_init.sql, 20251216142123_refactor_task_attempts_to_workspaces_sessions.sql}；crates/db/src/models/{task.rs,execution_process.rs}；crates/api-types/src/{issue.rs,issue_relationship.rs}；crates/services/src/services/{queued_message.rs,approvals.rs}；crates/executors/src/{approvals.rs,mcp_config.rs,executors/mod.rs}；crates/worktree-manager/src/worktree_manager.rs:16-18；crates/mcp/src/task_server/tools/mod.rs:50-96；crates/local-deployment/src/container.rs:303/803。
- Squad：`~/research/competitors/squad-docs/`（14 页 .md，2026-11-19）；协议实测（curl，2026-11-19：/.well-known/oauth-authorization-server、/.well-known/oauth-protected-resource、GET/POST /mcp）；bundle 静态（/assets/index-BSbHq-VF.js，7,596,830 字节）。
- 我方基线：`~/openmate/docs/reports/paperclip-control-plane-study.md` §6 落地总账（25✅/1◐/1❌）。
