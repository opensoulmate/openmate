# Paperclip 深度精读·逐子系统卷二：唤醒调度（wakeup/scheduler）+ 预算状态机（budgets.ts）

> 系列：《paperclip 深度精读·逐子系统卷》 · 调研日期：2026-11-19
> 源码：paperclipai/paperclip @ scratch/paperclip · 引证格式 `file:line`
> 本卷覆盖任务②（定时唤醒、deadline、防饿死）与任务③（budgets.ts 1,405 行三档预算状态机全细节）
> 配套卷：卷一（queue.ts 内核）·卷三（组织链/MCP/设计哲学）·卷四（差距+可抄清单）
> Wiki：[[paperclip-budget-governance]] · [[paperclip-dispatch-kernel]]

---

# 上篇：唤醒调度（② 定时唤醒 · deadline · 防饿死）

## 1. 调度三队列与 deadline 计时器

Paperclip 的定时唤醒不靠轮询扫描全表，而是**deadline 驱动**：`registerScheduledWork`（services/scheduled-work.ts:6-41）注册三类工作到 delivery-work coordinator：

| 队列 | tick | next() | 额外约束 |
|---|---|---|---|
| routineSchedules（cron/API/webhook routines） | tickRoutines | nextRoutineRunAt | — |
| issueMonitors（工单监视器） | tickIssueMonitors | nextIssueMonitorAt | task drain 中不跑；通知合并 retryMs |
| agentTimers（agent 心跳定时） | tickAgentTimers | nextAgentTimerAt | 同上 + minimumSpacingMs |

`registerDeadlineWork` 的契约：`next()` 返回下一个 deadline（毫秒时间戳），到点调 `run(signal)`；失败按 retryMs 重试。**心跳只做兜底，routine 的到点派发是主路径**——`nextTimerHeartbeatAt` 只在 agent 维度给兜底唤醒（queue.ts 导出 :5891）。

### 1.1 定时心跳领取（防重复触发）

`claimDueTimerHeartbeatForAgent`（queue.ts:403-428）：条件 UPDATE 原子领取——`UPDATE agents SET lastHeartbeatAt=now WHERE lastHeartbeatAt<=now-interval` 且 RETURNING 非空才算领到；并发两个 tick 只有一个成功。`wasFirstHeartbeat` 标记首次。

### 1.2 定时唤醒的"必做检查"（enqueueWakeup 侧，queue.ts:3243-3251, :3420-3442）

- genericTimerWake（timer 且无任务/评论/taskKey）且 agent 不支持无任务心跳（`supportsUnscopedTimerHeartbeat`）→ 直接丢弃（:3251），防老 timer 制造注定失败的 Runner run。
- `policy.skipTimerWhenNoActionableWork && genericTimerWake && !hasActionableTimerWork(agent)` → 写 `heartbeat.timer.no_actionable_work` skipped 收据 + `markTimerHeartbeatChecked`（:3431-3442）。`hasActionableTimerWork` 判 todo/in_progress 有无指派（timer-policy.ts:11 `TIMER_ACTIONABLE_ISSUE_STATUSES`）——**无事可做不烧一次 adapter 调用**。
- 心跳策略 `parseHeartbeatPolicy`（timer-policy.ts:54-84）：intervalSec/maxConcurrentRuns(1..50)/maxDailyRuns(多个别名归一)/maxDailyCostCents + enabled/wakeOnDemand/skipTimerWhenNoActionableWork。

### 1.3 日 cap 与超时预算（timer-policy.ts:92-154）

- `heartbeatDailyCapFromTotals`（:137-144）：日 run 数超 `maxDailyRuns` → `heartbeat.daily_run_limit`；日成本超 `maxDailyCostCents` → `heartbeat.daily_cost_limit`。
- `projectTimerHeartbeatSchedule`（:146-154）：cap 命中时把 next deadline 推到**当天 UTC 窗口结束**（`currentUtcDayWindow`），即"今天不再叫醒，明天窗口开了再试"——天然的日限重置。
- cap 拦截发生在两处：claim 前（queue.ts:1221-1234 `cancelQueuedRunForHeartbeatDailyCap`）与受理事务内（:4971-5019 / :5402-5444）。会话消息不烧掉：`dailyLimitConversationRefusal`（:393-397）不写收据，消息留在 outbox 等重置（"the person's message stays owed in the outbox until the limit resets"）。

