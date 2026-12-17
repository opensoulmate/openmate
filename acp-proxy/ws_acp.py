"""ACP WebSocket端点 — 所有Agent统一通过stdio子进程连接

传输层：WebSocket(前端) ↔ ACP Proxy ↔ stdio子进程(Agent)
- SoulMate: python -m agent.start --stdio
- Hermes: hermes acp
- OpenClaw: openclaw acp

ACP Proxy只做消息转发，不做任何协议转换。
"""

import asyncio
import json
import logging
import os
import re
import sqlite3
import sys
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
import time
from uuid import UUID

import jwt
import websockets
from starlette.websockets import WebSocket, WebSocketDisconnect
from fastapi import APIRouter, Request
import select

logger = logging.getLogger("acp-proxy.ws_acp")


def _reflex_observe(direction: str, raw) -> None:
    """⚡Reflex 反射层·/ws_acp 事件源桥（2026-11-18）。

    in=客户端→代理（用户动作/快捷键/窗口变化/前端 Electron 上报事件），
    out=代理→客户端（工具返回/报错信号）。轻量旁路即时捕获（零 LLM 不进
    重型主循环），转发内容零改动；never-raise——反射层故障绝不破坏会话流。
    """
    try:
        import agent.reflex as _reflex
        _reflex.get_reflex().capture_ws_message(direction, raw)
    except Exception:  # noqa: BLE001
        pass

# 路径根（2026-09-21硬编码治理：env可覆盖，默认值=原路径，行为不变）
_OPENSOUL_ROOT = os.environ.get("OPENSOUL_ROOT", "/home/climbing/opensoul")
_ACPPROXY_DIR = os.path.dirname(os.path.abspath(__file__))
_USER_HOME = os.environ.get("USER_HOME", "/home/climbing")

# PATH 归一（2026-11-20 真测踩坑）：opencode/claude/codex 等 CLI 装在
# ~/.npm-global/bin、~/.local/bin，systemd 单元的 PATH 不含这些目录 →
# execvp 报 No such file or directory（opencode 路由 session/new 即死）。
# 模块加载时补齐一次，pty.fork 的 execvp 与 create_subprocess_exec 的 env 两分支同享。
_EXTRA_BIN_DIRS = [
    os.path.join(_USER_HOME, ".local", "bin"),
    os.path.join(_USER_HOME, ".npm-global", "bin"),
    "/usr/local/bin",
]
os.environ["PATH"] = ":".join(_EXTRA_BIN_DIRS + [os.environ.get("PATH", "")]).rstrip(":")


# 凭据注入（2026-11-20 mimo 当大脑重接）：CLI agent（codex/pi/copilot 等）走
# 自定义 OpenAI/Anthropic 兼容端点时需要 XIAOMI_API_KEY 等凭据——从 gland 口径
# ~/.hermes/.env 读取注入子进程 env（只取白名单键，不硬编码、不外显、不落 git）。
# 已在外层 env 显式设置的值优先（setdefault 语义）。
# gemini 口径（2026-11-21 原生 ACP 换装）：gemini-cli 只讲 Gemini 协议接不了 mimo，
# 大脑=GEMINI_API_KEY/GOOGLE_API_KEY（Google 后端）——白名单随子进程注入，缺则
# gemini 子进程如实报 auth 错，绝不假成功。
def _inject_cred_env(env: dict, actor: str = "") -> dict:
    """统一大模型配置注入（2026-11-24 用户令"设置统一配置所有 agent"）。

    设置页 LLM 配置=唯一真源（保存即同步 opensoul/.env+acp-proxy/.env），
    resolve_llm_config() 读出后一次注入各家协议别名：
      OpenAI 口（aider/copilot/通用）  OPENAI_API_BASE/OPENAI_API_KEY/OPENAI_MODEL
      mimo 口（qwen/interpreter/dsh/pi 的 envKey 引用）XIAOMI_*/MIMO_API_KEY
      Anthropic 口（claude-code 统一 key）ANTHROPIC_BASE_URL/ANTHROPIC_API_KEY
      Gemini 口（gemini-gw 鉴权）GEMINI_API_KEY/GOOGLE_API_KEY
    gland 口径 ~/.hermes/.env 降为兜底（setdefault 不覆盖真源）。
    key 不进日志；解析失败不阻塞 spawn，子进程如实报错。

    Egress 凭据注入代理（Hermes 借鉴清单第 11 件）：注入收尾经 egress_proxy.
    protect_agent_env 把真 key 别名换成**不透明代理 token**、base 换成宿主侧注入
    代理路由——agent 侧 env/上下文/日志零真 key，真 key 只在代理出网时注入上游。
    EGRESS_PROXY_ENABLED=0 显式回退旧行为（应急）；意外失败也 fail-closed 清真
    key，绝不放真 key 出宿主。"""
    key = ""  # fail-closed 兜底扫描用（首段 try 失败时也有定义）
    try:
        from utils.llm_config import resolve_llm_config

        cfg = resolve_llm_config(include_mimo_overrides=False)
        key = (cfg.get("api_key") or "").strip()
        base = (cfg.get("base_url") or "").strip()
        model = (cfg.get("model") or "").strip()
        if key:
            for alias in ("OPENAI_API_KEY", "XIAOMI_API_KEY",
                          "XIAOMI_TOKEN_PLAN_CN_API_KEY", "MIMO_API_KEY",
                          "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"):
                env.setdefault(alias, key)
        if base:
            env.setdefault("OPENAI_API_BASE", base)
            # 契约别名（utils/llm_config.resolve_agent_llm_config 注入口）：agent 引擎
            # 只读 OPENAI_BASE_URL——缺此行=引擎回落静态真源（真上游）却持代理 token
            # → 401 Invalid API Key（借鉴清单第 11 件真跑暴露的第三处缺口）。
            # egress 收口时本别名非空会被重写为代理路由，语义同组。
            env.setdefault("OPENAI_BASE_URL", base)
            env.setdefault("XIAOMI_BASE_URL", base)
            # Anthropic 口：小米官方 /anthropic 面（去掉 /v1 后缀挂 /anthropic）
            env.setdefault("ANTHROPIC_BASE_URL", base.rstrip("/").removesuffix("/v1") + "/anthropic")
        if model:
            env.setdefault("OPENAI_MODEL", model)
            env.setdefault("ANTHROPIC_MODEL", model)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[ACP] unified llm env inject skipped: {e}")
    try:
        want = ("XIAOMI_API_KEY", "XIAOMI_BASE_URL", "GEMINI_API_KEY", "GOOGLE_API_KEY")
        found = {}
        with open(os.path.join(_USER_HOME, ".hermes", ".env")) as f:
            for line in f:
                line = line.strip()
                for k in want:
                    if line.startswith(k + "="):
                        found[k] = line.split("=", 1)[1].strip().strip('"').strip("'")
        for k, v in found.items():
            if v:
                env.setdefault(k, v)
    except Exception as e:  # noqa: BLE001 — 凭据加载失败不阻塞 spawn，子进程如实报错
        logger.warning(f"[ACP] cred env inject skipped: {e}")
    # Egress 凭据注入代理收尾：真 key 别名→不透明 token、base→代理路由；
    # 兜底扫描保证零真 key 出宿主（任何意外失败都 fail-closed）。
    try:
        import egress_proxy as _eg
        _eg.protect_agent_env(env, actor=actor or "acp-spawn")
    except Exception as e:  # noqa: BLE001 — fail-closed：清真 key，绝不放行
        logger.error(f"[ACP] egress provision failed ({type(e).__name__}) — scrubbing real keys")
        for _k in list(env):
            if env.get(_k) and key and env[_k] == key:
                env[_k] = ""
    return env


# 配置文件型 provider 渲染（2026-11-24 统一配置收尾）：qwen/interpreter/dsh 的
# provider 地址在各自配置文件里——启动前按中央配置（设置页真源）重写，
# 只在值变化时落盘（不空转磨损）；key 全走 envKey 间接引用，文件永不含密钥。
def _provision_config_files(agent_id: str) -> None:
    try:
        from utils.llm_config import resolve_llm_config

        base = (resolve_llm_config(include_mimo_overrides=False).get("base_url") or "").strip()
        if not base:
            return
        # Egress 凭据注入代理（借鉴清单第 11 件）：配置文件型 CLI（qwen/interpreter/
        # dsh）的 baseUrl 渲染成代理路由（envKey 引用的 env 值=不透明 token，两者同
        # 一绑定才能对上）——agent 只持 token，真 key 由宿主侧代理出网时注入。
        # 代理不可用时保留渲染继续（fail-closed 由 env 注入层保证 token 化），
        # agent 侧会如实报 auth 错，绝不静默假成功。
        try:
            import egress_proxy as _eg
            if _eg.enabled():
                base = _eg.route_url_for("LLM_API_KEY", base, actor=f"acp:{agent_id}")
        except Exception as _eg_err:  # noqa: BLE001
            logger.error(f"[ACP] egress config provision failed: {_eg_err}")
        if agent_id == "qwen":
            import json

            p = os.path.join(_USER_HOME, ".qwen", "settings.json")
            if not os.path.exists(p):
                return
            data = json.load(open(p))
            changed = False
            for provs in (data.get("modelProviders") or {}).values():
                for entry in provs if isinstance(provs, list) else []:
                    if entry.get("envKey") == "XIAOMI_API_KEY" and entry.get("baseUrl") != base:
                        entry["baseUrl"] = base
                        changed = True
            if changed:
                json.dump(data, open(p, "w"), indent=2, ensure_ascii=False)
        elif agent_id == "interpreter":
            p = os.path.join(_USER_HOME, ".openinterpreter", "config.toml")
            if not os.path.exists(p):
                return
            txt = open(p).read()
            new = re.sub(r'(?m)^(base_url\s*=\s*)"[^"]*"', rf'\g<1>"{base}"', txt)
            if new != txt:
                open(p, "w").write(new)
        elif agent_id == "deepseek-harness":
            p = os.path.join(_USER_HOME, ".dsh", "profiles", "acp", "cordis.patch.yml")
            if not os.path.exists(p):
                return
            txt = open(p).read()
            new = re.sub(r"(?m)^(\s*baseURL:\s*)\S+", rf"\g<1>{base}", txt)
            if new != txt:
                open(p, "w").write(new)
    except Exception as e:  # noqa: BLE001 — 渲染失败不阻塞 spawn，agent 用旧配置如实跑
        logger.warning(f"[ACP] config file provision skipped for {agent_id}: {e}")


