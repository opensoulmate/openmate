# 原生 ACP 换装 + mimo 大脑接线 证据报告（2026-11-21）

> 任务：qwen/copilot/gemini/interpreter 四家从 agent.cli_acp 批跑桥换原生 `--acp`
> stdio 直连；大脑/凭据接线不丢；深测全项 + 四态持久化钉；批跑桥对应 profile
> 下架。追加铁律："支持第三方大模型的就用 mimo"——逐家探第三方模型支持面，
> 能接的接 mimo，真·只能官方 OAuth 的如实标注。

## 一、mimo 大脑接线表（用户点名交付）

| Agent | 第三方模型支持面（实测） | mimo 脑？ | 接线形态 | 证据 |
|---|---|---|---|---|
| Qwen Code | 有（自定义 provider，settings.json） | ✅ 接通 | `~/.qwen/settings.json` xiaomi-mimo provider（envKey=XIAOMI_API_KEY），`qwen --acp` session/new 回 `models.currentModelId=mimo-v2.6-pro(openai)` | `native-acp-probe-20261121-083305.json`、`deep-qwen-20261121-101240.json` |
| Copilot CLI | 有（官方 BYOK COPILOT_PROVIDER_*） | ✅ 接通 | ws_acp `_apply_brain_env`（brain_env=copilot）注入 COPILOT_PROVIDER_BASE_URL/API_KEY/TYPE/COPILOT_MODEL，session/new 回 `currentModelId=mimo-v2.6-pro` | `native-acp-probe-20261121-083904.json`、`deep-copilot-20261121-101507.json` |
| Gemini CLI | 有第三方网关面（"AI API Gateway"），但**只讲 Gemini 线格式**（bundle 0 处 chat/completions；mimo /v1beta 实测 404） | ✅ 接通（经翻译层） | 新建 **gemini-gw**（litellm proxy 原生 `/v1beta` google_endpoints + google_genai adapter → OpenAI 兼容 mimo），gemini env：GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4210 + GEMINI_API_KEY=***；prompt 真回复 "42"，usage 明示 `model: mimo-v2.6-pro` | `deep-gemini-20261121-100807.json`、`agent/gemini_gw.yaml` |
| Open Interpreter | 有（基建是 litellm，openai/ 前缀吃 OPENAI_API_BASE/KEY） | ✅ 接通 | cli_acp `_profile_env` 注入 OPENAI_API_BASE/KEY，`oi.llm.model="openai/mimo-v2.6-pro"`；真回复 "42"（22.6s 散文回合跑通） | `deep-interpreter-20261121-100328.json` |
| Pi | 有（pi 内置 xiaomi-token-plan-cn provider） | ✅ 接通（二轮既有，本轮验稳） | `~/.pi/agent/settings.json` defaultModel=xiaomi-token-plan-cn/mimo-v2.6-pro + auth.json 现值；深测 5/6（cancel=-32601 是 pi 已知结构档） | `deep-pi-20261121-093354.json` |
| Aider | 有（litellm openai/ 前缀） | ✅ 接通（既有） | `_profile_env` OPENAI_API_BASE/KEY，`--model openai/mimo-v2.6-pro` | `e2e-aider-20261120-015514.json` |
| Cursor Agent | **无**（OpenAI Help Center 官方明文 "Cursor doesn't support BYOK in … the Cursor CLI"；ByteSeek/Sideren 同口径；本机 cursor.com 不可达无法装包实测） | ❌ 真·只能 Cursor 账号后端 | —（社区 cursor-cli-byok 包装层按既往口径不采用） | docs 三源互证（见 matrix §二） |
| Amazon Q | **无**（官方文档 `q chat --model` 仅 Claude 3.7/Sonnet 4 系 AWS 托管；issue aws/amazon-q-developer-cli#2893 实证 Q CLI 无 OpenAI 模型；仓库已归档→Kiro CLI） | ❌ 真·只能 AWS 后端 | — | docs 三源互证（见 matrix §二） |

铁律执行结论：**凡有第三方 OpenAI 兼容面的 6 家（qwen/copilot/gemini/interpreter/pi/aider）全部接通 mimo 脑**；cursor-agent/amazon-q 是真·官方后端专属，如实标注不硬凑。

