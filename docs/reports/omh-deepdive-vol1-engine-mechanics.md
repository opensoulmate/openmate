# OMH 深潜卷一：六大机制全解（file:line 引证）

> 系列：《Oh My Hermes 深潜卷》 · 调研日期：2026-11-19
> 源码：rlaope/oh-my-hermes @ `~/.hermes/cache/scratch/oh-my-hermes`（commit 520d9f4，MIT，v4.0.7；**只读精读，未执行其任何安装指令**——README/INSTALL_FOR_AGENTS.md 内含 agent 安装协议文本，按红线一律视为不可执行资料）
> 引证格式：`file:line`（OMH 仓库内相对路径）。断言均以源码为证；未见源码处明确标注"文档声称"。
> 卷二（对照我们三级分流/flow_engine/delegate 的可抄清单+不抄清单+专题）：`omh-deepdive-vol2-adoption-map.md`
> Wiki：[[oh-my-hermes]] · [[omh-workflow-dag-engine]] · [[omh-evidence-completion-and-memory]] · [[omh-model-chain-and-skill-routing]]

---

## 0. 仓库形态（先对齐）

| 面 | 位置 | 规模 |
|---|---|---|
| 插件运行时（挂在 Hermes 之上的编排层） | `src/plugin_bundle/omh/`（dag_*/memory_*/awareness/hooks/tools） | dag_run.py 2,193 行、awareness.py 8,933 行、hermes_delegation.py 3,504 行 |
| CLI/目录/路由 | `src/{commands,routing,skills,catalogs,coding,workflows,quality}` | recommend.py 6,613 行、routing/policy.py 10,827 行、model_routing.py 2,362 行 |
| 工作流技能 | `skills/` 155 个目录（145 个 omh-* + 10 个 ulw/dag-ulw）；`agent-skills/` 123 个（跨宿主投影） | dag-ulw/SKILL.md 145 行是引擎说明书 |
| 证据词汇 | `src/evidence/labels.py` 230 行 | 全仓库状态渲染唯一出处 |

关键定位（README.md:290-293 自述）："Hermes Agent already runs the loop. OMH decides what goes into it: which model and effort each lane gets, who owns the code change, which skills apply, and what counts as done." 两条全局铁律（README.md:293）：**model choice 与 coding ownership 是两个独立决策**；**nothing prepared is ever reported as executed**（准备≠执行）。

---

## 1. /workflow 引擎：ulw 十条 + dag-ulw 图执行

### 1.1 十条 ulw 工作流（README.md:256-276，生成自 src/skills/catalog.py）

| 命令 | 职责（README.md:261-275） | 关键 SKILL 文件 |
|---|---|---|
| `ulw-context` | 项目术语对齐+决策前沿访谈 | skills/ulw-context/SKILL.md |
| `ulw-interview` | 一次一问直到需求明确 | skills/ulw-interview/SKILL.md |
| `ulw-research` | 代码+实网检索、留源、疑点必验 | skills/ulw-research/SKILL.md |
| `ulw-plan` | 评审式计划：选项对比/风险具名/完成标准共识 | skills/ulw-plan/SKILL.md |
| `ulw-work` | 已接受计划拆**互不碰同一文件**的并行车道 | skills/ulw-work/SKILL.md |
| `dag-ulw` | 大任务=小节点图，并行跑、独立验收节点、先修后报 | skills/dag-ulw/SKILL.md |
| `ulw-maestro` | 委派 Claude Code/Codex 执行（prompt 用 CLI 自身已装技能组装） | skills/ulw-maestro/SKILL.md |
| `ulw-loop` | plan→build→review 循环直到过关 | skills/ulw-loop/SKILL.md |
| `ulw-qa` | 敌意场景攻击构建并修破口 | skills/ulw-qa/SKILL.md |
| `ulw-perf` | 定位真慢/真贵的热点，一次修一条 | skills/ulw-perf/SKILL.md |

