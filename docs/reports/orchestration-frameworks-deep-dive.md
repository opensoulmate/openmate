# 编排框架深潜卷 —— MAF / LangGraph / CrewAI / MetaGPT / CAMEL 源码精读

> 调研日期：2026-11-19 · 调研方式：五框架克隆精读（快照落 scratch：`~/.hermes/cache/scratch/frameworks-deep-dive/`）
> 快照版本：LangGraph `main`（2026-11-18 推送，codeload tarball）· MetaGPT `main`（2026-01-21 最后推送）· CrewAI `main` · CAMEL `master`（2026-11-16）· **MAF 本地快照 2026-09-16**（`~/agent-research-src/ms-agent-fw`；GitHub `microsoft/agent-framework` 于 2026-11-17 PyPI 供应链投毒事件后对外 404/私有化——git/API/raw/jsDelivr 四路实测均不可达，详见第一章 0 节）
> 对照体系：SoulMate（ACP）+ A2A v1.0（openmate/a2a-server）+ flow_engine `agent_node`/`human_node`（openmate/acp-proxy/plugin/flow_engine.py）+ 任务包 E1-E4（flow_collab.py）+ k-hop 知识检索（opensoul/src/services/graph.py:405）
> 铁律：架构断言均带 `file:line` 代码引证（以 scratch 快照为准），不编造；本卷每章末尾给"对我们体系的逐项可抄细节"。
> Wiki 落盘：[[orchestration-frameworks-deep-dive]] · [[maf-agent-framework]] · [[langgraph]] · [[crewai]] · [[metagpt]] · [[camel-ai]]

---

## 0. 总对照速览（细节在各章）

| 维度 | MAF | LangGraph | CrewAI | MetaGPT | CAMEL |
|---|---|---|---|---|---|
| 通信原语 | A2A 原生（executor+client 双向）+ MCP 工具 | 无网络协议，进程内 channel/消息 reducer | 顺序接力（任务输出→下一任务输入）+ 终端工具委派 | 消息池 pub/sub（MessagePool） | RolePlaying 会话回路 + 工具/远程 agent |
| 会话管理 | AgentSession + service_session_id + SessionStore | thread_id + checkpoint_ns（子图命名空间） | crew 每次 kickoff 重建（短期记忆可选） | Environment 上下文共享 | 会话历史 + memory（可插拔） |
| 状态机/持久化 | WorkflowCheckpoint（graph_signature_hash 校验+链式 history） | Checkpoint（channel_versions 语义化版本）+ put_writes 任务级 | 无 checkpoint（流程重跑） | 无持久化（一次性仿真） | 无 checkpoint（会话内） |
| HITL | request_info/response_handler + AgentApprovalExecutor + 工具审批 | interrupt()/Command(resume) + interrupt_before/after 断点 | human_input=True 逐任务询问 | 无原生（Human 作为普通 role） | 无原生 |
| 错误恢复 | 任务级 checkpoint 恢复 + 工具错误结果化 | 任务级：成功任务写入恢复、失败任务重跑 + RetryPolicy 指数退避 | max_retry_limit 逐任务重试 | 角色内重试有限 | 有限（会话内） |
| 成本控制 | TokenBudgetComposedStrategy 压缩 + 工具调用 wall-clock 预算 + payload 预算 | CachePolicy 节点缓存 + recursion_limit + durability 三档 | max_rpm/max_iter/max_execution_time | max_retry/预算弱 | 弱 |
| "员工 Agent 做节点"形态 | **A2AExecutor（服务端）+ A2AAgent（客户端）**，session↔A2A context_id 映射，INPUT_REQUIRED→人机请求 | Send/Command 动态派发 + interrupt 落 checkpoint，节点=函数（可包远程调用） | AgentExecutor 工具化委派（agent-as-tool） | Role 消费消息池任务 | Agent 工具化（Toolkit）/远程 A2A |
| 我们的对应物 | agent_node（A2A 派发+回流） | flow_engine 状态机 + 恢复续跑 | 组织角色路由（D1/D2） | 任务收发台 WorkOrder | acp-proxy bridge |

> "khop task 任务包" 说明：本机代码库中 khop 仅存在于知识层（k-hop 子图检索，opensoul/src/services/graph.py:405-418、three_kb.py:6）；任务包 = flow_collab.build_task_package（E1/E2/E3/E4）。本卷按"知识检索 + 任务包组装"这一组合对照各框架的上下文共享/任务分发。

---

## 第一章 Microsoft Agent Framework（MAF）—— A2A/MCP 原生的企业级编排

### 0. 版本与仓库现状（重要事实）

- **仓库对外失联**：2026-11-17 20:35 UTC PyPI 上 `agent-framework` 出现恶意版本 1.26.1（窃取 Azure/DevOps/GitHub Actions 凭据，Wiz/Chainguard/SecurityWeek 均有报道），随后 `github.com/microsoft/agent-framework` 对匿名/本机凭证均 404（`git ls-remote`/`gh api`/raw.githubusercontent/jsDelivr 四路实测，2026-11-19）。**本章以本机 2026-09-16 快照为准**（`~/.agent-research-src/ms-agent-fw`，复制至 scratch），版本约当 python-1.21~1.22 时代；1.23+（10 月下旬起）新增 MCP 2.x 兼容层等未入本快照。
- 结构：多语言 monorepo——`python/packages/`（41 个包）、`dotnet/src/`、`go/`（独立仓 agent-framework-go）。README 自述定位："production-grade AI agents and multi-agent workflows in .NET and Python"，即 AutoGen（agent 抽象）+ Semantic Kernel（企业特性：session/middleware/telemetry）合并继任者。

### 1. 通信协议：A2A 原生双向实现（重点精读）

MAF 的 A2A 支持分**服务端**与**客户端**两个方向，都在 `python/packages/a2a/agent_framework_a2a/`：

**服务端（把自家 Agent 挂上 A2A 协议）：`A2AExecutor(AgentExecutor)`**
（`a2a/agent_framework_a2a/_a2a_executor.py:31`，实现 A2A 官方 python SDK 的 `a2a.server.agent_execution.AgentExecutor` 接口）

- **任务生命周期映射**：`execute()`（:141-182）→ 无 task 时用 `new_task_from_user_message` 现建（:157）、`TaskUpdater.submit()`→`start_work()`→`complete()`；`CancelledError` → `TASK_STATE_CANCELED`（:175-176）；其他异常 → `TASK_STATE_FAILED` + 错误文本作为 agent message（:177-182）。`cancel()`（:117-138）直接转发 `TaskUpdater.cancel()`。
- **会话 ↔ A2A 上下文映射**：`session = self._agent.create_session(session_id=task.context_id)`（:166）——**A2A `task.context_id` 即 agent 会话 id**，同一 context 的多次 task 共享对话历史，历史管理完全委托给 AgentSession（类 docstring :34-37）。
- **流式 artifact 合规**：整条流共用一个 `default_artifact_id`（:188-191），后续 chunk `add_artifact(..., append=True)`（:290-297），符合 A2A 规范"同 artifactId 增量追加"的客户端合并语义；最终 Message 走 `update_status(TASK_STATE_WORKING)`（:301-305）。
- **内容映射**：text/data/uri → `Part`（:270-277）；中间态 function_call/function_result **不上线**（:279-282）——只把最终用户可见产物暴露给对端。

**客户端（把远端 A2A Agent 当本地 Agent 用）：`A2AAgent(BaseAgent)`**
（`a2a/agent_framework_a2a/_agent.py:210` 起）

