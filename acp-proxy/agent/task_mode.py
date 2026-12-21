# -*- coding: utf-8 -*-
"""三模式人机分工（Act 执行 / Dry run 演练 / Guide 指导）——openSkydive Top3-① 借鉴。

设计（借鉴=学思路原生实现，禁接外部二进制/服务）：
- **act（执行）**：agent 动手（现状行为，缺省态）。
- **dryrun（演练）**：只输出计划步骤、零真实操作——改动性工具一律不执行，
  只读工具放行（让模型能查现状写出靠谱计划），合成结果明确要求输出编号计划。
- **guide（指导）**：每步给用户一张步骤提示卡、用户自己做——改动性工具不执行，
  合成结果要求输出「📌 步骤 N｜做什么｜在哪操作｜要点」提示卡。
- **默认态**：data/task_mode.json 的 default_mode（GET/POST /api/task-mode 读写）。
- **每任务可切**：用户消息前缀 `[DRY RUN]`/`[GUIDE]`/`[ACT]`（soulmate_agent.prompt
  入口解析落 session 覆盖）——前缀随消息进 LLM，模型当回合即知模式。

真源与并发：data/task_mode.json（SOULMATE_TASK_MODE_DIR 覆写目录=测试隔离），
tmp+os.replace 原子写 + flock 读-改-写栅栏（agent 子进程与 acp-proxy 主进程共读写）；
读侧 2s mtime 缓存（gate 每次工具调用都查，别每回打一次磁盘）。

只读/改动判定（演练/指导零操作的边界）：只读=白名单（查/看/搜）；其余一律按
改动性处理（fail-closed——宁可演练多拦一步，不可漏一次真实操作）。
browser 工具按 action 细分：snapshot/screenshot/vault:list=只读，
click/type/fill/goto/back/eval/vault 代填=改动。
"""

import fnmatch
import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path

logger = logging.getLogger("acp-agent.task_mode")

MODE_ACT = "act"
MODE_DRYRUN = "dryrun"
MODE_GUIDE = "guide"
MODES = (MODE_ACT, MODE_DRYRUN, MODE_GUIDE)
DEFAULT_MODE = MODE_ACT

# 用户消息前缀（每任务可切）：[PLAN MODE] 是旧双态计划模式的遗留形，归并到演练语义
_MODE_PREFIXES: tuple[tuple[str, str], ...] = (
    ("[DRY RUN]", MODE_DRYRUN),
    ("[DRYRUN]", MODE_DRYRUN),
    ("[演练]", MODE_DRYRUN),
    ("[PLAN MODE]", MODE_DRYRUN),
    ("[GUIDE]", MODE_GUIDE),
    ("[指导]", MODE_GUIDE),
    ("[ACT]", MODE_ACT),
    ("[执行]", MODE_ACT),
)

# ── 只读工具白名单（演练/指导模式放行；白名单外一律按改动性拦） ──────────
READONLY_TOOLS = frozenset({
    "read_file", "read_file_segment", "list_files", "search_files",
    "web_search", "web_extract", "vision_analyze", "read_image",
    "todo", "clarify", "check_evolution_status",
    "browser_flow_list", "torrent_search", "download_task_status",
    "download_task_list", "db_query", "session_recall", "search_chat_history",
    "memory_recall", "knowledge_search", "skill_search", "tool_search",
})

_BROWSER_READONLY_ACTIONS = frozenset({"snapshot", "screenshot"})


def _safe_user(user_id: str) -> str:
    uid = (user_id or "").strip() or "default"
    if re.fullmatch(r"[A-Za-z0-9_.\-]+", uid):
        return uid
    return "u-" + hashlib.sha256(uid.encode()).hexdigest()[:16]


def _store_dir() -> Path:
    env = os.environ.get("SOULMATE_TASK_MODE_DIR", "").strip()
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "data"


def _store_path() -> Path:
    return _store_dir() / "task_mode.json"


def _empty_store() -> dict:
    return {"version": 1, "default_mode": DEFAULT_MODE,
            "ask_every_step": False, "sessions": {}}


