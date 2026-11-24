# 2026-11-24 统一大模型配置 + 自研 LLM 网关 + key 配置 RBAC 门

## 1. 统一大模型配置（设置页=唯一真源）

- 目标：OpenMate 支持的全部 agent 统一走设置页配置的 key/base_url/模型，不再逐 agent 改配置文件。
- `acp-proxy/ws_acp.py::_inject_cred_env` 升级：`resolve_llm_config()`（设置页 LLM_*，保存即同步
  opensoul/.env+acp-proxy/.env）→ 一次注入七件套协议别名（OPENAI_*/XIAOMI_*/MIMO_*/ANTHROPIC_*/GEMINI_*），
  gland 口径 ~/.hermes/.env 降为兜底。
- claude-code 统一 key 路径：`ANTHROPIC_BASE_URL=官方 /anthropic 口`（探针 200 实锤连通）。
- `acp-proxy/agent/cli_acp.py` aider：key/base/model 全走统一真源。
- `_provision_config_files`：qwen/interpreter/dsh 配置文件 provider 地址 spawn 前按中央配置渲染
  （值变才落盘；key 仍走 envKey 间接引用，文件零密钥）。
- 实测：注入七件套全过；qwen deep-test 3/3（真回复+流式）；三配置文件跟随核验 True×3。
- commits：openmate/acp-proxy 统一注入器 + 配置文件跟随（2 files/1 file）。

## 2. 自研窄面 LLM 网关（opensoul/src/api/gateway.py）

- 定位：全 agent 统一 LLM 出口。agent 只配 `base_url=…/api/gateway/v1` + agent_token，永不见真 key。
- 路由决策=gland.route_policy 同源大脑（设置页模型路由，一个大脑不造第二套）；失败跳备胎+冷却表 120s
  （LiteLLM cooldown 模式）；4xx 直回不重试。
- 出口记账 usage_records（provider 真值，流式抓 usage 尾包，fallback estimate），归属随 token；
  预算钩子=token 月预算 Credits 实时聚合超限 402（零代扣表）。
- gateway_tokens：sha256 存储/明文一次返回/一键吊销。
- 实测：非流式 200 真回复+真 usage；流式 46 chunks+usage 尾包+[DONE]；预算 cap=0→402；无 token→401；
  记账 4 行归位。
- 安全事件：/status 曾吐明文 key → 立即脱敏+访问日志扫描（泄露窗口仅本机 2 次 curl，零外泄）。
- 修：流式空转根因=StreamingResponse 返回时外层 AsyncClient 已关，客户端改生成器内自开。
- commits：opensoul feat(gateway) + fix(gateway) 脱敏。

## 3. key 配置 RBAC 门（管理员才能设置）

- 背景：企业部署 key 必须只在服务端；`POST /api/llm/config` 原本无鉴权=谁都能改 key。
- 落地（修正记录：首版自造了 `_require_llm_admin` 判定入口=重复开发，用户指正后**删掉换回既有
  `require_role("admin")`**（middleware/auth，agent.py/agent_proxy.py 现役同款），自造的
  llm_config 权限点一并撤销——一个体系一个判定入口，不再造新机制）。
- 门面：`POST /api/llm/config|models|test`、gateway token 管理（create/list/disable）全
  `Depends(require_role("admin"))`；`GET /api/llm/config` 登录可见、非管理员强制脱敏
  （`role_at_least` 同口径）。
- 教训：**动权限/鉴权前必查开发记录（15-RBAC 规范+enterprise.py+middleware/auth 现役机制），
  禁自造判定入口**。
- 前端：settings/soul 的 llm config fetches 补 Authorization 头（get_current_user 口径）。
- 防锁门：climbing 提权 admin（users 表 + Casbin g 行双侧）。
- 实测：user POST→403 Permission denied: llm_config:manage；admin GET 真 key 可见/user 全脱敏；
  无 token→401；admin gateway token 管理 200。

## 边界与待办

- 暂不切换 12 个 agent 走网关（用户令："必须彻底完全没问题才切"）。
- 设置页 LLM 区块按角色显隐（非管理员隐藏）为后续 UI 打磨项；服务端 403 已是硬保证。
- gateway 任务路由/预算降档（tier）为二期。
