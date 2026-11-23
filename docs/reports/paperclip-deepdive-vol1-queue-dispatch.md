# Paperclip 深度精读·逐子系统卷一：queue.ts 派发内核（5,894 行逐段精读）

> 系列：《paperclip 深度精读·逐子系统卷》 · 调研日期：2026-11-19 · 深挖级（非速览，速览版见 `paperclip-control-plane-study.md`）
> 源码：paperclipai/paperclip @ scratch/paperclip（HEAD≈f295e496 快照克隆）· 引证格式 `file:line`
> 本卷覆盖任务①：工单状态机全集、派发算法、执行锁全语义、唤醒 proceed/coalesce/defer/cancel 全分支
> 配套：卷二（wakeup/scheduler+预算）· 卷三（组织链+MCP治理+设计哲学）· 卷四（flow_engine 逐项差距+可抄清单）
> Wiki：[[paperclip-dispatch-kernel]] · [[paperclip]] · [[agent-control-plane-classification]]

---

## 0. 为什么 queue.ts 是 5,894 行——先纠正一个认知

queue.ts 不是"队列算法文件"，而是**唤醒受理（enqueueWakeup）→ 领取（claimQueuedRun）→ 派发循环（runQueuedDispatchPass）→ 恢复扫描（resumeDeferredExecutionReceipts）四条主路径的汇聚点**。它 import 约 90 个模块（queue.ts:1-220），把预算闸、树暂停闸、依赖闸、chat 会话护栏、case 交办、工作区预检、throttle、日 cap 全部串在一个文件里。核心可复用的纯算法反而被抽到三个小文件：`queued-run-dispatch-order.ts`（286 行，派发序+防饿死）、`wake-queue/domain/policy.ts`（435 行，唤醒三态纯函数）、`run-slot-admission.ts`。**读它的正确姿势是按"路径"而不是按"行号段"。**

依赖注入面（`HeartbeatQueueDependencies`，queue.ts:231-273）值得抄：budgets.getInvocationBlock、treeControlSvc.getActivePauseHoldGate、issuesSvc.getDependencyReadiness、runDispatch.cancelStaleQueuedRun、wakeQueue.admitWakeBehindIssueExecution、activeRunExecutions/liveRunExecutions（进程级执行登记）、filterZombieCoalesceTarget、getSchedulingSuppression、releaseIssueExecutionAndPromote——全部走接口注入，单测可整套替身。

---

## 1. 工单/运行状态机全集

### 1.1 heartbeat_runs（执行 run）状态机

```
queued ──claim（CAS）──▶ running ──▶ succeeded | failed | timed_out | cancelled | interrupted
  │                          │
  │                          └─（native 重试）─▶ scheduled_retry ──due──▶ queued/running
  ├─cancelRunIfStillQueued（CAS from "queued"）─▶ cancelled
  └─releaseRunClaimedJustBeforeSuppression（回退）─▶ queued（清 startedAt/responsibleUserId）
```

- 执行路径三态：`EXECUTION_PATH_HEARTBEAT_RUN_STATUSES = ["queued","running","scheduled_retry"]`（queue.ts:280-284）
- 终态五态：`HEARTBEAT_RUN_TERMINAL_STATUSES = ["succeeded","interrupted","failed","cancelled","timed_out"]`（recovery.ts:296-302）
- **一切状态翻转走 CAS**：`cancelRunIfStillQueued`（queue.ts:516-519）只从 `queued` 翻 `cancelled`，"another dispatcher (an overlapping server during a swap) may have started and even finished that run since, so every cancellation it makes is a compare-and-set from 'queued'"——换代服务器并发安全的第一原则。
- 回退路径 `releaseRunClaimedJustBeforeSuppression`（queue.ts:1982-2033）：claim 与 executeRun 两次 suppression 检查之间出现 task drain/worktree/db restore 时，**单事务三写**回滚 run→queued、wake→queued、issues 锁清空。注释（queue.ts:1975-1981）明说部分写的危害：drain 状态会误报静默。

