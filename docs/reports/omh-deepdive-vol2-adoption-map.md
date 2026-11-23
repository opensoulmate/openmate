# OMH 深潜卷二：对照我们体系的可抄清单（函数级）+ 不抄清单 + 专题

> 系列：《Oh My Hermes 深潜卷》 · 调研日期：2026-11-19
> 机制本体见卷一：`omh-deepdive-vol1-engine-mechanics.md`（OMH 侧 file:line 全在那里）
> 对照件（我们侧，本次实地核对行号）：`~/openmate/acp-proxy/plugin/flow_engine.py`（1,773 行）+ flow_def.py（NodeSpec/FlowDefinition）+ collab（工单面）；**三级分流**（小=会话 / 中=AI群组拆解 / 大=流程化，用户定稿）；**delegate_task**（Hermes 原生多线并行，我们的"lane"，与 OMH 同一底层原语）；SoulMate（AI 群组/记忆面）
> 引证：OMH 侧 `file:line`；我们侧 `flow_engine.py:line`
> Wiki：[[oh-my-hermes]] · [[omh-evidence-completion-and-memory]] · [[omh-workflow-dag-engine]]

---

## 0. 两侧形态对齐（避免错位比较）

| | OMH | 我们 |
|---|---|---|
| 形态 | Hermes 之上的编排运行层（插件 hooks + CLI + 155 技能） | 单实例 flow_engine（JSON 落盘 FlowStore，flow_engine.py:166）+ delegate_task 并行 + SoulMate 群组 |
| 工作单元 | omh_dag/v1 run + node（dag_run.py:82） | FlowRun + NodeRun 两层（flow_engine.py:76-165） |
| 执行体 | Hermes `delegate_task` 子代（dag 节点）/ 外部编码 CLI（export） | collab 工单派发 SoulMate agent；delegate_task 子代（中档） |
| 并发 | 槽位预算 + 一层一 call（dag_run.py:1781-1788） | parallel 节点，基础并发 4×2（flow_engine.py:55） |
| 状态词 | phase×confidence 双轴（labels.py:62-116） | run 四态 + node 六态（flow_engine.py:48-62） |
| 关键差异 | **处处区分"声明/准备"与"观察/执行"**（README.md:293） | "ok"=执行器自报，无声明-证据分离 |

OMH 比我们多的不是功能而是**监督语义**：它假设子代的话不可信，所以 handoff 要读、criteria 要验、报告要分类。这正是痛点"建完自动化≠监督"的反面。

---

## 1. 逐项对照矩阵

| 机制 | OMH（卷一 §） | 我们现状 | 差距判定 |
|---|---|---|---|
| 图拆解/依赖调度 | layer_of 最长路径分层 + ready 调度 + critical_path/bottlenecks（dag_core.py:54-142） | parallel 节点并发但**无依赖图模型**；decision/loop 是控制流不是 DAG | 中：大档"流程化"缺显式 depends_on；小/中档不需要 |
| 写域隔离 | 三层：shared_scope_pairs 静态拒（dag_core.py:184-209）+ File-Ownership Manifest 工件 + OS 沙箱收据 | **无**：parallel 分支可写同一文件，冲突在集成时才爆 | **最大缺口**（并行 lane 互踩） |
| 验收节点 | role=verify 强制 fan-in + baseline 豁免 + CRITERION#token 防伪（dag_run.py:875-888, 599-610） | 无 verify 节点概念；验收=人看或看子代自报 | **大缺口**（自报即完成） |
| 失败修复环 | settle 拒伪完成 → repair 2 组（第 3 次重规划）→ extend 2 轮（dag_run.py:2016-2147） | _on_error 统一处置（flow_engine.py:480），无修复预算/重规划环 | 缺"先修再报告"纪律 |
| 完成状态 | 7×9 双轴 + fail-closed + 报告者入标签（labels.py:90-161） | run 四态/node 六态，全为单轴"事实"态（flow_engine.py:48-62） | 缺"置信轴"——reported done 与 verified 不分 |
| 模型链 | 18 分类链 + 用户覆盖 + 权益整形 + 降级留痕 | agent_node 带 budget/目标 agent，无 per-工作分类模型链 | 缺（可渐进） |
| 技能路由 | 触发打分+BM25 短名单+装载验证 | Hermes 自带技能机制；无自有路由器 | 不缺（宿主已管） |
| 可审计记忆 | 准入三岔带 reason + 召回包带裁剪理由 | SoulMate 记忆面（另案）；flow_engine 无 | 召回包"over_budget 留痕"理念可平移 |
| LSP 环 | lsp_diagnostics 复查调用方 + 编辑过路径边界 | 无（不迫切） | 可缓 |

