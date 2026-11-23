# 一人公司控制平面·吃透总卷（五套研究合并去重·函数级开工单）

> 合成日期：2026-11-19 · 纯文档卷（不改代码）
> 来源五套：①paperclip 精读四卷（queue 内核/唤醒预算/组织链 MCP/差距矩阵）+ control-plane-study ②竞品深潜（Multica/VibeKanban/Squad）+ cross-comparison ③编排框架深潜（MAF/LangGraph/CrewAI/MetaGPT/CAMEL）④OMH 精读 vol1/vol2 ⑤既有 Pi 卷（pi-agent-yibiao-integration）
> 铁律：不编造；每项带源引证（`file:line` 为源报告所录源码行号，或报告卷节）；落点函数行号为本机 `~/openmate` 2026-11-19 实测。
> 配套：已落地基线见《paperclip-control-plane-study.md》§6（25✅ 勿重复开工）；用户痛点钉死："建完自动化≠监督"（监督须四档可见）+ 任务三级分流（小=会话/中=AI群组/大=流程化）。

---

## 0. 使用说明

- **每项格式**：ID · 机制名 · 源引证 · 落点（文件·函数）· 工作量 · 验收标准。照单可直接开工。
- **优先级统一口径**：
  - **P0** = 直接回应钉死痛点（监督闭环可见性）或框架/竞品两份研究各自钦点的 P0 并集（正确性/可用性）；
  - **P1** = 长任务可靠性与成本（结构引入，1-2 周内穿插）；
  - **P2** = 组织/平台增强（按需，不预建）。
- **工作量档**：0.5 天（小时级）/ 1 天 / 1-2 天 / 2-3 天 / 3-5 天（人日，含单测）。
- **去重规则**：多源同机制合并为一项、源引证并列；已落地项（A1-F2）只进 §1 基线，不进开工单；增量改造在"落点"栏标 `增量：`。
- **软预算铁律不动**：timeout 只记 over_budget、禁硬超时杀（flow_engine.py:9 用户铁律；PC C5 已落）。凡与此冲突的源机制（如 Multica timeout 扔成果）列不抄。

## 1. 已落地基线（25✅ / 1◐ / 1❌ —— 勿重复开工）

> 全表见 `paperclip-control-plane-study.md` §6（含 commit 号）。本卷开工单只做其**增量**。

| 组 | 已落地（节选） | 落点 |
|---|---|---|
| 领取/锁 | A1 原子领取+执行锁、A2 唯一约束、A3 前任清场拒领、A4 合并防重、A5 领取决策漏斗 | flow_collab.py（f99b5fab/829bcc8e/efc5bec6） |
| 调度 | B1 唤醒三态 wake_decision、B2 派发序+防饿死、B3 三拍判死、B4 deadline 定时器 | flow_collab.py / pulse（efc5bec6） |
| 预算 | C1 三档策略 BudgetPolicy、C2 派发前拦截转人工、C3 豁免续跑、C4 交接标记防双发、C5 软超时只记账 | flow_collab.py:741（f99b5fab） |
| 组织 | D1 递归汇报链、D2 路由=数据、D3 单 assignee、D5 case handoff 版本校验；**D4 ◐** 收件箱权限矩阵候补 | rbac/org.py、flow_collab.py（db34ed61） |
| 上下文 | E1 任务包两档 build_task_package、E2 快照 diff、E3 配置指纹、E4 review gate+receipts、E5 上下文卫生 | flow_collab.py:195/248（41ea9ed3） |
| 治理 | F1 Profile/Binding/Policy tool_governance、F2 风险分级+CallEvent 审计；**F3 ❌** 配置注入钉死 MCP（独立专项） | tool_governance.py:115（a8ead711） |

## 2. 三级分流落位图（痛点②）

| 档 | 落位 | 本卷涉及项 |
|---|---|---|
| 小=会话 | 零代码，话术纪律：完成表述用双轴词（"已写完（Code · reported done，测试未验）" vs "已验证（Test · verified：跑了 X，结果 Y）"） | SUP-01（词表即纪律的载体） |
| 中=AI群组（delegate_task lanes） | lane 分派模板强制 `write_scope` 清单 + File-Ownership Manifest 五步法；父代读 handoff 才记 done | CON-02、SUP-02 |
| 大=流程化（flow_engine） | 置信轴渲染 + settle 闸 + verify 节点 + verdict 字段 + agent_node 四件强化 | SUP-01~04、AGT-01~04 |

（出处：OMH 卷二 §4.2「最贴地落法」，总工作量 ≈ 3-5 天起步。）

---

## 3. ①监督闭环组（SUP）—— "建完自动化≠监督" 的正面解药

> 主轴：完成双轴 → 拒伪完成 → 非执行者验收 → 日清未验证清单，四档可见；外加人审与运行中监督。

