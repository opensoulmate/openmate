# DeepSeek Harness (dsh) 真货替换 ollama 冒名 deepseek — ACP 接入证据

日期：2026-11-20 ｜ 实施：acp-proxy :8092 + opensoul :8090 ｜ 口径：真装真测、禁假成功、禁冒名

## 结论

| 项 | 状态 |
|---|---|
| ① @deepseek-ai/dsh 安装 + `dsh --profile acp` ACP stdio 握手 | ✅ 真握手真回复 |
| ② acp-proxy 新 route `deepseek-harness`（独立 id 不冒名） | ✅ 落地；旧冒名下架改名 `deepseek-ollama` 明示 |
| ③ provider=mimo 兼容端点（XIAOMI_API_KEY） | ✅ 真收发（DeepSeek 官方 key 缺失→官方兜底灰标未测） |
| ④ 端到端：新会话+切走回来+消息落库+真回复 | ✅ e2e_message_persistence 2/2 PASS |
| ⑤ opensoul agents.py 注册 + SUPPORT_TIER | ✅ deepseek=真好使(e2e-ok)，deepseek-ollama=e2e-ok（模型弱项如实注记） |
| ⑥ git 显式路径提交 | ✅ 两仓各一笔（本报告随 acp-proxy 证据入库） |

## 组件与真源

- **dsh 本体**：npm `@deepseek-ai/dsh@0.2.2-rc.5`（`dsh --version` 实证），全局装于
  `~/.npm-global/bin/dsh`（Node v26.13.1）。入口模式表见 upstream
  `apps/cli/README.md`：`dsh --profile acp` = "Serve automation clients over ACP stdio"。
- **provider 配置**：`~/.dsh/profiles/acp/cordis.patch.yml`（用户补丁层，本机配置不进 git）：
  自定义 provider `xiaomi-mimo` → `https://token-plan-cn.xiaomimimo.com/v1`
  （api=openai-completions，compat 取最保守 system+max_tokens 口径），
  **凭据只走 `apiKeyEnv: XIAOMI_API_KEY` 引用**——密钥由 acp-proxy `ws_acp._inject_cred_env`
  从 `~/.hermes/.env` 注入子进程 env，永不出现在任何 git 文件。会话默认模型
  `xiaomi-mimo/mimo-v2.6-pro`（`/v1/models` 实测含该模型；dsh configOptions 回显
  `["xiaomi-mimo","mimo-v2.6-pro"]` 佐证路由生效）。
- **`acp-proxy/agent/dsh_acp.py`（新，按 cli_acp.py 适配器模式）**：
  - session/load → session/resume 翻译（dsh 只有 resume 无 load）：同进程活会话
    "already active" 按 load 语义成功回包；cwd 不匹配按 记忆 cwd → 请求 cwd →
    `session/list` 发现持久化 cwd 三段兜底；仍失败如实回 JSON-RPC error。
  - dsh 大脑自愈：SIGKILL/OOM 死亡 → 在途未应答帧按 id 对账回插 → 重启 dsh →
    重放 initialize + 会话 resume → 按序放行队列（放行按已应答 id 去重）。
  - initialize 补报 `loadSession: true`（桥确实实现 load）；其余双向零改动透传。
- **`acp-proxy/ws_acp.py` AGENT_ROUTES**：`deepseek-harness` = `python -m agent.dsh_acp`
  （cwd=/home/climbing，凭据注入复用现有 `_inject_cred_env`）；原 `"deepseek"`→
  ollama_acp 冒名路由**下架**，改名 `"deepseek-ollama"` 明示（OLLAMA_MODEL=deepseek-r1:1.5b）。
- **`opensoul/src/api/agents.py`**：目录 id `deepseek` 真指 DeepSeek Harness（binary=dsh，
  install=npm i -g @deepseek-ai/dsh），`ACP_ROUTE_ID["deepseek"]="deepseek-harness"`；
  新增目录条目 `deepseek-ollama`（名字即出身）；detect 的 available 口径
  deepseek-ollama=ollama 模型库确有 deepseek-r1（binary 在≠模型在）。

## 端到端证据（内容级，nonce/暗号命中，非"有回复"口径）