- **长任务续跑**：`A2AContinuationToken{task_id, context_id}`（:185-191）；`run(continuation_token=...)` → `client.subscribe(SubscribeToTaskRequest(id=task_id))` 重挂 SSE 流（:489-491）；`background=True` 时 `SendMessageRequest.configuration.return_immediately = True`（:510-512）先走人、在途任务产出 continuation token 供后续 `poll_task()`（:982-1001 单次 `get_task`）或重新订阅。终态集合 `TERMINAL_TASK_STATES`（:193-198）与在途集合 `IN_PROGRESS_TASK_STATES`（:199-203）显式枚举。
- **A2A 的 HITL 语义（INPUT_REQUIRED）**：`_input_required_request()`（:738-760）把 `TASK_STATE_INPUT_REQUIRED` 转成框架内 `Content(user_input_request=True)`，请求 id 用 `uuid5(agents+task_id+message_id)` 确定性生成（:733-736）防重复；`_deduplicate_user_input_request_updates`（:762-775）在一次 run 内去重同一请求的多次呈现。**即：远端员工 Agent 的"要人补充输入"被无缝转成本地工作流的 request_info 事件**。
- **会话状态**：`A2AAgentSession(AgentSession)`（:69-181）把 `context_id/task_id/task_state` 塞进 `AgentSession.service_session_id`（`A2AServiceSessionId` TypedDict :61-66），`to_dict/from_dict` 可序列化（:118-171）——**跨进程/跨重启把 A2A 会话续上**。

**MCP**：`_mcp.py`（4,514 行）围绕官方 `mcp.client.session.ClientSession` 包装 `McpTool`/`MCPStdioTool`（:878、:894-1029）：连接生命周期 `connect(reset=...)`（:1910-1946）、会话归属标记 `_owns_session`（:1028-1029）、每会话 sampling 请求上限 `sampling_max_requests`（:959）、传输大小预算 `_EncodedSizeBudget`（:273）。**MCP 在 MAF 里是"工具来源"，A2A 才是"agent 间协议"**——与我们 A2A v1.0 服务端 + MCP 工具侧的分工完全同构。

### 2. 会话与状态管理

- `AgentSession`（`core/agent_framework/_sessions.py:1707-1776`）：轻量容器 = `session_id` + `service_session_id`（服务商侧会话号）+ `state` dict，`to_dict/from_dict` 序列化协议；`SessionStore`/`FileSessionStore`（:1785、:1862）提供持久化。
- **工作流级状态**：`WorkflowCheckpoint`（`core/agent_framework/_workflows/_checkpoint.py:35-103`）——
  - `graph_signature_hash`（:51、:55）：图拓扑哈希，restore 时校验"图还长一样吗"；
  - `previous_checkpoint_id` 链（:58-59）：检查点成链，天然支持 history/fork；
  - `state` 只存**已提交**状态（user data、`_executor_state`、`_edge_state` fan-in 缓冲）（:62-65）；
  - **`pending_request_info_events` 持久化**（:66-67）：HITL 挂起事件随 checkpoint 落盘，恢复后继续等人；
  - `iteration_count` 语义警告（:68-79）：HITL 流程里同一 superstep 边界可有多份 checkpoint，**排序以 lineage 链为准而非迭代数**。
  - `CheckpointStorage` 协议 + `InMemoryCheckpointStorage`（:134-250），另有文件存储（同文件后半 `_DestinationQueue/_WriteTicket` 异步写队列 :300-356）。
- **编排器状态参与 checkpoint**：`AgentBasedGroupChatOrchestrator.on_checkpoint_save/restore`（`orchestrations/.../\_group_chat.py:582-592`）——LLM 选角器的内部状态可随图一起快照恢复。

### 3. 任务编排：四层抽象（executor → workflow → orchestration）

1. **Executor/Handler 消息图**：`@handler` 消息处理器 + `@response_handler` 应答处理器（`core/agent_framework/_workflows/_request_info_mixin.py:36-111` 的 `RequestInfoMixin` 自动发现 `(request_type, response_type)` 注册表 :81-103）。`WorkflowContext.send_message/yield_output/request_info`（`_workflow_context.py:404-435`）驱动消息流转。
2. **Workflow**（`_workflows/_workflow.py` 1,403 行）：edge 连接 + `_edge_runner.py` fan-in 缓冲 + `_checkpoint.py` 持久化 = 可暂停/恢复的有向图引擎。
3. **Orchestrations 包**（`python/packages/orchestrations/`，6,074 行）四个成品模式：
   - **Sequential**（`_sequential.py:66-277`）：`SequentialBuilder.with_request_info(...)`（:160）把审批点插进链路；参与者间"链货币"是 `AgentExecutorResponse`（`_orchestration_request_info.py:89-116` docstring）。
   - **Concurrent**（`_concurrent.py` 439 行）并行扇出。
   - **GroupChat**（`_group_chat.py`）：`GroupChatState`（:76）+ 选角函数 `selection_func(state) -> agent_id`（:153-160 范例 round_robin）或 LLM 选角 `AgentBasedGroupChatOrchestrator`（:286，结构化输出 `AgentOrchestrationOutput` :264，JSON 解析 :422-448）；`GroupChatBuilder.with_termination_condition/with_max_rounds`（:809、:850）。
   - **Handoff**（`_handoff.py:3-28`）：**无中心调度**，agent 自己调 `handoff_to_{target_id}` 工具决定转给谁（:125-127）；`_AutoHandoffMiddleware`（:133）拦截该工具调用并短路为合成结果（`HANDOFF_FUNCTION_RESULT_KEY="handoff_to"` :130）——**handoff = 工具调用的语义重解释**。
   - **Magentic**（`_magentic.py` 1,815 行）：Magentic-One 式通用编排（orchestrator+specialist）。

### 4. HITL：三道人机闸

1. **request_info 问询/审批**：节点调 `await ctx.request_info(payload, ResponseType)`（`_workflow_context.py:404-435`）→ 图发 `request_info` 事件并挂起（事件存入 `pending_request_info_events`）→ 用户回 `AgentRequestInfoResponse`（`_orchestration_request_info.py:44-86`，`approve()`=空消息即"照原样通过"）→ `@response_handler handle_request_info_response` 接收：有补充消息则回灌 agent 继续迭代（:111-113），无则 `yield_output(original)` 放行（:114-116）。
2. **AgentApprovalExecutor**（:169-236）：把"agent + 问询器"包成环形子工作流（`add_edge` 双向 :232-235），直到人批准才出图——**审批即环路**，可插在 Sequential 中间或作终结器（`allow_direct_output`，终结器变体 `_TerminalAgentRequestInfoExecutor` :119-166 保证对外输出契约是 `AgentResponse`）。
3. **工具级审批**：`_harness/_tool_approval.py`——`ToolApprovalRule`/`ToolApprovalState`（:86、:158），粒度到"工具名+参数"级永久放行（`create_always_approve_tool_with_arguments_response` :234），状态挂 session（`_get_state(session, source_id)` :248）。配合 `_tools.py:1652-1690` 的 `max_duration_seconds` **wall-clock 预算**（含等待人工审批的时间）——超时预算的工具批自动收尾。

### 5. 错误恢复与成本控制

- **恢复单位 = checkpoint + 引擎重放**：checkpoint 存 committed state + 消息 + pending HITL 事件，恢复时由引擎按 lineage 重放/续跑（`WorkflowCheckpoint` docstring :35-79）。工具异常被 middleware 转成 tool-error 结果继续环（`_middleware.py:743-745`："ordinary exception raised from function middleware is converted into tool-error result"），`MiddlewareTermination/MiddlewareFailure`（:76、:86）区分"终止类"与"可降级类"。
- **成本四件套**：① `_compaction.py`：`CompactionStrategy` 协议（:99-102）+ `ContextWindowCompactionStrategy`（token 预算感知，`_harness/_agent.py:95-118`）+ `TokenBudgetComposedStrategy`（:1647）组合策略；② 工具结果 payload 预算 `_FunctionResultPayloadBudget`（`_tools.py:229`，宿主侧共享预算池）；③ 函数调用次数预算 `_FUNCTION_INVOCATION_BUDGET_STATE_KEY`（`_tools.py:121`，可跨 run 驻 session）；④ `UsageDetails`/`add_usage_details`（`_types.py:419-462`）标准化 token 计量，telemetry 全链路。

