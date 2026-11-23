# Paperclip 深度精读·逐子系统卷三：组织链（agent-reporting-chain）+ MCP 治理 + TASKS/GOAL 设计哲学

> 系列：《paperclip 深度精读·逐子系统卷》 · 调研日期：2026-11-19
> 源码：paperclipai/paperclip @ scratch/paperclip · 引证格式 `file:line`
> 本卷覆盖任务④（组织架构/递归汇报/backup 全语义）⑤（MCP-ACCESS-GOVERNANCE 全模型）⑥（TASKS.md/GOAL.md 设计哲学）
> 配套卷：卷一（queue.ts）·卷二（调度+预算）·卷四（差距+可抄清单）
> Wiki：[[paperclip]] · [[paperclip-dispatch-kernel]] · [[paperclip-budget-governance]]

---

# 一、组织链全语义（④ agent-reporting-chain）

## 1. 递归汇报链查询（server/src/lib/agent-reporting-chain.ts:1-22，全文件 22 行）

```sql
with recursive chain(id, company_id, name, reports_to, status) as (
  select … from agents where company_id = $1 and id = $2   -- 起点：直接上级
  union
  select manager.* from agents manager inner join chain on manager.id = chain.reports_to
  where manager.company_id = $1                             -- 向上逐级
) select … from chain
```

- `readAgentReportingChain(db, agent)`（:6-22）：从 `agent.reportsTo` 起自底向上取整条祖先链，**company 隔离写进 CTE 内层**（每级都验 company_id，防跨租户）；`!agent.reportsTo` 直接返回 []。
- `union`（非 union all）天然去重，成环也不会无限循环。测试（agent-reporting-chain.test.ts:41-49）覆盖 deep/cycle/mixed/悬空 manager（randomUUID 孤儿）等形状；:91 断言 10 层深链返回 9 级祖先。

## 2. 汇报链健康的"backup 全语义"（packages/shared/src/agent-eligibility.ts:1-270）

这是一套纯函数资格判定（零 DB），`getAgentOrgChainHealth`（:126-221）沿链逐级体检：

| 体检项 | 判定 | 后果 |
|---|---|---|
| cycle | 祖先 id 重复（:139-157） | invalid_org_chain，阻断可派+可调 |
| missing_manager | 上级不存在或跨 company（:160-178） | 同上 |
| terminated_ancestor | 任一祖先 status=terminated（:181-183） | 同上 |
| pausedAncestors | 任一祖先 paused（:184-186） | **仅警告不阻断**——"a paused manager does not make the chain invalid (the agent stays invokable), but escalations routed to it dead-letter"（:48-53） |

- 可派/可调双轨（`getAgentWorkEligibility` :223-256）：**assignable** = {active, paused, idle, running, error} 可派（paused 可接单等恢复）；**invokable** = {active, idle, running, error} 可跑（paused 不可）。allowlist 制："a denylist complement would treat unrecognized statuses as workable"（:193-196）。
- 警告文案（:199-202）：escalationWarning 明说"给 paused agent 的升级会死信，永远不跑"。
- **修复指引**（`buildRepairGuidance` :104-124）：每种坏链给出可执行修复句（改挂靠/暂停或终止坏子树），直接进 UI/API。

## 3. 链在派发面的消费（server/src/services/agent-invokability.ts:1-154）

- `evaluateAgentInvokability`（:73-116）把资格翻译成 10 种 block reason（missing/paused/terminated/pending_approval/unknown_status/manager_missing/manager_company_mismatch/manager_terminated/reporting_cycle/reporting_chain_too_deep，:13-23）；`invalidOrgChain:true` 的类别触发 **级联取消**：`shouldCancelRunsForNonInvokableAgent`（:152-154）= terminated 或 invalidOrgChain → 取消该 agent 的 queued run（queue.ts:2596-2603 消费）。
- **坏链收养**（`listInvalidOrgChainDescendantIds` :126-150）：终止一个 agent 时 DFS 收集全部"非 terminated 的后代"作为受影响子树，要求操作员显式处置。
- **删除时的兜底收养**（services/agent-deletion.ts:66）：`UPDATE agents SET reports_to=null WHERE reports_to=被删id`——下属直接挂根，链断可续，不产生孤儿悬空（随后 missing_manager 语义也不会误报）。
- 每 claim 的 invokability 复查（queue.ts:1152-1162）用 `listCompanyAgentOrgRows` 一次取全公司行内存判定（`evaluateAgentInvokability(toAgentOrgRow(agent), companyAgents)`），避免每 run 一次递归查询。

## 4. 与 flow_engine 的差距（摘要）

flow_engine 的 `collab.router.resolve(role=…, user=…, kind=…)`（flow_engine.py:703, :728）只有**平面角色→人/agent 路由**：无汇报链、无 org 健康检查、无 paused 祖先死信警告、无级联收养。差距表见卷四。

