# Paperclip 深度精读·逐子系统卷四：flow_engine 逐项差距矩阵 + 可抄实现清单（函数级）

> 系列：《paperclip 深度精读·逐子系统卷》 · 调研日期：2026-11-19
> 对照件：`~/openmate/acp-proxy/plugin/flow_engine.py`（1,773 行，本次逐段对照读取）+ flow_def.py（NodeSpec/FlowDefinition）+ collab（router/ledger/dispatch 工单面）
> 源码：paperclipai/paperclip @ scratch/paperclip · 引证格式 `file:line`（paperclip）与 `flow_engine.py:line`（我们的）
> 铁律执行说明：本卷所有"差距"断言均以两侧源码为证；flow_engine 无对应件处明确写"缺失"，不虚构对应关系
> Wiki：[[paperclip-dispatch-kernel]] · [[paperclip-budget-governance]] · [[agent-control-plane-classification]]

---

## 0. 两侧形态先对齐（避免错位比较）

| | Paperclip | flow_engine（OpenSoul 工作流面） |
|---|---|---|
| 形态 | 多 agent 公司控制面（Postgres+行锁+世代栅栏） | 单实例流程引擎（JSON 落盘 FlowStore，flow_engine.py:166-266） |
| 工作单元 | issue 工单 + heartbeat run + wake 收据三层 | FlowRun + NodeRun 两层（flow_engine.py:76-165） |
| 执行体 | 外部 agent adapter（控制面不跑 agent） | 节点内 tool/agent 调用（collab.dispatch 工单派发到 SoulMate） |
| 并发 | 多服务器换代、CAS、锁序 | 单进程 asyncio，run 自身串行 |

flow_engine 对应件的准确名称：**工单**=collab 工单（_open_gate_task :623-652 开的 human/agent/审批工单）；**agent_node**=`node.type=="agent"`（:375, :722-768）；**human_node**=`node.type=="human"`（:376, :695-715）；**decision**=`node.type=="decision"`（:366, :499-570）；**预算闸**=C2 转人工（:722-748）；**唤醒三态/执行锁**=flow_engine 本体**无**（见 §3 缺失行），属我们体系其余部件（SoulMate ACP 会话/flow 调度面）待建或已有弱化版。

---

## 1. 工单状态机差距

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 运行状态 | queued→running→succeeded/failed/timed_out/cancelled/interrupted + scheduled_retry（recovery.ts:296-302；queue.ts:280-284） | running/waiting-approval/completed/failed 四态（flow_engine.py:59-62） | 缺 timed_out/interrupted/queued 三态与 scheduled_retry 重试态；无"已受理未领取"态 |
| 状态翻转 | 全 CAS（cancelRunIfStillQueued queue.ts:516-519；claim 条件 UPDATE :1879-1881） | 直接赋值（run.status=… :308, :327, :332） | 缺 CAS——重启/并发下无"不覆盖更新结果"保证 |
| 节点状态 | —（工单级） | pending/running/ok/failed/skipped/waiting-approval（:48-57） | flow_engine 节点态更细，此项持平 |
| 拒绝留痕 | 每次拒绝必写收据（skipped/deferred/coalesced+reason+errorCode），预算拦截还"盖章"（queue.ts:1189-1206） | 失败走 _on_error（:480-497）+运行日志；拒绝（如 ToolGovernanceBlocked :452）记日志 | 缺 durable 收据账本；进程重启后日志外无痕 |
| 幂等收据 | idempotencyKey + priorReceipt 重放≠新权威（queue.ts:3028-3033）+ failedRunId 双击共享后继（:3882-3891） | 触发级 idempotency_key（cron 按分钟/event 按载荷哈希，文件头 :8） | 触发级有、执行级无（同一 run 的重复领取/重试无收据防重） |

## 2. 派发算法差距

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 派发序 | 四层 class（person>work>recovery>recovery_backlog）+ readiness/priority/age（queued-run-dispatch-order.ts:51-58, :170-182） | 节点图顺序执行，无队列 | **缺失**：无队列模型，多工单并发先来先到无优先级 |
| 防饿死 | 双份额（OLDEST 1/4·60min、RECOVERY 1/4·30min），计数从启动历史重建（:184-214） | 无 | **缺失** |
| 槽位/并发 | maxConcurrentRuns(1..50) + running 计数（queue.ts:2604-2607；timer-policy.ts:8-10）+ assertAgentRunSlotFree（:1876） | 无显式槽位 | 缺失 |
| 可解释排队 | queuedRunDispatchLine O(n log n) 重放给 UI（:236-286） | 运行日志有节点时间线（:8-9） | 缺"排队位次"视图 |
| 毒任务隔离 | 403 永久取消/4xx 保留/5xx 抛出（queue.ts:2409-2446） | 异常统一 _on_error | 缺分级，毒消息可循环重试 |