| ID | 机制名 | 源引证 | 落点（文件·函数） | 工作量 | 验收标准 |
|---|---|---|---|---|---|
| SUP-01 · P0 | **完成双轴置信渲染**：`Phase · confidence` 双轴；`ok` 显示 `reported done`（只动渲染不动存储）；`normalize_status` fail-closed | OMH 卷二 #1-4（labels.py:138-161 置信映射、:189-191、:212-222 双轴渲染、:93-96 reported done 语义、status_board.py:384-386）；OMH 卷一 §双轴 labels（labels.py:90-161） | 新增 `acp-proxy/plugin/evidence_labels.py`（~80 行纯函数：`confidence_label`/`status_label`/`normalize_status`）；渲染挂 `flow_engine.py` NodeRun 状态输出（NodeRun:76）与 `collab_api.py._task_view`(:81) | 1 天 | ok→"reported done"（黄）、verified→绿；未知状态一律 `not run`；映射 5 条单测穷举；现有流程零迁移 |
| SUP-02 · P0 | **settle 拒伪完成三条件**：自报 failed 不记 ok；缺交付物（handoff/结果文件）不记 ok；有 criteria 而 unmet/unobserved 不记 ok——各带 refusal reason。合并 Pi「收尾边界」（agent_before_settle 追加记录+continue 再发一轮，agent_settled 才算彻底结束） | OMH 卷二 #8（dag_run.py:1885-1937）；Pi 卷 #2（agent_before_settle/agent_settled 边界） | `flow_collab.py.deliver_and_resume`(:1369) 与 `WorkOrderStore.deliver`(:540) 入账前加 settle 闸（纯函数，放 evidence_labels.py） | 1-1.5 天 | 三类伪完成各自被拒并落 reason；合法完成放行；状态机不动 |
| SUP-03 · P0 | **FlowRun.verdict + 日清未验证清单**：`a done run may be unverified`——run 级只读派生 `verdict: verified/unverified/verify_failed` + 理由码（no_verification_node / verification_misses / handoff_not_checked）；每日把"reported done 非 verified"列成一条清单 | OMH 卷二 #10（dag_run.py:1105-1118）+ §4.3「日清一条」 | `flow_engine.py.FlowRun`(:110) 加派生字段；新增 `daily_unverified_digest()`（`plugin/flow_notify.py` 或 task_triage.py） | 1 天 | 全节点 ok 无 verify → 显示 `done · unverified`；日清每天出一条，清单即监督动作 |
| SUP-04 · P0 | **非执行者验收 verify 节点 + CRITERION token**：`role=verify` 强制 fan-in + baseline 豁免；`<id> #<token>` 绑定本次 attempt 防旧报告混入；`met` 必带"跑了什么命令、看到什么"；verify 永不等于执行者 | OMH 卷二 #9（dag_run.py:599-610、:1620-1631）+ §4.3 防自审（SKILL.md:98 "is never the node that built the work"）；基线增量挂 PC E4（review gate 已落，flow_collab.py:248 record_review_receipt） | `flow_def.py._parse_node`(:228)/`parse_flow`(:348) 加 `role: verify` 节点类型；`flow_engine.py._run_human_node`(:694) 验收模板；`flow_collab.record_review_receipt`(:248) 收 token 化 verdict | 2 天 | verify 由非执行者跑；token 不匹配的验收行作废；met 无命令/观察记录=拒 |
| SUP-05 · P0 | **强制/劝导二分明示**：治理输出分"系统强制"与"提示词劝导"两栏，缺口显性化 | 竞品深潜 S1（Squad control.md 分栏）；cross-comparison P0 行 | `tool_governance.py.ToolGovernance.evaluate`(:213) 返回值加 enforcement 栏；governance_api.py 能力文档分栏渲染 | 0.5-1 天 | 每个治理动作标强制/劝导；只靠提示词兜底的面明示为缺口 |
| SUP-06 · P0 | **Needs you 统一决策收件箱**：问题/审批/预算闸/故障卡合流一列，按等待时长+紧急度排序，超一天标，45s Undo；含 D4 候补"可看/可接管"权限矩阵收尾 | 竞品深潜 S2（Squad tickets.md）；cross-comparison P0 行；PC §6 D4 ◐ 候补 | `collab_api.py.list_tasks`(:129) 增收件箱视图或新 `/collab/inbox`；超期打标；Undo 借 `cancel_task`(:249) 前端窗口；权限走 rbac/org.py | 2-3 天 | 四类待办合流一列；urgent 先、超一天标；Undo 生效；按角色可看/可接管 |
| SUP-07 · P0 | **工具级人审三态（微审批）**：`approval_id` 即返 + oneshot 等待 + `timeout_at` 兜底默认动作 + `is_question` 区分问答（协议形状照抄 PendingApproval） | 竞品深潜 V1（VibeKanban approvals.rs）；cross-comparison P0 行 | `tool_governance.py.evaluate`(:213) 的 require_approval 分支增量：human_node 之外加"运行中工具级微审批"（ToolGovernanceNeedsApproval:50 已有异常型） | 2 天 | 工具调用暂停→approval_id 即返→人批/超时默认动作二选一；与 F1 转 human_node 粒度区分 |
| SUP-08 · P1 | **质量分验收**：验收不止 accept/reject 二值，0-100 分 + issues 清单，低分触发修复环 | 框架深潜 W4（CAMEL workforce.py:1645-1827 TaskAnalysisResult{quality_score,issues}） | `flow_collab.record_review_receipt`(:248) verdict 加 quality_score/issues，回流 flow_receipts | 1 天 | 分数落 receipts；低于阈值自动进 AGT-05 修复环 |
| SUP-09 · P1 | **一任务一问 + 阻塞语义**：question 不答任务不动；可指名问谁；可延后定时回归 | 竞品深潜 S3（Squad） | `flow_engine.py._run_human_node`(:694)/`_suspend_for_approval`(:577) + `flow_collab.WorkOrderStore.resolve`(:706) 收敛"单开放问题"模型 | 1-2 天 | 同任务同时仅一个开放问题；指名问与定时回归可测 |
| SUP-10 · P1 | **停滞两级检测**：无进展 2 天问 agent、7 天问人；每小时扫；Ongoing 豁免 | 竞品深潜 S4（Squad limits:56-59） | `agent/pulse.py` 巡检新增 `stall_sweep`（与 `_recover_task`:426 同侧） | 1 天 | 两级升级各留痕；例行扫描每小时；豁免名单生效 |
| SUP-11 · P1 | **恢复三次熔断**：续跑≤3 次；2h 内二次重启→停重型步骤请示人；三次→停 | 竞品深潜 S5（Squad limits:197-198）；增量挂 PC B3 恢复账 | `agent/pulse.py._recover_task`(:426) 加"2h 窗口 N 次熔断+转人工"分支 | 0.5 天 | 熔断计数持久；触发即转 human 工单 |
| SUP-12 · P1 | **completion_integrity 伪证据四类拒绝**：unfinished_work_marker（TODO/FIXME/WIP/TBD 在改动里）、prepared_evidence_claimed_as_observed、empty_evidence、unnamed_verification_command；带 issue 链接的 marker 放行 | OMH 卷二 #11（completion_integrity.py:51-62；:26-32 放行语义） | 纯函数进 `evidence_labels.py`（或独立 completion_integrity.py），跑在 SUP-02 settle 闸之前 | 1 天 | 四类伪证据各被拒带 reason；带 issue 链接 marker 放行 |
| SUP-13 · P2 | **Picked up 不计故障**：被同一任务后续尝试接完的失败不进故障统计 | 竞品深潜 S7（Squad limits:219） | flow_collab 故障统计口径（liveness_sweep:1199 侧） | 0.5 天 | 同 turn 接续的失败不计入故障率 |
| SUP-14 · P2 | **REPORT_STATUSES 四终局分开**：cancelled ≠ failed ≠ blocked | OMH 卷二 #12（work_reporting.py:28-36） | WorkOrder 状态词表补 `cancelled`（flow_collab.py） | 0.5 天 | 四终局可分辨落库与渲染 |