| 探针 | 结果 | 证据 |
|---|---|---|
| dsh 原生 stdio 握手（独立） | PASS：initialize(protocolVersion 1, agentInfo=deepseek-harness-acp) + session/new + 真回复含暗号 + session/close | 本机 scratch dsh_acp_probe.py（DSHMIMO1120A 命中） |
| 桥 shim 全链（load 翻译） | PASS：loadSession=true、同进程 load→成功、load 后续聊真回复 | dsh_shim_probe.py（SHIMPROBE1120D） |
| 跨进程 resume（代理重启重放场景） | PASS：fresh 进程 load→list 发现 cwd→resume→真回复；错误 cwd 兜底同过 | dsh_xprobe.py（XPROBE1120 双 token 命中） |
| 杀大脑自愈（degrade 病灶类） | PASS：SIGKILL 后 6.1s 真回复（死亡对账回插 1 帧、resume 重放 ok） | dsh_heal_probe.py（HEAL1120Z2-B 命中） |
| ws_acp 全链深测 | 7 pass / 1 n/a / 1 partial / 1 fail（见下） | `docs/reports/evidence/deep-test/deep-deepseek-harness-20261120-224408.json` |
| 消息持久化（新会话+切走回来+落库读回） | **2/2 PASS**：deepseek-harness load_ok=true、双 nonce 读回、last-active 正确、agent:<id> tag 在；deepseek-ollama 硬指标同过 | `docs/reports/evidence/persist-check/` |
| detect 注册（opensoul API） | deepseek=DeepSeek Harness/binary dsh/acp_id deepseek-harness/version 0.2.2-rc.5；deepseek-ollama 独立条目 | GET /api/agents/detect?refresh=true 实测 |
| 冒名互查（并发 canary） | PASS：A 答含 A-canary 不含 B-canary，反之亦然（两路由独立大脑零串答） | deep-test concurrency 项 |

### deep-test 明细（deepseek-harness，20261120-224408.json）

- pass：session/new、basic（"42"）、multiturn（暗号'榛子77'）、tool+file（磁盘落盘+内容匹配）、
  file-read（nonce）、concurrency（canary 不串答）、**degrade（杀 dsh 大脑→自愈续答 12.7s）**
- n/a：skill（dsh 的技能面走自家 profile 插件体系，非 CLI 一次性技能口径）
- partial：interrupt（cancel 已发、恢复轮'恢复可用'；无 token 流式故砍不到流中）
- fail：stream（长回复仅 1 个 agent_message_chunk）

### 如实注记（不粉饰）

1. **stream fail + interrupt partial 是 upstream 设计所限**：dsh-acp 的更新面按
   "committed session events" 整条消息发 `agent_message_chunk`（源码 assistantUpdates
   逐 content block 发帧），没有 token 级流式——故 UI 收到的是整块回复、中断只能在
   回合之间生效。桥零改动透传，不造假流。若 UI 流式体验为硬需求，需上游 dsh-acp 支持
   delta 流或在桥里做切片（后者是假流，不做）。
2. **DeepSeek 官方 key 兜底灰标未测**：`~/.hermes/.env` 无 DEEPSEEK_API_KEY，dsh 自带
   deepseek-official 路由（dsh-llm-deepseek-api-key）可配但缺凭据，按约定灰标不测。
   mimo 兼容端点已真通，不影响本条目 e2e-ok。
3. **deepseek-ollama（原冒名条目改名）**：basic/流式真通；multiturn 暗号被 1.5B 蒸馏模型
   答成"小陈"（模型弱记性，deep-deepseek-ollama-20261120-224851.json）——接线没问题，
   是模型本身弱。更大变体按需 `ollama pull deepseek-r1:*`。SUPPORT_TIER 维持 e2e-ok
   （端到端真对话口径达成），模型质量短板以本注记明示。
4. **旧 `"deepseek"` id 会话存量不兼容（改名代价，预期内）**：UI 里旧 ollama 会话重连会被
   "agent 'deepseek' 未注册——拒绝创建会话"明确拒绝（不冒名顶替新大脑，20261120 22:13
   journal 实证每秒重试均被拒）。存量会话行 agent_id 迁移属消息持久化工作路（另路在跑
   ws_acp/chat-client 根修），不归本改动越权处理。
5. **ws_acp 写路径死亡缝隙（跨路由既有病灶，移交）**：子进程死亡→respawn 之间约 300ms
   窗口内写入的帧会死在旧管道里静默丢失（deep-test 22:14 首轮 degrade 挂死 240s 实证）。
   dsh 侧已用"桥内自愈+在途对账"闭环（degrade 转 pass）；但 **ws_acp.ws_to_stdin 层的
   同类丢帧对所有路由仍在**（aider 等 respawn 路径同窗），属消息持久化修复工作路的领域，
   本改动刻意不碰 ws_acp 写路径防冲突，特此移交。

## 回归钉

- `deep_test_agent.py`：PROC_MARKER 增 `deepseek-harness: --profile acp`（杀大脑）、
  `deepseek-ollama: agent.ollama_acp`（旧键 deepseek 删除）。
- `e2e_message_persistence.py`：DEFAULT_AGENTS 抽查名单 deepseek→deepseek-harness。
- 每 agent 独立 id 铁律复核：deepseek-harness / deepseek-ollama 互不冒名，
  未知 id 一律响亮拒绝（ws_acp 既有门）。