## 2. 保存式未来 deadline 与睡眠安全

- routines/issue-monitor 用**保存的 future deadline**（`scheduled-work.ts` 的 next() 机制），到点即派；心跳只做 recovery scan（速览结论，本次深读确认）。
- 睡眠安全：`readIdleRoutineSchedule`（services/idle-scheduled-work.ts:16-63）在进程要 idle 睡眠前审计全部 active routine trigger：任一行不符合（scoped≠true、kind≠schedule、setup_pending、cron/timezone 非法、next_run_at 非未来、行数>10,000）→ `blocked:true` **拒绝睡眠**；全部合法则返回 `scheduledWake{generation, nextWakeAt}` 让宿主定时器在最早 deadline 叫醒进程。generation = sha256(进程代+owner+行快照)（:59），配置变了唤醒签名就变。**"不确认所有定时器都安全，绝不睡"**（fail-closed）。
- 30 秒冷却防抖：queuedCommentInterrupt 恢复只挑 `updatedAt<=now-30s` 的收据（queue.ts:2108）。

## 3. 恢复扫描——防丢失的兜底网（queue.ts:2097-2342）

`resumeDeferredExecutionReceipts` 五段顺序（详细分支见卷一 §4.6 引证）：
1. **queuedCommentInterrupt 恢复**：deferred 收据带 interrupt 标记且 30s 冷却过 → `resumeQueuedCommentInterrupt`（limit 50）。
2. **pause-lifted 释放**（:2129-2199）：executionWait.trigger∈{pause_lifted, reconciler_backstop} 且 reason∈{company.inactive, agent.not_invokable, wake_lost} 的用户消息，任务无 live run（queued/running/scheduled_retry 全排除）→ 每 (issue,agent) 一次 `enqueueWakeup` 复用原收据；按评论粒度消费（已投递的剔除，全投递则收据 cancelled(QUEUED_MESSAGES_DELIVERED_REASON)，部分投递则 payload 重写 remaining）。
3. **孤儿 chat wake**（chat-inbound 但 issue 没了）→ `recordDeferredChatWakeDecline(settle:"task_missing")` 留痕。
4. **搁浅队列**（:2225-2312）：deferred 收据 + issue 锁空 + 无 live run → 对最近终态 run `releaseIssueExecutionAndPromote(resumeStrandedQueue:true)`；chat-inbound 走 `resumeDeferredChatWake`（decline 记账+nextAttemptAt 退避重试）；native run 按 `company:issue:run:xmin` 去重防重复释放。
5. **被打断的消息队列**（cancelled legacy run 带 queuedCommentInterruptQueueId）→ 重试 promote。

`resumeQueuedRunsAtStartup`（:2381-2407）快路径只放"从没跑过"的 run（无 running 兄弟、无 startedAt/retry/process_loss_retry_count/continuation_attempt），其余等完整扫描——**启动不抢跑，恢复不漏跑**。

## 4. 防饿死（与卷一 §2 呼应的调度侧）

- 派发份额：OLDEST 1/4（60min aging 线，人等优先）+ RECOVERY 1/4（30min backlog 线，人等时让位）——queued-run-dispatch-order.ts:13-19。
- claim 退避：指数 5s..60s、person 2s，taskStamp 变化即失效（queue.ts:2465-2480）。
- aging 让位：老 run 领不了时记 `declinedAgedClaimAt` 并 warn "the next oldest run takes its turn"（:2456-2463），其份额让给下一名（`shareDeferred` 传入 dispatcher facts，:2520-2522）。
- `recoveryRunNoLongerNeeded`（:928-955）防"恢复 run 排队太久后无意义"：任务已被续（startedAt>我 createdAt / running / 更新的 queued 非 recovery）→ 到点作废，不占位。