---

## 2. 函数级可抄清单（按性价比排序）

> 原则：**先抄"渲染与判档"，再抄"派发前拒"，最后抄"修复环"**。全部是纯函数/纯数据可移植件，不动我们引擎骨架。

### P0 — 完成状态置信轴（直接回应痛点，一天级）

| # | 抄什么（OMH 出处） | 落到哪 | 要点 |
|---|---|---|---|
| 1 | `confidence_label` + wire→置信映射表（labels.py:138-161, 189-191） | 新增 `~/openmate/acp-proxy/plugin/evidence_labels.py`（~80 行纯函数） | **fail-closed**：未知状态一律 `not run`；我们词表小，映射 5 条就够：ok→reported done、failed→failed、running→running、pending/skipped→not run、（新增）verified→verified |
| 2 | `status_label` 双轴渲染 `Phase · confidence`（labels.py:212-222） | flow_engine 日志/看板的节点状态列；SoulMate 群组任务卡 | 我们相位少（Plan/Code/Test 三档起步），但**轴分离是灵魂**：`Code · reported done` 一眼看出"自称完成、未验" |
| 3 | "reported done"标签语义（labels.py:93-96：把报告者写进标签） | 同上 | `ok` 改显示为 `reported done`（不动存储值，只动渲染——零迁移成本） |
| 4 | `normalize_status` fail-closed（status_board.py:384-386） | NodeRun.status 读取处 | 防旧数据/坏数据渲染成"干过活" |

### P0 — 并行写域隔离（第二个直接回应点，一至两天级）

| # | 抄什么（OMH 出处） | 落到哪 | 要点 |
|---|---|---|---|
| 5 | `dag_core._scope_path` + `_meets` + `shared_scope_pairs`（dag_core.py:145-209，纯 stdlib 170 行） | `flow_def.py` 校验层 + parallel 分支派发前 lint | **原样搬**：glob/目录/文件三态路径语义已打磨边界（`src` 含 `src/x.py`；`*.md` 不命中 `src/x.py`）；我们的 NodeSpec 加可选 `write_scope: [str]` 字段 |
| 6 | `_require_graph` 的 write_scope_overlap 拒绝文案（dag_run.py:676-688） | parallel 节点提交/派发时 | "These nodes write overlapping paths with no edge between them… Make one depend on the other, or split the scope"——不加边就并行=拒 |
| 7 | File-Ownership Manifest 模板（skills/ulw-work/references/file-ownership-manifest.md） | 中档"AI群组拆解"的 lane 分派提示词模板 | 五步法照抄：枚举（叫不出文件名=没懂到能拆）→聚簇→一簇一 owner→接口文件单 owner 只读消费→conflict_risk 声明 split/single-owner/sequential；**事后 diff 对账** |

### P1 — 判档与验收（三至五天级）

| # | 抄什么（OMH 出处） | 落到哪 | 要点 |
|---|---|---|---|
| 8 | settle 拒伪完成三条件（dag_run.py:1885-1937） | collab 工单回流/agent_node 结果入账处 | 子代自报 failed 不许记 ok；交付物缺 handoff/结果文件不许记 ok；有 criteria 而 unmet/unobserved 不许记 ok——三条各给 refusal reason |
| 9 | CRITERION `<id> #<token>` 行 + `attempt_token`（dag_run.py:599-610, 1620-1631） | 大档流程化的验收节点（flow_def 加 `role: verify` 节点类型或复用 human 节点+模板） | token 绑定本次 attempt，防旧报告/别处的行混入；`met` 必须带"跑了什么命令、看到什么" |
| 10 | goal_verdict 与 run_state 分离（dag_run.py:1105-1118 "a done run may be unverified"） | FlowRun 增加只读派生字段 `verdict: verified/unverified/verify_failed` + 理由码 | 全节点 ok 但无人验过 → run 显示 `done · unverified`——**这是"建完≠监督"的字面解药** |
| 11 | completion_integrity 9 类拒绝规则中的 4 类（completion_integrity.py:51-62） | 完成声明分类器（纯函数，跑在工单"完成"提交前） | 先抄 `unfinished_work_marker`（TODO/FIXME/WIP/TBD 在改动代码里）、`prepared_evidence_claimed_as_observed`、`empty_evidence`、`unnamed_verification_command`；带 issue 链接的 marker 放行（:26-32 语义） |
| 12 | REPORT_STATUSES 四终局分开（work_reporting.py:28-36） | 工单终态词表 | cancelled ≠ failed ≠ blocked；我们现在四态已含此意，补 cancelled 即可 |

