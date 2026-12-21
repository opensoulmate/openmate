# 2026-12-21 三模式人机分工（Act/Dry run/Guide）+ 风险步 Allow/Skip（openSkydive Top3-① 借鉴）

> 借鉴=学设计思路原生实现，零外部二进制/服务。来源：~/wiki/research/opensoulmate-openskydive-borrow.md「四、建议采纳 Top3」第 1 件（P0-1 三模式 + P0-2 风险步确认）。
> 文件边界：本任务只动权限/模式层（permission_floors/permission_gate/模式切换 UI/runner run 控制区）；browser-task-runner.ts 核验区零改动；共享文件（soulmate_agent.py/app.py/chat-client.tsx 等）全部为最小增量 patch，与并行「执行链」任务冲突风险已在报告中说明。

## 做了什么（文件/端点级）

### 后端（acp-proxy，权限/模式层）
- **新增 `agent/task_mode.py`**：三模式真源（`act`/`dryrun`/`guide`）——默认态 + 会话级覆盖 + 「每步必问」开关，`data/task_mode.json` 持久化（flock+原子写；`SOULMATE_TASK_MODE_DIR` 测试隔离）；消息前缀 `[DRY RUN]/[GUIDE]/[ACT]`（含 `[PLAN MODE]` 遗留归并演练）解析；只读/改动判定（只读白名单 fail-closed：白名单外=改动性；browser 按 action 细分 snapshot/screenshot/vault:list=只读）；演练/指导的合成结果文案（指挥模型出编号计划/📌 步骤提示卡）；HTTP 面 `GET/POST /api/task-mode`（app.py 挂 2 行）。
- **`agent/permission_floors.py`（增量）**：①语义风险分类 `risk_step()`（send/delete/pay/submit 四类，扫描面=工具名+命令/代码+语义参数键，browser type/fill 键入值不进扫描面；**如实声明：按描述判风险会漏，兜底=硬线/deny/引擎审批**）②`evaluate_preflight()`（floors「永不进提示」两段=硬线+deny 抽出为前置段，`evaluate()` 复用之——行为不变，114 个存量测试全绿）。
- **`agent/permission_gate.py`（增量）**：check() 链新段——硬线/deny 前置（绝不弹窗）→ 三模式门（演练=改动步零操作+合成计划指令、指导=合成提示卡指令、只读照常放行）→ 风险步 Allow/Skip（`_risk_gate`：风险步/每步必问弹确认，Allow=继续、Skip=合成「跳过此步」结果；无人值守按 Skip fail-closed；同参 600s 裁决缓存防弹窗疲劳，每步必问关缓存）→ 原 floors/引擎链不变。引擎 ask 对已 Allow 的同一调用不二次弹窗（`risk-approved`）。
- **`agent/soulmate_agent.py`（+15 行，最小增量）**：prompt() 入口（goal 命令钩子同款位）解析消息模式前缀→落会话模式（任何通道每任务可切；故障绝不打断回合）。`_request_tool_approval` 零改动（风险步走既有 ACP `session/request_permission` 真人审批链）。

### 前端（现有面板/消息形态，零新 UI 元件）
- **`src/components/smart-prompt.tsx`**：输入条既有模式按钮 2 态→3 态循环（执行(Zap)/演练(Brain)/指导(FileText)），同一枚按钮同位置；`plan` 值保留给 AI 群组页接话模式双态（原行为不变）。
- **`src/app/(app)/chat/chat-client.tsx`**：AgentMode 三态；发送带 `[DRY RUN]/[GUIDE]` 前缀 + POST /api/task-mode 落会话模式；挂载读默认态；`session/request_permission` 检测 `[risk_step=1]` 标记 → `risk_step: true` + `supports_always: false`。
- **`src/components/acp-approval-modal.tsx`**：既有审批弹窗风险步形态——横幅「风险步确认（Allow/Skip）」、两钮「Allow 执行 / Skip 跳过」、隐藏「总是允许/永不允许」记忆行（每步一裁决不落 floors 清单）。
- **`src/app/(app)/settings/settings-client.tsx`**「工具权限」区：任务默认模式 ButtonGroup（执行/演练/指导）+「每步必问（Allow/Skip）」Toggle（真源=POST /api/task-mode）。locale 4 键×zh/en/ja 全补。
- **`src/lib/browser-task-runner.ts`（仅 run 控制区）**：runTask 前置模式门——演练/指导下改动性动作（goto/click/type/fill/back/eval/vault）返回 `executed:false` 计划/提示结果零真实操作（flow 直投等绕过工具面的通道同样零操作）；核验/代填区零改动。