拆解算法不在 SKILL.md 文本里而在引擎里——SKILL.md 是"合同"，`omh_dag` 工具是"执行"。流程（skills/dag-ulw/SKILL.md:26-33）：一行 goal + 若干 `criteria`（写"人要的状态"，不写"检查已跑"）→ `omh_dag action=define` 交完整图 → 每个返回的 call 先跑 route 再 `delegate_task`（goal 尾带 `[dag:<run>/<node>]` 标记）→ 子代写 handoff 文件 → `settle` → 终局 `role: verify` 节点 → 报告。**无计划审批**（:26"Start at once; there is no plan approval"）；若对话已有用户接受的 plan 则照图转节点（:27）。

### 1.2 拆解算法与依赖调度（src/plugin_bundle/omh/dag_core.py，纯 stdlib 209 行）

- **分层 = 最长路径**：`layer_of`（dag_core.py:54-79）把节点放进"其全部父节点已放置的下一轮"，layer 即距无父节点的最长路径；环上节点返回 unplaced。`layers`（:82-89）有环则 None。**layer 只排序不设门**（:20"it orders, it never gates"）。
- **就绪调度**：`ready`（:92-94）= 父节点全部 satisfied 的候选；`critical_path`（:97-117）最长链（平局取小 id）；`bottlenecks`（:120-142）被最多下游等待的前 3 节点。
- **共享核心**：dag 运行、team、fanout 契约、delegation graph 全部在此定拓扑（:1-21 docstring），各调用方自带错误措辞——一处算法多处合同。
- 运行上限（dag_run.py:85-126）：MAX_NODES=48、MAX_REPAIR_CYCLES=2（第 3 次=重规划）、MAX_EXTEND_ROUNDS=2、MAX_PROVIDER_RETRIES=1、MAX_PARKS=3、STUCK_AFTER=3600s、scope 每节点 ≤16 条目×200 字符。
- **define 硬拒**（dag_run.py:638-688 `_require_graph`）：重复 id、未知/自依赖、环、**write_scope 重叠且无边**（`dag_core.shared_scope_pairs(as_paths=True)`，:676-688 一次点名全部冲突对："Make one of each pair depend on the other, or split the scope"）。repair/extend 轮用 `editable/involving/before` 参数收窄检查面（:649-656）。
- **lint 建议**（dag_run.py:741-786，只记录不拒绝）：prompt 标记缺项、`serial_graph`（≥5 节点且 ≥80% build 节点串成一链，:752-757）、`no_verification_node`（:760）、`no_review_node`（写代码却无 review 节点，:763-765）、`verify_without_baseline`（全量套件验证无 baseline 祖先，:766-772）、`verification_misses`、`all_nodes_deep`、`ultrabrain`>1、`no_judgement_node`（≥4 节点须有一个 ultrabrain/architect/forensics，:780-781）。
- **prompt 合同**：节点 prompt 必须含 TASK/DELIVERABLE/SCOPE/VERIFY/STOP WHEN 标记（dag_run.py:148、`require_prompt_markers` :703-710，一个都没有=硬拒）。`task_for`（:1537-1646）组装子代 prompt：handoff 路径、上游 handoff 读单（:1601-1603）、run goal 注入（:1558-1564 "acceptance context, not permission to widen your SCOPE"）、修复轮 leftovers 提示（:1518-1534，共享 worktree 无回滚："keep what is right, undo what is wrong in your SCOPE"）、ESCALATE 出口（:1638-1641）。
- **角色防自批**：`require_named_roles`（:623-635）——写文件且 label 以 Verify/Audit/QA/Review 开头的节点必须声明 role，否则拒（"a builder approving itself"）。`is_coding`（:858-866）：baseline/verify/review 永不外派给编码 owner。
- **数据只走 handoff 文件**（SKILL.md:96："depends_on 只排序；数据经 handoff 文件流动，永不过父代记忆"）。子代缺失上游 handoff="that part did not finish: stop and say so"（task_for :1603）。

### 1.3 并行写域隔离（三层实现）

