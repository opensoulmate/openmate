"""Generic CLI ACP adapter — 把没有原生 ACP 的一次性 CLI agent 接入 ACP stdio 面。

用途：aider / open-interpreter 这类 CLI 不讲 ACP，本适配器按 profile 把
session/prompt 的文本喂给对应 CLI 的一次性模式，把真实输出作为
agent_message_chunk 回传；CLI 失败（缺凭据/报错）必须以 JSON-RPC error 如实
上报，绝不假成功。

2026-11-21 换装：qwen/gemini/copilot 原生自带 ACP（--help 实锤 --acp）→ 改
ws_acp AGENT_ROUTES stdio 直连，本桥对应 profile 分支下架（批跑桥先天病：流式
单段、无会话历史、session/cancel -32601、TUI 输出污染气泡）。open-interpreter
探明无原生 ACP（--help 全选项与包源码 0 处 acp，仅 --server FastAPI）→
interpreter 分支保留，先天病如实标注。

用法：python -m agent.cli_acp <profile>
profile ∈ {aider, interpreter}
"""

import json
import os
import re
import subprocess
import sys
import uuid

_WORKDIR = os.path.expanduser(os.environ.get("CLI_ACP_WORKDIR", "~/acp-cli-workspace"))
_TIMEOUT = float(os.environ.get("CLI_ACP_TIMEOUT", "420"))


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _rpc(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _reply(id_, result=None, error=None) -> None:
    msg = {"jsonrpc": "2.0", "id": id_}
    if error is not None:
        msg["error"] = error
    else:
        msg["result"] = result
    _rpc(msg)


_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07")
# TUI 框线/装饰（aider 等 CLI 会输出 ──── 分隔线，污染气泡——2026-11-21 用户报障）
_BOX = re.compile(r"[\u2500-\u257f\u2550-\u256c\u2580-\u259f\u2e0e\u2e10\u2015\uff0d=\-*_~#\s]")
_DECOR_LINE = re.compile(r"^[\s\u2500-\u257f\u2550-\u256c=\-*_~#\u2015\uff0d]{8,}$")
_HEADER_LINE = re.compile(r"^[►▸●]\s*\**[A-Z][A-Za-z ]{2,}\**\s*$")
# 启动横幅/统计行（--no-pretty 后仍可能残留的历史形态）
_CHROME_LINE = re.compile(r"^(Aider v[\d.]|Model: |Git repo: |Repo-map: |Tokens: |\d+ files?\b)")


def _clean(text: str) -> str:
    text = _ANSI.sub("", text)
    out_lines = []
    for line in text.splitlines():
        # 丢纯装饰行（长分隔线/框线行）
        if _DECOR_LINE.match(line):
            continue
        # 丢 TUI 头行（► ANSWER 之类）
        if _HEADER_LINE.match(line.strip()):
            continue
        # 丢横幅/统计行（Aider v…/Model:/Tokens: 之类）
        if _CHROME_LINE.match(line.strip()):
            continue
        # 剥行首行尾框线毛边
        stripped = line.strip()
        if stripped and all(_BOX.match(c) for c in stripped):
            continue
        out_lines.append(line)
    return "\n".join(out_lines).strip()


def _child_env() -> dict:
    env = dict(os.environ)
    # 防宿主 PYTHONPATH 污染子进程 venv（hermes site-packages 与工具 venv 冲突实测踩过）
    env.pop("PYTHONPATH", None)
    return env


def _profile_env(profile: str, env: dict) -> dict:
    """按 profile 注入模型端点配置（mimo 当大脑，2026-11-20；2026-11-21 铁律
    "支持第三方 OpenAI 兼容端点的就用 mimo" 扩到 interpreter——open-interpreter
    基建是 litellm，openai/ 前缀直接吃 OPENAI_API_BASE/OPENAI_API_KEY）。

    copilot 分支已随原生 ACP 换装迁至 ws_acp._apply_brain_env（2026-11-21）；
    qwen/gemini 分支无 env 接线（qwen 挂 settings.json，gemini 走 gemini-gw）。
    凭据取 gland 口径 XIAOMI_API_KEY，不硬编码。"""
    if profile in ("aider", "interpreter"):
        # litellm openai/ 前缀走 OPENAI_API_BASE/OPENAI_API_KEY（凭据同 gland 口径）
        key = os.environ.get("XIAOMI_API_KEY", "")
        if key:
            env["OPENAI_API_BASE"] = os.environ.get(
                "XIAOMI_BASE_URL", "https://token-plan-cn.xiaomimimo.com/v1")
            env["OPENAI_API_KEY"] = key
    return env


_INTERP_SCRIPT = r"""
import sys
from interpreter import interpreter as oi
oi.llm.model = sys.argv[2]
# 显式钉上下文/输出上限（不钉则 OI 报 "unable to determine the context window"
# 并默认极小值 → 长回合吞吐异常/建议文本混进回复，2026-11-21 深测实测）
oi.llm.context_window = 1048576
oi.llm.max_tokens = 4096
oi.auto_run = True
oi.offline = True
oi.verbose = False
prompt = sys.argv[1]
out = []
def collect(x):
    if isinstance(x, str):
        out.append(x)
    elif isinstance(x, dict):
        if x.get("type") == "text":
            out.append(x.get("text", ""))
        elif x.get("type") == "code":
            out.append("[code executed]")
        else:
            for v in x.values():
                collect(v)
    elif isinstance(x, list):
        for v in x:
            collect(v)
for msg in oi.chat(prompt, display=False):
    if isinstance(msg, dict):
        if msg.get("type") == "code":
            out.append("[code executed]")
        else:
            collect(msg.get("content", msg))
    else:
        collect(msg)
text = "\n".join(x for x in out if x).strip()
if not text:
    text = "(interpreter returned no text)"
print(text)
sys.stdout.flush()
# 强退（2026-11-21 深测实测根修）：mimo 多步代码回合会拉起内嵌 IPython kernel
# （Cell In[N]），脚本收尾后 kernel 非守护线程把进程吊住不退（chat-done 62s 后
# 240s 仍活着）→ 桥等到超时。os._exit 跳过清理直接退，stdout 已 flush 不丢输出。
import os as _os
_os._exit(0)
"""


def _build_cmd(profile: str, prompt: str) -> list[str]:
    os.makedirs(_WORKDIR, exist_ok=True)
    if not os.path.isdir(os.path.join(_WORKDIR, ".git")):
        subprocess.run(["git", "init", "-q"], cwd=_WORKDIR, check=False,
                       capture_output=True, stdin=subprocess.DEVNULL)
    if profile == "aider":
        bin_ = os.path.expanduser("~/.local/share/uv/tools/aider-chat/bin/aider")
        # mimo 当大脑（OpenAI 兼容端点，litellm openai/ 前缀）；--map-tokens 0 关
        # repo-map 分析（聊天用途，省启动分钟级开销）；--no-analytics 防网络阻塞；
        # --no-pretty 去 TUI 横幅/THINKING 区（──── 横线污染气泡根修 2026-11-21）；
        # --chat-language 中文（aider 默认系统提示写死 "Reply in English."，中文用户被拒说中文）
        model = os.environ.get("CLI_ACP_AIDER_MODEL", "openai/mimo-v2.6-pro")
        return [bin_, "--yes-always", "--no-auto-commits", "--no-stream",
                "--no-check-update", "--no-gitignore", "--no-show-model-warnings",
                "--no-analytics", "--no-pretty", "--chat-language", "Chinese",
                "--map-tokens", "0",
                "--model", model, "--message", prompt]
    if profile == "interpreter":
        py = os.path.expanduser("~/.local/share/uv/tools/open-interpreter/bin/python")
        # -I 隔离模式：工作目录里 agent 生成的杂文件（如 numbers.py）会遮蔽标准库
        # （python -c 把 cwd 放进 sys.path，numbers.py 遮蔽 stdlib numbers → decimal
        # import 炸 → pydantic_core 连环崩，2026-11-20 深测实测全回合阵亡）。
        # 模型全规格走 argv（2026-11-21 换 mimo 脑：openai/ 前缀=litellm 走
        # OPENAI_API_BASE/KEY env；回退本地 ollama 用
        # CLI_ACP_INTERPRETER_MODEL=ollama_chat/qwen2.5:0.5b）
        model = os.environ.get("CLI_ACP_INTERPRETER_MODEL", "openai/mimo-v2.6-pro")
        return [py, "-I", "-c", _INTERP_SCRIPT, prompt, model]
    raise ValueError(f"unknown profile: {profile}（qwen/gemini/copilot 已换原生 ACP stdio 直连，见 ws_acp.AGENT_ROUTES）")


def _run_cli(profile: str, prompt: str, session_id: str) -> str:
    cmd = _build_cmd(profile, prompt)
    _log(f"[cli_acp:{profile}] run: {cmd[0]} ({len(cmd)} args)")
    env = _profile_env(profile, _child_env())
    # stdin=DEVNULL 铁律（2026-11-21 根修"桥回合后自发退出"）：一次性 CLI 绝不能
    # 继承桥的 stdin 管道——共享同一 file description 的两个致命后果（strace 实证）：
    # ① node 系 CLI（qwen/gemini/copilot）会给 fd 0 设 O_NONBLOCK，该标志挂在共享的
    #    file description 上、CLI 退出后依然生效 → 桥下一次 read(0) 得 EAGAIN，Python
    #    io 层当作 EOF → 桥在回合结束后干净退出(rc=0) → ws_acp 误判子进程死亡吃掉
    #    重启预算直至 max-restarts 断连（e2e_death_gap_replay qwen 路实证）。
    # ② CLI 活着期间可从共享管道偷读后续帧（如 session/cancel）→ 帧丢。
    # prompt 走 argv，CLI 本来就不需要 stdin。
    proc = subprocess.run(cmd, cwd=_WORKDIR, env=env,
                          capture_output=True, text=True, timeout=_TIMEOUT,
                          stdin=subprocess.DEVNULL)
    out = _clean(proc.stdout or "")
    err = _clean(proc.stderr or "")
    if proc.returncode != 0:
        tail = (err or out or "no output")[-500:]
        raise RuntimeError(f"cli exit {proc.returncode}: {tail}")
    text = out or err or ""
    if not text:
        raise RuntimeError("cli produced no output")
    _rpc({"jsonrpc": "2.0", "method": "session/update",
          "params": {"sessionId": session_id,
                     "update": {"sessionUpdate": "agent_message_chunk",
                                "content": {"type": "text", "text": text}}}})
    return text


def main() -> None:
    profile = sys.argv[1] if len(sys.argv) > 1 else ""
    _log(f"[cli_acp] ready profile={profile} workdir={_WORKDIR}")
    session_id = None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        method = msg.get("method")
        id_ = msg.get("id")
        if method == "initialize":
            _reply(id_, result={
                "protocolVersion": 1,
                "agentCapabilities": {
                    "loadSession": False,
                    "promptCapabilities": {"image": False, "embeddedContext": False},
                },
            })
        elif method == "session/new":
            session_id = f"{profile}-" + uuid.uuid4().hex[:12]
            _reply(id_, result={"sessionId": session_id})
        elif method == "session/prompt":
            params = msg.get("params") or {}
            sid = params.get("sessionId") or session_id
            prompt = "".join(
                p.get("text", "") for p in params.get("prompt", [])
                if isinstance(p, dict) and p.get("type") == "text")
            try:
                _run_cli(profile, prompt, sid)
                _reply(id_, result={"stopReason": "endTurn"})
            except Exception as e:  # noqa: BLE001 — 失败必须如实上报
                _log(f"[cli_acp:{profile}] failed: {e}")
                _reply(id_, error={"code": -32000,
                                   "message": f"{profile} failed: {str(e)[:800]}"})
        elif id_ is not None:
            _reply(id_, error={"code": -32601, "message": f"Method not found: {method}"})


if __name__ == "__main__":
    main()