# 路由级大脑 env 推导（2026-11-21 copilot 原生 ACP 换装）：值含密钥，不能进
# route["env"] 静态字典（不硬编码、不落 git）——按 brain_env 标记运行时从已注入
# 凭据推导，语义与 cli_acp._profile_env copilot 分支（官方 BYOK）一致。
def _apply_brain_env(route: dict, env: dict, actor: str = "") -> dict:
    if route.get("brain_env") == "copilot":
        # copilot 官方 BYOK（docs.github.com use-byok-models）：COPILOT_PROVIDER_*，
        # GitHub 认证可选（copilot help acp：自有 model provider 即可开 session）
        key = env.get("XIAOMI_API_KEY", "")
        if key:
            env.setdefault("COPILOT_PROVIDER_BASE_URL",
                           env.get("XIAOMI_BASE_URL", "https://token-plan-cn.xiaomimimo.com/v1"))
            env.setdefault("COPILOT_PROVIDER_API_KEY", key)
            env.setdefault("COPILOT_PROVIDER_TYPE", "openai")
            env.setdefault("COPILOT_MODEL",
                           os.environ.get("CLI_ACP_COPILOT_MODEL", "mimo-v2.6-pro"))
    elif route.get("brain_env") == "gemini":
        # gemini 只讲 Gemini 协议（bundle 0 处 chat/completions；mimo /v1beta 404）
        # → mimo 脑经 gemini-gw（litellm proxy 的 /v1beta Google 线格式面，google_genai
        # adapter 翻译到 OpenAI 兼容 mimo）。gateway 鉴权 master_key=XIAOMI_API_KEY
        # （gemini 默认 x-goog-api-key 头正好对上 litellm 的 google_ai_studio 头）。
        env.setdefault("GOOGLE_GEMINI_BASE_URL",
                       os.environ.get("GEMINI_GW_URL", "http://127.0.0.1:4210"))
        if env.get("XIAOMI_API_KEY"):
            env.setdefault("GEMINI_API_KEY", env["XIAOMI_API_KEY"])
        # Egress 凭据注入代理（借鉴清单第 11 件）：gemini 口也 token 化——
        # GEMINI_API_KEY/GOOGLE_API_KEY=不透明 token，GOOGLE_GEMINI_BASE_URL=代理
        # 路由（上游=gemini-gw）；代理出网时把 token 换成真 key 打 gw 的 master_key
        # 鉴权（gw 本身宿主侧持真 key，属宿主侧网关）。agent 侧零真 key 不变。
        try:
            import egress_proxy as _eg
            if _eg.enabled():
                _eg.provision_group(
                    env, ("GEMINI_API_KEY", "GOOGLE_API_KEY"), ("GOOGLE_GEMINI_BASE_URL",),
                    upstream=_eg.gw_upstream(), cred_name="XIAOMI_API_KEY",
                    actor=actor or "acp-spawn")
        except Exception as _eg_err:  # noqa: BLE001 — fail-closed：清 gemini 口真 key
            logger.error(f"[ACP] gemini egress provision failed: {_eg_err}")
            for _k in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
                if env.get(_k) and env[_k] == env.get("XIAOMI_API_KEY"):
                    env[_k] = ""
    return env


# JWT配置
_OPSOUL_ENV = {}
_env_path = f"{_OPENSOUL_ROOT}/.env"
try:
    with open(_env_path) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                _OPSOUL_ENV[k.strip()] = v.strip().strip('"').strip("'")
except FileNotFoundError:
    pass

JWT_SECRET = os.getenv("JWT_SECRET", _OPSOUL_ENV.get("JWT_SECRET", "openmate-jwt-secret"))
JWT_ALGORITHM = "HS256"

# Agent路由配置：agent_id → subprocess命令
# soulmate/default用sys.executable（proxy自身解释器=依赖齐全的venv python）：
# 裸"python"在systemd环境下解析到系统python3.14（无aiohttp等依赖）→ agent子进程import即死
AGENT_ROUTES = {
    # 原生 ACP（各自独立的大脑）
    "soulmate":  {"cmd": [sys.executable, "-m", "agent.start", "--stdio"], "cwd": _ACPPROXY_DIR},
    "hermes":    {"cmd": ["hermes", "acp"], "cwd": _USER_HOME, "transport": "pty"},
    "mimo":  {"cmd": ["mimo", "acp"], "cwd": _USER_HOME},
    "opencode":  {"cmd": ["opencode", "acp"], "cwd": _USER_HOME},
    # 自研适配器（ollama 无生态桥，已实测可用）。
    # 概念归位（2026-11-20 用户拍板）：ollama=模型运行框架，本路由=其上裸模型直聊，
    # kind=model-direct——不进会话树（终版：撤入口不是分组）；路由保留，能力不删。
    "ollama":    {"cmd": [sys.executable, "-m", "agent.ollama_acp"], "cwd": _ACPPROXY_DIR,
                  "kind": "model-direct"},
    # 一次性 CLI agent 的 ACP 接入（2026-11-21 换装：qwen/gemini/copilot 原生
    # 自带 ACP——qwen/gemini --help 实锤 --acp，copilot help acp 官方口径——从
    # agent.cli_acp 批跑桥换 stdio 直连，批跑桥先天病（流式单段、无会话历史、
    # session/cancel -32601、TUI 污染）随换装根治；失败（缺凭据/报错）如实回
    # JSON-RPC error，不假成功。aider 无 ACP → 保留批跑桥（桥仅此一家）；
    # interpreter 已 Rust 重写换原生 acp（见下方路由注释））
    "aider":       {"cmd": [sys.executable, "-m", "agent.cli_acp", "aider"], "cwd": _ACPPROXY_DIR, "probe_timeout": 15},
    # qwen 原生 ACP stdio：大脑挂 ~/.qwen/settings.json 的 xiaomi-mimo provider
    # （envKey=XIAOMI_API_KEY，_inject_cred_env 随子进程注入；settings 默认
    # model=mimo-v2.6-pro）。真测（native-acp-probe-20261121）：session/new 回
    # models.currentModelId=mimo-v2.6-pro(openai)，流式多 chunk、多轮带历史
    "qwen":        {"cmd": ["qwen", "--acp"], "cwd": _USER_HOME, "probe_timeout": 30},
    # gemini 原生 ACP stdio：gemini-cli 只讲 Gemini 协议（连 GOOGLE_GEMINI_BASE_URL
    # 的 gateway auth 都钉 protocol:"google"；mimo /v1beta 实测 404）→ mimo 脑经
    # gemini-gw（agent/gemini_gw.py：litellm /v1beta Google 线格式面 → OpenAI 兼容
    # mimo 翻译层，systemd --user gemini-gw，凭据 XIAOMI_API_KEY 零硬编码）。
    # brain_env=gemini 注入 GOOGLE_GEMINI_BASE_URL+GEMINI_API_KEY；--model 钉
    # mimo-v2.6-pro（gateway model_list 主映射）
    "gemini":      {"cmd": ["gemini", "--acp", "--model", "mimo-v2.6-pro"],
                    "cwd": _USER_HOME, "brain_env": "gemini", "probe_timeout": 30},
    # copilot 原生 ACP stdio：大脑走官方 BYOK COPILOT_PROVIDER_*（brain_env 标记
    # 运行时推导，凭据取 XIAOMI_API_KEY，GitHub 认证可选）。真测：session/new 回
    # models.currentModelId=mimo-v2.6-pro
    "copilot":     {"cmd": ["copilot", "--acp"], "cwd": _USER_HOME, "brain_env": "copilot", "probe_timeout": 30},
    # interpreter：open-interpreter 已 Rust 重写（Codex fork；2026-11-21 用户纠偏，
    # 旧 PyPI Python 0.4.3 血统的"无 ACP"结论作废）——`interpreter acp` 原生 stdio
    # （openinterpreter.com/docs/terminal/acp 官方口径）。大脑按铁律接 mimo：Codex 系
    # ~/.openinterpreter/config.toml model_providers（env_key=XIAOMI_API_KEY，
    # _inject_cred_env 随子进程注入），真测 models.currentModelId=mimo-v2.6-pro。
    # agent.oi_acp 薄桥只丢 codex-acp 的 end-of-message 复读块（消息全文复读导致
    # "42"→"4242"，openinterpreter#1926 同款，配置压不住），其余零改动透传；
    # 桥随子进程死亡退出，respawn+session/load 自愈在 ws_acp 层闭环。
    # 旧 Python 版保留回退：~/.local/bin/interpreter-py-0.4.3-legacy（uv tool 原装）
    "interpreter": {"cmd": [sys.executable, "-m", "agent.oi_acp"], "cwd": _ACPPROXY_DIR,
                    "probe_timeout": 30},
    # DeepSeek 真货（2026-11-20 换装）：DeepSeek Harness（dsh，npm @deepseek-ai/dsh）
    # `dsh --profile acp` 原生 ACP stdio。agent.dsh_acp 薄桥只翻译 session/load →
    # session/resume（dsh 无 load），其余零改动透传；provider=xiaomi-mimo（mimo 兼容
    # 端点，~/.dsh/profiles/acp/cordis.patch.yml，凭据走 XIAOMI_API_KEY env 引用）。
    # 独立 id 不冒名：真 Harness 只叫 deepseek-harness。
    "deepseek-harness": {"cmd": [sys.executable, "-m", "agent.dsh_acp"], "cwd": _USER_HOME,
                         "env": {"PYTHONPATH": _ACPPROXY_DIR}, "probe_timeout": 30},
    # 旧 ollama 路径改名明示（原"deepseek"冒名条目，2026-11-20 下架该 id）：
    # 本路由=本地 ollama 的 deepseek-r1:1.5b 蒸馏模型，不是 DeepSeek 官方产品，
    # id 必须自曝家门（deepseek-ollama），与 deepseek-harness 两不相认。
    # 概念归位（2026-11-20 用户拍板）：裸模型直聊 kind=model-direct——不进会话树
    # （终版：撤入口不是分组）；路由保留，能力不删（ws 仍可 session/new）。
    "deepseek-ollama": {"cmd": [sys.executable, "-m", "agent.ollama_acp"], "cwd": _ACPPROXY_DIR,
                        "env": {"OLLAMA_MODEL": "deepseek-r1:1.5b"}, "probe_timeout": 15,
                        "kind": "model-direct"},
    # 生态标准 ACP 桥包（AionUi 同款姿势：不逐一自写，用官方/社区桥）
    "codex":       {"cmd": ["npx", "-y", "@zed-industries/codex-acp@0.16.0"], "cwd": _USER_HOME, "probe_timeout": 30},
    # pi-acp 桥：pi 命令必须钉死绝对路径——/home/climbing/node_modules/.bin/pi 是
    # 旧 @mariozechner 分支（2026-04 遗留），npm 式 PATH 前插会让 pi-acp 优先捡到它，
    # 其断裂依赖 cli-highlight（chalk_1.default TypeError）令 pi 子进程启动即崩
    # （session/new → "Cannot call write after a stream was destroyed"，2026-11-20 真测）。
    "pi":          {"cmd": ["npx", "-y", "pi-acp@0.0.34"], "cwd": _USER_HOME, "probe_timeout": 30,
                    "env": {"PI_ACP_PI_COMMAND": os.path.join(_USER_HOME, ".npm-global", "bin", "pi")}},
    "claude-code": {"cmd": ["npx", "-y", "@agentclientprotocol/claude-agent-acp@0.89.1"], "cwd": _USER_HOME, "probe_timeout": 30},
    # OpenClaw：自带ACP桥到其Gateway（探测/使用需gateway在线）
    "openclaw":  {"cmd": ["openclaw", "acp"], "cwd": _USER_HOME},
}

# 默认路由
DEFAULT_ROUTE = {"cmd": [sys.executable, "-m", "agent.start", "--stdio"], "cwd": _ACPPROXY_DIR}


_OPSOUL_DB = str(Path.home() / "opensoul" / "data" / "opensoul.db")


def _load_agent_binding(user_id: str) -> dict | None:
    """读 opensoul 的用户↔agent 绑定（跨进程 SQLite 只读，同源单一真源）。

    返回 None=未绑定（自由选择）；读失败放行并告警（主闸在 opensoul，本处为第二道门）。
    """
    try:
        conn = sqlite3.connect(_OPSOUL_DB, timeout=3)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT * FROM user_agent_bindings WHERE user_id = ?", (user_id,)
            ).fetchone()
            role_row = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
        finally:
            conn.close()
        if row is None:
            return None
        d = dict(row)
        d["_admin"] = bool(role_row and role_row["role"] == "admin")
        return d
    except Exception as bind_err:
        logger.warning(f"[ACP] 绑定表读取失败（放行，主闸在 opensoul）: {bind_err}")
        return None