### 6. 对我们体系的逐项可抄细节

| # | 可抄点 | MAF 出处 | 落到我们哪 |
|---|---|---|---|
| M1 | **session_id = A2A context_id**：一个 A2A context = 一个员工会话，任务多轮共享记忆 | `_a2a_executor.py:166` | agent_node 派发时把 `run_id:node_id` 派生为 target SoulMate 的会话 id，代替现在散落的 a2a_task_id |
| M2 | **INPUT_REQUIRED → 本地 request_info**：员工 Agent"要补充输入"不是一个失败态，而是转成 human_node 工单再回灌 | `_agent.py:738-760` | flow_engine 增加第三种回流状态：`input-required` → 自动开 human 工单 → 人工回复 → A2A 回复同一 task |
| M3 | **ContinuationToken 长任务**：`{task_id, context_id}` + `return_immediately` + 重订阅/poll | `_agent.py:185-203,489-512,982-1001` | 任务包加 `a2a_task_id` 续跑令牌（已有雏形 task.a2a_task_id），补 poll/重订阅路径 |
| M4 | **审批即环路**：agent↔问询器双向边，批准才出图；空回复=照原样通过 | `_orchestration_request_info.py:80-86,232-235` | review 验收门（E4）从"一次性 verdict"升级为"驳回→带评语回炉重跑→再审"环，`review_verdict` 处循环 |
| M5 | **工具级审批+wall-clock 预算**：按"工具+参数"永久放行；预算含人工等待时间 | `_harness/_tool_approval.py:234`、`_tools.py:1652-1690` | F1 工具放行闸（flow_engine.py:641-657）加"一次性豁免"升格为"参数级永久放行"；节点超时应含等人时间语义 |
| M6 | **checkpoint 记 pending HITL + 图拓扑哈希校验 + lineage 链** | `_checkpoint.py:51-67` | flow_engine 持久化补 `pending_approval` 快照与 flow 定义指纹校验（E3 config_fingerprint 可对齐 graph_signature_hash 思路） |
| M7 | **handoff = 工具调用语义重解释**：`handoff_to_X` 工具被 middleware 拦截成路由信号 | `_handoff.py:125-133` | 组织角色路由 D1/D2：员工 Agent 可发"转派工具调用"回执，flow_engine 据此动态改派（现为静态 target_agent） |
| M8 | **MCP 与 A2A 分工**：MCP=工具来源（带 sampling/传输预算），A2A=agent 协议 | `_mcp.py:878-1029` | 维持现状分工；补 MCP 会话预算（sampling_max_requests）到 tool_governance |
| M9 | **中间态不上线**：function_call/result 不进 A2A artifact，只有最终产物对外 | `_a2a_executor.py:279-282` | flow 回流只回工单产物字段，过程 trace 留本地 receipts |
| M10 | **编排器状态可快照**：选角器状态 on_checkpoint_save/restore | `_group_chat.py:582-592` | 若做多员工会商模式，路由状态也要进 flow 快照 |

---

## 第二章 LangGraph —— 检查点状态机 + 任务级恢复 + 可恢复中断

> 快照：`langgraph/libs/` monorepo（`langgraph`/`checkpoint`/`checkpoint-sqlite`/`checkpoint-postgres`/`prebuilt`/`cli`/`sdk-py`），main 分支 2026-11-18。

### 1. 核心抽象：channel + super-step 的 Pregel 模型

- **状态 = 通道集合**：`Checkpoint`（`libs/checkpoint/langgraph/checkpoint/base/__init__.py:93-125`）存 `channel_values`（各通道快照值）+ `channel_versions`（**每通道单调递增版本号**）+ `versions_seen`（每节点"已见过哪些通道的哪个版本"，决定下一步触发谁，:116-121）。
- **触发判定**：`prepare_single_task` 的 PULL 分支（`libs/langgraph/langgraph/pregel/_algo.py:604-613`）用 `_triggers(channels, channel_versions, versions_seen, ...)` 判断"本节点读的通道是否有新版本"→ 决定生成任务。**任务 id 是确定性哈希**：`task_id = xxhash(checkpoint_id, checkpoint_ns, step, name, PULL, *triggers)`（:620-627）——同 checkpoint 重放得到同 task_id，这是恢复时对齐 pending_writes 的关键。
- **写入应用**：`apply_writes`（`_algo.py:240-345`）把任务写入按通道分组、走 reducer `channels[chan].update(vals)`；保留通道（`NO_WRITES/PUSH/RESUME/INTERRUPT/RETURN/ERROR/ERROR_SOURCE_NODE`）不进普通通道（:298-307）。写入顺序用 `writes_sort_key(task_path, task_id, idx)`（`checkpoint/base/__init__.py:185-196`）**确定性排序**，顺序敏感 reducer 也能重放出同一值。
- **消息共享**：`add_messages`（`libs/langgraph/langgraph/graph/message.py:64-80`）= 按 message.id 去重的 append-only reducer（同 id 覆盖）；`Send`（`types.py:748-766`）做 map-reduce 扇出（同一节点并行多份私有 state）；`Overwrite`（`types.py:1061-1104`）绕过 reducer 强改通道。

### 2. 持久化与会话：thread_id + checkpoint_ns + 链式快照

- `BaseCheckpointSaver`（`checkpoint/base/__init__.py:199-345`）：`thread_id` 主键（docstring :205-221 明说"会话记忆=跨调用复用同一 thread_id"），`get_tuple/list/put/put_writes/delete_deletes/copy/prune` 全家桶；`CheckpointTuple` 带 `parent_config` 与 `pending_writes`（:140-147）。实现：InMemory/SQLite/Postgres 三档（libs/checkpoint*）。
- **子图命名空间**：`checkpoint_ns` = `parent_ns:node_name:task_id` 层级（`_algo.py:617-618` `task_checkpoint_ns = f"{checkpoint_ns}{NS_END}{task_id}"`），子图状态天然隔离、`Command.PARENT` 跨层通信。
- **时间旅行**：`get_state/get_state_history`（`pregel/main.py:1479-1569`）列全部历史快照，`update_state`（:2636 起）人工改状态/fork（CheckpointMetadata.source ∈ input/loop/update/fork，`base/__init__.py:42-48`）。
- **durability 三档**：`Durability = Literal["sync","async","exit"]`（`types.py:99`）——同步落盘/异步落盘/仅退出时落盘；任务写入在任务完成即 `put_writes`（`pregel/_loop.py:523` durability≠exit 时立即持久化）。

### 3. HITL：interrupt()/Command(resume) 机制全解（重点）

**`interrupt()`（`types.py:913-1058`）= 可恢复异常**：

1. 节点内首次调用抛 `GraphInterrupt`（:1048-1058），携带 `Interrupt{value, id, response_schema}`（`types.py:594-622`）——`id` 是 `xxhash(checkpoint_ns, resume序号)`（:1052-1054），`response_schema` 支持 Pydantic/TypedDict 转 JSON Schema **给客户端渲染输入表单并校验回填值**（:998-1003、:1024-1028）。
2. **恢复语义**："The graph resumes from the start of the node, re-executing all logic"（:928）——**节点重放**，靠 scratchpad 里的 resume 值表让每个 `interrupt()` 调用按**在节点内出现的次序**取回自己的答案（:1030-1046：`idx = scratchpad.interrupt_counter()`，值表按 task 隔离 :930-932）。
3. resume 值来源三级（`_algo.py:1280-1320` `_scratchpad`）：全局 `NULL_TASK_ID+RESUME`（广播答案）、task 级 `RESUME` 写入（逐任务）、`resume_map` 按 **interrupt id** 精确定位（:1312-1319，兼容旧版同 id）。
4. **客户端恢复**：`Command(resume=值|{interrupt_id: 值})`（`types.py:843-868`）；`Command` 同时可带 `update`（改状态）和 `goto`（跳节点/Send）——**回填、改状态、跳转三合一**。`Command.PARENT`（:892）由子图向父图递送（`_retry.py:620-633` `ParentCommand` 逐层改写 namespace 上抛）。
5. **断点式 HITL**：`interrupt_before/interrupt_after`（`_loop.py:190-191`、tick :675-678 `should_interrupt`）——不改节点代码也能在任意节点前后挂起。
6. **必需前提**：必须配 checkpointer（:934-935）——HITL 与持久化强耦合，挂起即落盘。