### 1.2 agent_wakeup_requests（唤醒收据）状态机

```
queued ──claim──▶ claimed ──run 绑定──▶ (随 run 终态)
  ├─▶ coalesced（并入别的 run，记 runId+coalescedCount）
  ├─▶ deferred_issue_execution（锁后排队，payload 带 _paperclipWakeContext + executionWait 条件）
  ├─▶ skipped（不建 run，原因写 reason，如 budget.blocked / issue_rewake_throttled）
  ├─▶ cancelled / failed
```

- 状态字段为自由文本（packages/db/src/schema/agent_wakeup_requests.ts:29 default "queued"）；语义由排队消息状态机 `decideQueuedCommentWakeLookup`（policy.ts:318-332）分类：`deferred_issue_execution`→deferred；`queued`+有 runId→check_queue_run；`claimed/running/succeeded/failed`+runId→already_dispatching。
- **收据即审计**：任何拒绝都不"无痕丢弃"，一律写一条收据（skipped/deferred/coalesced），连预算拦截都要"盖章"（§3.4）。这是全代码库最贯彻的设计纪律。

### 1.3 issues 行内执行锁列（详见 §3）

`executionRunId / executionAgentNameKey / executionLockedAt / checkoutRunId / statusVersion`（packages/db/src/schema/issues.ts:48,56-59），部分唯一索引 `issues_open_routine_execution_uq`（issues.ts:160-166，`executionRunId is not null` 条件）。

### 1.4 issue 工作流状态

doc/TASKS.md:59-95：team 自定义状态挂 6 固定 category（triage/backlog/unstarted/started/completed/cancelled），类目固定有序、状态可排。代码中实际流转：`todo / in_progress / blocked / in_review / done / cancelled`（queue.ts 中多处断言，如 policy.ts:73-74 只有 todo/in_progress 走 blocked-notice）。父完成自动收尾子任务（TASKS.md:275-276）。

---

## 2. 派发算法（queued-run-dispatch-order.ts:1-286 + queue.ts 派发循环）

### 2.1 四层派发类（dispatch class）

`queuedRunDispatchClass`（queued-run-dispatch-order.ts:51-58）：

| 层 | 判定 | 排序 tier |
|---|---|---|
| person | requestedByUser 或 wakeReason∈{task_retry, external_chat_message} 或 personTask（任务树是人建的，L33-34 注释） | 0 |
| work | 其余 agent 工作 | 1 |
| recovery | 系统恢复 run（wakeReason∈{issue_recovery_action_restored, issue_continuation_needed} 且非人发起），且等待 ≤30min | 2 |
| recovery_backlog | 同上但已等 >30min（`RECOVERY_BACKLOG_AGE_MS`，L13） | 3 |

- 排序键（`sortForDispatch` L170-182）：tier → readinessRank → priorityRank → createdAt。
- **老 recovery 回归永不升层**（L174-175）：recovery_backlog 等过 60min aging 线也只回到 recovery 层，"rejoins the other recovery, never more"。
- 未就绪 run 全部垫底（NOT_READY_TIER=4，L65）。

### 2.2 两条防饿死份额（每第 4 个启动位）

- `OLDEST_DISPATCH_SHARE = 4`（L19）：每第 4 个启动位给"等最久且已过 60min aging（`QUEUED_RUN_AGING_MS`，L17）"的 run，人等的任务树优先（`oldestShareCandidate` L102-106）。保证语句（L90-101 注释）：这样的 run 在 `4×(排在它前面的老 person-task run 数+1)` 次启动内必被服务，"however much newer or higher-priority work arrives. Waiting never fails or cancels it; it only moves it forward."
- `RECOVERY_DISPATCH_SHARE = 4`（L15）：每第 4 个启动位给 recovery；但**有人等的 run 在队时 recovery 不抢**（L197，"Recovery's share comes out of agent work, never out of the turn of a run a person asked for"）；recovery 份额内优先"等过 aging 的老 recovery"（L200-203，防新 recovery 饿死老 recovery）。
- 份额计数器不放进程内存：`dispatchCountersFromStarts`（L149-168）从该 agent 最近启动历史重算——"The dispatcher is rebuilt for every pass, so its shares carry over through the agent's own start history rather than process memory"。人的 recovery 重启（personOrigin）不算系统 recovery 的份额（L146-147）。
- UI 展示用 `queuedRunDispatchLine`（L236-286）：O(n log n) 精确重放 dispatcher 语义给用户看排队位次——**派发序可解释**也是产品特性。