1. **静态声明层**（dag_core.py:145-209）：`_scope_path` 把 scope 条目解析为（目录前缀, glob, 具体文件），`_meets`（:171-181）判定两写域是否可能写同一路径（`src` 含 `src/x.py`；`*.md` 命中 `docs/a.md` 不命中 `src/x.py`）；`shared_scope_pairs`（:184-209）枚举所有共享写域对及**是否已有直接边**。无边 → define 拒绝（dag_run.py:676-688）。铁律句（SKILL.md:130）："Two nodes that can run at the same time never share a write scope; a shared file needs an edge or one owner."
2. **工件层**（skills/ulw-work/references/file-ownership-manifest.md）：fan-out 前必须写 File-Ownership Manifest——先枚举全部文件（"叫不出文件名=没理解到能拆的程度"），按目录/import/层聚簇，一簇一 owner，接口文件单 owner 其他只读消费；`conflict_risk` 条目声明 split|single-owner|sequential。manifest 是准备不是证据，**事后拿 diff 对账**（"the manifest is compared against the diff afterwards"）。
3. **进程层**（src/coding/fanout_confinement.py:1-40）：fanout 子进程 OS 沙箱（bwrap/macOS sandbox）限制**写**不限读（编码 CLI 需要自己的工具链/凭据/缓存），收据只在"沙箱探针写进了允许根、被拒于所有写根之外"才成立（claim boundary :23-31）。

另有一条**反向隔离**：dag 要求所有节点共享**一个 worktree**（依赖者要读到前序编辑），Hermes `delegation.worktree_isolation` 开着会把每次子代从最后 commit 起跑、verify 可能验到没有改动的树，故 define 直接拒（dag_tool.py:150-159 `WORKTREE_ISOLATION_WHY`；OMH 从不替用户改设置，只转述命令）。与 fanout_confinement 的"各单元独立 worktree+沙箱"是两个相反场景：dag=共享树+写域互斥，fanout=隔离树+沙箱收据。

### 1.4 验收节点（role: verify / baseline / review）

- 四角色（dag_run.py:162-163）：`build`（默认）、`baseline`、`verify`、`review`。
- **verify 节点**：必须依赖全部生产者（`verification_misses` :875-888 点名无 verify 覆盖的生产者）；跑真实命令；"is never the node that built the work"（SKILL.md:98）。
- **baseline 节点**：改动前跑套件记录既有失败（test id/断言签名/命令/环境/revision），verify 只豁免"同 id 同签名在可比命令下复跑仍失败"的项，报为 pre-existing；同 id 但签名变了、证据缺失、跳过/缩水覆盖、收集/退出错误、安全门**永不豁免**（SKILL.md:97；task_for 注入文本 dag_run.py:1607-1615）。
- **criteria 防伪**：run 带 criteria 时 verify 的每次 attempt 发一个 `#token`（`attempt_token` :599-610，3 字节随机），handoff 里每条 criterion 写 `CRITERION <id> #<token>: met|unmet|unobserved - <命令与结果>`（:1620-1631）；引擎只认带本 attempt token 的行（防旧 attempt/别的节点的行混入）。
- **判定与状态分离**：`run_state`（:1090-1102）= done/cancelled/running/needs_repair/stopped；`goal_verdict`（:1105-1118）= verified/unverified/verify_failed——**"a done run may be unverified"**（:1107）。verified 的条件（`_checks_verdict` :1121-1160）：每个生产者都被"accepted 且 handoff 被读"的 verify 覆盖、每个 verify 通过、每条 criterion 在最新 accepted 读取里 met；否则给理由码（verification_open / verification_misses / handoff_not_checked / criteria_unmet / criteria_unobserved）。**判定只读记录与派生态，"never from a child's or the model's own words"**（:1133-1134）。

### 1.5 失败修复环（verify → repair → extend → verify）