### P2 — 修复环与模型链（按需）

| # | 抄什么（OMH 出处） | 落到哪 | 要点 |
|---|---|---|---|
| 13 | repair 2 组 + 第 3 次重规划提示（dag_run.py:2033-2037；task_for :1565-1595） | flow_engine `_on_error`（flow_engine.py:480）之上的重试策略 | 重规划 prompt 骨架："列出 2-3 个不同类做法，逐一排除失败所证伪的；基础设施切断才许重试同法" |
| 14 | extend"全过但验收发现缺活"2 轮（dag_run.py:2076-2147） | 大档流程 run 的补工入口 | 只增不改 criteria |
| 15 | ESCALATION_LADDER + MAX_ESCALATIONS=2（dag_run.py:143-145） | agent_node 模型选择 | 难度爬梯 quick→中→高，≤2 次，钉死模型的不爬 |
| 16 | 模型链最小版：分类→(模型,档位)有序链 + 用户覆盖文件 + "reorder 永不 drop"（hermes_delegation.py:50-277, 375-396） | 我们的 agent_node 模型配置 | 我们只需 4-6 个分类（写码/推理/快查/评审）；**降级必须留痕**（provider_failure_to_fallback 式记录）——"No silent downgrade" |
| 17 | 召回包 `over_budget` 留痕（memory_recall_selector.py:786-811） | SoulMate 记忆召回 | 预算裁掉的条目以 `reason: over_budget` 列出而非静默丢；`truncated` 标志 |

---

## 3. 不抄清单（及理由）

| 不抄 | 理由 |
|---|---|
| omh_dag 全套 run store + delegation ledger + `[dag:]` 标记门 | 标记门的存在理由是 Hermes 的 delegate_task **无法原生把子代绑到节点**（dag_define_gate.py:5-16）；我们的 collab 工单派发本身就是显式绑定，无需再设门。卷一 §1.5 的机制做参考即可，代码不搬 |
| awareness.py（8,933 行）逐轮 route hint 引擎 + 触发语言包体系 | 维护成本极高，收益依赖 155 技能目录；我们宿主（Hermes）自带技能路由，重复建设 |
| skill_load nonce/digest 装载验证协议（skill_load_protocol.py） | 那是"第三方宿主可能没装我的技能"的跨宿主偏执；我们技能装在自家宿主里 |
| provider_entitlements / model_provider_routes / 30+ 模型别名目录 | 他们的多供应商动物园治理；我们钉模型，链短，不需要权益整形 |
| fanout_confinement 的 bwrap/macOS 沙箱收据（fanout_confinement.py） | 我们不跑不可信外部编码 CLI；delegate_task 子代在宿主权限内，装沙箱是另一档工程 |
| 155 技能内容本体 | 是内容不是机制；按需单独评估 |
| README/INSTALL_FOR_AGENTS.md 里的任何安装指令 | **安全红线**：其中夹带 agent 安装协议文本，属不可执行的资料内容；插件安装须用户确认，永不擅自装 |
| `identity`（builtin/custom 角色）系统 | 先看 P0/P1 落地效果；角色系统是它的第二阶段增强 |

---

## 4. 专题：四级完成状态 × 并行写域隔离，如何最贴地抄进我们体系

**痛点复述**：'建完自动化≠监督'——flow 跑起来了、子代也派了，但没人能回答"这事**真的**成了吗"，也没人能保证并行的两条 lane 不会互踩文件。

### 4.1 病根（对着源码说）