### 2.3 派发循环（queue.ts:2560-2706）

`runQueuedDispatchPass` → `claimQueuedRunsForAgent`：
1. 门序列：refreshRunAdmission → isRunAdmissionClosed/suppression → worktree cutoff → agent 存在 → invokability（不可调用且 `shouldCancelRunsForNonInvokableAgent` 则整 agent 取消，queue.ts:2596-2603）→ `policy.maxConcurrentRuns − countRunningRunsForAgent` = 可用槽位（L2604-2607）→ `listQueuedRunCandidates`（L2708-2736，只取该 agent 的 queued、按 createdAt 升序、context 只抽 issueId/wakeReason/previousRunId 三字段）。
2. 循环（L2632-2684）：dispatcher.next() 依序出候选；`reserveAutomaticRunStart`（自动运行刹车）held 跳过；每 pass 上限 `QUEUED_RUN_CLAIM_ATTEMPTS_PER_PASS=24` 次尝试，超了就 `requestQueuedDispatch(continuesChain, triedRunIds)` 续 pass（L2636-2640）；claim 失败分三类——403 永久拒绝→事后统一取消（`cancelRejectedQueuedRuns`，errorCode `queued_run_claim_rejected`，L2425-2446，防一条毒 run 卡死整个队列或阻塞启动）、其他 4xx→保持 queued、无 claim→记 aging 让位（`noteDeclinedAgedClaim` L2456-2463："the next oldest run takes its turn"）+指数退避（`backOffClaim` L2473-2480：5s·2ⁿ≤60s，person run 固定 2s；taskStamp=`status:updatedAt:executionRunId` 变化则退避作废）。
3. **claim 成功立即启动**（`startClaimedRun` L2688-2705）：注释（L2680-2683）——legacy controller lease 只有 run 自己执行才续期，慢批次等待会让租约过期。
4. agent 级派发合并（`requestQueuedDispatch` L2540-2558）：同 agent 多个派发请求 merge 成一个 pass（attachSetupRequest/retryRefused 取或、continuesChain 取且、triedRunIds 取并）。

---

## 3. 执行锁全语义

### 3.1 锁体与锁序

- 锁体 = issues 行的 `executionRunId + executionAgentNameKey + executionLockedAt`；checkout 另有 `checkoutRunId`（native 替换/过载重试用，queue.ts:1432-1439）。
- **锁序固定 issue → wake → run**（queue.ts:1507-1510 注释"Match the queue-edit lock order"），多处复述（withChatControlRecoveryGate L701-737 用 NOWAIT 同序）。
- **lazy locking（Fix A）**：enqueueWakeup 只排队**不打锁**（queue.ts:5238-5240 注释），claim 成功翻 running 后才 stamp（L1922-1959），且 WHERE 只认 `assigneeAgentId=run.agentId` 且锁空或=本 run——"Mention/context runs can touch an issue, but only the current assignee owns the issue execution lock shown as the active run"（L1944-1945）。

### 3.2 claim 事务的拒领全集（`lockIssueExecutionClaim`，queue.ts:1400-1472）