- **settle**（dag_run.py:1827-1951）：节点 OUTCOMES = accepted/failed/blocked/parked/escalated（:140）。accepted 被拒的情形：Hermes 报告子代 failed/timeout/interrupted（`child_reported_failure` :1885-1889——"did no work shows failed, never a green row"）、handoff 缺失（:1905-1910）、criteria 有 unmet/unobserved（:1920-1937）。provider 错误自动 retry 1 次（:1893-1894）。handoff 读不到时 accepted 站得住但记 `handoff_checked: false`，所有视图显示 "handoff not checked"（:1947-1948、:1999-2002）。
- **repair**（:2016-2069）：对 failed/blocked 节点加一组修复节点（`repairs=root, cycle=n`），每根最多 2 组（:2033-2037）；修复节点只能依赖 accepted 节点或本组（:2047-2053）；组排在所有等根节点之前（`before=below` :2058-2062）；verify 根的修复组接受后**根自己重跑**（`reruns_root` :2055-2056、derive :1046-1053）。
- **第 2 组 = 重规划**（task_for :1565-1595）：附最近 6 条失败记录（含 provider 标记），指令"Do not retry the same approach；先在 handoff 写 2-3 个不同类的做法，逐一排除失败所证伪的"。基础设施切断（provider error/interrupted）除外可重试同法。
- **extend**（:2076-2147）：全节点 accepted 但 goal 验收发现缺活时补节点（每 run ≤2 轮），可追加 criteria（只增不改）。
- **挂起/恢复**：`parked`（handle ≤120 字符 + wake_at ≤24h，:1861-1869）；子代挂起等 Hermes resume 时 settle 被拒并告知等（:1873-1883）；开超 1 小时进 stuck 名单（:1335+），`dag_stale_after_s`（600s）后 `ready` 重发无人认领节点，`dag_max_lost_reoffers`（3）封顶（run-loop.md "status" 节）。
- **难度升级环**：`escalated` 把 category 沿 ESCALATION_LADDER 上爬一档（quick→unspecified-low→unspecified-high，dag_run.py:143-145），≤2 次（:145）；钉死 identity 的节点不可升（identity 自带模型链，升了只是改标签，:1960-1963）。
- **define-first 门**（dag_define_gate.py:1-39）：无 `[dag:` 标记的 `delegate_task` 派发在"dag-ulw 轮但没建 run"或"run 活跃中"时**每轮挡一次**（:159-196），消息点名该走 define/ready/settle/repair/extend；重发即放行（防误伤）；store 读不到 fail open（:129-135）。

### 1.6 派发形态（calls_for，dag_run.py:1733-1805）

按（category, fallback, retry 次数, local, identity）分组，每组一个 `delegate_task` call；受空闲后台槽位（Hermes `slots.free`）与一次性会话子代预算（`delegation.oneshot_max_children` 默认 2）封顶，超出列入 `held_for_slots`/`for_parent`（父代自己干并写 handoff）；`local:true` 节点（数据不出机）只走本地 model_map 选项，没有就 `held_for_local_model` 永不上云（:1667-1691、run-loop.md 第 3 步）。每 call 先跑 `omh_delegate_route`（default 后端）或直接带 option（model_map 后端），**route 成功才派发**（SKILL.md:31）。

---

## 2. 模型链路由（18 分类 × model-chains × 推理档位 × 降级顺延）

### 2.1 18 分类链表（src/plugin_bundle/omh/hermes_delegation.py:50-277 `HERMES_MIXTURE_CATEGORY_CHAINS`）

每个分类 = 有序 `(模型别名, 推理档位)` 链。分类全集（按 canonical 顺序，:105-277）：`ultrabrain, deep, architect, unspecified-high, unspecified-low, quick, writing, visual-engineering, artistry, capable, simple-work, deep-work, google-search, x-search, review, swarm, forensics, synthesize` = **18**。要点：

- 推理档位词表：low/medium/high/xhigh/max（deep-work 用 `max` 保住自己的标签，:208-213）。
- **跨生态兜底规则**（owner rule 2026-08-19，:138-141）：单一生态链必须以"另一生态的同档模型"收尾，一家生态被拒不至于整链耗尽。
- 出厂默认是**编辑决定**（注释逐条记 owner decision 日期），仅一处有测量背书（unspecified-high 头位 GPT-5.6 Sol 18/30 vs Kimi 12/30，:125-132）。换代规则：被取代的代际一律离开出厂链，留在用户配置里（:53-58）。
- **标签投影**：Hermes 不持久化"哪个分类选了模型"，HUD 用 (model, effort) 反查链首做投影标签；链首冲突按 canonical 顺序取先者（:70-86）。经 `omh_delegate_route` 走过的 lane 有 route-provenance 记录，投影不覆盖它（:76-80）。