## 4. ②agent_node 强化组（AGT）—— 四 P0 缺口 + 运行可靠性

> 框架深潜 §6.2 缺口表钦点四 P0：INPUT_REQUIRED 转人工 / 任务级断点恢复 / 换人重派 / 派发失败本地降级。

| ID | 机制名 | 源引证 | 落点（文件·函数） | 工作量 | 验收标准 |
|---|---|---|---|---|---|
| AGT-01 · P0 | **INPUT_REQUIRED 转人工**：员工"要补充输入"不是失败态——自动转 human 工单，人工回复回灌同一 A2A task | 框架深潜 M2（MAF `_agent.py:738-760`）；§6.3 P0 首位 | `flow_engine.py._run_agent_node`(:717) + `_suspend_for_approval`(:577) 增第三回流态 `input-required` | 2-3 天 | 员工要输入→human 工单→回复回灌同 task 续跑，无失败无干等 |
| AGT-02 · P0 | **任务级断点恢复**：节点写入即时落盘，恢复时 output 完整的免重跑、不完整的才重跑；确定性 run_task_id 跨重放对齐。合并 Pi「持久任务状态机」5 字段（run_id/phase/prompted_stage/session_file/compaction_pending）与 MetaGPT 崩溃即快照 | 框架深潜 L1/L2（LangGraph `_loop.py:471-565`、`_task_status.py:99-129`、`_algo.py:620-627`）；Pi 卷 #4；框架 G3（`utils/common.py:675-685`） | `flow_engine.py.FlowStore`(:166)：节点写入即时落盘 + 恢复按写入完整度 skip/rerun；NodeRun 生成稳定 run_task_id | 3-5 天 | 并行半批失败恢复只重跑不完整任务；同 checkpoint 重放得同 task_id |
| AGT-03 · P0 | **四策略恢复（换人重派/改单重派/拆单）**：retry/replan/reassign/decompose 由分析决策；换人时任务包加【前任失败摘要】+ 同人回避注记 | 框架深潜 W3/W5（CAMEL `workforce.py:1828-1960` 四策略；:1907-1924 同人回避）；§6.3 P0 | `flow_engine.py._on_error`(:480) 从 retry/fail 扩四档（reassign 重走 `collab.router.resolve`；replan 意见进任务包；decompose 生成子流程） | 3 天 | 四档可配可单测；重派必带前任失败摘要；同人二次选中强制换人 |
| AGT-04 · P0 | **派发失败本地降级**：远端全挂→告知书+本地兜底/切下家账户接完（continues-once，已干活不作废），不炸流程 | 框架深潜 C4（CrewAI `a2a/wrapper.py:335-346`）；竞品深潜 S6（账户级 fallback continues-once ◐ 并入） | `flow_engine.py._run_agent_node`(:717) `except` 分支（现走 _on_error）加降级档 | 2 天 | 派发失败不直接节点失败；降级留痕；接续不重复计费 |
| AGT-05 · P1 | **修复环（回炉 2 组 + 第 3 次重规划 + 三段式）**：驳回带评语回炉重跑、独立计数封顶；三段式 normal→change-strategy→minimum（无进展换法、minimum 只修 blocking）；重规划 prompt："列 2-3 个不同类做法逐一排除已被证伪的" | OMH 卷二 #13（dag_run.py:2033-2037；task_for :1565-1595）；框架 C5（`task.py:1437-1496` guardrail 环）+ M4（MAF `_orchestration_request_info.py:80-86,232-235` 审批即环路）；Pi 卷 #3（piSubmissionPolicy 三段式）——四源合并 | `flow_engine.py._on_error`(:480) 之上重试策略 + `_suspend_for_approval`(:577) 回流"驳回→回炉→再审"环 | 2-3 天 | 驳回评语回炉可测；每 guardrail 独立计数；封顶弃单留痕 |
| AGT-06 · P1 | **max_turns 反问预算**：委派是会话不是一次性 RPC，超轮硬闸+事件；子代理轮数上限统一施加 | 框架深潜 C3（`a2a/wrapper.py:763-821`、`config.py:397`）；Pi 卷 #14（子代理并发乘数×2 超出排队、CHILD_AGENT_MAX_TURNS_PER_PROMPT=100） | `flow_collab.build_task_package`(:195) 加 max_turns；dispatch/回流侧计数 | 1 天 | 超轮硬闸+事件；员工无限反问烧不动钱 |
| AGT-07 · P1 | **心跳续命超时（超时含等人）**：双档 TimeoutPolicy——硬墙钟 + 无进展超时（心跳续命）；wall-clock 含人工等待；running 判死只认"心跳缺席满 grace"不认任务时长。合并 Pi 无进展看门狗（等 ask-user 期间暂停计时） | 框架深潜 L8（LangGraph `types.py:461-491`）+ M5（MAF `_tools.py:1652-1690`）；竞品深潜 M4（FailStaleTasks 注释）；Pi 卷 #7①（startWatchdog 8min） | NodeSpec `timeout_hours` 升级双档（flow_def.py `_parse_node`:228）；`collab_api.heartbeat_task`(:180) 续命；判死条件挂 `_claim_dead`(flow_collab.py:1168) | 2 天 | 等人期间不被超时杀单（铁律）；心跳缺席才判死；无进展看门狗可配 |
| AGT-08 · P1 | **参数级工具放行**：审批批的是"参数形状"（参数哈希+signedArguments 重验），一次性豁免升格为按"工具+参数"永久放行 | 框架深潜 M5（MAF `_harness/_tool_approval.py:234`）；paperclip 卷四 §7 差距表（doc:337、:370 参数哈希） | `tool_governance.py.evaluate`(:213) 豁免语义增量 | 1-2 天 | 同工具不同参数不复用豁免；参数漂移重新审批 |
| AGT-09 · P1 | **Command 三合一恢复指令**：resume（回填）+update（改状态）+goto（跳节点）合一，替代分散的 approve/retry | 框架深潜 L5（LangGraph `types.py:843-892`） | `flow_collab.deliver_and_resume`(:1369)/`WorkOrderStore.resolve`(:706) 统一恢复指令入口 | 1-2 天 | 一次回流可同时回填+改态+跳转；旧 approve 路径兼容 |
| AGT-10 · P1 | **派发预检阶梯模板**：预算→槽位→依赖→暂停→锁，每层要么 return null 保留 work、要么带 reason 取消+收据+清锁（所有启动路径收敛一个函数） | paperclip 卷一 #1（queue.ts:1017-1400 claimQueuedRun 预检阶梯） | `flow_engine.py._run_agent_node`(:717) 派发前收敛 ladder 函数（收编既有 C2 预算闸+A1 领取检查，增量重构） | 1 天 | 单一入口含五层检查；每层拒因可追溯 |
| AGT-11 · P1 | **claim 拒绝三级分类**：403 永久取消 / 4xx 保队 / 5xx 抛出——防一条毒消息卡死启动；"没看到候选"与"看到没抢到"分两个 reason | paperclip 卷一 #8（queue.ts:2409-2446）；竞品深潜 M8（task_claim_decision.go reason 证据边界） | `flow_collab.WorkOrderStore.claim`(:466)/`claim_next`(:642) 拒因三分类（A5 留痕增量） | 0.5-1 天 | 毒消息不阻塞队列；两类"没派出去"可分辨 |
| AGT-12 · P1 | **continuation token 长任务续跑**：`{task_id, context_id}` + return_immediately + 重订阅/poll | 框架深潜 M3（MAF `_agent.py:185-203,489-512,982-1001`） | `build_task_package`(:195) 加 a2a_task_id 续跑令牌；补 poll/重订阅路径 | 2 天 | 长任务跨进程重启续接；令牌过期有兜底 |
| AGT-13 · P1 | **工具管道六类钩子面 + 整批 terminate**：beforeToolCall/afterToolCall/finishTurn/prepareRequest/steering/followUp（可 block/改参/覆盖结果）；全批 terminate 才提前结束 | Pi 卷 #1（agent-loop 六钩子；`agent-loop.ts:691` shouldTerminateToolBatch） | soulmate_agent.py 工具管道加 before/after 钩子链；finishTurn 可返回 end/continue | 2-3 天 | 钩子可拦截可改参；AGT-18/EFF-06 依赖此面 |
| AGT-14 · P1 | **防跑飞三件套**：无进展看门狗 + 每提示词轮数上限 + 空转诊断元代理（同阶段同提示词重复即判空转→摘录会话记录→诊断子任务给继续/收尾/停止） | Pi 卷 #7（startWatchdog、turn_start 计数、piStallDiagnosis.cjs） | SoulMate worker 内建 watchdog+maxTurns；空转诊断做成流程层可选节点（extractSessionRecord 模板） | 2 天 | 空转自动诊断三结论；看门狗在 ask-user 等待期暂停 |
| AGT-15 · P1 | **结构化人机对话工具**：ask-user（2-5 选项+唯一 custom）、report-failure（直接失败/用户确认双模式，autoAnswerAllowed 递减） | Pi 卷 #10（piUserQuestionTool/piTaskFailureTool） | SoulMate 通用工具 | 1-2 天 | clarify 阻塞可选项化；Agent 私自放弃必须过确认 |
| AGT-16 · P2 | **受保护文件基线**：输入文件登记 manifest+sha256 副本，settle 前 restore()——Agent 只许动产物 | Pi 卷 #8（piWorkspaceBaseline.cjs） | SoulMate 工作区工具纪律；restore 挂 SUP-02 settle 闸 | 1 天 | 输入被改自动还原并留痕 |
| AGT-17 · P2 | **阶段门禁固定工具清单**：清单恒定复用前缀缓存，阶段权限用 beforeToolCall 拦截（抛"当前阶段不能调用 X"）而非改清单 | Pi 卷 #9（fixedToolList + setActiveToolsByName 两模式） | 流程引擎阶段工具权限（依赖 AGT-13 钩子面） | 1-2 天 | 阶段外工具被拦截有提示；缓存命中率可测 |
| AGT-18 · P2 | **json-validation 预置 Schema 工具**：四阶段校验、路径越界校验、错误回传模型 | Pi 卷 #11（piJsonValidationTool.cjs，Ajv） | SoulMate 工具；Schema 映射由插件任务配置下发 | 1 天 | 非法 JSON 错误回传可自纠 |
| AGT-19 · P2 | **extend 补工入口**："全过但验收发现缺活"→只增不改 criteria 补工 2 轮 | OMH 卷二 #14（dag_run.py:2076-2147） | 大档流程 run 的补工入口（flow_engine） | 1 天 | 补工不改验收标准；2 轮封顶 |
| AGT-20 · P2 | **readiness 三态 + 修复命令回传**：拒绝原因分"可等/不可等"，不可等带修复指引落工单 | 竞品深潜 M5（agent_ready.go）；cross-comparison P2 行 | claim-decision 留痕增量（flow_collab） | 0.5 天 | 不可等拒绝必带修复指引 |
| AGT-21 · P2 | **handoff 工具化改派**：员工发"转派工具调用"回执→flow 动态改派（现为静态 target_agent） | 框架深潜 M7（MAF `_handoff.py:125-133`）；增量挂 PC D5（handoff 版本校验已落） | `_run_agent_node` target_agent 解析增量 | 2 天 | 动态改派带版本校验，旧转派被 supersede 作废 |
| AGT-22 · P2 | **NodeSpec 节点级 RetryPolicy**：退避封顶+抖动+retry_on 异常筛选（现 RetrySpec 只有 delay） | 框架深潜 L7（LangGraph `types.py:428-447`、`_retry.py:648-692`） | `flow_def.py._parse_retry`(:168)/`RetrySpec`(:50) 增量 | 0.5-1 天 | 每节点可配退避；retry_on 筛选可测 |
| AGT-23 · P2 | **Human-as-Provider 混排**：任意 agent_node 可整体换成人工（target=human 双态） | 框架深潜 G6（MetaGPT `human_provider.py:16-25`） | `flow_engine.py._run_agent_node`(:717) target 解析增量 | 1 天 | 同节点可配置人/agent 双态 |