def decode_token_ex(token: str) -> tuple[str | None, str | None]:
    """解码 token → (user_id, 失败码)。失败码 AUTH_TOKEN_EXPIRED/AUTH_TOKEN_INVALID
    供错误归一回包（友好文案+结构化 code），JWT 报错原文只留服务端日志，禁甩给用户。"""
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        uid = payload.get("sub") or payload.get("user_id")
        if uid:
            try:
                return str(UUID(uid)), None
            except ValueError:
                return uid, None
        return None, "AUTH_TOKEN_INVALID"
    except jwt.ExpiredSignatureError:
        logger.warning("[ACP] Token expired")
        return None, "AUTH_TOKEN_EXPIRED"
    except jwt.InvalidTokenError as e:
        logger.warning(f"[ACP] Invalid token: {e}")
        return None, "AUTH_TOKEN_INVALID"


def decode_token(token: str) -> str | None:
    return decode_token_ex(token)[0]


async def _send_acp(ws: WebSocket, data: dict):
    # 投递有界（2026-12-01）：半死 WS 的 send 会无限阻塞，必须超时摘窗
    await asyncio.wait_for(ws.send_text(json.dumps(data, ensure_ascii=False)),
                           timeout=_WINDOW_SEND_TIMEOUT)


# 观察窗投递超时（秒）：send 无限阻塞（TCP 反压/半死客户端）会拖死输出泵→
# stdout 无人排空→子进程写满冻结，与"超长单行杀泵"同类的会话冻结向量。
_WINDOW_SEND_TIMEOUT = 30.0


def _feed_line_buf(buf: bytes, chunk: bytes) -> tuple[list[bytes], bytes]:
    """无行长上限的行装配（2026-12-01 根修"超长单行杀泵→会话冻结"）。

    病灶（om-fd944f94e00b 实证 2h 卡死）：非 pty 路径用 readline() 读子进程
    stdout，单行超过 StreamReader 限制即抛 ValueError，被泵外层 except 静默
    吞掉后输出泵整个退出——此后无人排空 stdout，子进程写阻塞在
    sock_alloc_send_pskb，整会话无响应且 reattach 也救不回。

    修法：字节面切行（b'\\n'），行随到随切、残片续传，任意行长安全；
    UTF-8 多字节字符跨 chunk 不撕裂（整行才 decode）。返回 (完整行, 残片)。"""
    buf = buf + chunk
    out: list[bytes] = []
    while b"\n" in buf:
        line, buf = buf.split(b"\n", 1)
        out.append(line)
    return out, buf


def _extract_acp_session_id(parsed: dict, session_new_id) -> str | None:
    """从session/new的JSON-RPC响应中提取ACP sessionId

    子进程崩溃重启后proxy需重放session/load恢复会话连续性（遗留#1闭环），
    前提是知道当前ACP sessionId——它只出现在session/new响应里，
    proxy做纯透传时不解析，此处集中捕获。"""
    if session_new_id is None or parsed.get("id") != session_new_id:
        return None
    result = parsed.get("result")
    if not isinstance(result, dict):
        return None
    return result.get("sessionId") or result.get("session_id") or None


# 内容类 session/update 帧（"铁律：查看/打开会话=纯只读历史，绝不触发生成"，
# 2026-11-21 用户报障）：opencode 等 agent 的 session/load 恢复会把上一回合
# user/thought/message/tool 帧原样重发（实证：t=2.29s 一字不差回放"16"）——
# 无在途 prompt 时这些帧=历史回放不是生成，绝不投递观察窗（否则用户"查看
# 历史又看见它回一遍"）。chrome 类（available_commands_update 等）不受限。
_ECHO_CONTENT_UPDATES = {
    "agent_message_chunk", "agent_message",
    "agent_thought_chunk", "agent_thought",
    "user_message_chunk",
    "tool_call", "tool_call_update",
}


def _is_echo_content_update(parsed) -> bool:
    if not isinstance(parsed, dict) or parsed.get("method") != "session/update":
        return False
    update = (parsed.get("params") or {}).get("update") or {}
    su = str(update.get("sessionUpdate") or update.get("session_update") or "")
    return su in _ECHO_CONTENT_UPDATES


_SOUL_API = "http://127.0.0.1:8090"


async def _fetch_stored_assistant(sid: str, token: str) -> list[tuple]:
    """读回该会话已落库 assistant 回复 [(epoch_ts, content)]（升序）。

    铁律①（2026-11-21 用户口径）："agent 已答过但客户端没收到的帧，补投已有回复
    而不是重新 prompt"——死亡重放对账面。读失败返回 []（降级=照旧重放，不阻断）。"""
    if not sid or not token:
        return []

    def _get():
        req = urllib.request.Request(
            f"{_SOUL_API}/api/sessions/{urllib.parse.quote(sid)}/messages",
            headers={"Authorization": f"Bearer {token}"})
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read())

    try:
        body = await asyncio.to_thread(_get)
    except Exception as e:  # noqa: BLE001 — 对账面失败不阻断重放
        logger.debug(f"[ACP] 补投对账读库失败（降级照旧重放）: {e}")
        return []
    out: list[tuple] = []
    for m in (body.get("messages") or []):
        if m.get("role") != "assistant":
            continue
        ts_raw = m.get("timestamp")
        try:
            tsv = (datetime.fromisoformat(str(ts_raw).replace("Z", "+00:00")).timestamp()
                   if ts_raw else 0.0)
        except Exception:
            tsv = 0.0
        out.append((tsv, str(m.get("content") or "")))
    out.sort(key=lambda x: x[0])
    return out


class _StdinDead(Exception):
    """子进程写管道死亡信号：帧已抢救进防丢账本，主循环必须走 respawn 重放，
    绝不能误判成 WS 摘除（旧代码兜底 except 吞掉写异常 → t1 正常结束 →
    被当成"页面切走"直接 break → 客户端挂死等响应，deep-test degrade 240s 实证）。"""


class _InflightLedger:
    """客户端→子进程写路径防丢帧账本（2026-11-21 根修"死亡缝隙约300ms丢帧"）。

    病灶（deepseek-harness 路实证并移交）：子进程死亡→respawn 窗口内写入的帧
    死在旧管道里静默丢失（written-but-unanswered）；写失败的帧还被 ws_to_stdin
    兜底 except 直接吞掉。dsh_acp 桥已用在途对账闭环，本账本把同款语义落到
    ws_acp 写路径真源（全部路由/CLI agent 受益）：

    - 请求帧（带 id）：写前记账，收到同 id 纯应答（result/error 且无 method）销账；
      子进程死亡时未销账帧按原序重放给新子进程（消费与否不可知也重放，
      已应答帧按 id 销账去重——dsh_acp._outstanding 同款语义）。
    - 通知帧（无 id）：写入成功即销账；写失败/被取消留账本随重放。
    - agent→客户端请求（带 method 的帧）与客户端请求是两个 id 命名空间，
      绝不能互相销账——销账只认纯应答帧。
    """

    def __init__(self) -> None:
        self._seq = 0
        self._frames: dict[int, dict] = {}  # seq → {"id": rid|None, "raw": str}（插入序=发送序）
        self._by_id: dict = {}              # id → seq（销账定位；id 可 int/str）

    def record(self, rid, raw: str) -> int:
        """写前记账。返回 seq（通知帧写成功后用 drop 销账）。"""
        self._seq += 1
        self._frames[self._seq] = {"id": rid, "raw": raw, "ts": time.time()}
        if rid is not None:
            self._by_id[rid] = self._seq
        return self._seq

    def drop(self, seq: int) -> None:
        e = self._frames.pop(seq, None)
        if e and e.get("id") is not None and self._by_id.get(e["id"]) == seq:
            self._by_id.pop(e["id"], None)

    def ack(self, parsed: dict) -> None:
        """纯应答帧销账。带 method 的帧（agent→客户端请求）绝不销账。"""
        rid = parsed.get("id")
        if rid is None or "method" in parsed:
            return
        if "result" not in parsed and "error" not in parsed:
            return
        seq = self._by_id.pop(rid, None)
        if seq is not None:
            self._frames.pop(seq, None)

    def replay_raws(self) -> list[str]:
        """死亡重放集：全部未销账帧按发送原序。"""
        return [e["raw"] for e in self._frames.values()]

    def replay_items(self) -> list[tuple]:
        """死亡重放集（带对账信息）：[(id, raw, ts)] 按发送原序——
        补投已有回复（铁律①）用 id+ts 对账落库面，不再盲目重 prompt。"""
        return [(e.get("id"), e["raw"], e.get("ts") or 0.0)
                for e in self._frames.values()]

    def settle_replayed_notifications(self) -> None:
        """重放投递成功后清理通知帧（已重投，继续挂账只会在下次死亡时二次重放）；
        请求帧留账等新子进程应答。"""
        for seq in [s for s, e in self._frames.items() if e.get("id") is None]:
            self._frames.pop(seq, None)

    def __len__(self) -> int:
        return len(self._frames)


# ───会话级常驻子进程注册表（2026-10-09 观察窗解耦）───
# 语义：生成任务归系统生命周期，页面只是观察窗。WS断开=摘除观察窗，子进程
# 继续在后台生成并落库；新WS连同一会话=接回观察窗，流式继续。系统没退出
# 就不中断会话；空闲静默超时才由回收器兜底（生成中的任务持续有输出，不会误杀）。
_LIVE: dict[str, dict] = {}
_DETACH_TTL = 30 * 60  # 观察窗摘除后，输出静默超过30分钟才回收


async def _reap_detached(reg_key: str, entry: dict) -> None:
    """兜底回收：已摘窗且输出静默超TTL的子进程才结束；仍在流动则顺延。"""
    await asyncio.sleep(_DETACH_TTL)
    try:
        proc = entry.get("proc")
        if entry.get("subs") or proc is None or proc.returncode is not None:
            return  # 已接回观察窗 / 已自然结束
        if time.time() - float(entry.get("last") or 0) < _DETACH_TTL:
            asyncio.create_task(_reap_detached(reg_key, entry))  # 仍在输出，顺延检查
            return
        logger.info(f"[ACP] reap idle detached subprocess pid={proc.pid} key={reg_key}")
        proc.terminate()
        # 会话真正终结才收口 relay（观察窗早已摘除但后台回合可能仍在记账）
        _tr = entry.get("traj_relay")
        if _tr is not None:
            try:
                asyncio.create_task(_tr.close())
            except Exception:
                pass
    except Exception as e:
        logger.debug(f"[ACP] reap failed (非致命): {e}")