| 拒领码 | 条件 | 引证 |
|---|---|---|
| case_handoff_pending | issue 有 awaiting_release/pending_dispatch 交办且非本 wake | :1418 |
| case_handoff_superseded | 交办 version/issue/agent/statusVersion 任一漂移 | :1427-1430 |
| issue_checked_out_by_another_run | native_safe_replacement/overloaded 重试但 checkoutRunId 是别人 | :1432-1435 |
| issue_execution_owned_by_another_run | overloaded 重试但锁归非本链 run | :1436-1439 |
| task_chat_retry_source_cleanup_pending | chat retry 源清理未完 | :1440 |
| predecessor_still_executing | 前任 run 非终态或仍在 liveRunExecutions（"A terminal result can precede workspace/lease cleanup…Local absence alone is not a release receipt"） | :1458-1463 |
| predecessor_cleanup_pending | 前任 cleanup 未完（除非被 fresh continuation 取代，其写已撤销、不共享工作区） | :1464-1469 |
| issues_open_routine_execution_uq | 唯一约束撞车（同 routine 另一 open 执行）→ conflict 回滚保持 queued | :1485-1487 |

拒领一律 `{ownsIssue, blocked:true}` 返回并留 queued，不取消（除 staleness 类）。绑定成功 `bindClaimedIssueExecution`（:1473-1490）写锁三列。

### 3.3 锁的释放与孤儿回收

- 正常释放：`releaseIssueExecutionAndPromote`（依赖注入）→ wake-queue 的 release drain（卷二 §2.3）。
- 取消路径清锁：chat-control 停止（queue.ts:857-871）、依赖阻塞（:2063-2081）、日 cap、重派锁释放（:4255-4270）等，全部 `WHERE executionRunId = 本 run` 条件更新防误清。
- **改派锁释放**（:4337-4402）：持锁 queued/scheduled run 的 agent ≠ issue.assignee（任务改派给别的 agent）→ 取消 `lock_released_on_reassignment` + wake cancelled + 清锁；race guard（:4344-4351 注释）把取消 UPDATE 钉在读到的确切状态上，防 queued→running 竞态吞掉新 claim。
- 锁孤儿兜底（:4404-4416）：activeExecutionRun 已无但 executionRunId 残留 → 清锁+通知；legacy run 兜底认领（:4418-4462）：无锁但同 issue 有执行路径 run → 认作持锁者补锁（running 优先）。
- 进程崩溃窗口：`crashPoint("wake.claim.after_run_running_before_wakeup_claimed")`（:1918）是显式注入崩溃点——配套测试证明三行（run/wake/lock）同事务提交的必要性。

### 3.4 预算拦截时的"盖章防丢续跑"（细节王）

`claimQueuedRun` 预算闸（queue.ts:1174-1219）：临时 hold（结算中）→**保持 queued 不取消**（消息不丢，"Cancelling the unstarted run would drop the user's message, Retry, or recovery it carries"）；board-owned hard stop → 取消前先在**同一事务**里 (a) UPDATE 该 scope 的 open budget_incidents 行（touch updatedAt 制造写冲突）(b) 把 `budgetAdmissionStop{scopeType,scopeId,reason}` 写进 run.resultJson（:1191-1206）。原理：Raise-budget-and-resume 的 repeatable-read 快照若早于本提交会在 incident 行冲突重试，从而看到章、把这条被预算停掉的 run 续跑（对接 budget-resume-continuation.ts）。**用写冲突做跨事务事件通知**是全场最精巧的一笔。

---

## 4. 唤醒 proceed / coalesce / defer / cancel 全分支

### 4.1 三态决策纯函数（wake-queue/domain/policy.ts）

`decideWakeAdmission(facts)`（policy.ts:47-64）——新唤醒撞上执行锁被占时：

```
coalesce ← allowRunCoalescing≠false ∧ sameDurableActor≠false ∧ isSameExecutionAgent
           ∧ ¬shouldDeferFollowupWake ∧ ¬shouldQueueFollowupForRunningWake
           ∧ availableActiveExecutionRunPresent（僵尸 run 过滤后仍活）
defer    ← availableActiveExecutionRunPresent（其余）
proceed  ← 无活跃持锁 run
```