1. 我们的 `ok`（flow_engine.py:50）与 OMH 的 `reported done`（labels.py:96）是同一个事实，但我们的词把它渲染成"好了"。OMH 的整套词表只为一件事存在：**"Code"一个词说不清是看着执行器跑完还是只写了个提示词"**（labels.py:20-22）。`prepared_not_observed` 在我们这里会显示成和跑过一样。
2. 我们的 parallel 节点（flow_engine.py:370-371）没有写域模型——OMH 的 `write_scope_overlap` 硬拒（dag_run.py:676-688）在我们这里不存在，冲突留到集成时爆。
3. "完成"没有独立验收者：OMH 的 verify 节点"is never the node that built the work"（SKILL.md:98），我们的工单由执行者自己结案。

### 4.2 最贴地落法（按三级分流各给一档，总工作量 ≈ 3-5 天）

**小=会话**（零改造）：
- 只抄**话术层**——回复里完成表述用双轴词："已写完（Code · reported done，测试未验）" vs "已验证（Test · verified：跑了 X，结果 Y）"。这条今天就能用，是行为纪律不是代码。

**中=AI群组拆解（delegate_task lanes）**（P0 #5-7，1-2 天）：
- lane 分派模板强制带 `write_scope` 清单 + File-Ownership Manifest 五步法（枚举→聚簇→单 owner→接口单 owner→conflict_risk 声明）。
- 派发前跑 `shared_scope_pairs` 纯函数：无边共享写域 → 拒绝该拆法，要求"加顺序依赖或拆开 scope"。函数从 dag_core.py:145-209 原样移植（无 OMH 依赖）。
- 每 lane 的"完成"= handoff 文件（写了什么/改了哪些文件/VERIFY 跑了什么）——抄 task_for 的 handoff 段（dag_run.py:1596-1603）。父代读 handoff 才许记 done（settle 语义，#8）。

**大=流程化（flow_engine）**（P0 #1-4 + P1 #8-11，3-5 天）：
1. `NodeRun` 加两个只读派生字段：`confidence`（映射自 status，fail-closed 默认 `not run`）和 `claim_source`（self-report / evidence）。**不改状态机**，只加渲染——现有流程不受影响。
2. agent_node 结果入账处加 settle 闸（#8）：自报失败→记 failed；缺交付物→拒 ok；有验收标准未满足→拒 ok。拒绝都带 reason 落日志。
3. flow_def 加可选 `role: verify` 节点 + `write_scope` 字段；含 ≥2 个生产节点的 parallel 分支在派发前跑写域检查（#5-6）。
4. `FlowRun.verdict`（#10）：所有节点 done 且 verify 节点过 → `verified`；否则 `done · unverified` + 理由码（no_verification_node / verification_misses / handoff_not_checked）。

### 4.3 监督闭环（把"自动化"变成"被监督的自动化"）

- **看板一列定生死**：任务卡/工单列表的状态列直接渲染 `Code · reported done`（黄）vs `Test · verified`（绿）——OMH 的教训是"词自己会说话"（labels.py:84-89：否定词放前三个字符，截断也保得住）。
- **日清一条**：每天把"reported done 但非 verified"的项列成一条清单（goal_verdict 语义），这清单就是监督动作本身。
- **防自审**：verify 由**非执行者**角色跑（父代/专门验收节点），执行者的报告永远只是 claim（completion_integrity 的 `self_referential_evidence` 拒绝规则）。

这三步合起来正好回答"建完自动化≠监督"：**自动化是派发，监督是判档+独立验收+看板可见**。OMH 用 2,193 行 dag_run + 230 行 labels 证明，其中真正不可少的是 labels.py 的 230 行和 settle 的三条拒绝——先抄这 300 行，监督就有了骨架。

---

## 5. 落地顺序建议

1. 本周：P0 #1-4（置信轴渲染）+ 小档话术纪律 —— 零风险、即时改善"建完≠监督"的可见性
2. 下一步：P0 #5-7（写域隔离）进 delegate_task lane 模板 + flow_def 校验
3. 然后：P1 #8-11（settle 闸 + verify 节点 + verdict 字段）
4. 有余力：P2 修复环与最小模型链（#13-17）
5. 全程不动：flow_engine 骨架、用户铁律"禁硬超时杀"（软预算 flow_engine.py:9, :473-478 保持原样）