### 4. 错误恢复：任务级断点续跑（全场最值得抄）

- **任务写入即时持久化**：`PregelLoop.put_writes`（`_loop.py:471-565`）每任务完成即按 `(task_id, channel, value)` 追加进 `checkpoint_pending_writes` 并提交 `checkpointer.put_writes`（:522-547）；同任务重跑时先**删除旧写入再写新**（:495-502），特殊通道"last write wins"去重（:478-480）。
- **恢复 = 只重跑没写完的任务**：`_reapply_writes_to_succeeded_nodes`（`_loop.py:841-855`）："Restore the output of finished tasks from checkpoint to in-memory tasks. **Unfinished (failed or interrupted) tasks keep empty writes, so the runner re-executes them**"。判定器 `read_task_statuses`（`pregel/_task_status.py:99-129`）把 pending_writes 按 task 分类成 `output/interrupts/error`：有完整 output 的任务直接把写入灌回内存（tick() :681-684），runner 的 `not t.writes` 过滤跳过它们（:872、:899 注释明说）。
- **节点内重试**：`run_with_retry`（`pregel/_retry.py:593-704`）——每次 attempt 前 `task.writes.clear()`（:625-626）；`RetryPolicy`（`types.py:428-447`）：`initial_interval=0.5s / backoff_factor=2.0 / max_interval=128s / max_attempts=3 / jitter`，`retry_on` 可按异常类或谓词筛选（:648-658）；退避封顶+抖动（:683-692）；重试前打 `CONFIG_KEY_RESUMING` 让子图走恢复路径并重置 interrupt 计数（:702-703）。
- **超时**：`TimeoutPolicy`（`types.py:461-491`）双档——`run_timeout` 硬墙钟、`idle_timeout` 无进展超时（`refresh_on="auto"` 任意进度信号续命，`"heartbeat"` 只认显式 `runtime.heartbeat()`）；仅 asyncio 协作取消（:465-469 docstring 明说 GIL 阻塞不保证）。
- **异常语义分层**：`GraphInterrupt`（HITL，终止 retry）/`ParentCommand`（路由给 writers 或上抛父图）/`NodeCancelledError`（用户取消≠静默拆除，LSD-1507，`_retry.py:637-641`）/普通异常进 retry 或 ERROR 通道。

### 5. 成本控制

- **节点级缓存**：`CachePolicy`（`types.py:531`，key_func+ttl）→ `CacheKey(ns, xxhash(args_key), ttl)`（`_algo.py:648-661`）；只有"干净完成"的节点写入可入缓存（`_loop.py:165-169` `_cacheable`：含 INTERRUPT/ERROR 的写入不缓存——防止缓存错误跳过节点）。
- **recursion_limit**：`config["recursion_limit"]`（`pregel/main.py:2684-2685` 校验≥1；超限报错 :3122-3124）——超步数硬闸。
- **UntrackedValue 通道**：不入 checkpoint（`_loop.py:505-521` 过滤）——大对象只在内存传递，防 checkpoint 膨胀。
- **DeltaChannel**（beta）：通道级增量快照+定期物化（`base/__init__.py:64-87` `counters_since_delta_snapshot`，`snapshot_frequency`+全局 5000 superstep 上限）。

### 6. 对我们体系的逐项可抄细节

| # | 可抄点 | LangGraph 出处 | 落到我们哪 |
|---|---|---|---|
| L1 | **任务级恢复的三件套**：任务完成即写 `(task_id,channel,val)` → 恢复时 output 完整的任务免重跑、不完整的才重跑 | `_loop.py:471-565,841-855`、`_task_status.py:99-129` | flow_engine 持久化目前按节点状态存；补"节点写入即时落盘+恢复时按写入完整度判定 skip/rerun"，节点并行时不怕半批失败 |
| L2 | **确定性 task_id**（checkpoint+step+triggers 哈希）使 pending_writes 跨重放对齐 | `_algo.py:620-627` | NodeRun 生成稳定 run_task_id，恢复/去重/回执三方对齐 |
| L3 | **interrupt 次序匹配 + resume_map 按 id 精确回填** | `types.py:1030-1046`、`_algo.py:1312-1319` | 一个节点多次挂审批（工具闸+预算闸+验收门）按序回填，避免"答非所问" |
| L4 | **response_schema 表单化**：挂起时带 schema，客户端渲染输入表单+校验 | `types.py:618-622,998-1003` | human_node 工单 form 字段升级为 JSON Schema，微信/桌面端渲染结构化表单 |
| L5 | **Command 三合一**（resume+update+goto）与 Command.PARENT 跨层 | `types.py:843-892` | 人工放行回流统一为一个"恢复指令"：回填结果+可选改状态+可选跳转（现在 approve/retry 分散在 flow_collab） |
| L6 | **节点重放语义明示**：恢复=节点从头重跑，resume 值按序取 | `types.py:928-932` | 任务包告诉员工"此工单为续跑，以变更摘要为准"（E2 _snapshot_diff 已对齐此思想） |
| L7 | **RetryPolicy 每节点配置**+退避封顶抖动+retry_on 筛选 | `types.py:428-447`、`_retry.py:648-692` | NodeSpec 加 retry 策略字段（现有 on_error 是流程级，缺节点级重试） |
| L8 | **TimeoutPolicy 双档**：硬墙钟+无进展超时（心跳续命） | `types.py:461-491` | timeout_hours 升级：长任务员工 SoulMate 心跳可续命，防"等人期间被超时杀单" |
| L9 | **缓存只缓干净结果** | `_loop.py:165-169` | 相同任务包指纹（config_fingerprint E3）的已完成节点可跳过重跑 |
| L10 | **durability 三档**（sync/async/exit）按成本选持久化强度 | `types.py:99`、`_loop.py:523` | 关键审批节点 sync 落盘，探索性节点 async |

---

## 第三章 CrewAI —— 角色化接力 + A2A 委派包装 + Flow 持久化

> 快照：`crewAI/lib/`（新版 monorepo：`crewai`/`crewai-core`/`crewai-tools`/`crewai-files`/`cli`/`devtools`），main 分支。核心文件：`lib/crewai/src/crewai/`（crew.py 2,616 行、task.py 1,664 行、a2a/、flow/、agents/、memory/）。

### 1. 组织模型：Crew = 角色 + 任务清单 + 两种流程

- `Process` 枚举只有 `sequential | hierarchical`（`lib/crewai/src/crewai/process.py:4-11`，consensual 留 TODO）。
- **Task 数据模型**（`task.py:131-315`）：`description/expected_output/agent`；**`context: list[Task]`**（:178-179 "Other tasks that will have their output used as context"）——**上下文共享 = 显式上游任务引用**；`async_execution`（:182）异步任务；`output_pydantic/output_json` 结构化产物；`human_input`（:244）；`guardrail/guardrails`（:263-283）+ `guardrail_max_retries`（:290-291）。
- **校验器防上下文错乱**：`validate_async_task_cannot_include_sequential_async_tasks_in_context`（`crew.py:855-877`）与 `validate_context_no_future_tasks`（:879）——**上游引用不得含"未来任务"**，编译期挡错。
- **hierarchical = manager_agent 委派**：`manager_agent/manager_llm`（`crew.py:285`、:739-752 校验 manager 不得混入 agents）；manager 拿到 `DelegateWorkTool`/`AskQuestionTool`（`tools/agent_tools/agent_tools.py:26-33`，`delegate_work_tool.py:8-20`）把工单派给 coworker——**组织层级 = 谁拿委派工具**。