## 5. ③并发安全组（CON）—— 写域隔离 + wakeup revision gate + 一致性不变量

| ID | 机制名 | 源引证 | 落点（文件·函数） | 工作量 | 验收标准 |
|---|---|---|---|---|---|
| CON-01 · P0 | **wakeup revision gate**：领取时复核唤醒单 revision/disabled_at——唤醒单改版即自动作废旧排队 | 竞品深潜 M1（Multica ClaimAgentTask fence 1）；cross-comparison P0 行 | `flow_collab.WorkOrderStore.claim`(:466)/`claim_next`(:642) WHERE 加"唤醒单 revision 匹配且未禁用"；`wake_decision`(:80) facts 带 revision | 1 天 | 唤醒单改版后旧排队领取必败（竞态单测）；禁用即作废 |
| CON-02 · P0 | **并行写域隔离**：`shared_scope_pairs` 纯函数（glob/目录/文件三态路径语义）静态拒"无边共享写域"；File-Ownership Manifest 五步法（枚举→聚簇→单 owner→接口单 owner→conflict_risk 声明）+ 事后 diff 对账 | OMH 卷二 #5-7（dag_core.py:145-209 纯 stdlib 170 行原样搬；dag_run.py:676-688 拒绝文案；file-ownership-manifest.md） | `flow_def.py._parse_node`(:228)/`parse_flow`(:348) 加 `write_scope: [str]` 字段+校验；`flow_engine.py._run_parallel`(:810) 派发前 lint；中档 lane 分派模板 | 1-2 天 | 不加边就并行=拒（"Make one depend on the other, or split the scope"）；路径语义单测（`src` 含 `src/x.py`，`*.md` 不命中） |
| CON-03 · P1 | **状态翻转 CAS 化**：所有 run/node 状态写入带 `WHERE status=旧态` 前置断言 + 返回行判赢 | paperclip 卷四 #1（queue.ts:516-519 cancelRunIfStillQueued 模式） | `flow_engine.py.FlowStore`(:166) save 加状态前置断言 | 1 天 | 陈旧写者判输；单测覆盖并发翻转 |
| CON-04 · P1 | **拒绝留痕收据 + cancel 必四件套**：每次拒绝写 {reason, error, payload, idempotencyKey, requestedBy}；已投递去重；任何取消=CAS+wake 状态+清锁（条件匹配）+事件 | paperclip 卷四 #2（queue.ts:3060-3114 writeSkippedRequest、:2171-2182 去重）+ 卷一 #6（cancel 四件套模板） | flow_collab.py 全部拒绝/cancel 路径统一收据（A5 留痕增量扩面） | 1-2 天 | 拒绝路径零静默；收据字段齐全可审计 |
| CON-05 · P1 | **prepare lease 分段租约 + start CAS**：claim→start 间 15s 短租约+续租；启动确认用 dispatched_at CAS——陈旧投递不能确认新领取 | 竞品深潜 M2（Multica agent.sql:1047 短租约、:1060 LockAgentTaskStartClaim）；cross-comparison P1 行 | `flow_collab.WorkOrderStore.claim`(:466) 后准备期独立短租约；dispatch 确认 CAS | 1-2 天 | 陈旧投递确认失败可测；租约过期自动释放 |
| CON-06 · P1 | **消息不丢三件套**：work-intent outbox（被 hold 拒绝→存 deferred 意图"never written as a terminal skip"）；"账本即 outbox 回滚不烧收据"；drain 只挡 admission 不挡 request（wake 落 durable queue 等重启） | paperclip 卷四 #9（queue.ts:3127-3161 saveDeferredMessage、:2922-2926、:3163-3181 血泪教训注释） | flow_collab.py：deferred 意图存储 + cancel 不烧收据语义 | 2-3 天 | 临时拒绝不落终态；重启后 pending 意图可补投 |
| CON-07 · P1 | **预算停止世代栅栏**：enforcementVersion 双列——意图提交与效果投递分离、失败旋队尾、run 级 intent 兜底；改策略/重启后不漏停不重复停 | paperclip 卷四 #10 + 卷二 §11#4（budgets.ts:413-418、:1179-1217；budget-cancellation.ts:8-13 JSONB 谓词+部分索引） | `flow_collab.BudgetPolicy`(:741)/ledger 加 enforcement_version 双列（SQLite 退化：评估前重读版本号不一致即重试，见卷四适配注意） | 2 天 | 停止动作带世代比对；at-least-once 投递不重不漏 |
| CON-08 · P2 | **消息 at-least-once 恢复**：节点失败把"未处理完成的工单"回滚至 pending（删最新待办消息重观察语义），防丢活 | 框架深潜 G2（MetaGPT `utils/common.py:688-706` role_raise_decorator） | flow_engine 恢复语义增量 | 1 天 | 失败节点的在途回单不丢、可重观察 |
| CON-09 · P2 | **单槽 follow-up 替换**：同一执行体未完成时的新消息只留最新（替换而非排队） | 竞品深潜 V2（VibeKanban queued_message.rs）；cross-comparison P2 行 | `flow_collab.wake_decision`(:80) coalesce 增"单槽替换"模式 | 0.5 天 | 高频补发只保留最新，收据留痕 |
| CON-10 · P2 | **quick-create 形状串行化**：无归属的裸下发也按"同形互斥"防狂点 | 竞品深潜 M3（四 FK 全 NULL 也串行） | `WorkOrderStore.create`(:432) 锁内查重增量 | 0.5 天 | 同形狂点只成一单 |
| CON-11 · P2 | **queued 过期双条件**：过期收割用"任务年龄 ∧ 心跳年龄"双条件防误杀 + 有界 SKIP LOCKED 收割 | 竞品深潜 M6 | `flow_collab.liveness_sweep`(:1199) 对齐双条件 | 0.5 天 | 单条件不误杀排队；收割有界 |
| CON-12 · P2 | **attempt 空间隔离**：attempt=workspace=worktree 隔离单元，重试=新 attempt 留档（血统语义我方 retry_of 已有） | 竞品深潜 V4 | 每执行体独立工作目录/分支（delegate_task lane 约定+flow 侧登记） | 2-3 天 | 并行 attempt 互不踩工作区 |