---

# 二、MCP 治理全模型（⑤ doc/MCP-ACCESS-GOVERNANCE.md 474 行 + 代码语义）

## 5. 四层关切分离（doc:27-62）

```
Application(逻辑分组) → Connection(端点+传输) → Catalog(工具×风险) → Profile(allow/deny 束)
                                                          ↓ Binding 绑定
                                        company/agent/project/routine/issue
Agent 调用 → Gateway(策略引擎) → 决策 → Call Event 审计
                    ↓ require_approval
                Action Request → 人批/拒（UI/API）
```

一句话分工（doc:62）："profile says *can this agent see the tool*; policy says *is this exact call allowed right now*."

## 6. Catalog 与风险分级（doc:211-223）

- 风险三级：read（readOnlyHint）/ write（默认要批）/ destructive（destructiveHint，**首发即隔离**）。
- **changed-tool quarantine**（doc:221）：catalog refresh 发现新 write/destructive 工具或 schema 变化 → `status: quarantined` + quarantineReason，隔离项永不进 agent 工具列表，须操作员审后手动 re-enable。这是"防上游悄悄加毁灭性动词"的主防线。
- 工具名 128 字符内保留 `mcp__paperclip-assigned__` 前缀；超长用可读前缀+稳定 hash 别名，**别名不改变执行连接**（doc:141-147）。
- 大结果（>500KB）经网关校验+脱敏后落资产，provider 用 `read_tool_result` 分页读；"A failure to save a completed action remains an uncertain delivery outcome; it must not invite an automatic repeat"（doc:137-138）——**不确定结果禁自动重放**。

## 7. Profile / Binding（doc:225-265）

- Profile = 命名 allow/deny 束：selector 五型（application/connection/catalog_entry/tool_name 通配/risk_level），effect include/exclude，`defaultAction` 兜底（示例 default-deny + risk_level:read include）。
- Binding 五档作用域，窄者优先：**issue > routine > agent > project > company**；生效 profile 会话时计算并缓存于 gateway session；`/tools/profiles/effective/agents/:agentId` 可预览（QA 证明用）。
- Scoped tool grants（doc:267-287）：存储授权可再收窄 `scope.allow` + 13 种 selector（agentId/projectId/…/riskLevel 及复数形）；"A revoked grant cannot authorize a later call merely because discovery previously listed it"（发现≠授权）。

## 8. Policy 五型与求值序（doc:289-326）

| 型 | 效果 |
|---|---|
| allow | 正向证据，不压 block |
| block | **deny 永远赢** |
| require_approval | 强制人批，开 Action Request |
| rate_limit | 滑窗计数，超限 rate_limited |
| trust_rule | 审批派生的参数形状级 allow |