### 2. 执行引擎：AgentExecutor（Plan-and-Act 单步执行器）

- `AgentExecutor(Flow[AgentExecutorState])`（`agents/agent_executor.py:203`）：agent 循环本身也是一个 Flow，带 plan/todo（`generate_plan` :573、`_create_todos_from_plan` :617）。
- `StepExecutor`（`agents/step_executor.py:1-11` docstring）：**"Plan-and-Act"（arxiv 2503.09572）**——每 step 一次 LLM 调用 + 执行返回的工具调用即返回，**无内循环**；"Recovery from failure (retry, replan) is the responsibility of PlannerObserver and AgentExecutor——keeping this class single-purpose and fast"。循环防护 `check_repeated_tool_call`/`repeated_tool_call_limit_reached`、限速 `enforce_rpm_limit`（同文件 imports :38-45）。
- **Task 执行管线**（`task.py:694-830`）：`PRE_STEP` 钩子拦截改 payload（:717-728）→ `agent.aexecute_task` → 多 guardrail 链逐一校验（:760-778）→ `POST_STEP` 钩子 → `TaskOutput{raw,pydantic,json_dict,messages,tool_failures}`（:743-753）→ task_callback/crew.task_callback。
- **上下文恢复**：`executor._resuming` + `resume_task_scope(task_id)`（:712-713）——checkpoint 恢复时跳过 TaskStartedEvent 重放。

### 3. A2A 委派：把远端员工 Agent 挂上本地角色（"员工 Agent 做节点"的 CrewAI 形态）

`a2a/wrapper.py`（1,100+ 行）核心机制——**猴补丁包装 agent 的 execute_task/kickoff**：

- `wrap_agent_with_a2a_instance`（:97-174）：当 Agent 配了 `a2a` 配置，就替换其 `execute_task/aexecute_task/kickoff/kickoff_async` 为 A2A 感知版本；`extension_registry.inject_all_tools(agent)`（:113）给 agent 注入扩展工具。
- **路由 = prompt 增强 + 结构化回复**：`_augment_prompt_with_a2a`（:641-）把各远端 **Agent Card** 注入任务描述 → 本地 LLM 产出 `AgentResponseProtocol`（`is_a2a` 标志）→ `_delegate_to_a2a`（:374-381）向选定远端发起委派。
- **委派会话状态**：`DelegationContext/DelegationState`（:61-94）携带 `context_id/task_id/reference_task_ids/conversation_history/max_turns`——**多轮委派沿 context_id 续聊**，`reference_task_ids` 链接前序任务（A2A 任务引用）。
- **轮次与降级**：`max_turns` 硬闸（`_handle_max_turns_exceeded` :763-821，超轮抛异常+事件）；远端全挂 → 优雅降级本地执行并在任务描述追加"unavailable agents"告知书（:329-343）；失败发 `_emit_delegation_failed`（:824）。
- **配置**：`A2AConfig{auth: ClientAuthScheme, timeout=120s, max_turns}`（`a2a/config.py:370-397`）；服务端 `agent_card_path` 默认 `/.well-known/agent-card.json`（:223-225），支持 JSONRPC/HTTP+JSON/gRPC（keepalive 配置 :184-201）。
- **agent_adapters**（`agents/agent_adapters/`）：另一条"外来 agent 接入"通道——`BaseAgentAdapter(BaseAgent)`（`base_agent_adapter.py:15-41`）+ 内置 `langgraph`/`openai_agents` 适配器，把外部框架 agent 包成 CrewAI agent（工具配置 + 结构化输出转换 `BaseConverterAdapter` :27-132）。

### 4. Flow：状态机 DSL + 持久化 + 人机反馈

- DSL：`@start/@listen/@router` + `or_/and_` 条件（`flow/dsl/_start.py:18`、`_listen.py:18`、`_router.py:97`、`_conditions.py:22-27`）；`Flow(RuntimeFlow[T])` 泛型状态（`flow/flow.py:37`）。
- **持久化**（`flow/persistence/`）：`FlowPersistence` 抽象（`base.py:18-108`）= `save_state/load_state` + **`save_pending_feedback/load_pending_feedback/clear_pending_feedback`**（:70-108，**待答人工反馈随状态落盘**）；SQLite 实现（`sqlite.py:53-54`："use save_pending_feedback() to persist the context. Later … retrieve it when resuming"，:285-329）；`@persist` 装饰器按类/方法粒度自动保存（`decorators.py:67-153`）。
- **人机反馈**：`HumanFeedbackProvider` 可插拔（`flow/human_feedback.py:40-46` 范例 SlackProvider），配合 collapse outcome 归一化（:84-112）。
- **crew 级恢复**：`RuntimeState.from_checkpoint(config, context={"from_checkpoint": True})`（`crew.py:448`）——Crew 可从 checkpoint 续跑。

### 5. 上下文/记忆共享

- **上下文三层**：① Task.context 显式上游引用（prompt 注入上游输出）；② agent 会话内 messages；③ 统一记忆 `unified_memory.py` + `memory_scope.py`，存储后端协议化 `StorageBackend`（`memory/storage/backend.py:45-56`）→ LanceDB（`lancedb_storage.py:66`）/QdrantEdge（`qdrant_edge_storage.py:82`）/`KickoffTaskOutputsSQLiteStorage`（`kickoff_task_outputs_storage.py:20`，历次任务输出可召回）。
- **流式记忆**：`memory/encoding_flow.py`、`recall_flow.py`（记忆写入/召回本身也是 Flow）。

### 6. 错误恢复与成本控制

- **guardrail 重试环**：`guardrail_max_retries` 默认 3，`max_attempts = guardrail_max_retries + 1`（`task.py:1441`），逐 guardrail 独立计数 `_guardrail_retry_counts`（:315、:1437-1496），失败评语回灌 agent 重做；彻底失败抛 "Task failed {guardrail_name} validation after N retries"（:1480-1487）。
- **工具失败收集**：`tool_failure_collector()`（:730）把执行失败收进 `TaskOutput.tool_failures` 而非直接炸流程。
- **降级链**：A2A 全挂→本地执行（`a2a/wrapper.py:335-346`）；native tool calling 不支持→文本 tool-calling 降级（`agents/agent_executor.py:463 _downgrade_to_text_tool_calling`）。
- **成本**：`enforce_rpm_limit` 请求限速（`step_executor.py` imports）、重复工具调用上限、max_iter/max_execution_time（agent 级）、`LLMMessage` 历史裁剪（message_utils）。

### 7. 对我们体系的逐项可抄细节

| # | 可抄点 | CrewAI 出处 | 落到我们哪 |
|---|---|---|---|
| C1 | **A2A 委派的"prompt 增强路由"**：把员工 Agent Card 注入任务包，员工可被"选中"而非硬编码 | `a2a/wrapper.py:641-、:374-381` | agent_node 的 target_agent 从静态配置升级为"卡片池+路由"，组织角色路由 D1/D2 输出候选集 |
| C2 | **reference_task_ids 链**：委派带前序任务引用，对端可查上游产物 | `a2a/wrapper.py:76、:1062` | A2A 派发消息加 `reference_task_ids=[$.上游节点]`，替代把上游输出全文塞 prompt（配合 E1 上下文隔离） |
| C3 | **max_turns 多轮委派**：委派是会话不是一次性 RPC，超轮硬闸+事件 | `a2a/wrapper.py:763-821`、`config.py:397` | 任务包加 max_turns，防员工 Agent 无限反问烧钱 |
| C4 | **远端全挂优雅降级**：告知书+本地兜底，不炸流程 | `a2a/wrapper.py:335-346` | flow_engine on_error 加"降级本地执行"档（现在派发失败=节点失败） |
| C5 | **guardrail 环**：校验失败→评语回炉→独立计数→封顶弃单 | `task.py:1437-1496` | E4 验收门升级为"驳回评语回炉重跑"环（与 M4 同向，CrewAI 给了计数器细节） |
| C6 | **pending_feedback 随状态落盘** | `flow/persistence/base.py:70-108`、`sqlite.py:285-329` | flow_engine 挂起审批时把工单上下文快照落盘（现 `_suspend_for_approval` 依赖 collab 工单，可补 flow 侧快照） |
| C7 | **上下文"不得引用未来任务"编译期校验** | `crew.py:855-879` | DSL 定义时校验 `$.引用` 只能指向拓扑上游（防环） |
| C8 | **agent_adapters 双框架互操作**（langgraph/openai-agents 适配器） | `agents/agent_adapters/` | SoulMate ACP 对外暴露统一 adapter 接口，允许流程节点是"任何框架 agent" |
| C9 | **tool_failures 不炸流程**：失败收进产物元数据 | `task.py:730、:743-753` | NodeRun 记录 tool_failures 供验收参考，失败分级（soft/hard） |
| C10 | **StepExecutor 单步纯净**：恢复/重规划职责上移 | `step_executor.py:1-11` | 干活节点不做重试编排，重试/重派由 flow_engine 统一（现混在节点里） |