## 6. ④效率组（EFF）—— 模型链 / 省钱省上下文 / 防互刷

| ID | 机制名 | 源引证 | 落点（文件·函数） | 工作量 | 验收标准 |
|---|---|---|---|---|---|
| EFF-01 · P1 | **模型链最小版**：工作分类→(模型,档位)有序链 + 用户覆盖文件 + "reorder 永不 drop"；**降级必须留痕**（provider_failure_to_fallback 式记录，"No silent downgrade"）；4-6 分类（写码/推理/快查/评审） | OMH 卷二 #16（hermes_delegation.py:50-277、:375-396） | `flow_engine.py._run_agent_node`(:717) 模型选择处 + 新增 model_chain 配置文件 | 2 天 | 分类选链可配；任何降级有留痕记录 |
| EFF-02 · P2 | **难度爬梯 ESCALATION_LADDER**：quick→中→高，≤2 次；钉死模型的不爬 | OMH 卷二 #15（dag_run.py:143-145 MAX_ESCALATIONS=2） | agent_node 模型选择增量 | 1 天 | 爬梯≤2 次留痕 |
| EFF-03 · P1 | **重唤醒 throttle**：进度活动 vs 新输入活动双计数 + 递增冷却 + nextAllowedAt 写回收据——治"定时器空转烧钱"；agent 自评论唤醒排除自产活动防伪造人类唤醒特权 | paperclip 卷一 #7 / 卷四 #3（queue.ts:4833-4969 + issue-rewake-throttle.ts；防伪造注释 :4931-4934） | flow_collab 三个唤醒点（B1 wake_decision 既有）+ cron/事件重触发接入 | 1-2 天 | 无新信息重唤醒进入递增冷却；收据带 nextAllowedAt |
| EFF-04 · P2 | **记忆 load meter（保头尾跳中段）**：超预算"头 14k 尾 4k、中段永久跳过"且跳过段可视化（比整包降档更透明） | 竞品深潜 S9（Squad memory.md:115-124） | `flow_collab.build_task_package`(:195) compact 档增量 | 1 天 | 超预算文件头尾保全；跳过段落可视化 |
| EFF-05 · P2 | **召回包 over_budget 留痕**：预算裁掉的条目以 `reason: over_budget` 列出 + truncated 标志，不静默丢 | OMH 卷二 #17（memory_recall_selector.py:786-811） | SoulMate 记忆召回（记忆面另案） | 0.5-1 天 | 裁剪条目可见带 reason |
| EFF-06 · P2 | **task_complete 免总结**：工具 Schema 加 task_complete 参数 + afterToolCall 置 terminate——复用"整批 terminate 才提前结束"，省末尾总结请求 | Pi 卷 #12（piSummaryControl.cjs；agent-loop.ts:691） | SoulMate 可选优化开关（依赖 AGT-13 钩子面） | 1 天 | 长流水线逐节生成省一次请求/节，可开关对比 |
| EFF-07 · P2 | **@mention 唤醒抑制窗**：密集互唤（50 条/24h）挂起唤醒防互刷，人发言即清零 | 竞品深潜 S8（Squad limits:78） | `wake_decision`(:80) facts 加抑制窗 | 0.5 天 | 互刷被抑制；人发言即恢复 |
| EFF-08 · P2 | **trigger 超限保留可补跑**（kept, not run）：背压保留而非丢弃 | 竞品深潜 S11（Squad triggers.md:94） | cron/webhook 背压语义 | 0.5 天 | 超限触发保留可补跑 |
| EFF-09 · P2 | **阶段交接压缩**：业务摘要模板（"正文/台账以工作区文件为准，不在摘要中摘录"）+ compaction_pending 断点补偿 | Pi 卷 #5（阶段交接压缩） | SoulMate compact() 自定义压缩指令；插件阶段切换节点声明压缩要求 | 1 天 | 阶段切换上下文不丢文件引用 |
| EFF-10 · P2 | **上下文文件单点注入**：工作区约定/任务知识作为 AGENTS.md 类文件进系统提示词，而非全量塞 prompt | Pi 卷 #13（agentsFilesOverride） | OpenSoul 检索结果组装"上下文文件"注入（对齐路线图 2.3 取数接口） | 1-2 天 | 任务包引用上下文文件而非内联全文 |
| EFF-11 · P2 | **依赖三元组 + reference_task_ids**：上游产物以 `id/content/result` 三元组进任务包；委派带前序任务引用，对端可查上游产物 | 框架深潜 W2（CAMEL `worker.py:84-90`）+ C2（`a2a/wrapper.py:76、:1062`） | `build_task_package`(:195)【上游输出】`$.id` 引用+摘要两档 | 0.5-1 天 | 上游输出不再全文塞 prompt |
| EFF-12 · P2 | **本地 LLM 代理三件事**：错误文案归一（配合重试）、用量统计入账、请求排队 | Pi 卷 #6（agentOpenAiProxy） | OpenMate LLM 网关 | 2 天 | 错误可归一重试；用量入账；排队不丢 |
| EFF-13 · — | **技能路由：不抄**（宿主 Hermes 已管；awareness.py 8,933 行路由引擎属重复建设） | OMH 卷二 §1 对照表 + §3 不抄清单 | — | 0 | 记录判定即可 |