配套判定（queue.ts）：
- `shouldDeferFollowupWakeForSameIssue`（:348-360）：同执行 agent 且 running 且（带 wakeCommentId 或 forceFreshSession）→ 必须新 run 边界。
- `shouldQueueFollowupForRunningIssueWake`（:362-385）：评论、结构化交互响应（interactionId+interactionStatus）、issue_children_completed(onboarding/native 决定)、或 `RUNNING_ISSUE_WAKE_REASONS_REQUIRING_FOLLOWUP={chat_completion, approval_approved, blockers_resolved, issue_recovery_action_restored}`（:295-300）→ 等当前 turn 完。
- `wakeMustNotJoinActiveRun`（context.ts:79-90）：保留外部 chat retry、交互收据、compaction run、会话冲突——永不合并（双向）。

调用点：`wakeQueue.admitWakeBehindIssueExecution`（queue.ts:4779-4831）：coalesced→返回并入的 run；deferred→`{kind:"deferred", admitted:true}`（收据留 deferred_issue_execution）；proceed→落普通队列路径。**会话任务强制不合并**（:4798 `allowRunCoalescing: isConversation(issue) ? false : …`）。

### 4.2 无 issue 公司级 wake 的合并（queue.ts:5302-5392）

同 scope 三查（queued/scheduled_retry/running 各找 `isSameTaskScope`）；follow-up 必要时不并 running（:5330-5336）；manualUserWake/allowRunCoalescing=false 永不并（:5338-5340）；会话冲突/保留外部 retry 不并（:5349-5353）；`filterZombieCoalesceTarget` 去僵尸。合并 = `mergeCoalescedContextSnapshot` 更新 run context + 一条 `coalesced` 收据（coalescedCount 递增，:5375-5390）。

### 4.3 defer 之后的 promote/cancel（release drain，policy.ts:163-202 + queue.ts 恢复扫描）

`decideWakeOutcome`（policy.ts:188-202）：agent 不存在或不可调用（且非 paused）→ `fail_not_invokable`；树暂停 hold 且非 verified 交互 → `cancel_pause_hold`；agent paused → `defer_agent_pause`（继续等）；否则 `promote`。前置 `decideQueuedCommentAction`（policy.ts:170-186）：排队评论全被删且无独立续因→`cancel_empty`（自著标记 selfAuthored）；id 集漂移→`normalize` 重写后再判。

### 4.4 cancel 的触发面（全部带 reason+errorCode+收据）

系统续跑过期（`issue_closed_before_start` / `recovery_no_longer_needed`，queue.ts:916-955——人发起的永不误杀：requestedByActorType=user 直接放行 :930-935）、chat 会话已关闭（CHAT_CONTROL_RECOVERY_STOP_CODE）、依赖阻塞（issue_dependencies_blocked :2035-2095，附言"Paperclip will wake the assignee when blockers resolve"）、日 cap（:521-570，且**释放 outbox 消息重新 owed** :578-598）、slack 未 @mention（chat_mention_required :1120-1140）、排队消息被丢弃（queued_comment_discarded :1697-1748）、树暂停（ISSUE_PAUSED_ERROR_CODE :1283-1322）、case 被取代（case_handoff_superseded）、改派（lock_released_on_reassignment / issue_reassigned）、claim 403（queued_run_claim_rejected）。每次取消必 (a) CAS from queued (b) wake 置 skipped/cancelled (c) 清 issue 锁（条件匹配）(d) appendRunEvent/活动日志。

### 4.5 重唤醒防风暴（PAP-13775，queue.ts:4833-4969）

无活跃锁且唤醒无新信息时的递增冷却：采样该 issue 近 `ISSUE_REWAKE_LOOKBACK_MS` 的终态 run（限量 `ISSUE_REWAKE_RUN_SAMPLE_LIMIT`），`ISSUE_PROGRESS_ACTIVITY_ACTIONS` 算进度、`ISSUE_NEW_INPUT_ACTIVITY_ACTIONS` 算新输入（排除 native-status-committer 和 fast_response）；agent 自评论唤醒时**排除 agent 自产活动**防伪造人类唤醒特权（:4931-4934 注释）。命中 → `evaluateIssueRewakeThrottle` 给 noProgressStreak/cooldownMs/nextAllowedAt，写 `issue_rewake_throttled` skipped 收据（带 nextAllowedAt 供 native wake 桥延后重试，:5552-5556）。"external pollers/reconcilers can't storm full-price sessions"（:4836-4837）。