## 二、四家换装结果（原任务验收）

| Agent | 接入形态 | 流式 chunk>1 | cancel 真停 | 多轮带历史 | 四态持久化 | 深测 |
|---|---|---|---|---|---|---|
| qwen | `qwen --acp` 原生 stdio（批跑桥下架） | ✅ 9 chunks | ✅ 真停（回复 0 字即断，恢复轮正常） | ✅ 暗号"榛子77" | ✅（load_ok=true） | **6/6** `deep-qwen-20261121-101240.json` |
| copilot | `copilot --acp` 原生 stdio（批跑桥下架） | ✅ 4 chunks | ✅ `stopReason=cancelled` | ✅ 暗号命中 | ✅ | **6/6** `deep-copilot-20261121-101507.json` |
| gemini | `gemini --acp --model mimo-v2.6-pro` 原生 stdio + gemini-gw（批跑桥下架） | ✅ 4 chunks（散文轮 24 chunks） | ⚠ `-32601 Method not found: session/cancel`——**gemini ACP 未实现 cancel**（agent 能力缺口，非接线问题；明确拒绝、可恢复，同 pi/codex 档） | ✅ 暗号命中 | ✅（load_ok=true） | **5/6** `deep-gemini-20261121-100807.json` |
| interpreter | **保留批跑桥**（探明无原生 ACP：--help 全选项/包源码 0 处 acp，仅 --server） | ❌ 单段（桥结构病） | ❌ 单块后跑满（桥 -32601） | ❌ 无会话历史（桥每回合新进程） | ✅ | 3/6 `deep-interpreter-20261121-100328.json` |

四态持久化钉（e2e_message_persistence.py）：**qwen/copilot/gemini/interpreter 4/4 PASS**。

## 三、批跑桥下架（cli_acp.py）

- qwen/gemini/copilot 三个 profile 分支 + copilot `_profile_env` 分支删除；
- aider/interpreter 分支保留（aider 无 ACP；interpreter 探明无 ACP）；
- interpreter 大脑换 mimo（顺带根修：多步代码回合拉起 IPython kernel 后进程挂死不退
  → `os._exit(0)` 强退；显式钉 context_window/max_tokens 消 advisory 噪声）。
- 回归钉 tests/test_cli_acp_stdin_isolation.py 4/4 过。

## 四、gemini-gw（Gemini 线格式 → mimo 翻译层）

- 形态：systemd --user `gemini-gw.service` → `agent/gemini_gw.py`（包装：gland
  口径注入 XIAOMI_API_KEY/BASE_URL，不硬编码）→ `litellm --config agent/gemini_gw.yaml`
  （独立 uv tool 安装 `litellm[proxy]`，:4210 仅本机）。
- 链路：gemini --acp → GOOGLE_GEMINI_BASE_URL=:4210 → litellm google_endpoints
  `/v1beta/models/*:generateContent|streamGenerateContent`（x-goog-api-key=master_key）→
  google_genai adapter 翻译 → `openai/mimo-v2.6-pro` @ token-plan-cn。
- 实测：generateContent 200 回 "42"；streamGenerateContent SSE 200（2 events）；
  gemini ACP prompt 200 回 "42"，usage._meta.model_usage 明示 `mimo-v2.6-pro`。
- 备选路径（未采用）：本机 freellmapi 上游 v0.10.0 有原生 Gemini 面，但本地
  部署为 5 月构建（/v1beta 缺失）且升级动用户生产服务，风险大于收益。

## 五、证据索引

- 原生 ACP 握手探针：`evidence/native-acp-probe-20261121-083305.json`（qwen）、
  `-083904.json`（copilot）、`-081600.json` 等（gemini 前置 auth 实测）
- 深测：`evidence/deep-test/deep-{qwen-101240,copilot-101507,gemini-100807,interpreter-100328,pi-093354}-20261121.json`
- 四态持久化：e2e_message_persistence.py 4/4（输出随 run 留 evidence/）
- 服务：`systemctl --user` acp-proxy-a/acp-proxy-b 重启装载新路由；gemini-gw 常驻