---

# 下篇：预算状态机（③ budgets.ts 1,405 行全细节）

## 5. 三档预算模型

`budget_policies` 三档 scope：**company / agent / project**（budgets.ts:222-231 `readAdmissionScopes` 组合三者）；每条 policy 独立：
- `metric`（现仅 billed_cents）、`windowKind`（calendar_month_utc 月窗 / lifetime 终身窗，:86-94）；
- `amount`（上限，**存 0 = 显式禁用执行**，:879-881 注释）、`warnPercent`（默认 80）、`hardStopEnabled`（默认 true）、`notifyEnabled`（默认 true）、`unpricedUsagePolicy`（默认 "block"）、`reservationCents`（预留额）。

### 5.1 三档状态（`budgetStatusFromObserved` :96-105 + `hardStopReached` :256-259）

```
ok ──observed ≥ ceil(amount×warn%)──▶ warning ──observed ≥ amount 或 unpriced 阻断──▶ hard_stop
```

- **warning（软档）**：`notifyEnabled` 且越软阈 → 开 soft incident + `budget.soft_threshold_crossed` 活动（:750-768）；不暂停、不拦截。
- **hard_stop（硬档）**：`hardStopReached` = `isActive ∧ hardStopEnabled ∧ amount>0 ∧ (totalExact ≥ amount ∨ unpricedUsageBlocks)`（:256-259）。注释定调："Spend reached the limit, or the operator blocks unpriced usage. **Only this** opens a hard-stop incident, pauses a scope, or stops running work."
- **unpriced 阻断**（`unpricedUsageBlocks` :244-247）：完整收据无法定价的用量（costStatus=unpriced）>0 或未知计费的 browser run>0 且 policy 非 allow。**豁免清单**（budget-exposure.ts:130-153）：丢失收据的 final charge（receipt unavailable/closure timed out/capture failed/restore lost）、已知部分成本、metered/subscription 无 token 观测——"Accounting is never a company gate (plan decision 1)"。

## 6. 曝光量计算（budget-exposure.ts:75-199）

`computeObservedSpends` 一条 SQL 聚合四源（128 policy 一批防超 target-list）：
- **ledgerCents**：costEvents 已结算台账（窗口内）；
- **liveObservedCents**：未结算 run 的实时成本投影（`knownRunCostCents` :31-42：subscription 记 0、session_cumulative 记 null、cacheAdjustedCostUsd→costUsdExact→costUsd 降级取值；legacy JSON 字段带正则+范围校验的 `normalizedNumericCents` :46-53 防注入/溢出）；
- **effectiveHeldCents**：held 预留（`max(reservation, liveCost)` 同一操作不双算，:160）+ 无预留的 live 成本 + browser hold（独立计费操作，hold 跨月存活 :89-91）；
- **unpricedEventCount / unknownBrowserRunCount / pendingRunCount**：数据质量计数。
关键不变量（:162-165）："Unfinished accounting is exposure, not a gate (SPEC 11.6, invariant 3)"——终态 run 的清理/入账状态**永不**拒绝新工作，只把有界估计计入曝光。

## 7. 状态机迁移全路径

### 7.1 暂停（hard stop 触发）

`pauseAndCancelScopeForBudget`（:407-419）→ `pauseScopeForBudget`（:357-405）：
- agent 档：`applyAgentBudgetHoldInTransaction`（lifecycleHolds 加 "budget"，:153）；
- project 档：`pausedAt/pauseReason="budget"`（先 FOR UPDATE 锁 eligibility 防空转暂停自活化自己的收据，:366-370）；
- company 档：`companies.status="paused", pauseReason="budget"` + 一串 notify（runDispatch/retention/statusCard/externalObject/agentTimers/routineSchedules/issueMonitors/agentLifecycle/skillSourceSync，:386-395）。
然后请求取消（`notifyDeliveryWork(budgetEnforcement)` + `enforcementVersion` 递增，但**已有未投递代际时不重复 bump**，:413-418）。

### 7.2 取消投递（at-least-once 外部效果）