### 4.6 消息不丢三件套（贯穿 cancel/defer 的不变量）

1. **work-intent outbox**（:3127-3161）：用户消息被临时 hold 拒绝 → `saveDeferredMessage` 存 deferred 意图，命名拒绝原因+promote 事件，"never written as a terminal skip"；`canSaveDeferredMessage` 只给用户+评论+任务曾有 run 的消息。
2. **case 账本即 outbox**（:2922-2926）：case 交办被临时拒 → `throw conflict(case_handoff_admission_wait)` 回滚，"Roll back this admission attempt rather than consume its one receipt ID in a generic skipped/deferred queue"。
3. **task_drain 例外**（:3163-3181）：drain 只挡 admission 不挡 request，wake 落 durable queue 等重启——注释记录了血泪教训：曾把 wake 写 skipped 导致 accepted plan 的续跑永久丢在 `todo`。

---

## 5. 与 flow_engine 对应件的逐项差距（摘要；全表见卷四）

| queue.ts 机制 | flow_engine.py 对应 | 差距 |
|---|---|---|
| run CAS + 三行同事务 claim | 无并发领取（单进程 JSON run 文件，FlowStore.save） | 无换代安全、无 CAS，靠进程单例 |
| 执行锁 + 8 种拒领 + 唯一约束兜底 | 无（run 自身即串行） | 多 agent 同工单互斥、前任清理等待完全缺失 |
| 唤醒三态 proceed/coalesce/defer | coalesce 仅"任务包刷新保留原派发件"（_refresh_task_package 注释） | 无 defer 排队/promote/cancel 语义 |
| 四层派发序+双防饿死份额 | 顺序执行节点，无队列 | 无优先级/防饿死概念 |
| 消息不丢三件套+全收据审计 | waiting-approval 挂 approval/task，无 outbox | 拒绝路径静默（日志级），无 durable 收据 |
| 重唤醒 throttle | 无 | 定时/事件重触发可打满 agent |

## 6. 可抄实现细节（函数级，按性价比排序）

1. **claimQueuedRun 的"预检阶梯"模板**（queue.ts:1017-1400）：所有启动路径收敛一个函数；每层检查要么 return null（保留 work）要么带 reason 取消+收据+清锁。flow_engine 派发 agent_node 时可复制此阶梯（预算→槽位→依赖→暂停→锁）。
2. **lazy locking + 三行同事务**（:1922-1959, :1982-2033）：锁只在 running 时打，claim 回退三写原子。SoulMate 执行锁直接照此。
3. **盖章防丢续跑**（:1189-1206）：预算停 run 前 touch incident 行制造快照冲突 + resultJson 章。可抄进我们预算闸的"恢复续跑"。
4. **防饿死双份额**（queued-run-dispatch-order.ts:184-214）：OLDEST/RECOVERY 各 1/4 位 + 计数从启动历史重建（进程无关）+ 人等优先。140 行纯函数，可整体搬。
5. **decideWakeAdmission 纯函数化**（policy.ts:47-64）：事实对象进、决策出，零 DB/时钟依赖——唤醒合并策略可单测穷举。flow_engine 的唤醒处理应抽成同款纯函数。
6. **cancel 必四件套**：CAS+wake 状态+清锁（条件匹配）+事件。任何取消路径模板化。
7. **重唤醒 throttle**（issue-rewake-throttle.ts + :4833-4969）：进度活动 vs 新输入活动双计数 + 递增冷却 + nextAllowedAt 收据。治"定时器空转烧钱"的现成药。
8. **claim 拒绝三级分类**（:2409-2446）：403 永久取消、4xx 保队、5xx 抛出——防一条毒消息卡死启动。

---

*卷一完。引证均出自 scratch/paperclip 克隆（2026-11-19 读取）。速览对照见 ~/openmate/docs/reports/paperclip-control-plane-study.md。*