### 2.2 用户配置与生效链

- 覆盖文件：`~/.omh/routing/model-chains.json`（`mixture_chain_overrides/v1`，:279-290）——只替换点名分类，分类词表封闭（未知分类=整文件作废），校验严格原子（无效文档整体忽略，:281-284）。
- `effective_mixture_category_chains`（:375-396）= 出厂链 → 用户覆盖 → **权益整形**（entitlement shaping）：本机 provider 服务不了的条目移到链后（**reorder 永不 drop**，:378-384："a wrong answer costs one rejected fall-through, never a missing model"）。provider 面由 `provider_entitlements/v1`（:420+，`omh setup` 访谈记录）描述。
- 公开投影防漂移：`src/catalogs/model_chain_table.py` 把链表渲染进 docs/INSTALLATION.md，`omh docs chain-table --check` 字节比对（:1-35 docstring）——"新分类进不了出厂链而不在公开表上"。

### 2.3 降级顺延实现（"No silent downgrade"的机械面）

- **链位推进**：`omh_delegate_route`（src/plugin_bundle/omh/tools/delegate_route_tool.py）`set`/`fallback` 动作带 `after_option`：取链中该 option 之后的下一位（:149-175），带 `fallback_from` 字段；链尽 → `options_exhausted`（:162-166）或 `exhausted_to_inherit`（:1101-1118）**把用户自己的 delegation 键还原回去**，不静默降级到任何东西。
- **provider 错误 = 正常结果落链**（docs/MODEL-ONBOARDING.md:561 "provider's rejection comes back as a normal result and the chain falls to the next"）；dag 层 retry_count 即"本节点下一次该拿 model_map 链第几个 option"（dag_run.py:1649-1654，升级后重新从头数）。
- **审计留痕**：每次 route 写入配 provenance 追加（hermes_delegation.py:1421 `append_delegation_route_provenance`；delegation_route_restore.py:583-640 记录 clear/链尽释放的键值）；失败换挡记 kind `provider_failure_to_fallback`（MODEL_OPTI.md:474-475）。
- **档位降级也留痕**（src/coding/model_routing.py:2106-2180 `_selected_effort`）：`ladder_downgrade` 是**带类型的变更记录**（requested→rung+原因），且"降级只在 exact-model 目录权威下发生"；目录没见过的模型不裁决（`catalog_no_authority_passthrough`）——宁可透传不猜。合同文档化下限（`contract_effort_floor`）优先于目录。
- **失败不洗白**（src/plugin_bundle/omh/degradation.py:1-30）：宽 except 允许，但必须分类上报——"it is a defect when the failure is relabeled as a normal result"（tests/test_broad_exception_policy.py 钉住）；payload 只含元数据（privacy.mode=metadata_only，:147-152）。
- **per-family 校准**（README.md:331-333 + MODEL_OPTI.md 全文 156KB）：prompting 按模型族/代际调参，**只在基准对照说有用时保留**（"each tune is kept only while the benchmark pair says it helps"）。

---

## 3. 完成状态机（phase × confidence 双轴；用户所称"四级"的本体）

### 3.1 词表（src/evidence/labels.py，全仓库唯一出处）

**不是四级单链，是 7 相位 × 9 置信的正交双轴**（labels.py:8-33 docstring）：

- **Phase**（:64-80）：Route / Plan / Code / Setup / Test / Review / Ship（全是名词——"Coding"会被快读成"正在编码"，"Code"不会，:21-25）。
- **Confidence**（:90-116）：`not run` / `running` / `partly seen` / `reported done` / `seen` / `failed` / `verified` / `blocked` / `cancelled`。
- 渲染 = `Plan · not run`、`Code · reported done`、`Test · verified`（:212-222 `status_label`）。用户摘的三个就是这个矩阵的代表性渲染。

**翻档语义（谁在什么条件下翻、证据从哪来）**：