async def ws_acp_endpoint(client_ws: WebSocket):
    """//ws/acp WebSocket入口 — ACP JSON-RPC 2.0多Agent路由

    流程（ACP v1.0）：
    1. JWT鉴权
    2. 等待 initialize + session/new 消息提取agent_id
    3. 启动对应agent的stdio子进程
    4. 双向透传：WebSocket ↔ subprocess stdin/stdout
    """
    await client_ws.accept()

    token = client_ws.query_params.get("token", "")
    if not token:
        # 错误归一：友好文案 + 结构化 code，禁甩鉴权库原文
        await _send_acp(client_ws, {"jsonrpc": "2.0", "id": None, "error": {
            "code": -32600, "message": "缺少认证令牌，请先登录",
            "data": {"code": "AUTH_TOKEN_MISSING"}}})
        await client_ws.close()
        return

    user_id, fail_code = decode_token_ex(token)
    if not user_id:
        await _send_acp(client_ws, {"jsonrpc": "2.0", "id": None, "error": {
            "code": -32600,
            "message": "登录已过期，请重新登录" if fail_code == "AUTH_TOKEN_EXPIRED" else "登录状态无效，请重新登录",
            "data": {"code": fail_code or "AUTH_TOKEN_INVALID"}}})
        await client_ws.close()
        return

    logger.info(f"[ACP] user {user_id} connected")

    # 收集客户端消息，等newSession来确定agent_id
    init_msg = None
    session_msg = None
    agent_id = None
    route = None

    # 先等initialize
    try:
        init_msg = await asyncio.wait_for(client_ws.receive_json(), timeout=10)
    except Exception as e:
        logger.warning(f"[ACP] Failed to receive initialize: {e}")
        await client_ws.close()
        return

    if init_msg.get("method") != "initialize":
        await _send_acp(client_ws, {"jsonrpc": "2.0", "id": init_msg.get("id"), "error": {"code": -32600, "message": "First message must be initialize"}})
        await client_ws.close()
        return

    # 立即回复 initialize（代理响应，不含具体 agent 信息）
    await _send_acp(client_ws, {
        "jsonrpc": "2.0",
        "id": init_msg.get("id"),
        "result": {
            "protocolVersion": 1,
            "agentInfo": {"name": "openmate-proxy", "version": "0.1.0"},
            "agentCapabilities": {
                "promptCapabilities": {},
                "sessionCapabilities": {"fork": {}, "list": {}, "resume": {}}
            },
        }
    })
    logger.info(f"[ACP] initialize handshake OK for user {user_id}")

    # 初始化消息暂存，等session/new到了一起发
    buffered_msgs = [init_msg]
    
    # 等session/new（或newSession兼容旧前端）
    try:
        session_msg = await asyncio.wait_for(client_ws.receive_json(), timeout=30)
        buffered_msgs.append(session_msg)
    except Exception as e:
        logger.warning(f"[ACP] Failed to receive newSession: {e}")
        await client_ws.close()
        return

    # 提取agent_id
    params = session_msg.get("params", {})
    # 标签按真实 method 打（2026-10-22 修正：此前 load 也印"session/new raw"误导排查；
    # session/new 事件的既有 grep 照常命中）
    logger.info(f"[ACP] {session_msg.get('method') or 'session/new'} raw params: {json.dumps(params, ensure_ascii=False)[:200]}")
    # agent_id 必须显式声明（点击谁=建谁；默认值只许存在于前端入口，
    # 服务端绝不顶替身份——铁律"每个agent都应该是独立的"）
    meta = params.get("_meta") or {}
    agent_id = params.get("agent_id") or params.get("agentId") or meta.get("agent_id")

    # ── 绑定路由（Ekko 式"只能访问指定 profile"）：非 admin 只能用被分配的 agent ──
    if agent_id:
        # 2026-12-01 根修：跨进程 SQLite 同步读移出事件环（DB 锁等待会冻结整环）
        _bind = await asyncio.to_thread(_load_agent_binding, str(user_id))
        if _bind and not _bind.get("_admin") and _bind.get("agent_id") != agent_id:
            _bmsg = f"你的账号已分配 agent：{_bind['agent_id']}，如需更换请联系管理员"
            logger.warning(f"[ACP] 绑定拦截: user={user_id} agent={agent_id} 绑定={_bind['agent_id']}")
            await _send_acp(client_ws, {"jsonrpc": "2.0", "id": session_msg.get("id"), "error": {"code": -32600, "message": _bmsg}})
            await client_ws.close()
            return
    if not agent_id:
        logger.error(f"[ACP] {session_msg.get('method') or 'session/new'} 缺少 agent_id——拒绝创建，禁止默认顶替")
        await _send_acp(client_ws, {"jsonrpc": "2.0", "id": session_msg.get("id"), "error": {"code": -32602, "message": "session/new requires agent_id (no implicit default)"}})
        return
    route = AGENT_ROUTES.get(agent_id)
    if route is None:
        # 未知agent响亮报错，绝不冒名顶替另一个agent的大脑
        logger.error(f"[ACP] agent '{agent_id}' 未注册（无ACP路由）——拒绝创建会话")
        await _send_acp(client_ws, {"jsonrpc": "2.0", "id": session_msg.get("id"), "error": {"code": -32601, "message": f"agent '{agent_id}' 不支持ACP会话（未注册）"}})
        return
    logger.info(f"[ACP] user {user_id} → agent {agent_id} → {route['cmd']}")

    # 连接来源落账（本机/远程标识）：WS peer=这次连接的来源地址；已注册存量缺
    # 字段回填，已有记录不覆盖——重连后标识不丢（用户铁律）
    try:
        _peer = client_ws.client.host if client_ws.client else ""
        if _peer:
            await asyncio.to_thread(_record_agent_conn, agent_id, _peer)
    except Exception as e:
        logger.debug(f"[ACP] connection record failed (非致命): {e}")

    # ── 有界恢复拦截（Hermes max_resume_messages，2026-12-17）────────────
    # soulmate 存量会话 session/load 载入量超上限 → 4130 错误帧（含计数+范围），
    # 拒绝载入给明确提示而非卡死/半载；随后引导用户压缩（历史分段全留存）或
    # 分页回看。非 soulmate 路由 / 非本库存量会话零拦截零变化（fail-open：守卫
    # 自身异常只放行，绝不误伤会话流）。
    if (session_msg.get("method") or "") == "session/load" and agent_id == "soulmate":
        _gp = session_msg.get("params") or {}
        _gsid = str(_gp.get("sessionId") or _gp.get("session_id") or "")
        _guard = None
        if _gsid:
            try:
                from agent import session_resume

                _guard = await asyncio.to_thread(
                    session_resume.resume_guard_error, _OPSOUL_DB, _gsid
                )
            except Exception as _ge:
                logger.warning(f"[ACP] resume guard failed (fail-open): {_ge}")
        if _guard:
            logger.warning(
                f"[ACP] session/load refused by resume guard: sid={_gsid} "
                f"count={_guard['count']} limit={_guard['limit']}"
            )
            await _send_acp(client_ws, {
                "jsonrpc": "2.0",
                "id": session_msg.get("id"),
                "error": {
                    "code": _guard["code"],
                    "message": (
                        f"会话恢复被载入上限拒绝：{_guard['count']} 条消息 "
                        f"{_guard['scope']} 超过上限 {_guard['limit']}。"
                        "请先在聊天页「压缩会话」（历史自动分段留存），或分页回看历史。"
                    ),
                    "data": _guard,
                },
            })
            await client_ws.close()
            return

    # session/new cwd 归一（2026-11-20 根修"UI新会话静默丢消息"）：mimo 等原生
    # agent 对 cwd:"/"直接 -32603 Internal error（2x2 矩阵实测：cwd 才是触发因，
    # _meta 无害），UI 硬编码 '/' 必炸 → acpSid 空 → 迁移/落库/发送全断且零报错。
    # 代理层统一归一（一条真源适配，所有客户端受益）：cwd 缺失/根/不存在 → route
    # cwd（能力是数据：route.cwd=该 agent 真实工作目录）；显式合法目录原样透传。
    _sparams = session_msg.get("params") if isinstance(session_msg, dict) else None
    if isinstance(_sparams, dict):
        _cwd = str(_sparams.get("cwd") or "")
        if not _cwd or _cwd == "/" or not os.path.isdir(_cwd):
            _sparams["cwd"] = route.get("cwd", _USER_HOME)
            logger.info(f"[ACP] cwd 归一 → {_sparams['cwd']!r}（原值={_cwd!r} 缺失/根/不存在）")
        # load 补齐 mcpServers（mimo 等 session/load schema 与 new 同=要 cwd+
        # mcpServers，缺则 -32602 → UI 切回重连弹可见报错；未知字段忽略，无害）
        if "mcpServers" not in _sparams:
            _sparams["mcpServers"] = []

    # ACP sessionId捕获 + 重启重放过滤（子进程重启session/load恢复用）
    session_new_id = session_msg.get("id")
    acp_state: dict = {"acp_sid": None}
    # session/load 续用路径的 acp_sid 捕获（2026-11-20 根修"切页回来消息消失"）：
    # _extract_acp_session_id 只认 session/new 响应，load 路径 acp_sid 恒 None →
    # relay 记账 observe 的 sid 空直接 return → 切回重连后新消息零落库（pi 早发、
    # hermes 复发的病灶类）。load 的入参 session_id 本来就是 ACP sid，直接补记。
    if (session_msg.get("method") or "") == "session/load":
        _load_sid = str((session_msg.get("params") or {}).get("session_id") or "")
        if _load_sid:
            acp_state["acp_sid"] = _load_sid
            logger.info(f"[ACP] session/load acp_sid 捕获 → {_load_sid}")
    extra_filter_ids: set = set()  # 重放initialize的响应id，不透传给客户端

    # relay轨迹观察者（04:20轮遗留#4销账）：非soulmate引擎（hermes/openclaw/
    # opencode/mimo等外部进程）的回合由本层按消息流记账落trajectory——soulmate
    # 路由（agent.start --stdio，引擎内TrajectoryRecorder深记录）跳过防双记。
    # 只旁路观察，转发内容零改动；记账失败绝不阻塞会话流。
    # session收口recorder（04:20轮遗留#2销账：session.status不再恒running）：
    # 连接teardown时把trajectory session翻completed（soulmate路由也用——引擎内
    # 深记录只管span不管session生命周期）。与relay观察者共享同一实例。
    traj_recorder = None
    try:
        from agent.trajectory_recorder import TrajectoryRecorder

        traj_recorder = TrajectoryRecorder()
    except Exception as e:
        logger.warning(f"[ACP] trajectory recorder init failed (非致命): {e}")

    traj_relay = None
    if route["cmd"] != DEFAULT_ROUTE["cmd"]:
        try:
            from agent.relay_trajectory import RelayTrajectory

            traj_relay = RelayTrajectory(
                agent_id=agent_id,
                session_id_getter=lambda: acp_state.get("acp_sid"),
                recorder=traj_recorder,
            )
            logger.info(f"[ACP] relay trajectory observer on for agent '{agent_id}'")
        except Exception as e:
            logger.warning(f"[ACP] relay trajectory observer init failed (非致命): {e}")

    # 启动Agent子进程（Hermes需要用pty模式，因为hermes acp的asyncio不支持非TTY stdin）
    # 同一会话已有后台子进程 → 接回观察窗，不重复起进程（防双生成器）
    _key_client = ((session_msg or {}).get("params") or {}).get("_meta", {}).get("session_id") \
        or client_ws.query_params.get("sessionId") or ""
    reg_key = f"{agent_id}:{_key_client}" if _key_client else None
    entry = None
    if reg_key and (e := _LIVE.get(reg_key)) is not None and e["proc"].returncode is None:
        entry = e
    reattached = entry is not None
    proc = None
    use_pty = route.get("transport") == "pty"  # 传输=配置（能力是数据不是代码）
    master_fd = None
    if reattached:
        proc = entry["proc"]
        use_pty = entry["use_pty"]
        master_fd = entry.get("master_fd")
        # 回合观察者随会话不随观察窗（2026-11-21 根修①"断tab回复丢"）：
        # 复用会话级 traj_relay，turn 状态跨观察窗连续，回复落库不依赖客户端在线
        if entry.get("traj_relay") is not None:
            traj_relay = entry["traj_relay"]
        elif traj_relay is not None:
            entry["traj_relay"] = traj_relay
        # 在途 prompt 账本随会话共享（铁律"打开=只读"的判据：跨观察窗看同一只账）
        entry.setdefault("prompt_ids", set())
        # 单观察窗替换语义（2026-10-22 双通道清理）：同一会话新 WS=顶替旧观察窗，
        # 绝不并存——双观察窗把同一生成流各推一份，前端逐块交错双写（表格语法被
        # 搅烂、回复复读）。被顶替方以 close 4000 'superseded' 退场，客户端见 4000
        # 不重连（防顶替翻转）。
        for old_ws in list(entry["subs"] or ()):
            if old_ws is not client_ws:
                entry["subs"].discard(old_ws)
                try:
                    await old_ws.close(code=4000, reason="superseded")
                except Exception:
                    pass
        entry["subs"].add(client_ws)
        logger.info(f"[ACP] reattach: 会话已有后台子进程 (pid={proc.pid}), 接回观察窗")
    if not reattached:
        _provision_config_files(agent_id)  # 统一配置：配置文件跟随中央 provider 地址
    try:
        if reattached:
            logger.info(f"[ACP] reuse detached subprocess (pid={proc.pid})")
        elif use_pty:
            import pty, termios, tty as tty_mod
            master_fd, slave_fd = pty.openpty()
            # 禁用 echo 和行缓冲，防止输入被回显到 stdout
            attrs = termios.tcgetattr(slave_fd)
            attrs[3] &= ~termios.ECHO & ~termios.ICANON  # lflag: 关闭 ECHO 和 CANONICAL
            termios.tcsetattr(slave_fd, termios.TCSANOW, attrs)
            proc = await asyncio.create_subprocess_exec(
                *route["cmd"],
                stdin=slave_fd,
                stdout=slave_fd,
                stderr=slave_fd,
                cwd=route.get("cwd"),
            )
            os.close(slave_fd)  # 子进程已fork，关闭slave端
        else:
            # 传递进化引擎API地址给子进程
            # （P0修复2026-10-02：此处原有函数内"import os"，把os变成函数局部
            # 变量——pty分支（hermes）的os.close/os.write在其执行前引用即
            # UnboundLocalError"cannot access local variable 'os'"，hermes路由
            # 每次启动子进程必炸。os已由模块顶部import，删除局部import即可。）
            env = dict(os.environ)
            env["EVOLUTION_API_URL"] = "http://127.0.0.1:8092"
            _inject_cred_env(env, actor=f"acp:{agent_id}")  # gland 口径凭据（mimo 当大脑，2026-11-20）
            env.update(route.get("env") or {})  # 路由级 env（如 ollama 模型指定）
            _apply_brain_env(route, env, actor=f"acp:{agent_id}")  # 路由级大脑 env 推导（copilot BYOK 等）
            logger.info(f"[ACP] spawn env check for {agent_id}: "
                        f"PI_ACP_PI_COMMAND={env.get('PI_ACP_PI_COMMAND')} "
                        f"OLLAMA_MODEL={env.get('OLLAMA_MODEL')} "
                        f"XIAOMI_API_KEY={'set' if env.get('XIAOMI_API_KEY') else 'missing'} "
                        f"COPILOT_PROVIDER_API_KEY={'set' if env.get('COPILOT_PROVIDER_API_KEY') else 'missing'} "
                        f"GEMINI_API_KEY={'set' if env.get('GEMINI_API_KEY') else 'missing'}")
            # 归属盖章（2026-11-17）：把登录账号传给 agent 子进程——懒注册会话行时
            # 盖 user_id，杜绝"无主行"按写入端分裂记录（账号是唯一分区键）。
            env["SOULMATE_USER_ID"] = str(user_id)
            proc = await asyncio.create_subprocess_exec(
                *route["cmd"],
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=route.get("cwd"),
                env=env,
            )
            # 增大 readline 限制（某些 agent 输出超长单行，如 opencode）
            proc.stdout._limit = 1024 * 1024  # 1MB
        logger.info(f"[ACP] Started {agent_id} subprocess (pid={proc.pid}, pty={use_pty})")
    except Exception as e:
        logger.error(f"[ACP] Failed to start {agent_id}: {e}")
        # 子进程可能已spawn成功但后续步骤炸了（如P0 os遮蔽案例：create_*
        # 成功后os.close抛UnboundLocalError）——不清理会留孤儿进程占pty
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
            except Exception:
                pass
        await _send_acp(client_ws, {"jsonrpc": "2.0", "id": session_msg.get("id"), "error": {"code": -32603, "message": f"Agent {agent_id} unavailable: {e}"}})
        await client_ws.close()
        return

    if entry is None:
        entry = {"proc": proc, "use_pty": use_pty,
                 "master_fd": master_fd if use_pty else None,
                 "subs": {client_ws}, "last": time.time(), "keys": set(),
                 "traj_relay": traj_relay,
                 "prompt_ids": set()}  # 在途 session/prompt id（会话级：跨观察窗共享）
    if reg_key:
        entry["keys"].add(reg_key)
        _LIVE[reg_key] = entry
    keep_running = False

    # 写路径防丢帧账本（2026-11-21 根修死亡缝隙丢帧）：本连接所有客户端→子进程
    # 帧的在途对账（详见 _InflightLedger）。初始缓冲帧也入账——子进程若死在
    # session/new 应答之前，原 initialize/session/new 随重放补投，客户端照样拿到
    # 应答（acp_sid 未捕获时合成 session/load 重放自动跳过，两者不冲突）。
    ledger = _InflightLedger()

    # 转发所有缓冲消息到子进程（initialize + session/new）
    # 注意：子进程（ACP SDK）期望 initialize params 里有 protocolVersion
    try:
        for msg in buffered_msgs:
            if msg.get("method") == "initialize":
                msg.setdefault("params", {})["protocolVersion"] = 1
            # session/new|load 的 agent_id 是给proxy路由用的，子进程不认识，去掉
            if msg.get("method") in ("session/new", "session/load"):
                msg.setdefault("params", {}).pop("agent_id", None)
                msg.get("params", {}).pop("agentId", None)
                # 注入子进程需要的必填字段（cwd, mcpServers）——SDK 的 new/load
                # 参数模型都必填（load_session 签名 cwd,session_id,mcp_servers）
                p = msg["params"]
                if "cwd" not in p:
                    p["cwd"] = route.get("cwd", _USER_HOME)
                if "mcpServers" not in p:
                    p["mcpServers"] = []
                if msg.get("method") == "session/load":
                    # sessionId 别名镜像（同 ws_to_stdin 口径）
                    _sid_v = p.get("sessionId") or p.get("session_id") or ""
                    if _sid_v:
                        p["sessionId"] = _sid_v
                        p["session_id"] = _sid_v
            _msg = json.dumps(msg, ensure_ascii=False)
            ledger.record(msg.get("id"), _msg)  # 防丢账本：初始帧同样在途对账
            if use_pty:
                os.write(master_fd, (_msg + "\n").encode())
            else:
                proc.stdin.write((_msg + "\n").encode())
                await proc.stdin.drain()
    except Exception as e:
        logger.error(f"[ACP] Failed to forward initial messages: {e}")
        proc.terminate()
        await client_ws.close()
        return

    # 唤醒回合实时可见（dev-reports 11:11遗留#3跨进程推送）：本WS连接正连期间，
    # 由WakeupRelay把唤醒回合落库行（turn_origin=wakeup标记）补推给前端——唤醒
    # 回合在headless实例/对端proxy实例执行，_notify_client天然no-op。仅soulmate
    # 路由（agent_messages单一真源的agent）需要；acp_sid由_process_line捕获，
    # relay自带等待（session/new响应透传途中）。连接结束在最终清理cancel。
    relay_task = None
    if agent_id == "soulmate":
        try:
            from agent.wakeup_relay import WakeupRelay

            relay_task = asyncio.create_task(
                WakeupRelay(
                    session_id_getter=lambda: acp_state.get("acp_sid"),
                    send=lambda payload: _send_acp(client_ws, payload),
                ).run()
            )
        except Exception as e:
            logger.warning(f"[ACP] wakeup relay start failed (非致命): {e}")

    # 双向透传：WebSocket ↔ subprocess
    async def ws_to_stdin():
        """WebSocket → subprocess stdin"""
        try:
            while True:
                raw = await client_ws.receive_text()
                # 过滤心跳ping消息，不传给子进程
                if '"method":"ping"' in raw or '"method": "ping"' in raw:
                    continue
                # ⚡Reflex 事件源：用户动作/快捷键/窗口变化/Electron 上报即时捕获
                _reflex_observe("in", raw)
                logger.info(f"[{user_id}] ws_to_stdin: forwarding {len(raw)} chars")
                # session/new|load 统一补齐（2026-11-20：load 走本通道原文直转，
                # buffered 的补齐不覆盖——mimo 的 load schema 要 cwd+mcpServers，
                # 缺则 -32602。与 buffered_msgs 转发同一口径：去 agent_id+补必填）
                _m = None
                try:
                    _m = json.loads(raw)
                    if _m.get("method") in ("session/new", "session/load"):
                        _p = _m.setdefault("params", {})
                        _p.pop("agent_id", None)
                        _p.pop("agentId", None)
                        if "cwd" not in _p:
                            _p["cwd"] = route.get("cwd", _USER_HOME)
                        if "mcpServers" not in _p:
                            _p["mcpServers"] = []
                        if _m.get("method") == "session/load":
                            # sessionId 别名镜像（mimo 等 ACP 标准 LoadSessionParams
                            # = {sessionId: string}，客户端发 snake session_id 必 -32602）
                            _sid_v = _p.get("sessionId") or _p.get("session_id") or ""
                            if _sid_v:
                                _p["sessionId"] = _sid_v
                                _p["session_id"] = _sid_v
                        raw = json.dumps(_m, ensure_ascii=False)
                except (json.JSONDecodeError, ValueError):
                    pass
                # ── 有界恢复拦截（与 initial 路径同口径）：soulmate session/load
                # 载入超上限 → 4130 错误帧应答 + 跳过转发（连接保留，用户可压缩/
                # 分页回看后重试）。非 soulmate / 非本库存量会话零拦截。
                if (
                    isinstance(_m, dict)
                    and _m.get("method") == "session/load"
                    and agent_id == "soulmate"
                ):
                    _gp = _m.get("params") or {}
                    _gsid = str(_gp.get("sessionId") or _gp.get("session_id") or "")
                    _guard = None
                    if _gsid:
                        try:
                            from agent import session_resume

                            _guard = await asyncio.to_thread(
                                session_resume.resume_guard_error, _OPSOUL_DB, _gsid
                            )
                        except Exception as _ge:
                            logger.warning(
                                f"[ACP] resume guard failed (fail-open): {_ge}"
                            )
                    if _guard:
                        logger.warning(
                            f"[ACP] mid-session load refused by resume guard: "
                            f"sid={_gsid} count={_guard['count']} limit={_guard['limit']}"
                        )
                        await _send_acp(client_ws, {
                            "jsonrpc": "2.0",
                            "id": _m.get("id"),
                            "error": {
                                "code": _guard["code"],
                                "message": (
                                    f"会话恢复被载入上限拒绝：{_guard['count']} 条消息 "
                                    f"{_guard['scope']} 超过上限 {_guard['limit']}。"
                                    "请先在聊天页「压缩会话」，或分页回看历史。"
                                ),
                                "data": _guard,
                            },
                        })
                        continue
                if traj_relay is not None:
                    # relay轨迹观察（旁路，never-raise）：session/prompt=回合起点
                    try:
                        traj_relay.observe_client(json.loads(raw))
                    except (json.JSONDecodeError, ValueError):
                        pass
                # ── 防丢帧写路径（2026-11-21 根修死亡缝隙丢帧）──
                # 写前记账（消费与否不可知也保在途），写失败/被取消帧绝不静默丢：
                # 留账本随 respawn 重放；写管道死亡抛 _StdinDead 让主循环走重启
                # 重放（旧代码兜底 except 吞帧+误判 WS 摘除=挂死 240s 实证）。
                _rid = _m.get("id") if isinstance(_m, dict) else None
                _seq = ledger.record(_rid, raw)
                if (isinstance(_m, dict) and _m.get("method") == "session/prompt"
                        and _rid is not None):
                    # 在途回合账本（铁律"打开=只读"判据 + 三重对账）：prompt 上线即记，
                    # 同 id 纯应答（回合结束帧）销账——空账时内容类帧=历史回放不投递
                    entry.setdefault("prompt_ids", set()).add(_rid)
                try:
                    if use_pty:
                        os.write(master_fd, (raw + "\n").encode())
                    else:
                        proc.stdin.write((raw + "\n").encode())
                        await proc.stdin.drain()
                except asyncio.CancelledError:
                    # 重启环取消本泵：帧已收、写入与否不可知→留账本随重放
                    logger.warning(f"[ACP] ws_to_stdin 写路径被取消，帧入防丢账本待重放 id={_rid}")
                    raise
                except (BrokenPipeError, ConnectionResetError, OSError, ValueError) as e:
                    # 死亡缝隙：帧死在旧管道→留账本随重放，并报告子进程死亡
                    logger.warning(f"[ACP] 子进程写路径死亡，帧入防丢账本待重放 id={_rid}: {e!r}")
                    raise _StdinDead(str(e)) from e
                if _rid is None:
                    ledger.drop(_seq)  # 通知帧写入成功即销账（请求帧留账等应答）
        except _StdinDead:
            raise  # 写路径死亡必须传给主循环走 respawn 重放，不得吞掉
        except (WebSocketDisconnect, ConnectionError):
            pass
        except Exception as e:
            logger.info(f"[{user_id}] ws_to_stdin ERROR: {e}")
        finally:
            # 观察窗解耦（2026-10-09）：WS断开≠会话终止——绝不能在这里关子进程的
            # stdin/pty，agent收到EOF会立刻自杀（实测：断连瞬间进程退出、生成全丢）。
            # 子进程生命周期由 _LIVE 注册表 + _reap_detached 空闲兜底管理。
            pass

    # ANSI 转义码清理正则
    ansi_escape = re.compile(r'\x1b\[[0-9;]*[a-zA-Z]|\x1b\].*?\x07|\r')

    async def _process_line(msg: str, init_ids: set, agent_id: str, ws: WebSocket):
        """解析单行 JSON-RPC 消息并转发给客户端"""
        # 跳过非 JSON 行（某些 agent 的 banner/版本信息）
        try:
            parsed = json.loads(msg)
        except (json.JSONDecodeError, ValueError):
            logger.debug(f"[{agent_id}] skip non-JSON: {msg[:100]}")
            return
        # ⚡Reflex 事件源：工具返回/报错信号即时捕获（旁路零改动，never-raise）
        _reflex_observe("out", parsed)
        # 过滤 subprocess 的 initialize 响应（Proxy 已经回复过）
        if parsed.get("id") in init_ids and "result" in parsed:
            logger.debug(f"[{agent_id}] skip subprocess initialize response (id={parsed['id']})")
            init_ids.discard(parsed["id"])
            return
        # 捕获session/new响应中的ACP sessionId（一次性；子进程重启重放用）
        if acp_state["acp_sid"] is None:
            _sid = _extract_acp_session_id(parsed, session_new_id)
            if _sid:
                acp_state["acp_sid"] = _sid
                logger.info(f"[{agent_id}] captured ACP sessionId: {_sid}")
        # 记录并转发给客户端
        logger.info(f"[{agent_id}] → client: id={parsed.get('id')} method={parsed.get('method')} has_result={'result' in parsed}")
        # relay观察已上移到 _pump_line（会话级恰一次，2026-11-21 根修①）——
        # 此处曾按观察窗重复 observe_agent（多窗双记账），且无窗整个跳过。
        # send 有界（2026-12-01 根修）：半死观察窗 send 无限阻塞会拖死输出泵
        # → stdout 无人排空 → 子进程写满冻结；超时抛错由上层摘窗继续排空。
        await asyncio.wait_for(ws.send_text(msg), timeout=_WINDOW_SEND_TIMEOUT)

    async def _pump_line(msg: str, init_ids: set, agent_id: str, entry: dict):
        """输出泵单行处理：投递到当前观察窗（entry["ws"]）；窗不在只排空不投递。
        投递失败不断排空（管道不堵塞，后台生成不中断）。"""
        entry["last"] = time.time()
        try:
            _parsed = json.loads(msg)
        except (json.JSONDecodeError, ValueError):
            _parsed = None
        # 防丢账本销账：纯应答帧到达即销账（无观察窗的后台应答同样销账——
        # 否则已应答帧会在下次死亡时被误重放）
        if isinstance(_parsed, dict):
            try:
                ledger.ack(_parsed)
            except Exception as _fe:  # 帧级容错①：销账异常绝不杀泵
                logger.warning(f"[ACP] ledger.ack failed (泵继续): {_fe!r}")
            # 三重对账·回合结束帧销账：同 id 纯应答（stopReason 载于响应）=回合终
            _pid = _parsed.get("id")
            if (_pid is not None and "method" not in _parsed
                    and ("result" in _parsed or "error" in _parsed)):
                entry.get("prompt_ids", set()).discard(_pid)
        # 回合观察与观察窗解耦（2026-11-21 根修①"断tab回复丢"）：observe_agent
        # 曾挂在 _process_line（每观察窗一条、无窗早退整个跳过）→ tab 切走后
        # assistant 增量零观察、回合收口空文本、agent 回复不落库（user 落了回复丢）。
        # 现在每帧恰观察一次，落库只看会话（子进程）生命周期，不看客户端在不在线。
        if traj_relay is not None and isinstance(_parsed, dict):
            try:
                traj_relay.observe_agent(_parsed)
            except Exception as _fe:  # 帧级容错②：观察者异常绝不杀泵
                logger.warning(f"[ACP] observe_agent failed (泵继续): {_fe!r}")
        # 铁律：查看/打开会话=纯只读历史（2026-11-21 用户报障"打开又回复一遍"）：
        # 无在途 prompt（prompt_ids 空）时的内容类帧=agent 的 session/load 历史回放
        # （opencode 实证 t=2.29s 一字不差回放上轮 user/thought/message），不是生成
        # ——绝不投递观察窗。在途回合（prompt_ids 非空，含断tab中途回合的跨窗续流）
        # 照常流式投递；chrome 类（available_commands_update 等）不受限。
        if (isinstance(_parsed, dict) and not entry.get("prompt_ids")
                and _is_echo_content_update(_parsed)):
            return
        _sid = acp_state.get("acp_sid")
        if _sid and _sid not in entry["keys"]:
            entry["keys"].add(_sid)
            _LIVE[f"{agent_id}:{_sid}"] = entry
        ws_targets = entry.get("subs") or set()
        if not ws_targets:
            return  # 无观察窗：继续排空（后台生成不中断）
        for ws_target in list(ws_targets):
            try:
                await _process_line(msg, init_ids, agent_id, ws_target)
            except Exception as pe:
                logger.debug(f"[ACP] pump deliver failed (摘除死窗，继续排空): {pe}")
                ws_targets.discard(ws_target)

    async def stdout_to_ws():
        """subprocess stdout → WebSocket（过滤掉 subprocess 的 initialize 响应）"""
        # 只跟踪 initialize 的 request id（不包括 session/new 等其他 buffered 消息）
        init_ids: set = set(extra_filter_ids)  # type: ignore
        for m in buffered_msgs:
            if m.get("method") == "initialize":
                init_ids.add(m.get("id"))
        logger.info(f"[{agent_id}] initialize request ids to filter: {init_ids}")
        loop = asyncio.get_event_loop()
        line_buf = ""  # pty 模式下的行缓冲
        byte_buf = b""  # 非 pty 字节行缓冲（无行长上限，_feed_line_buf 残片续传）
        try:
            while True:
                if use_pty:
                    # pty模式：用run_in_executor避免阻塞
                    raw = await loop.run_in_executor(None, os.read, master_fd, 65536)
                    if not raw:
                        break
                    # 清理 ANSI 转义码和 \r
                    decoded = ansi_escape.sub("", raw.decode(errors="replace"))
                    line_buf += decoded
                    # 按行分割，最后一段可能不完整，保留在 buffer 里
                    while "\n" in line_buf:
                        line, line_buf = line_buf.split("\n", 1)
                        msg = line.strip()
                        if msg:
                            await _pump_line(msg, init_ids, agent_id, entry)
                else:
                    # 分块读+字节切行（2026-12-01 根修）：readline() 受 StreamReader
                    # 长度限制，超长单行抛 ValueError 会杀死输出泵→子进程 stdout
                    # 无人排空→写满冻结。read(65536) 无行长限制，任意行长安全。
                    raw = await proc.stdout.read(65536)
                    if not raw:
                        break
                    lines, byte_buf = _feed_line_buf(byte_buf, raw)
                    for line in lines:
                        msg = line.decode(errors="replace").strip()
                        if msg:
                            await _pump_line(msg, init_ids, agent_id, entry)
            # EOF 兜底：进程退出时残片（没换行的尾行）也要投递
            if byte_buf.strip() and not use_pty:
                await _pump_line(byte_buf.decode(errors="replace").strip(),
                                 init_ids, agent_id, entry)
        except (WebSocketDisconnect, ConnectionError):
            pass
        except Exception as e:
            logger.debug(f"[{user_id}] stdout_to_ws: {e}")

    async def stderr_drain():
        """subprocess stderr → log（同款分块切行，stderr 写满同样冻结子进程）。

        2026-12-01 根修：中继限流——LLM 流 token 级 DEBUG 洪峰（[LLM STREAM]/
        httpcore/httpx 逐 token 一行）曾把 journal socket 打满，同步日志写阻塞
        把整个事件环拖死（0 字节 I/O 45min 实例）。规则：DEBUG 噪声行聚合计数
        （每 30s 一条汇总），其余行令牌桶限流 200 行/s（突发 400），超限丢弃计数；
        WARNING/ERROR 行永远直通；单行截断 2000 字符。"""
        ebuf = b""
        budget = 400.0          # 令牌桶：突发 400 行
        refill = 200.0          # 持续 200 行/s
        last_ts = time.time()
        dropped = 0
        noise: dict[str, int] = {}
        last_summary = time.time()

        def _flush_summary():
            nonlocal dropped, noise, last_summary
            if dropped or noise:
                top = sorted(noise.items(), key=lambda kv: -kv[1])[:3]
                logger.info(
                    f"[{agent_id}] stderr 中继聚合: 丢弃 {dropped} 行"
                    + (f"｜噪声 top={top}" if top else ""))
            dropped = 0
            noise = {}
            last_summary = time.time()

        try:
            while True:
                raw = await proc.stderr.read(65536)
                if not raw:
                    break
                lines, ebuf = _feed_line_buf(ebuf, raw)
                now = time.time()
                budget = min(400.0, budget + (now - last_ts) * refill)
                last_ts = now
                for line in lines:
                    s = line.decode(errors="replace").strip()
                    if not s:
                        continue
                    if len(s) > 2000:
                        s = s[:2000] + "…(stderr截断)"
                    is_noise = ("DEBUG" in s or "[LLM STREAM]" in s
                                or "httpcore." in s or "[httpx]" in s)
                    if "WARNING" in s or "ERROR" in s or "CRITICAL" in s:
                        pass  # 告警级永远直通
                    elif is_noise:
                        key = "LLM STREAM" if "[LLM STREAM]" in s else (
                            "httpcore/httpx" if ("httpcore." in s or "[httpx]" in s) else "debug")
                        noise[key] = noise.get(key, 0) + 1
                        continue
                    if budget >= 1:
                        budget -= 1
                        logger.info(f"[{agent_id}] stderr: {s}")
                    else:
                        dropped += 1
                if now - last_summary > 30:
                    _flush_summary()
        except Exception:
            pass
        _flush_summary()

    # 接回观察窗：输出泵（stdout_to_ws/stderr_drain）仍在原处理器里常驻运行，
    # 这里只跑本WS的输入泵；WS断开同样只是摘窗。
    if reattached:
        # 泵复活（2026-12-01 根修）：输出泵若已死（超长单行杀泵等），重接窗口
        # 后无泵排空 stdout，子进程照样写满冻结——必须在这里复活泵。
        # 只认 entry["pump_task"] 的存活状态，绝不起双泵（双泵=帧交错双写）。
        _pt = entry.get("pump_task")
        if _pt is None or _pt.done():
            entry["pump_task"] = asyncio.create_task(stdout_to_ws())
            entry["stderr_task"] = asyncio.create_task(stderr_drain())
            logger.warning(f"[ACP] reattach: 输出泵已死/缺失，复活 (pid={proc.pid})")
        try:
            await ws_to_stdin()
        except Exception:
            pass
        entry["subs"].discard(client_ws)
        keep_running = True
        logger.info(f"[ACP] WS detached (reattach), subprocess keeps running (pid={proc.pid})")
        if reg_key:
            asyncio.create_task(_reap_detached(reg_key, entry))

    # 主循环：子进程退出后如果WebSocket还活着，用同一ACP session_id重启
    max_restarts = 3
    restart_count = 0
    while not reattached:
        t1 = asyncio.create_task(ws_to_stdin())
        t2 = asyncio.create_task(stdout_to_ws())
        t3 = asyncio.create_task(stderr_drain())
        # 泵存活登记（2026-12-01 根修）：reattach 靠它判"泵已死要复活"
        entry["pump_task"] = t2
        entry["stderr_task"] = t3

        try:
            done, pending = await asyncio.wait(
                [t1, t2], return_when=asyncio.FIRST_COMPLETED
            )
            # 写管道死亡≠WS断开（2026-11-21 根修）：t1 因 _StdinDead 结束时必须
            # 走 respawn 重放，误判 WS 摘除会 break 掉主循环让客户端挂死等响应
            _t1_exc = t1.exception() if (t1.done() and not t1.cancelled()) else None
            stdin_dead = t1 in done and isinstance(_t1_exc, _StdinDead)
            ws_disconnected = t1 in done and not t2.done() and not stdin_dead

            if ws_disconnected:
                # 观察窗摘除：页面切走≠会话终止（系统没退出就不中断会话）。
                # 子进程继续在后台生成并落库；t2/t3输出泵继续运行（无窗只排空）；
                # 空闲静默由 _reap_detached 兜底回收。
                logger.info(f"[ACP] WS detached; subprocess keeps running (pid={proc.pid}, key={reg_key})")
                entry["subs"].discard(client_ws)
                keep_running = True
                if reg_key:
                    asyncio.create_task(_reap_detached(reg_key, entry))
                break  # 退出主循环；t2/t3在后台继续运行

            # 子进程退出但WebSocket还活着 — 重启子进程
            for t in pending:
                t.cancel()
            t3.cancel()
            restart_count += 1
            if restart_count > max_restarts:
                logger.warning(f"[ACP] max restarts ({max_restarts}) exceeded, closing")
                break

            # 清理旧子进程
            if proc.returncode is None:
                try:
                    proc.terminate()
                    await asyncio.wait_for(proc.wait(), timeout=5)
                except Exception:
                    proc.kill()

            # 重启子进程（与初始路由相同命令）；重放initialize+session/load
            # 恢复进程内会话连续性（遗留#1闭环）：agent侧load_session支持
            # SQLite恢复（soulmate_agent._reload_session_from_db）；即使重放
            # 失败，下一条session/prompt在agent侧仍会自愈——双重保险
            sid_for_restart = acp_state.get("acp_sid")
            logger.info(
                f"[ACP] subprocess exited, respawning route cmd for {agent_id} "
                f"(attempt {restart_count}, acpSessionId={sid_for_restart})"
            )
            _restart_env = _inject_cred_env(dict(os.environ), actor=f"acp:{agent_id}")
            _restart_env.update(route.get("env") or {})
            _apply_brain_env(route, _restart_env, actor=f"acp:{agent_id}")  # 与初始 spawn 同款大脑 env 推导
            if use_pty:
                # pty 路由 respawn 必须重开 pty（旧代码重启用 PIPE 起进程却继续往
                # 旧 master_fd 写=写进死 pty 静默丢帧，hermes 路 respawn 全坏）
                import pty, termios
                master_fd, slave_fd = pty.openpty()
                _attrs = termios.tcgetattr(slave_fd)
                _attrs[3] &= ~termios.ECHO & ~termios.ICANON
                termios.tcsetattr(slave_fd, termios.TCSANOW, _attrs)
                new_proc = await asyncio.create_subprocess_exec(
                    *route["cmd"],
                    stdin=slave_fd,
                    stdout=slave_fd,
                    stderr=slave_fd,
                    cwd=str(route["cwd"]),
                    env=_restart_env,
                )
                os.close(slave_fd)
            else:
                new_proc = await asyncio.create_subprocess_exec(
                    *route["cmd"],
                    cwd=str(route["cwd"]),  # 所有route都定义了cwd
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    env=_restart_env,
                )
            if new_proc.returncode is not None:
                err = await new_proc.stderr.read() if new_proc.stderr else b""
                logger.error(f"[ACP] subprocess failed to restart: {err.decode()[:500]}")
                break
            proc = new_proc
            if not use_pty:
                proc.stdout._limit = 1024 * 1024  # 与初始 spawn 同款（opencode 超长单行）
            # 注册表同步新进程（不更新的话 _reap_detached/新 WS 重连看到的是死进程，
            # 会误判"无后台进程"再造一个=双生成器）
            entry["proc"] = proc
            if use_pty:
                entry["master_fd"] = master_fd
            logger.info(f"[ACP] subprocess restarted: {agent_id}, pid={proc.pid}")
            if sid_for_restart:
                try:
                    reinit_id = f"proxy-reinit-{restart_count}"
                    extra_filter_ids.add(reinit_id)
                    replay = [
                        {"jsonrpc": "2.0", "id": reinit_id, "method": "initialize",
                         "params": {"protocolVersion": 1}},
                        {"jsonrpc": "2.0", "id": f"proxy-reload-{restart_count}",
                         "method": "session/load",
                         "params": {"sessionId": sid_for_restart,
                                    "cwd": route.get("cwd", _USER_HOME),
                                    "mcpServers": []}},
                    ]
                    for _m in replay:
                        proc.stdin.write((json.dumps(_m, ensure_ascii=False) + "\n").encode())
                    await proc.stdin.drain()
                    logger.info(f"[ACP] replayed initialize+session/load for {sid_for_restart} after respawn")
                except Exception as _e:
                    logger.warning(f"[ACP] session/load replay failed after respawn: {_e}")
            else:
                logger.info("[ACP] no ACP sessionId captured yet, skip session replay (prompt侧仍可自愈)")
            # 防丢帧重放（2026-11-21 根修死亡缝隙丢帧；同帧全局恰好一次=铁律①）：
            # 在途未应答请求+写失败抢救帧按发送原序处理。顺序纪律：先
            # initialize/session/load 恢复会话连续性，再处理用户帧。
            # 铁律①三重对账（应答销账/进程存活/回合结束帧 + 落库面对账）：prompt
            # 帧重放前先对账落库面——assistant 行时间戳晚于发送时刻=agent 已答过
            # （回复已落库但客户端没收到）→ 绝不重新 prompt，把已有回复以
            # chunk+同 id 应答补投观察窗并销账（恰一次；重新 prompt=用户看到重复回复）。
            _items = ledger.replay_items()
            if _items:
                try:
                    _stored = await _fetch_stored_assistant(
                        acp_state.get("acp_sid") or "", token)
                    _claimed = [False] * len(_stored)
                    _rewrite: list[str] = []
                    for _rid, _raw, _ts in _items:
                        _m = None
                        try:
                            _m = json.loads(_raw)
                        except (json.JSONDecodeError, ValueError):
                            pass
                        _hit = None
                        if (isinstance(_m, dict) and _m.get("method") == "session/prompt"
                                and _rid is not None):
                            for _i, (_sts, _sc) in enumerate(_stored):
                                if not _claimed[_i] and _sts >= _ts:
                                    _hit, _claimed[_i] = _sc, True
                                    break
                        if _hit is not None:
                            for _ws_t in list(entry.get("subs") or ()):
                                try:
                                    await _send_acp(_ws_t, {
                                        "jsonrpc": "2.0", "method": "session/update",
                                        "params": {"sessionId": acp_state.get("acp_sid"),
                                                   "update": {"sessionUpdate": "agent_message_chunk",
                                                              "content": {"type": "text",
                                                                          "text": _hit}}}})
                                    await _send_acp(_ws_t, {
                                        "jsonrpc": "2.0", "id": _rid,
                                        "result": {"stopReason": "endTurn"}})
                                except Exception:
                                    pass
                            ledger.ack({"id": _rid, "result": {}})
                            entry.get("prompt_ids", set()).discard(_rid)
                            logger.info(
                                f"[ACP] 防丢帧·补投已有回复（不再重prompt，恰一次） id={_rid}")
                        else:
                            _rewrite.append(_raw)
                    for _raw in _rewrite:
                        if use_pty:
                            os.write(master_fd, (_raw + "\n").encode())
                        else:
                            proc.stdin.write((_raw + "\n").encode())
                    if not use_pty:
                        await proc.stdin.drain()
                    ledger.settle_replayed_notifications()
                    if _rewrite:
                        logger.info(
                            f"[ACP] 防丢帧重放 {len(_rewrite)} 帧（死亡缝隙写入未应答/写失败）")
                except Exception as _e:
                    logger.warning(f"[ACP] 防丢帧重放失败（帧保留账本，下次重启续放）: {_e}")
            # 循环继续，重新创建t1/t2/t3
        except Exception as e:
            logger.error(f"[ACP] restart loop error: {e}")
            break

    # 最终清理（keep_running=观察窗已摘但子进程仍活着：常驻泵继续运行，不取消）
    if not keep_running:
        try:
            t3.cancel()
        except Exception:
            pass
    if relay_task is not None:
        relay_task.cancel()
    if traj_relay is not None and not keep_running:
        # relay轨迹收尾：未收口回合判error落账（失败必须可见）后停worker。
        # keep_running（观察窗摘除、后台生成继续）绝不收口（2026-11-21 根修①）：
        # 旧代码断 tab 即 close→turn 状态销毁→后台回复流零落库（user 落了回复丢）。
        try:
            await traj_relay.close()
        except Exception as e:
            logger.debug(f"[ACP] relay trajectory close failed (非致命): {e}")
    if proc.returncode is None and not keep_running:
        try:
            proc.terminate()
            await asyncio.wait_for(proc.wait(), timeout=5)
        except Exception:
            proc.kill()
    _end_sid = acp_state.get("acp_sid") or ""
    if traj_recorder is not None and _end_sid and not keep_running:
        # session收口（04:20轮遗留#2销账）：连接结束=观察窗结束，trajectory
        # session翻completed（opensoul侧add_event自愈可翻回running）。
        # 顺序纪律：必须在traj_relay.close()（drain完回合事件）与proc死透
        # （soulmate写入方不再有在途事件）之后——先落事件后收口。
        try:
            await traj_recorder.end_session(_end_sid, status="completed")
            logger.info(f"[ACP] trajectory session closed: {_end_sid}")
        except Exception as e:
            logger.debug(f"[ACP] trajectory session end failed (非致命): {e}")
    logger.info(f"[ACP] user {user_id} session with {agent_id} ended (exit={proc.returncode})")
    try:
        await client_ws.close(code=1000, reason="session ended")
    except Exception:
        pass