## 7. ⑤平台与组织组（PLT）—— 长线 P2 容器（不预建，按需取用）

| ID | 机制名 | 源引证 | 落点（文件·函数） | 工作量 | 验收标准 |
|---|---|---|---|---|---|
| PLT-01 · P1 | **恢复续跑崩溃安全**：预算停 run 前 touch incident 行制造快照冲突 + resultJson 章（盖章防丢）；"先认领后关单"（提额续跑崩溃安全） | paperclip 卷一 #3（queue.ts:1189-1206）+ 卷二 §11#5（budgets.ts:1087-1094） | 预算闸/恢复路径（flow_collab ledger + pulse `_recover_task`:426） | 1-2 天 | 崩溃重启后续跑不丢不重 |
| PLT-02 · P2 | **MCP 治理最小闭环**：changed-tool quarantine（schema 漂移隔离）+ 参数哈希审批 + call event append-only 账本（审计断即停）；Profile/Binding 后置 | paperclip 卷四 #12（doc:221、:330-337、:388-412）；卷四 §7 差距表 | `tool_governance.py` 增量（F1/F2 已落基础） | 3-5 天 | 工具变更进隔离区需复核；每次调用可审计 |
| PLT-03 · P2 | **exposure 四源一 SQL**：台账+实时投影+预留 max() 合并+未定价计数；"未入账=曝光不拦截"不变量 | paperclip 卷二 §11#2（budget-exposure.ts:75-199）+ 卷四 #13（knownRunCostCents :31-42） | BudgetPolicy 曝光计算增量 | 2 天 | 派发前可见真实曝光；unpriced 计数 |
| PLT-04 · P2 | **预算 warn/hard 三态迁移 + unpriced 阻断**：warn% 软阈（只告警）、hard stop（才转人工）、无法定价用量阻断 | paperclip 卷二 §11#1（budgets.ts:96-105、:256-259、:244-247）；卷四 #4 | `flow_collab.BudgetPolicy`(:741) 状态机增量（C1 已落骨架） | 1-2 天 | warn 不拦只曝光；hard 才转人工 |
| PLT-05 · P2 | **睡眠安全审计**：定时器配置全量验真才准睡，blocked 语义上翻宿主 | paperclip 卷二 §11#7（idle-scheduled-work.ts:21-57）+ 卷四 #14 | pulse/cron 调度侧 | 1 天 | 配置不真不睡；blocked 显式上翻 |
| PLT-06 · P2 | **日 cap"消息不烧"**：限额拦截不写收据、释放 idempotencyKey 让消息回 owed；释放 outbox 重新 owed | paperclip 卷二 §11#8（queue.ts:393-397、:578-598） | flow_collab 限额路径 | 1 天 | 限额拦截后消息可补投 |
| PLT-07 · P2 | **org chain 体检**：eligibility 纯函数 + 递归 CTE + 删除收养（成员删除由上级收养其工单） | paperclip 卷四 #11（agent-eligibility.ts 270 行纯函数；agent-reporting-chain.ts:11-19；agent-deletion.ts:66） | rbac/org.py 增量（D1 reporting_chain 已落） | 2-3 天 | 不可调用成员被体检拦出；删除有收养 |
| PLT-08 · P2 | **运维 API（快照/定点续跑/改单/插队）**：save_snapshot/restore_from_task/modify_task_content/reorder_tasks | 框架深潜 W6（CAMEL `workforce.py:2243-2573`） | flow 运维面（flow_api.py） | 3-5 天 | 按节点续跑、改单、队列重排可调 |
| PLT-09 · P2 | **工作流记忆按 role/session 检索**："这事上次怎么干成的"按角色沉淀 | 框架深潜 W9（`workflow_memory_manager.py:215-244`） | OpenSoul 知识库 | 3-5 天 | 任务包可引用同角色历史做法 |
| PLT-10 · P2 | **因果订阅模式**：节点声明订阅的产物类型自动接力（SOP=消息因果链，免手连边）；收件过滤按 cause_by 防收件箱爆炸 | 框架深潜 G5+G1（MetaGPT `role.py:288-291,411`、software_company.py） | 流程 DSL 可选模式（flow_def.py） | 3-5 天 | 订阅式接力可配；不订阅不收 |
| PLT-11 · P2 | **checkpoint pending HITL 快照 + 图拓扑哈希校验**：挂起时把待审批上下文快照落盘；flow 定义指纹校验 | 框架深潜 M6（MAF `_checkpoint.py:51-67`）+ C6（`flow/persistence/base.py:70-108` pending_feedback）；增量挂 PC E3（config_fingerprint 已落） | `flow_engine.py._suspend_for_approval`(:577) 侧快照 | 2 天 | 重启后挂起审批上下文不丢；定义变更有指纹告警 |
| PLT-12 · P2 | **fork/join 语义糖**：DSL 并行分支+汇聚语法糖 | 框架深潜 W8（`workforce.py:886-1190`） | flow_def.py DSL | 1-2 天 | fork/join 解析为 parallel+汇入 |
| PLT-13 · P2 | **可解释排队视图**：工单面板显示派发位次与原因 | paperclip 卷四 #15（queued-run-dispatch-order.ts:236-286 queuedRunDispatchLine） | collab_api 面板数据 | 1 天 | 位次/原因可见 |
| PLT-14 · P2 | **durability 三档**：关键审批节点 sync 落盘，探索性节点 async | 框架深潜 L10（LangGraph `types.py:99`、`_loop.py:523`） | FlowStore 落盘策略 | 1 天 | 审批节点断电不丢 |
| PLT-15 · P2 | **缓存只缓干净结果**：相同任务包指纹的已完成节点可跳过重跑；含错误/中断的不入缓存 | 框架深潜 L9（`_loop.py:165-169`） | flow_engine 重跑判定增量 | 1 天 | 错误结果永不入缓存 |
| PLT-16 · P2 | **BuiltinRuntime 描述符单一声明点**：接入表一处声明派生 probe/显示/模型发现 | 竞品深潜 M10（builtin_runtimes.go） | SoulMate worker 接入清单 | 1 天 | 一处声明三处派生 |
| PLT-17 · P2 | **MCP 双模式路由**：orchestrator 模式工具面按 workspace 收缩，防子 agent 越权 | 竞品深潜 V3（mod.rs:50） | A2A/MCP 通道规划 | 2 天 | 子 agent 工具面受限可测 |
| PLT-18 · P2 | **配置注入钉死 MCP + shell 降权**：受控 MCP 清单 worker 参数层禁改；改调度面配置的 shell 命令一律拒走受控 API | PC F3 ❌ 未做（`--strict-mcp-config`+黑名单）；竞品深潜 S13+V5（mcp_config.rs JSONC 保注释为实现素材）合并 | SoulMate 下发配置层（独立专项） | 2-3 天 | worker 无法改 MCP 集；越权命令被拒留痕 |
| PLT-19 · P2 | **agent_adapters 互操作**：流程节点可为"任何框架 agent"的统一 adapter 接口 | 框架深潜 C8（`agents/agent_adapters/`） | SoulMate ACP 对外接口 | 3-5 天 | 外部框架 agent 可挂节点 |
| PLT-20 · P2 | **依赖锁版本防御**：引 Pi/pi 类依赖精确锁版本 + 供应商错误文案兼容层（抄功能不抄"正则匹配文案"机制，重试用结构化错误码） | Pi 卷 #15（client/package.json 锁 0.80.10；piRetryErrorNormalizer 模式） | 工程纪律（依赖清单） | 0.5 天 | 关键依赖精确锁版 |