---

## 第四章 MetaGPT —— 软件公司模拟：消息池组织 + 角色状态机 + 投资预算闸

> 快照：`MetaGPT/`（FoundationAgents/MetaGPT main，最后推送 2026-01-21）。核心：`metagpt/environment/base_env.py`（247 行）、`metagpt/roles/role.py`（592 行）、`metagpt/team.py`（138 行）、`metagpt/schema.py`（976 行）。

### 1. 通信协议：Message = 路由字段 + 发布订阅（RFC 113/116 的设计）

- `Message`（`schema.py:232-242`）五要素：`content`、`instruct_content`（结构化载荷，BaseModel）、**`cause_by`**（由哪个 Action 产生，:239）、**`sent_from`**（:240）、**`send_to: set[str]`**（默认广播 `MESSAGE_ROUTE_TO_ALL`，:241）、`id`（RFC 135，:235）、`metadata`。
- **环境即消息池**：`Environment.publish_message`（`environment/base_env.py:175-194`）按地址簿路由——"`is_send_to(message, addrs)` 命中才 `role.put_message(message)`"，路由只管"给谁"，"怎么送达"归传输层（docstring 引 RFC 113 第 2.2.1 章）；无收件人记 warning（:191）。`history: Memory` 全量留底（:134、:193）。
- **驱动方式**：`Environment.run(k)`（:197-207）每轮并发跑所有非 idle 角色（asyncio.gather），`is_idle` 全员无待办即停（:228-235）——**无中心调度器，消息驱动自组织**。

### 2. 角色 = goal/constraints/desc + 订阅集 + 状态机

- `Role`（`roles/role.py:125-141`）：`goal/constraints/desc`（角色提示词三件套）、`states`（状态列表 :141）、`enable_memory` 可关（无状态原子角色省内存 :136-138）。
- **订阅制收件过滤**：`watch(actions)` 把 Action 类注册进 `rc.watch`（:288-291）；`_observe`（:399-436）从 `msg_buffer` 取件后只留 **`n.cause_by in self.rc.watch or self.name in n.send_to`** 且不重复的（:411）；`observe_all_msg_from_buffer` 开关可让角色"看到全部但只响应订阅"（:423-425）。**上下文共享 = cause_by 订阅 + send_to 定向**。
- **记忆三层**（`RoleContext` :92-122）：`msg_buffer`（异步收件队列）→ `memory`（长期）+ `working_memory`（工作记忆，Planner 用）；`important_memory` = 按 watch 动作过滤的记忆（:116-118）；Memory 支持 `find_news/get_by_actions/delete`（`memory/memory.py:20-99`）。
- **状态机三种运行模式**（`RoleReactMode` :82-85）：`REACT`（_think 选状态→_act，循环 max_react_loop）、`BY_ORDER`（按 actions 顺序走）、`PLAN_AND_ACT`（Planner 拆任务逐个 `_act_on_task` :472-498）。**_think 是 LLM 选状态**（STATE_TEMPLATE :357-376，非法答案回 -1 终止）；`_act` 执行 `rc.todo` 产出 AIMessage（`cause_by=todo`）入记忆（:381-397）。

### 3. 组织机制：Team = 雇佣 + 投资 + 项目

- `Team`（`team.py:32-137`）：`hire(roles)`（:83）、`run_project(idea)` 把需求作为 Message 投进环境（:102-107）、`run(n_round)` 循环 `env.run()` 直到全员 idle 或轮尽（:123-137）。
- **软件公司流水线**（`software_company.py:16-65`）：雇佣 `TeamLeader + ProductManager + Architect + Engineer2 + DataAnalyst`，`invest(investment)` 注资，`n_round` 轮驱动。SOP 靠 **ActionNode 结构化输出**（`actions/action_node.py`）+ 角色 watch 上游 Action 串联（PM 产 PRD→Architect 订阅 PRD 类消息→…）——**SOP = 消息因果链，不是显式 DAG**。

### 4. 错误恢复：快照 + "删最新消息重观察"（at-least-once）

- **公司级快照**：`serialize_decorator`（`utils/common.py:675-685`）——`Team.run` 任何异常/中断 → `Team.serialize()` 落盘（team.json + 各角色序列化）；`Team.deserialize(stg_path)` 恢复（`team.py:68-81` "recover team_info"）；CLI `generate_repo(recover_path=...)`（`software_company.py:54-62`）从快照续跑。
- **角色级回滚**：`role_raise_decorator`（`utils/common.py:688-706`）——角色执行异常时 **`self.rc.memory.delete(self.latest_observed_msg)`**，注释原话："in order to resume, we delete the newest role communication message in the role's memory … so it can be observed again"——**最新一条待处理消息被删出记忆，恢复后重新观察重做**，即消息处理的 at-least-once 语义。
- **恢复锚点**：`_think` 的 `self.recovered and self.rc.state >= 0`（`role.py:348-352`）从上次状态续跑；`_observe` 用 `latest_observed_msg` + `memory.find_news` 补拉（:404-407）。

### 5. 成本控制：投资预算硬闸

- `CostManager{max_budget, total_cost}`（`utils/cost_manager.py:25-32`）逐 LLM 调用累加；`Team.invest()` 设 `cost_manager.max_budget`（`team.py:92-96`）；`_check_balance` 超支抛 `NoMoneyException`（:98-100）；`Team.run` **每轮开工前查余额**（:132-134）——"Run company until target round or **no money**"。日志持续打 "Total running cost | Max budget"（cost_manager.py:56-58）。

### 6. HITL：Human 当 Provider（人肉 LLM）

- `HumanProvider(BaseLLM)`（`provider/human_provider.py:16-25`）："Humans provide themselves as a 'model' … enabling replacing LLM anywhere in the framework with a human"——**任何 LLM 调用点都能换成人工输入**（prompt 即问题，stdin 即回答）。粒度粗但覆盖全；另有 `utils/human_interaction.py` 交互工具与 werewolf 扩展里的 human_player。

### 7. 对我们体系的逐项可抄细节