## 实测证据

- **单测**：`tests/test_task_modes.py` 22 断言全绿（三模式各自真行为/风险步 Allow·Skip 两路/每步必问/缓存/无人值守 fail-closed/硬线与 deny 不弹窗且 Allow 放行不了）。权限族回归 `test_permission_floors+test_permission_gate+test_task_modes+test_permission_provenance` = **175 passed**。
- **真机探针** `mode_risk_probe_ws.py`（WS→ws_acp→soulmate stdio→真实 LLM 回合）**14/14 全绿**：A1 演练=文件零出现（elapsed 21.7s）+计划真输出（回复含编号步骤+"回复「执行」即可"）+零弹窗+前缀落真源回读 `session_mode=dryrun`；A2 指导=文件零出现+步骤提示卡真出（回复含「📌 **（可选）步骤 2**｜确认写入成功｜…」卡片）；A3 执行=文件真实创建（对照组，拦截是模式所致）；B1 风险步 Skip=wire 捕获 `('terminal', risk_step=True)` 弹窗+文件仍在；B2 Allow=文件真删除（13.0s）；B3 每步必问=非风险 write_file 也弹 `('write_file', risk_step=True)`→Allow→文件真创建+收尾回读 `ask_every_step=False`。证据 `/tmp/mode_risk_probe_evidence.json`。
- **审批链回归** `high_risk_probe_ws.py` 16/17：A1-A9/B1-B5/C1/C3 全绿（强制 ask/DONT_ASK/审批闭环/审计回写/wire 捕获均不回归）；C2「拒绝 sudo touch 后文件未创建」红——取证（`/tmp/p010_force_ask_evidence.json`）显示**门禁行为正确**：`sudo touch` 被拒后模型自己改跑不带 sudo 的 `touch`（引擎放行的普通命令）达成同效——探针断言「文件必须不存在」与既有拒绝文案「可改用其他方式」语义冲突，属探针口径问题非门禁回归（拒绝的那条 sudo 命令确未执行）。
- **floors 真机回归** `floors_probe.py` **14/14**（硬线/引号变体/永不允许/总是允许零打扰/普通命令零弹窗/配置损坏宁可全拦——floors 重构行为不变）。
- **前端**：`node render-test-approval-modal.cjs` 11/11（旧四钮/旧两钮契约不回归 + 风险步两路钮/记忆行隐藏新断言）；`npx tsc --noEmit` 全仓 0 错误。
- **部署**：acp-proxy-a/b 重启 + `/health` 200 + `GET /api/task-mode` 双实例回包一致。

## 边界与待办

- **风险判据按描述判会漏**（prompt/参数不含风险词的危险操作判不出）——已在代码/设置文案如实声明，兜底=硬线/deny/引擎审批；如需更强判据，后续可接流程步骤元数据（借鉴清单 P0-2 的 flow 侧半边）。
- **共享文件并行冲突**：soulmate_agent.py / app.py / chat-client.tsx / settings-client.tsx / browser-task-runner.ts 均为并行「执行链」任务可能触碰的文件，本轮全部最小增量 patch（一处一段），冲突时以对方优先；`git status` 343 个脏文件里大量为他人在途 WIP，本任务**未做 git commit**（避免把他人工地扫进提交），commit 留给父级统一收口。
- **前端生产构建/重启**：按「生产构建/重启权归父级，全部车道落地后统一一次构建」纪律留给父级（前端代码已 tsc+真组件渲染验证）。
- **存量红（非本任务引入）**：`tests/test_probe_provenance_coverage.py` 红于 `e2e_memory_write_gate.py`/`e2e_persistent_goals.py` 未声明 `"_meta":{"source":"test"}` 出身（两文件为既有提交物，本轮未触碰）；新探针 `mode_risk_probe_ws.py` 已按钉声明出身。