## 3. 执行锁差距

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 锁体 | issues 行 executionRunId/executionAgentNameKey/executionLockedAt/checkoutRunId（issues.ts:56-59） | 无（单 run 串行，NodeRun 自带） | **缺失**：多 agent 同工单互斥无从表达 |
| 锁序 | 固定 issue→wake→run（queue.ts:1507-1510） | 无锁概念 | 缺失 |
| 拒领语义 | 8 种拒领码（卷一 §3.2）含前任执行中/清理中、routine 唯一约束兜底（issues.ts:160-166） | 无 | 缺失：并发派发同工单会双跑 |
| lazy locking | 领取成功才打锁 + 三行同事务回退（queue.ts:1922-1959, :1982-2033） | 无 | 缺失 |
| 锁释放 | CAS 清锁+改派锁释放+孤儿回收（:4255-4270, :4337-4416） | run 结束即完 | 缺失 |

## 4. 唤醒三态差距（proceed/coalesce/defer/cancel）

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 决策纯函数 | decideWakeAdmission（policy.ts:47-64）+5 个 facts 判定 | 无 | **缺失** |
| coalesce | 同执行 agent 合并进在途 run，会话/交互/compaction 永不合并（context.ts:79-90；queue.ts:5302-5392） | 仅任务包刷新"非在途才刷新，coalesce 合并保留原派发件"（:661 注释） | 弱：只有包级合并，无 run 级并入 |
| defer+promote | deferred_issue_execution 收据 + release drain promote（policy.ts:188-202） | waiting-approval 挂起等 approve（:577-621） | 部分：审批挂起≈defer，但无 promote/cancel 全分支、无 pause-hold/invokable 再判 |
| cancel 全集 | 10+ 触发面全带收据（卷一 §4.4） | 无对应取消面 | 缺失 |
| 重唤醒 throttle | noProgressStreak 递增冷却+nextAllowedAt（queue.ts:4833-4969） | 无 | **缺失**（cron 重触发无空转防护） |

## 5. 预算差距

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 档位 | warn% 软阈 + hard stop 硬停 + unpriced 阻断（budgets.ts:96-105, :256-259） | 单一 blocked 判定（collab.ledger.blocked，:730） | 缺软阈告警档 |
| 作用域 | company/agent/project 三档组合 + 月/终身窗（:222-231, :86-94） | flow/node.budget 软预算（超时仅记 over_budget :473-478） | 缺组合 scope 与窗口 |
| 曝光计算 | 台账+实时+预留四源一 SQL，"未入账=曝光不拦截"（budget-exposure.ts:75-199） | 无 | **缺失** |
| 停止/恢复 | 暂停 scope+取消投递世代栅栏+提额续跑认领（budgets.ts:407-472, :1087-1094） | C2 预算闸→人工审批→原地续跑（:722-748, _run_approved :918） | 有闸有续跑（这点不错），但无世代栅栏、无 incident/approval 账本、无"提额"动作 |
| 日限额 | maxDailyRuns/maxDailyCostCents + UTC 窗口重置 + 消息不烧（timer-policy.ts:137-154；queue.ts:393-397） | 无 | 缺失 |

## 6. 组织链差距

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 汇报链 | 递归 CTE（agent-reporting-chain.ts:11-19）+ 环/缺级/终止祖先体检（agent-eligibility.ts:126-221） | collab.router.resolve 平面角色路由（:703） | **缺失** |
| 祖先 paused 死信警告 | escalationWarning（agent-eligibility.ts:199-202） | 无 | 缺失 |
| 级联处置 | 坏链后代收集（agent-invokability.ts:126-150）+ 删除收养 reports_to=null（agent-deletion.ts:66） | 无 | 缺失 |
| 可派/可调双轨 | assignable/invokable 分离（agent-eligibility.ts:59-78） | 无 | 缺失 |

## 7. MCP 治理差距

| 维度 | Paperclip | flow_engine | 差距判定 |
|---|---|---|---|
| 风险分级+隔离 | read/write/destructive + changed-tool quarantine（doc:211-223） | ToolGovernanceBlocked 异常（:452）+ 工具注册桥（:44-45） | 缺风险分级与 schema 漂移隔离 |
| Profile/Binding | 5 selector×2 effect×5 绑定档（doc:250-259） | 无 | **缺失** |
| 策略栈 | allow/block/require_approval/rate_limit/trust_rule，deny 赢（doc:289-306） | approved 一次性放行布尔（:918） | 缺策略栈，只有布尔闸 |
| 参数绑定审批 | 参数哈希+signedArguments+重验（doc:337, :370） | 审批即放行该工具实例 | 缺"批的是参数形状"语义 |
| 审计账本 | call events 逐调用 append-only（doc:388-412） | 运行日志 _log | 缺独立审计账本（审计断即停更无从谈起） |

---

## 8. 可抄实现清单（函数级，按落地成本排序）

### P0（小改动大收益，1-3 天/项）