## 8. 不抄清单（五套合并，含理由）

| 不抄 | 理由 | 出处 |
|---|---|---|
| Multica 无预算闸 + timeout 扔成果 | 反面教材；我方 C1-C5 真闸已落、铁律禁硬杀 | 竞品 cross-comparison 反面教材行 |
| VibeKanban 本体（已停运） | 只抄 worktree 隔离/依赖先行/状态唯一真源三模式；其"人肉调度"是停运结构性原因 | PC §不抄；竞品深潜 |
| Squad"预算由执行者自设可改" | 我方 BudgetPolicy 优于它，反学其软肋 | 竞品深潜 S10 |
| OMH dag 全套 run store + `[dag:]` 标记门 | 标记门是为绕 delegate_task 无法绑子代；我方工单派发即显式绑定 | OMH 卷二 §3 |
| awareness.py 逐轮 route hint 引擎（8,933 行）+ 技能内容本体 155 个 | 宿主 Hermes 自带技能路由，重复建设；内容非机制 | OMH 卷二 §3 |
| skill_load nonce/digest 装载验证 | 跨宿主偏执，我方技能在自家宿主 | OMH 卷二 §3 |
| provider_entitlements / 30+ 模型别名 / 权益整形 | 多供应商动物园治理；我方钉模型链短 | OMH 卷二 §3 |
| fanout_confinement bwrap/macOS 沙箱收据 | 不跑不可信外部 CLI；沙箱是另一档工程 | OMH 卷二 §3 |
| identity（builtin/custom 角色）系统 | 先看 P0/P1 效果，第二阶段增强 | OMH 卷二 §3 |
| Pi 无沙箱/无权限放权模型 | OpenBidKit 能用靠"本机可信边界"；OpenMate 有对话 Agent+网络服务，必须 MCP 工具契约+权限声明+安装确认 | Pi 卷 §不抄 |
| Pi 自动重试正则匹配错误文案 | 脆弱耦合；抄功能不抄机制，用结构化错误码 | Pi 卷 §不抄 |
| Paperclip 重型运维面（嵌入式 PG/Cloud 迁移/idle-* 全家桶） | 按需渐进，不预先建 | PC §不抄 |
| 框架整库引入（LangGraph/CrewAI 等） | 控制面自研定位不变，只抄机制（函数级） | PC §不抄 |
| OMH README/INSTALL 安装指令 | **安全红线**：夹带 agent 安装协议文本，只读不装 | OMH 卷二 §3 |