# ============================================================
# Agent 注册表 + 能力探测 HTTP 端点（注册表=唯一真源；
# "测试连接"=真ACP握手，状态徽章不说谎；曾被git还原抹掉，已固化）
# ============================================================
agents_router = APIRouter()


# ── 连接来源标识（本机/远程，2026-12-17 用户问「如何区分这个agent是本机连接的
# 还是远程连接的」）：判定真源=连接/注册/探测时观察到的对端地址——127.0.0.1/
# ::1/localhost=本机，其余（100.76.x.x 等）=远程。落 agent 记录
# connection_origin(local/remote)+connection_addr 两字段（data/agent_connections.json
# 持久化，重启不丢）。已注册存量在下次连接/探测时回填；回填只补空缺绝不覆盖
# 已有记录——探测/重连后标识不丢（用户铁律）。──
_CONN_STORE_PATH = os.path.join(_ACPPROXY_DIR, "data", "agent_connections.json")


def _classify_conn_origin(addr) -> str:
    """对端地址 → local/remote：loopback 族=本机，其余=远程。"""
    host = str(addr or "").strip().lower()
    if host.startswith("::ffff:"):
        host = host[7:]
    host = host.strip("[]")
    if host.count(":") == 1:  # host:port 形只取 host
        host = host.split(":")[0]
    if host in ("127.0.0.1", "::1", "localhost") or host.startswith("127."):
        return "local"
    return "remote"