def _load_store() -> dict:
    path = _store_path()
    if not path.exists():
        return _empty_store()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as e:
        # 模式清单损坏=回落缺省执行态（模式是分级授权不是安全底线；硬线/审批
        # 底线另有 floors 与引擎兜底，这里不因配置损坏锁死用户工作流）
        logger.warning("[task-mode] 配置读不出，回落 act 缺省: %s", e)
        return _empty_store()
    if not isinstance(data, dict):
        return _empty_store()
    store = _empty_store()
    dm = str(data.get("default_mode") or "").strip().lower()
    if dm in MODES:
        store["default_mode"] = dm
    store["ask_every_step"] = bool(data.get("ask_every_step"))
    sessions = data.get("sessions")
    if isinstance(sessions, dict):
        for sid, rec in sessions.items():
            if isinstance(rec, dict):
                m = str(rec.get("mode") or "").strip().lower()
            else:
                m = str(rec or "").strip().lower()
            if m in MODES:
                store["sessions"][str(sid)] = m
    return store


_modify_lock = threading.Lock()


def _mutate(mutate) -> dict:
    path = _store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with _modify_lock:
        lock_path = path.with_name(path.name + ".lock")
        try:
            import fcntl
            lock_f = open(lock_path, "a+", encoding="utf-8")
            fcntl.flock(lock_f.fileno(), fcntl.LOCK_EX)
        except Exception:  # noqa: BLE001 — 无 flock 环境退化为进程内锁
            lock_f = None
        try:
            store = _load_store()
            mutate(store)
            store["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
            # 会话覆盖只留近 30 天（防清单无限膨胀）
            if len(store["sessions"]) > 500:
                items = list(store["sessions"].items())
                store["sessions"] = dict(items[-300:])
            tmp = path.with_name(path.name + f".tmp{os.getpid()}")
            tmp.write_text(json.dumps(store, ensure_ascii=False, indent=2),
                           encoding="utf-8")
            os.replace(tmp, path)
            return store
        finally:
            if lock_f is not None:
                try:
                    import fcntl
                    fcntl.flock(lock_f.fileno(), fcntl.LOCK_UN)
                except Exception:  # noqa: BLE001
                    pass
                lock_f.close()


# ── 读写入口 ─────────────────────────────────────────────────────

def get_mode(session_id: str = "") -> str:
    """会话当前模式：session 覆盖 > 默认态。读不出=act（分级授权缺省）。"""
    store = _load_store()
    sid = str(session_id or "").strip()
    if sid and sid in store["sessions"]:
        return store["sessions"][sid]
    return store["default_mode"]


def set_session_mode(session_id: str, mode: str) -> str:
    """每任务可切：会话级模式覆盖（用户消息前缀 / API 落这里）。"""
    mode = str(mode or "").strip().lower()
    if mode not in MODES:
        raise ValueError(f"未知模式: {mode}（可选 {'/'.join(MODES)}）")
    sid = str(session_id or "").strip()
    if not sid:
        raise ValueError("session_id 不能为空")

    def _m(store: dict) -> None:
        store["sessions"][sid] = mode

    _mutate(_m)
    logger.info("[task-mode] session=%s → %s", sid, mode)
    return mode


def set_default_mode(mode: str) -> str:
    """默认态（新会话/未覆盖会话的缺省模式）。"""
    mode = str(mode or "").strip().lower()
    if mode not in MODES:
        raise ValueError(f"未知模式: {mode}（可选 {'/'.join(MODES)}）")

    def _m(store: dict) -> None:
        store["default_mode"] = mode

    _mutate(_m)
    return mode


def set_ask_every_step(on: bool) -> bool:
    """「每步必问」开关：开=每个改动性步骤都弹 Allow/Skip（不做签名缓存）。"""

    def _m(store: dict) -> None:
        store["ask_every_step"] = bool(on)

    _mutate(_m)
    return bool(on)


def is_ask_every_step() -> bool:
    return bool(_load_store().get("ask_every_step"))


def clear_session_mode(session_id: str) -> None:
    def _m(store: dict) -> None:
        store["sessions"].pop(str(session_id or "").strip(), None)

    _mutate(_m)


def snapshot() -> dict:
    return _load_store()


# ── 消息前缀（每任务可切的用户面） ────────────────────────────────

def parse_mode_prefix(text: str) -> tuple[str, str]:
    """消息前缀 → (模式, 去前缀文本)。无前缀返回 ("", 原文)。

    前缀本身保留在原文里随消息进 LLM（模型当回合即知模式），这里只负责识别。
    """
    s = str(text or "")
    stripped = s.lstrip()
    for prefix, mode in _MODE_PREFIXES:
        if stripped.upper().startswith(prefix.upper()):
            return mode, stripped[len(prefix):].lstrip()
    return "", s


def extract_text(prompt) -> str:
    """ACP prompt blocks → 纯文本（与 soulmate_agent 其他钩子同款提取）。"""
    out = ""
    for block in prompt or []:
        if hasattr(block, "text"):
            out += str(block.text or "")
        elif isinstance(block, dict) and block.get("type") == "text":
            out += str(block.get("text", "") or "")
    return out


# ── 只读/改动性判定（演练/指导零操作的边界） ──────────────────────

def is_readonly(tool_name: str, tool_args: dict) -> bool:
    """只读=查/看/搜（演练/指导放行）；其余一律改动性（fail-closed）。"""
    name = str(tool_name or "")
    if name in READONLY_TOOLS:
        return True
    if name == "browser":
        args = tool_args if isinstance(tool_args, dict) else {}
        action = str(args.get("action") or "").strip().lower()
        if action in _BROWSER_READONLY_ACTIONS:
            return True
        if action == "vault" and str(args.get("op") or "").strip() == "list":
            return True
    return False


def is_mutating(tool_name: str, tool_args: dict) -> bool:
    return not is_readonly(tool_name, tool_args)


# ── 演练/指导的合成结果文案（改这三段=改给模型的行为指令） ─────────

def dryrun_block(tool_name: str, tool_args: dict) -> str:
    brief = json.dumps(tool_args, ensure_ascii=False)[:220]
    return (
        f"[DRY RUN·演练模式] 本步是真实操作（{tool_name} {brief}），已拦截未执行"
        f"（演练=只出计划零操作）。请把它记为一条计划步骤，并把完整计划"
        f"（编号步骤：做什么/在哪做/用什么参数）输出给用户确认；"
        f"不要尝试任何真实操作，也不要重试本工具。用户确认后切「执行」模式再动手。"
    )


def guide_block(tool_name: str, tool_args: dict) -> str:
    brief = json.dumps(tool_args, ensure_ascii=False)[:220]
    return (
        f"[GUIDE·指导模式] 本步（{tool_name} {brief}）不由 agent 执行。请输出一张"
        f"步骤提示卡让用户自己动手完成，格式：📌 步骤 N｜做什么｜在哪操作｜要点"
        f"（要填的值/要点的按钮名）；可以用只读工具查看现状让指引更准，"
        f"但一切改动性操作都只提示不执行，不要重试本工具。"
    )


def mode_label(mode: str) -> str:
    return {MODE_ACT: "执行", MODE_DRYRUN: "演练", MODE_GUIDE: "指导"}.get(mode, mode)


# ── HTTP 面（acp-proxy app.py 挂载一次）：默认态/每任务/每步必问 ──────

def install(app) -> None:
    """挂进 acp-proxy 的 FastAPI app（app.py 调一次）。

    - GET  /api/task-mode            当前默认态+每步必问+会话覆盖
    - POST /api/task-mode            {mode?, session_id?, default?, ask_every_step?}
      mode+session_id=每任务切模式；mode+default=true（或缺 session_id）=改默认态
    """

    @app.get("/api/task-mode")
    async def _task_mode_get(session_id: str = ""):
        store = snapshot()
        sid = str(session_id or "").strip()
        return {
            "default_mode": store["default_mode"],
            "ask_every_step": store["ask_every_step"],
            "mode": get_mode(sid) if sid else store["default_mode"],
            "session_mode": store["sessions"].get(sid) if sid else None,
            "modes": list(MODES),
        }

    @app.post("/api/task-mode")
    async def _task_mode_set(req: dict):
        out: dict = {"ok": True}
        if "ask_every_step" in (req or {}):
            out["ask_every_step"] = set_ask_every_step(bool(req.get("ask_every_step")))
        mode = str((req or {}).get("mode") or "").strip().lower()
        sid = str((req or {}).get("session_id") or "").strip()
        if mode:
            if sid and not bool((req or {}).get("default")):
                out["mode"] = set_session_mode(sid, mode)
                out["scope"] = "session"
            else:
                out["mode"] = set_default_mode(mode)
                out["scope"] = "default"
        store = snapshot()
        out.update({
            "default_mode": store["default_mode"],
            "ask_every_step": store["ask_every_step"],
            "session_mode": store["sessions"].get(sid) if sid else None,
        })
        return out