`deliverBudgetEnforcement`（:1179-1217）：只有 delivery worker 调用（request 路径只提交意图不等待，:1177 注释）。取 `enforcementVersion > enforcementDeliveredVersion` 的 policy（批 100，4 并发）：事务内重验（policy 未被编辑且 `policyBlocks` 仍成立）才执行 `hooks.cancelWorkForScope`；完成后推进 `enforcementDeliveredVersion`；失败**旋转队尾**防毒投递垄断（:1203-1206）。另有兜底：`listPendingBudgetCancellationScopes`（heartbeat/budget-cancellation.ts:36-61）扫 run.resultJson 里的 `startupCancellation.budgetEnforcement` 待投递 intent（部分索引 `heartbeat_runs_pending_budget_cancellation_idx`），"A committed run Stop outlives a policy edit or deletion"（:1209-1210）。

### 7.3 恢复（窗口翻月/提额/停用）

`resumeScopeFromBudget`（:421-472）：先复核**同 scope 全部 policy 都不再 hard stop**（:422-427，任一仍超限不恢复）→ `promoteDeferredWorkIntents(trigger:"pause_lifted")`（work-intent outbox 释放）→ 按档解除 hold/pause（只解 `pauseReason="budget"` 的，人工暂停不代解，:716-717 注释）。触发点：月窗关闭（`reconcileScope` :718）、policy 编辑后未超限（upsertPolicy :949-953）、`evaluateAffectedScopes` 尾部"final receipt 或改价可降低部分观测，全部 policy 同意才释放本 scope 的 budget hold"（:793-802）。

### 7.4 事件与审批（warn/hard 全留痕）

`createIncidentIfNeeded`（:531-601）：同 (policy, windowStart, thresholdType) 开着的 incident 去重（dismissed 且 amountLimit 未变也算）；hard incident 额外建 `approvals` 行 type=`budget_override_required` status=pending（:566-579）。`evaluateAffectedScopes`（:729-803）逐 policy 判软/硬迁移并发活动日志。incident 处置 `resolveIncident`（:1020-1150）三动作：
- **raise_budget_and_resume**：新额必须 > 当前观测（:1055-1057）、unpriced 未清不能恢复（:1052-1054）→ 提额+`enforcementVersion+1`+恢复 scope → `markBudgetCancelledWorkForResume`（budget-resume-continuation.ts）**在 incident 关闭前**为每个被停 run 认领一次续跑（:1087-1094 注释：崩溃在前则 incident 保持 open，重试处置保留既有认领）→ 关 incident+approval approved；
- **keep_paused**：dismissed+approval rejected；
- 一律写 `budget.incident_resolved` 活动。

## 8. 派发前拦截（与卷一 §3.4 衔接）

- `evaluateAdmissionInTransaction`（:805-832）：三 scope 逐个查 pause block 与 hard stop；**明确注释豁免边界**（:818-822）："Admission is independent of cleanup (SPEC 11.6, invariant 3): only a reached hard stop or an explicit pause refuses work."
- `getInvocationBlock`（:1017-1018）在 claim（queue.ts:1166）与受理（:3376）两处调用；`admittedRecovery` 语义（:216-220）：已准入的恢复续跑复用原预留，别人的 hold 挤满预算**不得**拒绝它，但 hard stop/暂停照旧。
- `recheckAdmittedRunBudgetReadOnly`（:270-299）：provider 派发后的旁路复核，只读不锁——"A later concurrent charge targets already-admitted work through the normal durable Stop path."
- `withCurrentBudgetEnforcement`（:1157-1168）：把 durable stop 意图对 policy 编辑栅栏（FOR UPDATE policy + enforcementVersion 比对 + policyBlocks 重验），外部进程关停在事务后执行、不持 executor 需要的锁。

## 9. 并发与一致性设计（fenceBudgetPolicies :1228-1250 + flushBudgetEvaluationWork :1254-1313）