求值序：catalog 状态（quarantined/disabled 即拒）→ profile（不在集合即拒）→ policy 按优先级（block 短路；require_approval 短路到人批；rate_limit 计数）→ 全不匹配且 profile 放行 = allow。决策五值：allow/deny/require_approval/rate_limited/**defer_runtime**（让网关再查运行时态如槽位）。有 dry-run 端点（doc:307-326）。

## 9. 审批流与 trust rules（doc:328-372）——全模型最精巧处

- Action Request 载荷：agent/run/工具身份 + **参数规范哈希** + `signedArguments`（审批人所见即原文）+ 关联 issue 卡片 + 过期时间。
- 网关对 agent 返回 409 `approval_required` + actionRequestId，run 停在这次调用上；批准后 agent 带 `approvedActionRequestId` **原调重试**，网关重验参数哈希——"change the arguments between approval and retry and the call fails with `signed_arguments_mismatch`"（doc:370）。**审批绑定的是参数形状，不是工具的未来版本。**
- trust_rule 提升（doc:339, :356-372）：把一次批准升为"同工具+同参数形状+同 actor 范围"的 allow，可设 approvalThreshold 次数与 expiresAt；携带批准时的 **catalog schema 哈希**，上游 schema 变了 trust rule 自动失效回落 require_approval；v1 拒绝一切放宽范围/模糊参数匹配的提升请求（doc:372）。revoke 只禁用不删（审计安全）。

## 10. 运行时与审计（doc:374-412）

- local_stdio = 受监督子进程"runtime slot"（stopped→starting→running→idle→stopped|failed），**只准批准模板目录**，"Agents cannot supply arbitrary command/args"（doc:419）；cloud 公网模式 fail-closed，除非指定 `PAPERCLIP_TRUSTED_MCP_RUNTIME_HOST` 且不与公网边缘同机（doc:386, :432）。
- Call Event 日志（tool_call_events）逐调用记：决策、命中 policyIds、reasonCode、脱敏方案、延迟、结果；append-only 无删改路由（doc:412）；per-run 时间线 `/tools/runs/:runId/decisions` 供 QA 证明"agent 没碰过被拒工具"（doc:409）。
- **审计写失败=生产事故**（doc:441）：`mcp_runtime_audit_write_failures` 告警即冻结工具调用直到审计恢复。
- 明示边界（doc:148）：不管控绕过网关的直连——"Treat managed MCP config as a control-plane containment feature for Paperclip-launched agents, not as an endpoint firewall"。

## 11. 与 flow_engine 的差距（摘要）

flow_engine 的工具治理 = `ToolGovernanceBlocked` 异常捕获（flow_engine.py:452）+ approval 闸一次性放行（`approved=True` 语义按实例，:44-45 注释）+ tool-gate 工单。缺：风险分级/changed-tool quarantine、Profile/Binding 作用域链、deny 优先策略栈、参数哈希审批、trust_rule、call event 审计账本。详见卷四。

---

# 三、TASKS.md / GOAL.md 设计哲学（⑥）

## 12. GOAL.md（58 行全文精读）——"控制面即操作系统"

- 定位句（GOAL.md:3, :9）："Paperclip is the backbone of the autonomous economy… We are to autonomous companies what the corporate operating system is to human ones — **except this time, the operating system is real software, not metaphor**."
- 两层架构（:28-54）：Control Plane 管注册表/org chart/任务/预算/目标层级（company→team→agent→task）/心跳；Execution Services 是 adapters（本地 CLI/HTTP/OpenClaw gateway/外部插件），定义"心跳如何被调用、观察、取消"。**"The control plane doesn't run agents. It orchestrates them. Agents run wherever they run and phone home."**（:54）
- 控制面的强制语义清单（:43）："single-assignee issues, atomic checkout and execution locks, blockers, recovery issues, and workspace/runtime controls"——卷一的执行锁就是这句的实现。
- 成功标准（:58）："look at Paperclip and understand your entire company at a glance — who's doing what, how much it costs, and whether it's working."

## 13. TASKS.md（407 行）——工单模型的取舍哲学

开篇即声明（TASKS.md:4-5）："Written as a target model — **some of this is already implemented, some is aspirational**"（文档诚实标注实现度）。要点与背后的 why：

- **单 assignee 是故意的**（:250-257）："clear ownership prevents diffusion of responsibility"；协作=拆 sub-issue 各挂各的 assignee；父完成 auto-close 子任务（:273-276）。
- **状态非扁平 enum**（:59-83）：team 自定义状态挂 6 固定 category，类目固定有序、组内可排——兼顾人话（"In Review"）与机器可判定（category）。
- **优先级刻意小**（:99-114）：0-4 五档固定，"The scale is intentionally small and fixed. Use labels for additional categorization"。
- **依赖不传递**（:245-247）：A blocks B, B blocks C ≠ A blocks C——系统层不做传递闭包，防止隐式阻塞链不可解释。阻塞解除即转 informational（:242-243）。
- **人话工单号**（:333-345）：`ENG-123` 胜过 UUID——"People say 'grab ENG-42' not 'grab 7f3a…'"；跨 team 移动换号、旧号留 `previousIdentifiers`。
- **label 组互斥**（:199-207）：一组内至多一枚、仅一层嵌套——分类学防爆。
- **建表优先级即产品判断**（:375-407）：Teams>Workflow states>Labels>Relations>Sub-issues>Comments>timestamps>Milestones>Initiatives>Estimates——依赖（"agent A can't start until agent B finishes"，:389）和评论（agent 不覆盖描述）先于估算。
- issue 字段带 startedAt/completedAt/cancelledAt **computed**（:52-54）：由状态迁移自动盖章，支撑 velocity/SLA。

## 14. 设计哲学提炼（跨文档）

1. **控制面不执行、只编排**——执行在 adapter/agent 侧，控制面持有真相（状态、锁、预算、审计）。
2. **责任到人/到单**——单 assignee、responsible user、approver identity、审计即问责。
3. **拒绝必须留痕**——收据/事件/隔离，绝不静默丢。
4. **机器语义与人话分层**——category vs 状态名、ENG-123、修复指引文案。
5. **fail-closed 的安全默认**——destructive 隔离、quota 内不烧消息、睡眠审计、审计断即停。
6. **文档即目标模型**——aspirational 也写清，实现度可核对。

## 15. 与 flow_engine 的差距（摘要）

flow_engine 文档体系（plugin-system-design.md §5）围绕单流程实例（幂等/重试/软超时/回放），TASKS.md 式的工单实体层级（Initiative→Issue→Sub-issue）、单 assignee 哲学、依赖语义、人话编号均无对应。卷四展开。

---

*卷三完。agent-reporting-chain.ts(22 行全读)+agent-eligibility.ts(270 全读)+agent-invokability.ts(154 全读)+agent-deletion.ts(66 摘)+MCP-ACCESS-GOVERNANCE.md(474 全读)+GOAL.md(58 全读)+TASKS.md(407 全读)。*