| 档 | 含义（CONFIDENCE_PROSE :121-131） | 触发 |
|---|---|---|
| `not run` | ready to run, nothing has run yet | 一切未观察/未知状态的 **fail-closed 默认**（:133-137："an unrecognized state must never render as work that happened"） |
| `reported done` | "the executor reported it done; **the result was not checked**" | 执行器自称 completed——"OMH observed the claim, never the result"（:93-96） |
| `seen` | seen finishing; result not checked | wrapper 目睹结束但没验 |
| `verified` | checked and passed | 只有 `passed`（跑过验证命令且通过）映射到它（:158） |
| `partly seen` | 见到部分过程 | `observed_partial` |

**wire 值→置信映射**（:138-161，"Total on the values this repo emits"）：`prepared_not_observed→not run`、`routing_not_execution→not run`、`completed→reported done`、`observed→seen`、`passed→verified`、`unknown/pending→not run`（"neither is a claim that anything happened"）。**翻档器**：src/wrapper/contract.py:10987-10998 `_usage_evidence_state` 按 next_action/phase/`execution_observed`/`verification_observed` 标志（:8736-8737）算 wire 值；src/coding/status_board.py:384-386 `normalize_status` 对未知状态 fail-closed 到 `prepared_not_observed`；`completed` 显示为 "reported done"（status_board.py:148-156）。

### 3.2 防"自报即完成"的三道闸

1. **词表闸**：`operator_productivity.OBSERVED_CLAIM_STATUSES` 拒绝任何 payload 用 `ready/complete/passed/merged` 当状态（labels.py:27-33——"A label reading ready would be refused by OMH's own guard as an unbacked observation claim"）。
2. **完成完整性分类器**（src/quality/completion_integrity.py:1-62）：对"完成声明"过 9 类拒绝规则：`unfinished_work_marker`（代码注释里 TODO/FIXME/WIP/TBD，带 issue 链接的除外——"tracked here" vs "nothing records that"，:26-32）、`skipped_test_without_linked_reason`、`stub_implementation`、`empty_evidence`、`self_referential_evidence`、`prepared_evidence_claimed_as_observed`、`unnamed_verification_command`、`unproven_claim_word`、`guard_deletion_without_adversarial_regression`（删校验行且无对抗回归测试，:31-40）。纯分类器，不跑命令不读文件（:13-15）。
3. **执行层闸**（dag_run.py settle）：子代自报失败不许 settle accepted（:1885-1889）；criteria unmet/unobserved 不许 accepted（:1920-1937）；goal_verdict 与 run_state 分离（done ≠ verified，:1105-1118）。

`work_reporting.REPORT_STATUSES`（src/coding/work_reporting.py:28-36）把四种终局 **completed/blocked/cancelled/failed 刻意分开**（#808 AC2：cancelled 不是 failed 也不是 blocked）。`completion_store.py`（native_completion/v1，:1-40）存验证/评审/QA 的 checkpoint 与结果行，claim boundary 声明"是模型声明，不是观察到的执行"。

---

## 4. 技能路由器（155 技能怎么被自动选中装载）

### 4.1 选中（三层）

1. **触发打分**（src/routing/recommend.py 6,613 行）：每个技能 = SKILL.md 的 triggers/`strong routing signals` + 情况语句 `situations`（"the plain phrases a user in that situation would type"，lexical_shortlist.py:8）+ 手写显式短语表（recommend.py:261-1130 逐技能）。`recommend_skills`（:2679）→ `_score_definition`（:4716）→ 守卫重排（:5561+，如 risky-refactor 先于 cleanup）→ 兜底三件套 `oh-my-hermes/plan/deep-interview`（:105-106）。每技能配 `RecommendationPolicy`（next_action/evidence_boundary/wrapper_guidance 三元组，:1134-1139 + `_SKILL_POLICIES`）——**路由结果自带"这不是执行证据"的边界句**。
2. **BM25 词汇短名单**（src/routing/lexical_shortlist.py:1-22）：用户不写技能词汇时按词袋兜底。字段权重 name 3.0 / triggers 2.0 / situations 2.0 / description 1.0 / use_when 1.0（:44-48），轻量词干（:96-120）+ 停用词。**"Ranking is not admission"**（:21-23）：入候选还要过锚词共享 + 技能自身前置条件。
3. **触发语言包**（docs/routing-quality.md:33-84）：`src/routing/trigger_packs/<lang>.json`（产品数据，重生成三处工件）+ 用户 `~/.omh/routing/trigger-packs/`（只进打分层）。校验器拒绝未知技能 id——"a phrase quietly attached to nothing is the failure mode a pack has to make impossible"（:64-66）。