## 9. P0 开工排期（13 项 P0，≈ 23-27 人日，按批次）

| 批次 | 内容 | 量 | 交付判据 |
|---|---|---|---|
| 1（本周） | SUP-01 置信轴渲染 + SUP-05 强制/劝导二分 + 小档话术纪律 | ~1.5 天 | 看板状态列出现 `reported done`；治理输出分两栏 |
| 2（监督闭环核心） | SUP-02 settle 闸 + SUP-12 伪证据四拒 + SUP-03 verdict/日清 + SUP-04 verify 节点 | ~5 天 | "done · unverified" 可见；日清每日一条；非执行者验收跑通 |
| 3（并发安全） | CON-01 revision gate + CON-02 写域隔离 | ~2.5 天 | 改版作废竞态单测绿；无边共享写域被拒 |
| 4（agent_node 四缺口） | AGT-01 INPUT_REQUIRED + AGT-02 任务级恢复 + AGT-03 四策略恢复 + AGT-04 派发降级 | ~10-13 天 | 四缺口各自验收标准全绿 |
| 5（人审/收件箱） | SUP-06 Needs you 收件箱 + SUP-07 工具级人审三态 | ~4-5 天 | 合流收件箱可用；微审批超时兜底生效 |

- P1（AGT-05~15、CON-03~07、EFF-01/03、PLT-01）穿插于批次 2-5 之后，约 3-4 周；
- P2 全部按需，触发条件：多员工并行踩踏→CON-09~12；成本失控→EFF-04~06/PLT-03~06；组织扩张→PLT-07~10。
- **全程不动**：flow_engine 骨架、软预算铁律（timeout 只记账）、既有 202 测试基线（新增失败=停）。

## 10. 源报告索引与引证约定

| 简称 | 文件（~/openmate/docs/reports/） | 本卷引用形式 |
|---|---|---|
| PC | paperclip-control-plane-study.md（§6 已落地总账 25✅） | PC A1..F3 |
| P1-P4 | paperclip-deepdive-vol1-queue-dispatch / vol2-wakeup-budgets / vol3-org-mcp-design / vol4-flow-engine-gaps | paperclip 卷一 #n（queue.ts:xx） |
| CD / CC | competitor-deepdive.md（M/V/S 表）/ competitor-cross-comparison.md | 竞品深潜 Mn/Vn/Sn |
| OF | orchestration-frameworks-deep-dive.md（M/L/C/G/W 五表 + §6 缺口表） | 框架深潜 Mn/Ln/Cn/Gn/Wn |
| OH1/OH2 | omh-deepdive-vol1-engine-mechanics / vol2-adoption-map（#1-17） | OMH 卷二 #n（file:line） |
| PI | pi-agent-yibiao-integration.md（§五 取长补短 15 项） | Pi 卷 #n |

引证约定：`file:line` 为源报告所录**上游源码**行号（paperclip queue.ts、OMH dag_run.py 等，快照日期见各卷卷尾）；「落点」栏的 `file:line` 为**本机 ~/openmate** 2026-11-19 实测行号。两套行号不混用。

---

*总卷完。五套研究各卷可抄清单全量合并去重 → 开工单 81 项（P0 13 / P1 24 / P2 44）+ 技能路由不抄判定 1 + 已落地基线 27 项（25✅/1◐/1❌）。每项均带源引证与函数级落点；执行时以本卷为唯一开工单，各卷为证据底本。*