| # | 可抄点 | MetaGPT 出处 | 落到我们哪 |
|---|---|---|---|
| G1 | **cause_by 订阅制**：收件过滤按"产出动作"而非全量广播 | `role.py:288-291,411` | WorkOrder/工单流按 `kind/action` 订阅，角色路由 D1/D2 的轻量版；防收件箱爆炸 |
| G2 | **消息 at-least-once 恢复**：失败删最新待办消息，恢复后重观察 | `utils/common.py:688-706` | flow_engine 恢复语义：节点失败回滚"未处理完成的工单"至 pending，防丢活 |
| G3 | **公司快照随崩随存**：异常即 serialize | `utils/common.py:675-685` | flow run 异常退出前快照（与 L6 并联） |
| G4 | **投资预算=开工闸**：每轮开工前查余额，超支抛业务异常 | `team.py:98-100,132-134`、`cost_manager.py:25-32` | 预算闸 C2 已同构；补"每轮派发前查余额"节奏与成本实时日志 |
| G5 | **SOP=消息因果链**：不建显式 DAG，靠 watch 上游 Action 自动接力 | `software_company.py`+`role.py` | 流程 DSL 可选"因果模式"：节点声明订阅的产物类型，免手连边 |
| G6 | **Human-as-Provider**：任意 LLM 节点可整体换成人工 | `human_provider.py:16-25` | agent_node 加 `target=human` 混排能力（现 human/agent 二分，可允许同节点双态） |
| G7 | **instruct_content 结构化消息体**：消息本体是 BaseModel 可校验/可序列化 | `schema.py:237` | A2A 派发载荷结构化（对齐 response_schema 思路，L4） |
| G8 | **observe_all_msg_from_buffer**：看到全部但只响应订阅 | `role.py:423-425` | 员工 SoulMate 可"感知全部工单、只领命内工单"（观察≠领单） |

---

## 第五章 CAMEL —— Workforce：任务信道 + 原子认领 + 四策略恢复

> 快照：`camel/`（camel-ai/camel master，最新提交 ~2026-11-16）。核心：`camel/societies/workforce/`（12,550 行，workforce.py 6,314 行）、`camel/tasks/task.py`、`camel/societies/role_playing.py`。

### 1. 通信协议：TaskChannel + Packet 四态

- `Packet{task, publisher_id, assignee_id, status}`（`societies/workforce/task_channel.py:45-82`）；`PacketStatus = SENT → PROCESSING → RETURNED，另有 ARCHIVED（依赖归档）`（:25-42）。
- `TaskChannel`（:85-103）混合索引：`_task_dict` O(1) 查找 + `_task_by_status` 状态索引 + assignee/publisher 双队列，`asyncio.Condition` 条件变量驱动。
- **原子认领**：`get_assigned_task_by_assignee`（:173-198）——"Atomically get and claim a task … prevents race conditions where multiple concurrent calls might retrieve the same task"，取件即 SENT→PROCESSING 翻转（:188-194）。
- **依赖投递**：`post_dependency`（:211-221）把已完成任务以 ARCHIVED 包入频道，供其他任务引用；`post_task`（:199-209）publisher→assignee 定向派单；`return_task` + `get_returned_task_by_publisher`（:147-171）回单闭环——**派单/回单是两个方向的队列，publisher 拿回结果**。

### 2. Worker = "员工 Agent 节点"的最小接口

- `Worker(BaseNode, ABC)`（`worker.py:34`）唯一抽象方法 `_process_task(task, dependencies, stream_callback) -> TaskState`（:63-77）——**入参就是任务包雏形：任务 + 依赖任务列表**。
- 依赖信息格式化：`_get_dep_tasks_info`（:84-90）："id: {id}, content: {content}, result: {result}" 逐行拼接——**上游产物以"id/content/result"三元组进 prompt**；`_get_assigned_task`（:79）原子领单。
- `single_agent_worker._process_task`（`single_agent_worker.py:349-388`）把 `dependency_tasks_info` 注入模板；`role_playing_worker` 则把任务交给一对 user/assistant 角色去演。
- **嵌套组织**：`add_single_agent_worker`（workforce.py:3031）、`add_role_playing_worker`（:3094）、`add_workforce`（:3172）——**Workforce 本身又是 Worker，可嵌套=子公司/子团队**。

### 3. 组织与派单：coordinator_agent 批量选人

- `Workforce(BaseNode)`（workforce.py:176+）内置 `coordinator_agent` 与 management agent。
- **选人**：`_find_assignee(tasks) -> TaskAssignResult`（:4042-4130）——批量把任务发给 coordinator LLM 按"best capabilities"指派；`_validate_assignments` 校验合法性，非法/漏派走 `_handle_assignment_retry_and_fallback`；依赖关系从 assignment 结果回写（`_update_task_dependencies_from_assignments`）。
- **任务分解**：`_decompose_task`（:1549）、`_analyze_task`（:1645-1827，统一"失败分析/质量评估"入口，输出 `TaskAnalysisResult{recovery_strategy, modified_task_content, quality_score, reasoning, issues}`，质量分 0-100，默认 80）。
- **任务树**：`Task{content, id, state(OPEN/RUNNING/DONE/FAILED), dependencies: List[Task], parent/subtasks}`（`tasks/task.py:204-272`），`add_subtask/set_success`（:320-350）。
- **两种模式**：`WorkforceMode`（:142）+ PIPELINE 流水线构建器（`pipeline_add/add_parallel_pipeline_tasks/pipeline_fork/pipeline_join/pipeline_build` :886-1190）——**fork/join 并行原语**。

### 4. 错误恢复：四策略 + 质量评估 + 快照（全场最全）

- **`_apply_recovery_strategy`**（workforce.py:1828-1960+）四种 `RecoveryStrategy`：
  1. `RETRY`：原单重发同 worker（:1853-1859）；
  2. `REPLAN`：分析器给 `modified_task_content` 改单重发，发 `TaskUpdatedEvent(update_type="replan")` 留痕（:1861-1891）；
  3. `REASSIGN`：`_find_assignee` 换人；若又选中同一人则在任务内容里加注"Previous worker had quality issues. Needs different approach"强制换人（:1893-1946）；
  4. `DECOMPOSE`：失败/质量差 → 拆子任务（:1948+）。
  策略由 LLM 分析器决策（failure_handling_config 支持 `enabled_strategies=["retry","replan"]`、max attempts、halt-on-max，:260-305）。
- **质量门**：任务完成后可走质量评估（`_analyze_task(for_failure=False)`），低分触发同款恢复链（:5499 注释）。
- **快照/回滚**：`save_snapshot/list_snapshots/restore_from_snapshot`（:2243-2573）、`resume_from_task(task_id)`（:2502）、`modify_task_content/reorder_tasks`（:2279-2501）——**运维级控制面**：改单、插队、定点续跑。
- **运行控制**：`pause/resume/stop_gracefully/stop_immediately/skip_gracefully`（:2033-2241），pause_event 下发到每个 agent（:797-825）；`graceful_shutdown_timeout=15s`（:216-219）；`_process_task_with_intervention`（:2903）人工干预入口。

### 5. 上下文与记忆共享

- **任务内**：依赖任务三元组（id/content/result）进 prompt（worker.py:84-90）。
- **工人间共享**：`_collect_shared_memory/_share_memory_with_agents/_sync_shared_memory`（:1223-1461）——把共享记忆分发给所有 agent 并周期同步。
- **跨会话经验**：`WorkflowMemoryManager`（`workflow_memory_manager.py:56+`）——工作流记忆（"这事上次怎么干成的"）按 **role/session 两个维度检索加载**（`_try_role_based_loading` :215、`_try_session_based_loading` :244、`load_workflows_by_role` :438），`save_workflow/generate_workflow_summary` 沉淀（:559-627）。
- **上下文窗口**：`memories/context_creators/score_based.py` 按相关性打分选入窗口；`ChatHistoryBlock/VectordbBlock`（memories/blocks/）长短记忆块。

### 6. HITL 与成本

- HITL：`with_critic_in_the_loop` + `critic_role_name="human"` 可把 **critic 换成人**（role_playing.py:44-45、:101-102）；workforce 的 pause/intervention/skip 为运维干预。无 checkpoint 级人机闸。
- 成本：worker readiness 指数退避（workforce.py:4056-4082）、上下文 score-based 压缩、任务失败次数封顶+graceful shutdown。无独立预算货币闸（MetaGPT 的 investment 更完整）。

### 7. 对我们体系的逐项可抄细节