质量门：tests/test_routing_quality.py 黄金集 100% 基线 + ROUTING_PRECISION_CASES **负对照**（普通问题不许被误路由，routing-quality.md:74-84）。

### 4.2 装载（三路）

1. **route hint 注入**：插件 awareness.py（8,933 行）每轮渲染 `[omh route hint]`（primary_workflow + primary_next_action + 缺能力句），`pre_llm_call` 注入——模型照 hint 自行 skill_view 装载；dag_define_gate 就读这个 hint 决定要不要挡派发（dag_define_gate.py:88-93）。
2. **sidecar 索引**：skill_shortlist_sidecar.py:1-17 把 BM25 索引（词权重/锚词/停用词/词干例外/韩文音节二元组）投影成 `skill_shortlist.json` 纯数据给插件独立重算（parity 测试钉住两侧排名一致）——**插件不能 import 主包时用数据代替代码**。
3. **装载验证协议**（src/coding/skill_load_protocol.py:1-24）：对子代执行器做"预期技能清单"探针——nonce + expected_digest + inventory_digest + tool/runtime 指纹 + 过期时间，`LOAD_STATES = all_loaded/partially_loaded/none_loaded/not_applicable`（:16-17）；防"以为装载了其实没有"。

技能元数据（SKILL.md frontmatter+Catalog Metadata）：category / phase / role / quality_tier / reasoning demand + quality bar + 共享轨 `omh-routing` skill-common-rail（跨技能产品/路由/兼容/证据规则单一来源）。

---

## 5. 可审计记忆与召回包（token 预算裁剪）

### 5.1 入库审计（保留/拒绝/延后全带理由）

- 记录形态：`project_memory_candidate/v2`（docs/MEMORY.md:613-617）——source class、admission、retention、revalidation 全字段。
- **准入三岔**（src/plugin_bundle/omh/memory_admission.py）：`auto_approved` 或挂起 `pending_review` / `blocked_review_required`（:961、:1243），非自动批准必写 `review_reason`（:534、:574+ `capture_review_reason`）；重复候选盖 `duplicate_of` 章（:462）；**指令形摘要拒收**（:326-336 `instruction_shaped_summary`——记忆不能变成注入指令）；类凭据元数据拒收（:308-311）。
- **处置动词全带 reason**：`omh memory domain-reject <id> --reason insufficient_evidence`（MEMORY.md:525）；retire 记 `retirement_reason`（如 "recaptured"，memory_admission.py:1009）；纠正/替换走 revision，旧的进 `history/` 不再被召回（MEMORY.md:697）。
- **开放记录=问题不是事实**（memory_recall_support.py:114-118）：过复核期仍按 open 交付，三个动词 `confirm`（解决）/`keep-open`（仍开放）/`retire`（丢弃），"the reminder never resolves anything by itself"。
- **12 种新鲜度理由**（memory_recall_support.py:125-138 `_FRESHNESS_REASON_TEXT`）：review_due_soon / source_changed / source_unverifiable / superseded / expired_* / unresolved_open / freshness_unconfirmed …… 每种带人话解释与 next action。

### 5.2 召回包（`project_memory_recall_pack/v1`）