- **策略栅栏**：评估前按 policy.id 顺序 FOR UPDATE 全部 policy（防死锁），再对 scope 资源 `FOR NO KEY UPDATE NOWAIT`——拿不到（55P03）就转 40001 重试，"Existing control/configuration writers own their resource before changing policies. Never wait for those resources while holding the policy fence"（:1231-1234）。每趟评估推进 `evaluationVersion` 即使无阈值迁移。
- **评估工作队列**：`budgetEvaluationWork` 表 + `queueBudgetEvaluation` 入队（写路径只入队不评估，:1010-1014），worker 分页消费（每公司 500 条/批、公司页游标旋转）；月窗跨界检测（:1300-1301）抛 40001 重试；一公司的锁竞争不阻塞他公司（:1305-1310）。
- 启动对账 `reconcileDueBudgetPolicies`（:1337-1365）：startup 扫全部"有事"的 policy（budget hold/开 incident/未投递 enforcement/未完入账），平时只扫月窗内 hold+开 incident 的——"Startup repairs configured policy scopes, not every agent."

---

## 10. 与 flow_engine 对应件的逐项差距（摘要；全表见卷四）

| 本卷机制 | flow_engine.py 对应 | 差距 |
|---|---|---|
| 预算三档+月/终身窗+三态迁移 | node.budget 软预算（超时只记 over_budget，:9-10 用户铁律禁硬杀）+ C2 预算闸转人工（_run_agent :722-748，ledger.blocked→human 审批→原地续跑） | 无 warn/hard 两档阈值、无 scope 组合、无窗口、无 incident/approval 账本；闸在派发前但无曝光计算（ledger 已 blocked 才拦） |
| 取消投递 at-least-once + enforcementVersion 世代 | 无（审批放行即续跑） | 停止动作无世代栅栏，改策略/重启后可能漏停或重复停 |
| resume 要全 policy 同意 + work-intent 释放 | approve 一次性放行（_run_approved :918） | 无"提额+续跑认领"闭环 |
| deadline 三队列 + 睡眠安全审计 | cron 触发器（flow_def cron_matches）+ 手动/事件 | 无 next() deadline 计时、无睡眠 fail-closed 审计 |
| 日 cap 窗口重置 + outbox 保消息 | 无 | 无限额概念 |
| 恢复扫描五段兜底 | 断点续跑（run JSON 落盘）但无收据级兜底 | 进程重启后 pending 消息/意图可能悬空 |

## 11. 可抄实现细节（函数级）

1. **`budgetStatusFromObserved` + `hardStopReached` 两函数定三态**（budgets.ts:96-105, :256-259）：warn% 软阈、硬停条件、unpriced 阻断合一——flow_engine 预算闸升级为 warn/hard 两档可直接搬。
2. **exposure 四源一 SQL**（budget-exposure.ts:75-199）：台账+实时投影+预留 max() 合并+未定价计数；"未入账=曝光不拦截"不变量。
3. **pauseAndCancel/resume 的档位分派**（budgets.ts:357-472）：agent/project/company 三档各自 hold 机制 + 只解 budget-owned 暂停。
4. **enforcementVersion 世代投递**（:413-418, :1179-1217）：意图提交与效果投递分离、失败旋队尾、run 级 intent 兜底（budget-cancellation.ts:8-13 的 JSONB 谓词+部分索引）。
5. **`markBudgetCancelledWorkForResume` 先认领后关单**（:1087-1094）：崩溃安全的"提额续跑"。
6. **fenceBudgetPolicies 的 NOKEY UPDATE NOWAIT**（:1228-1250）：评估与控制写手的死锁免疫方案。
7. **睡眠安全审计**（idle-scheduled-work.ts:21-57）：定时器配置全量验真才准睡，blocked 语义上翻给宿主。
8. **日 cap 的"消息不烧"**（queue.ts:393-397 + :578-598）：限额拦截时不写收据、释放 idempotencyKey 让消息回 owed。

---

*卷二完。budgets.ts 逐行读毕（1,405 行）；budget-exposure.ts(215)/budget-cancellation.ts(61)/scheduled-work.ts(41)/idle-scheduled-work.ts(63)/timer-policy.ts 摘读均已引证。*