def _load_conn_store() -> dict:
    try:
        with open(_CONN_STORE_PATH, encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_conn_store(store: dict) -> None:
    os.makedirs(os.path.dirname(_CONN_STORE_PATH), exist_ok=True)
    with open(_CONN_STORE_PATH, "w", encoding="utf-8") as f:
        json.dump(store, f, ensure_ascii=False, indent=2)


def _record_agent_conn(agent_id, addr, overwrite: bool = False):
    """落 agent 记录 connection_origin/connection_addr（读改写）。

    overwrite=False（连接/探测回填，存量补空缺）：已有记录不动=标识不丢；
    overwrite=True（注册）：注册来源=本次注册对端地址，如实写入。"""
    aid = str(agent_id or "").strip()
    host = str(addr or "").strip()
    if not aid or not host:
        return None
    store = _load_conn_store()
    if not overwrite and aid in store:
        return store[aid]
    row = {"connection_addr": host,
           "connection_origin": _classify_conn_origin(host),
           "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    store[aid] = row
    try:
        _save_conn_store(store)
    except Exception as e:
        logger.warning(f"[ACP] connection record save failed (非致命): {e}")
    return row


def _conn_fields(store: dict, aid: str) -> dict:
    """agent 记录的连接来源字段：有实测记录用记录；无记录=本机代理拉起（127.0.0.1）。"""
    row = store.get(aid)
    if not isinstance(row, dict):
        row = {}
    addr = str(row.get("connection_addr") or "127.0.0.1")
    return {"connection_origin": row.get("connection_origin") or _classify_conn_origin(addr),
            "connection_addr": addr}


def _agent_display_name(aid: str, route: dict) -> str:
    """列表显示名=身份真相：自动挑模型的路由把模型亮出来（如 Ollama 跑的是
    deepseek-r1 就写明，防"问它是谁它说自己是 DeepSeek"的标签冒名误导，
    2026-11-20 用户质询根修）。"""
    base = route.get("name", aid)
    if aid == "ollama":
        try:
            from agent.ollama_acp import _pick_model
            model = _pick_model()
            if model:
                return f"{base}（{model}）"
        except Exception:
            pass
    return base


@agents_router.get("/agents")
async def list_agents():
    """注册表=唯一真源：返回已注册agent及其二进制安装状态+连接来源（本机/远程）。"""
    import shutil as _sh
    conn_store = _load_conn_store()
    out = []
    for aid, route in AGENT_ROUTES.items():
        cmd = route["cmd"]
        first = cmd[0]
        # npx 桥包：检查 npm 生态而非本地二进制
        if first in ("npx", "bun"):
            installed = True  # 桥包按需下载
        else:
            installed = bool(_sh.which(first)) or first == sys.executable
        out.append({"id": aid, "cmd": cmd, "installed": installed,
                    "name": _agent_display_name(aid, route), "icon": route.get("icon"),
                    "description": route.get("description", ""),
                    "custom": bool(route.get("custom")),
                    # 概念归位（2026-11-20）：agent / model-direct（裸模型直聊）——
                    # 会话树只收 kind=agent（裸模型入口撤下；路由保留，能力不删）
                    "kind": route.get("kind", "agent"),
                    "transport": route.get("transport", "stdio"),
                    # 连接来源（本机/远程）：实测记录字段，无记录=本机代理拉起
                    **_conn_fields(conn_store, aid)})
    # connections 全量图：注册表外但已被连接/探测观察过的 id 同样带来源，供各列表按 id 合并
    connections = {aid: _conn_fields(conn_store, aid) for aid in conn_store}
    return {"agents": out, "connections": connections}


# ── 自定义Agent=一行配置（借鉴 AionUi配置行 / Paseo extends:acp / Octo AgentCard / Paperclip配置）：
# 落库即并入 AGENT_ROUTES——注册=检测=列表一条真源，建完即可开会话。──
_CUSTOM_AGENTS_PATH = os.path.join(_ACPPROXY_DIR, "data", "custom_agents.json")


def _load_custom_agents() -> list:
    try:
        with open(_CUSTOM_AGENTS_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return []


def _save_custom_agents(rows: list) -> None:
    os.makedirs(os.path.dirname(_CUSTOM_AGENTS_PATH), exist_ok=True)
    with open(_CUSTOM_AGENTS_PATH, "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, indent=2)


_BUILTIN_AGENT_IDS = set(AGENT_ROUTES.keys())


def _apply_custom_agents() -> None:
    for row in _load_custom_agents():
        AGENT_ROUTES[row["id"]] = {
            "cmd": row["cmd"],
            "cwd": row.get("cwd", _USER_HOME),
            "probe_timeout": float(row.get("probe_timeout", 15)),
            "transport": row.get("transport", "stdio"),
            "custom": True,
            "name": row.get("name", row["id"]),
            "icon": row.get("icon", "\U0001F916"),
            "description": row.get("description", ""),
        }


_apply_custom_agents()


@agents_router.post("/agents")
async def create_custom_agent(payload: dict, request: Request):
    """自定义Agent=一行配置（id/名称/图标/启动命令/传输）——保存即注册，出现在会话列表。"""
    aid = str(payload.get("id") or "").strip()
    cmd = payload.get("cmd")
    if not aid or not isinstance(cmd, list) or not cmd or not all(isinstance(c, str) for c in cmd):
        return {"ok": False, "detail": "id 与 cmd（字符串数组）必填"}
    if aid in _BUILTIN_AGENT_IDS:
        return {"ok": False, "detail": "内置agent不可覆盖，请换 id"}
    rows = [r for r in _load_custom_agents() if r.get("id") != aid]
    rows.append(payload)
    _save_custom_agents(rows)
    _apply_custom_agents()
    # 注册来源落账（本机/远程标识）：对端地址=注册请求来源，注册即写入
    _peer = request.client.host if request.client else ""
    if _peer:
        _record_agent_conn(aid, _peer, overwrite=True)
    return {"ok": True, "agent": payload}


@agents_router.delete("/agents/{agent_id}")
async def delete_custom_agent(agent_id: str):
    rows = _load_custom_agents()
    if not any(r.get("id") == agent_id for r in rows):
        return {"ok": False, "detail": "仅自定义agent可删除"}
    _save_custom_agents([r for r in rows if r.get("id") != agent_id])
    AGENT_ROUTES.pop(agent_id, None)
    # 连接来源记录随注册一起删除（禁留孤儿记录冒名旧 id）
    store = _load_conn_store()
    if agent_id in store:
        store.pop(agent_id, None)
        try:
            _save_conn_store(store)
        except Exception:
            pass
    return {"ok": True}


def _probe_agent(cmd: list) -> dict:
    """真 ACP 能力探测：PTY 拉起 → 发 initialize → 认 JSON-RPC 应答（ACPen，不是"装没装"）。
    支持 per-route probe_timeout（npx 桥包首次下载慢，30秒）。"""
    import pty, termios
    timeout = 8.0
    for route in AGENT_ROUTES.values():
        if route.get("cmd") == cmd:
            timeout = float(route.get("probe_timeout", 8))
            break
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(_USER_HOME)
            os.execvp(cmd[0], cmd)
        except Exception:
            os._exit(127)
    try:
        attrs = termios.tcgetattr(fd)
        attrs[3] &= ~termios.ECHO
        termios.tcsetattr(fd, termios.TCSANOW, attrs)
    except Exception:
        pass
    init = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                       "params": {"protocolVersion": 1}}) + "\n"
    try:
        os.write(fd, init.encode())
    except Exception:
        pass
    out = b""
    start = time.time()
    while time.time() - start < timeout:
        r, _, _ = select.select([fd], [], [], 0.5)
        if r:
            try:
                chunk = os.read(fd, 8192)
            except Exception:
                break
            if not chunk:
                break
            out += chunk
            for line in out.splitlines():
                if b'"jsonrpc"' in line and b'"result"' in line:
                    os.close(fd)
                    try:
                        os.kill(pid, 9)
                    except Exception:
                        pass
                    return {"ok": True, "detail": "ACP handshake OK"}
    try:
        os.close(fd)
        os.kill(pid, 9)
    except Exception:
        pass
    # 拉起失败 vs 起来了但不答 ACP
    detail = "no ACP response (not an ACP agent)"
    if not out:
        detail = "spawn failed or no output"
    return {"ok": False, "detail": detail}


@agents_router.post("/agents/probe")
async def probe_agent(payload: dict, request: Request):
    """对某个 agent 做真 ACP 握手探测（"测试连接"按钮的真身）。
    payload: {agent_id?, cmd?: [..]} — 未注册的agent可显式给cmd探测。"""
    agent_id = payload.get("agent_id", "")
    cmd = payload.get("cmd")
    if not cmd:
        route = AGENT_ROUTES.get(agent_id)
        if not route:
            return {"agent_id": agent_id, "ok": False, "detail": "no command"}
        cmd = route["cmd"]
    result = await asyncio.to_thread(_probe_agent, cmd)
    # 已注册存量回填（本机/远程标识）：这次探测的对端地址=连接来源；已有记录
    # 不覆盖——探测后标识不丢（用户铁律）
    if agent_id:
        _peer = request.client.host if request.client else ""
        if _peer:
            _record_agent_conn(agent_id, _peer, overwrite=False)
    return {"agent_id": agent_id, "cmd": cmd, **result}
