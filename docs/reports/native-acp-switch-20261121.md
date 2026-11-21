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
| Open Interpreter | 有（Rust 重写=Codex fork：config.toml model_providers/OpenAI 兼容 base_url） | ✅ 接通 | `~/.openinterpreter/config.toml` `[model_providers.mimo]`（env_key=XIAOMI_API_KEY，wire_api=responses，supports_websockets=false），session/new 回执 `currentModelId=mimo-v2.6-pro` | `native-acp-probe-20261121-110342.json`、`deep-interpreter-20261121-111227.json` |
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
| interpreter | **二轮换装：`interpreter acp` 原生 stdio**（Rust 重写 Codex fork）经 agent.oi_acp 薄桥（批跑桥下架） | ✅ 4-107 chunks | ⚠ `-32601 Method not found`（上游未实现 cancel，同 pi/gemini 档，明确拒绝可恢复） | ✅ 暗号命中（真会话历史） | ✅ | **5/6** `deep-interpreter-20261121-111227.json` |

四态持久化钉（e2e_message_persistence.py）：**qwen/copilot/gemini/interpreter 4/4 PASS**。
注：首轮联合跑 interpreter 曾 FAIL——journal 实证是 :8090 记账 API 瞬时 ReadTimeout
（`post … dropped (non-fatal): ReadTimeout`，#678 反重发设计可见丢弃），复跑即 4/4；
与换装无关（同轮 qwen/copilot/gemini 同链路全过）。

## 三、批跑桥下架（cli_acp.py）

- qwen/gemini/copilot/interpreter 四个 profile 分支 + copilot `_profile_env` 分支删除；
  **批跑桥只剩 aider 一家**（aider 无 ACP）；
- interpreter 二轮换装（2026-11-21 用户纠偏）：旧 PyPI Python 0.4.3 血统的
  "真没有 ACP" 结论**作废**——项目已 Rust 重写（Codex fork，github.com/
  openinterpreter/openinterpreter，官方文档明写 `interpreter acp`）。当日早些
  的"无 ACP"探针查的是旧 Python 包（`--help`/源码 0 处 acp），血统错了结论
  就错了；
- 回归钉 tests/test_cli_acp_stdin_isolation.py 4/4 过。

## 三·二、interpreter 二轮换装实录

- **安装**：官方 `curl openinterpreter.com/install | sh`——站点本机不可达
  （网络抖动），改走免 sudo 手工等价安装：GitHub release `rust-v0.0.61`
  `open-interpreter-package-x86_64-unknown-linux-musl.tar.gz`（240MB；直连
  github 慢/断，ghfast.top 镜像 12MiB/s 拉齐），**sha256 对官方
  open-interpreter-package_SHA256SUMS 校验一致**（861fa202…），解包到
  `~/.openinterpreter/packages/standalone/releases/0.0.61`（官方布局：bin/
  interpreter、bin/i、bin/codex-code-mode-host、codex-resources/*）+
  current 符号链接 + `~/.local/bin` 链接。旧 Python 版符号链接改名
  `interpreter-py-0.4.3-legacy`/`i-py-0.4.3-legacy` 保留回退（uv tool 原装
  可随时切回）。
- **握手**（`native-acp-probe-20261121-110342.json`）：initialize ✓
  （agentInfo codex-acp/0.0.61，loadSession=true）；session/new ✓ 回
  `models.currentModelId=mimo-v2.6-pro`——mimo 大脑铁律达标。
- **复读块坑（新发现，配置压不住）**：codex-acp 每条消息流收尾补发一对
  [thought 摘要]+[message 全文复读]——消息显示两遍（"42"→"4242"）。
  openinterpreter#1926 报告者同款（"the ACP relay drops only the duplicated
  end-of-message chunk"）。新增 `agent/oi_acp.py` 薄桥：只丢"post-thought 后
  且 == 已拼全文"的 message 块，其余零改动透传；桥随子进程死亡退出，
  ws_acp respawn+session/load 自愈闭环。桥后深测回复干净（"已记"非"已记已记"）。
- **cancel**：`session/cancel` → `-32601 Method not found`（上游未实现，同
  pi/gemini 档：明确拒绝、可恢复；散文轮 107 chunks 真流式跑满）。
- **mimo 配置**（`~/.openinterpreter/config.toml`）：Codex 系
  `[model_providers.mimo]`（wire_api="responses"、supports_websockets=false、
  web_search="disabled"——codex round-2 同款踩坑照搬），凭据 env_key 引用
  gland XIAOMI_API_KEY，零硬编码。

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
  `-083904.json`（copilot）、`-081600.json` 等（gemini 前置 auth 实测）、
  `-110342.json`（interpreter，含复读块坑原始帧留证）
- 深测：`evidence/deep-test/deep-{qwen-101240,copilot-101507,gemini-100807,interpreter-111227,pi-093354}-20261121.json`
- 四态持久化：e2e_message_persistence.py 4/4（`evidence/persist-check/`，含首轮
  ReadTimeout 瞬时失败轨迹）
- 服务：`systemctl --user` acp-proxy-a/acp-proxy-b 重启装载新路由；gemini-gw 常驻
- interpreter 安装留证：sha256 861fa202…（对官方 open-interpreter-package_SHA256SUMS）；
  旧版回退 `~/.local/bin/interpreter-py-0.4.3-legacy`