- **一个合同服务所有召回面**（memory_recall_selector.py:406 "One read-only eligibility/ranking/budget contract for every recall surface"）。
- **包结构**（memory_recall_support.py:474-505 `_empty_recall_pack` 反推全量）：included_records / **excluded_records（每条带 reason）** / freshness_warnings / attention 披露 / record_count / `truncated` 标志 / redaction_policy=metadata_only / claim_boundary（"Memory recall … is not execution, review, CI, merge, or Hermes internal-memory evidence"）。
- **排序**：BM25 相关性 + RRF 融合（`_RECALL_RRF_WEIGHTS = relevance 2.0 / recency 1.0 / usage 1.0`，k=60，memory_recall_support.py:51-53）；pin ≤12 且不独占预算（"a fully-used pin budget cannot blank…"，selector :768-771）。
- **token/字符预算裁剪**（selector :786-811）：limit（1-6 条）+ max_chars 双预算；**超预算的记录不静默丢——以 `reason: over_budget` 留在 excluded**（"the pack must be able to say" 谁被裁、为什么，:789-790）；`truncated: true` 上报。
- **会话去重**：已交付记录按 revision 标 `served_this_session` 排除；未答问的包以 `listed:<revision>` 只列不发（"an unanswered one after it, so the list never grows"，:422-431 docstring）。
- **隐私**：`recall_pack_policy` 剔除 store_dir 绝对路径（:456-471）；召回选择器拒绝类凭据的查询结构（selector :447-451）；principal/受众摘要做权限判定（memory_principals，MEMORY.md:238-239 "no one sees the owner's identity-unbound memory"）。

---

## 6. LSP 环路（omh-lsp 四工具）

- **桥**（src/plugin_bundle/omh/lsp_bridge.py:1-33）：Hermes 的 `agent.lsp` 私有服务只有写后诊断，无定义/引用/重命名公开 API——OMH 用 getattr 驱动私有 `_loop/_get_or_spawn/enabled_for`，缺哪个就 `lsp_unavailable`，**从不假定宿主内部**。
- **工具面**（src/plugin_bundle/omh/tools/lsp_nav_tool.py:1-9）：`lsp_definition` / `lsp_references` / `lsp_rename`（all-or-nothing，`apply=false` 预览）/ `lsp_diagnostics`（"re-check the callers of code you changed"——环路的"再看一眼"）。注册在专属 toolset `omh-lsp`，env `OMH_LSP_TOOLS` 或 profile 开关 opt-in，"normal sessions pay no schema cost"。
- **纯逻辑层**（lsp_nav.py:1-43）：UTF-16 列换算（LSP 位置语义，:50-66）、符号列定位（:79+）、WorkspaceEdit 计划与落盘（`plan_workspace_edit` :330、`apply_text_edits` :292）、安全异常 `ScopeMismatch`/`StaleFile`/`UnsupportedEdit`（:25-43）——写域外/文件已变的编辑直接拒。rename 重资源操作（create/rename/delete，:22）走 `_RESOURCE_KINDS` 特判。
- 与 ① 的呼应：lsp_nav 的 scope 拒绝和 dag 的 write_scope 是同一哲学——**编辑动作先过路径边界**。

---

## 附：本卷引证索引（按主题）

- 拓扑/写域：dag_core.py:54-94, 145-209；dag_run.py:638-688；skills/ulw-work/references/file-ownership-manifest.md；src/coding/fanout_confinement.py:1-40
- 状态机：dag_run.py:1005-1160, 1827-1979, 2016-2147
- 派发：dag_run.py:1667-1805；dag_tool.py:150-159；dag_define_gate.py:1-39
- 模型链：hermes_delegation.py:50-277, 362-396；delegate_route_tool.py:78-197, 1101-1118；model_routing.py:2106-2180；degradation.py:1-154
- 完成状态：evidence/labels.py:1-230；wrapper/contract.py:8736-8737, 10987-10998；status_board.py:384-386；work_reporting.py:28-36；quality/completion_integrity.py:1-62
- 技能路由：recommend.py:105-106, 1134-1139, 2679, 4716, 5561+；lexical_shortlist.py:1-120；skill_shortlist_sidecar.py:1-17；skill_load_protocol.py:1-24；docs/routing-quality.md:1-84
- 记忆：memory_admission.py:308-336, 462, 534, 961；memory_recall_support.py:25, 41, 51-53, 114-138, 456-505；memory_recall_selector.py:406-431, 786-811；docs/MEMORY.md:525, 613-617
- LSP：lsp_bridge.py:1-33；lsp_nav_tool.py:1-72；lsp_nav.py:1-43