| # | 可抄点 | CAMEL 出处 | 落到我们哪 |
|---|---|---|---|
| W1 | **Packet 四态+原子认领**：SENT→PROCESSING 翻转即锁，RETURNED 回单 | `task_channel.py:25-42,173-198` | A1 原子领取已同构；补 RETURNED→ARCHIVED 两态（回单入依赖库可被后续任务引用=我们的 run.outputs） |
| W2 | **依赖三元组 id/content/result**：任务包的最小上游表示 | `worker.py:84-90` | 任务包【上游输出】可加 `$.id` 引用+摘要两档（对齐 E1 compact 档） |
| W3 | **四策略恢复**（retry/replan/reassign/decompose）由 LLM 分析器决策 | `workforce.py:1828-1960` | on_error 从 retry/fail 两档扩成四档：换人重派（重走 D1/D2 路由）、改单重派（带分析意见进任务包）、拆单（生成子流程） |
| W4 | **质量评估门**：0-100 打分+issues 清单，低分触发恢复链 | `workforce.py:1645-1827` | E4 验收门加质量分（不止 accept/reject 二值），分数回流 receipts |
| W5 | **同人回避的注记法**：换人时在任务内容里写"前任翻车"提示 | `workforce.py:1907-1924` | 换人重派时任务包加【前任失败摘要】（配 E2 变更摘要） |
| W6 | **快照+定点续跑+改单+插队**：save_snapshot/restore_from_task/modify_task_content/reorder_tasks | `workforce.py:2243-2573` | flow 运维 API 清单：按节点续跑、工单改内容、队列重排（Paperclip study 的 control-plane 列表可对表） |
| W7 | **Workforce 可嵌套**：add_workforce(workforce) | `workforce.py:3172` | 子流程/跨部门委托：flow 节点可挂"子流程 run"，输出回流父节点 |
| W8 | **fork/join 流水线原语** | `workforce.py:886-1190` | DSL 并行分支+汇聚（现 flow_parallel 已有，可补 fork/join 语义糖） |
| W9 | **工作流记忆按 role/session 检索** | `workflow_memory_manager.py:215-244` | OpenSoul 知识库把"任务怎么干成的"按角色沉淀（k-hop 检索供任务包引用） |
| W10 | **pause_event 贯穿到每个 agent** | `workforce.py:797-825` | 全局暂停（公司级熔断）要能下发到每个在途员工工单 |

---

## 第六章 综合结论：员工 Agent 接进流程做节点的最成熟形态

### 1. 直接回答

**问题："员工 Agent 接进流程做节点"在这些框架里最成熟的实现形态是什么？**

答案不是单选，而是五框架恰好覆盖了三层，成熟形态 = 三层拼装：

1. **协议层用 MAF 形态（最成熟的对外形态）**：员工 Agent 双向挂 A2A——
   服务端 `A2AExecutor` 把员工变成 A2A 任务执行器（`_a2a_executor.py:31`），**A2A `context_id` 即员工会话 id**（:166）、任务状态机 SUBMITTED→WORKING→INPUT_REQUIRED/COMPLETED/FAILED/CANCELED 全映射（:157-182）；
   客户端 `A2AAgent` 把远端员工当本地 agent 调（`_agent.py:210`），**INPUT_REQUIRED 自动转成"要人补充输入"的本地请求**（:738-760）、**continuation_token 支持长任务断点续接**（:185-203,489-491,982-1001）。
   这是唯一把"员工节点的会话、长任务、人机求助"三个坑都用协议填掉的实现。
2. **引擎层用 LangGraph 形态（最成熟的可靠性形态）**：节点=纯函数，**任务完成即写入、恢复时成功任务免重跑**（`_loop.py:841-855`）、`interrupt()/Command(resume|update|goto)` 一套恢复指令（`types.py:843-1058`）、RetryPolicy/TimeoutPolicy 节点级容错（:428-491）。员工节点再远也只是节点函数的一个实现，可靠性语义由引擎统一兜底。
3. **组织/运维层用 CAMEL Workforce 形态（最成熟的派单与恢复形态）**：Packet 原子认领（`task_channel.py:173-198`）、coordinator 批量选人（`workforce.py:4042`）、**四策略恢复 retry/replan/reassign/decompose**（:1828-1960）、快照+定点续跑+改单（:2243-2573）。配 CrewAI 的 A2A 委派降级（远端全挂→本地兜底，`a2a/wrapper.py:335-346`）与 max_turns 反问预算（:763-821）。

**一句话**：「员工 = A2A 上有会话、有 INPUT_REQUIRED、有 continuation token 的任务执行器（MAF）；流程 = 任务级可恢复的状态机（LangGraph）；组织 = 原子认领 + 四策略恢复 + 快照运维的任务信道（CAMEL）」。
五框架中没有一家同时做好三层：MAF 协议最全但恢复是 checkpoint 重放级（无任务级 skip）；LangGraph 引擎最强但无网络协议；CAMEL 派单运维最全但进程内且无 HITL 断点；CrewAI/MetaGPT 提供组织语义（委派工具/订阅消息池）可作补充。

### 2. 我们的 agent_node 现状 vs 三层形态（差距清单）

现状（openmate/acp-proxy/plugin/flow_engine.py:717-768 `_run_agent_node`）：组织角色路由（D1/D2）→ 预算闸转人工（C2）→ A2A 派发（collab.dispatch，a2a_task_id）→ 挂起等回流（_suspend_for_approval）→ E1-E4 任务包。已具备"派单+回流+预算闸"骨架，缺：

| 缺口 | 对应成熟形态 | 现状 | 抄谁 |
|---|---|---|---|
| INPUT_REQUIRED 语义 | MAF `_agent.py:738-760` | 无（员工要补充输入只能失败或干等） | M2 |
| 长任务续跑令牌 | MAF `_agent.py:185-203` | a2a_task_id 有雏形，无 poll/重订阅 | M3 |
| 任务级断点恢复 | LangGraph `_loop.py:841-855` | 节点级状态，半批失败全节点语义 | L1/L2 |
| 恢复指令三合一 | LangGraph `types.py:843-868` | approve/retry 分散在 flow_collab | L5 |
| 换人重派/改单/拆单 | CAMEL `workforce.py:1828-1960` | 仅 retry/fail | W3/W5 |
| 质量分验收 | CAMEL `workforce.py:1645-1827` | E4 二值 verdict | W4 |
| 长任务超时含等人 | MAF `_tools.py:1652-1690` + LangGraph `types.py:461-491` | timeout_hours 一刀切 | M5/L8 |
| 委派降级本地兜底 | CrewAI `a2a/wrapper.py:335-346` | 派发失败=节点失败 | C4 |
| 反问预算（max_turns） | CrewAI `config.py:397` | 无 | C3 |
| 快照/改单/插队运维 API | CAMEL `workforce.py:2243-2573` | 无 | W6 |

### 3. 优先级排序（P0-P2）

- **P0（正确性/可用性）**：M2 INPUT_REQUIRED 转人工、L1 任务级恢复、W3 换人重派、C4 派发降级。
- **P1（长任务与成本）**：M3 continuation token、L8 心跳续命超时、C3 max_turns、M5 参数级工具放行。
- **P2（组织增强）**：W4 质量分、G5 因果订阅模式、M7 handoff 工具化改派、W9 工作流记忆、W6 运维 API。

### 4. 附注：快照与事实边界

- MAF 章节基于 2026-09-16 本地快照；1.23+ 的 MCP 2.x 兼容层等未覆盖。`microsoft/agent-framework` 仓库现状（2026-11-19 四路 404）与 PyPI 投毒事件（2026-11-17，恶意版本 1.26.1）为本次实测+公开报道，若仓库恢复公开需复核 1.23-1.26 变更（releases 页显示 1.23.0（2026-10-22）含 MCP 2.x 兼容基础）。
- LangGraph/CrewAI/CAMEL 为 2026-11-16~18 主干快照；MetaGPT 主干最后推送 2026-01-21，部分结论可能落后其未合并开发。
- "khop task 任务包"按 k-hop 知识检索（opensoul/src/services/graph.py:405）+ E1-E4 任务包（flow_collab.py:195-261）理解；若 khop 另有所指需修正对照列。