1. **状态翻转 CAS 化**：抄 `cancelRunIfStillQueued`（queue.ts:516-519）模式——所有 run/node 状态写入带 `WHERE status=旧态` 条件 + 返回行判赢。flow_engine `FlowStore.save` 加状态前置断言即可起步。
2. **拒绝留痕收据**：抄 `writeSkippedRequest`（queue.ts:3060-3114）——每次拒绝写 {reason, error, payload.heartbeatSkip, idempotencyKey, requestedBy}；照搬 `QUEUED_MESSAGES_DELIVERED_REASON` 的"已投递去重"（:2171-2182）。
3. **重唤醒 throttle**：抄 `evaluateIssueRewakeThrottle` 语义（queue.ts:4833-4969 + issue-rewake-throttle.ts）：进度活动 vs 新输入活动双计数、递增冷却、nextAllowedAt 写回收据。cron/event 重触发直接接入。
4. **预算两档化**：抄 `budgetStatusFromObserved`（budgets.ts:96-105）+ `hardStopReached`（:256-259）——在 collab.ledger.blocked 前加 warn% 软阈（只告警）与 hard stop（才转人工）；unpricedUsagePolicy 的"无法定价用量阻断"概念（:244-247）照搬。
5. **claim 拒绝三级分类**：抄 isPermanentClaimRejection/isDeferrableClaimRejection/cancelRejectedQueuedRuns（queue.ts:2409-2446）。

### P1（结构引入，1-2 周/项）

6. **唤醒三态纯函数**：整体移植 `wake-queue/domain/policy.ts`（435 行零依赖）——decideWakeAdmission/decidePreDrain/decideQueuedCommentAction/decideWakeOutcome/decideReleaseRecovery 五个纯函数 + facts 装配层自写。配套 `wakeMustNotJoinActiveRun`（context.ts:79-90）的"永不合并"清单。
7. **执行锁**：issue 表加 executionRunId/executionLockedAt 列 + `lockIssueExecutionClaim` 八拒领（queue.ts:1400-1472）裁剪版（先要 4 种：assignee 归属、前任执行中、前任清理中、routine 唯一约束）+ lazy locking（:1922-1959）+ 三行同事务回退（:1982-2033）。
8. **派发序+防饿死**：整体移植 `queued-run-dispatch-order.ts`（286 行纯函数）+ `dispatchCountersFromStarts`（:149-168）从启动历史重建计数；collab.dispatch 前挂 `createQueuedRunDispatcher`。
9. **消息不丢三件套**：work-intent outbox（queue.ts:3127-3161 saveDeferredMessage）、"case 账本即 outbox 回滚不烧收据"（:2922-2926）、task_drain 只挡 admission 不挡 request（:3163-3181）。
10. **预算停止世代栅栏**：抄 enforcementVersion/enforcementDeliveredVersion 双列（budgets.ts:413-418）+ `deliverBudgetEnforcement` at-least-once 投递（:1179-1217，失败旋队尾）+ run 级 intent 兜底 JSONB 谓词+部分索引（budget-cancellation.ts:8-13, :33-46）。

### P2（平台级，按需）

11. **org chain 体检**：移植 `agent-eligibility.ts`（270 行纯函数）+ 递归 CTE（agent-reporting-chain.ts:11-19）+ 删除收养（agent-deletion.ts:66）。
12. **MCP 治理最小闭环**：changed-tool quarantine（doc:221）+ 参数哈希审批（doc:330-337）+ call event append-only 账本（doc:388-412）三件先上；Profile/Binding 后置。
13. **exposure 四源一 SQL**（budget-exposure.ts:75-199）：台账+实时投影+预留 max() 合并；`knownRunCostCents`（:31-42）的降级取值与 subscription 记零语义。
14. **睡眠安全审计**：移植 `readIdleRoutineSchedule`（idle-scheduled-work.ts:16-63）：定时器全量验真才准睡。
15. **可解释排队视图**：`queuedRunDispatchLine`（queued-run-dispatch-order.ts:236-286）给工单面板显示位次。

### 抄写时的适配注意

- Paperclip 的收据表 agent_wakeup_requests 承担三职（唤醒请求/审计收据/outbox），flow_engine 建议**拆两张**（intent + receipt）避免语义混载。
- `withAccountingTransaction`/`fenceBudgetPolicies` 的 NOKEY UPDATE NOWAIT（budgets.ts:1228-1250）是 Postgres 专属；SQLite（OpenSoul）上退化为"评估前重读 policy 版本号，不一致即重试"。
- lazy locking 的前提是有"queued→running"的领取语义；flow_engine 若保持节点内直发，先补一个"已受理待执行"态才有意义。

---

*卷四完。flow_engine.py 对照引证行号取自 2026-11-19 版本（1,773 行）；paperclip 引证见卷一~卷三。系列全四卷落 ~/openmate/docs/reports/paperclip-deepdive-vol{1..4}-*.md。*
