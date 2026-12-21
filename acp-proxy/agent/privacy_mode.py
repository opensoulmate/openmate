# -*- coding: utf-8 -*-
"""隐私模式（单应用可见性 + 不入历史 + 串流边界）——openSkydive Top3-③ 借鉴。

借鉴=学设计思路原生实现，零外部二进制/服务。openSkydive Private mode 精髓：
**可见性边界 + 数据最小化**——只共享指定应用、任务不入历史、UI 明示共享对象、
如实声明检查强度（"not a sandbox"）。对照本仓：凭据层已有零读取纪律（vault_audit），
缺的是「agent 只看得到/碰得到白名单内应用」的边界——本模块补上：

- **可见性白名单**：任务只允许操作/看到白名单内应用（browser 工具面 + 应用通道
  双侧都查同一真源，fail-closed：目标不明=不碰）。
- **不入历史**：隐私模式开启期间的会话记录不落任务内容（agent_messages 落占位
  注记，_save_message 单点收口）；持久记忆 MEMORY.md 同样不写（任务不写记忆/历史）。
- **串流边界**：Agent Screen 屏幕串流只串白名单内应用的画面（screen_capture 入口
  先查边界，白名单外/当前应用不明=拒绝出帧，禁先截后挡）。

真源与并发：data/privacy_mode.json（SOULMATE_PRIVACY_DIR 覆写=测试隔离），
tmp+os.replace 原子写 + flock 栅栏（agent 子进程与 acp-proxy 主进程共读写，
task_mode 同款）。如实声明：这是**可见性边界不是沙箱**——白名单内应用的任务
自身权限仍由 permission_floors/审批底线管辖；本模块不替代安全确认。
"""
import json
import logging
import os
import re
import threading
import time
from pathlib import Path

from agent import app_preferences as _prefs

logger = logging.getLogger("acp-agent.privacy-mode")

# 白名单有界（隐私面同样小而有界）
MAX_WHITELIST = 20
MAX_ENTRY = 64

# 历史占位（不入历史=会话记录不落任务内容；行还在，内容不落）
HISTORY_PLACEHOLDER = "（隐私模式：本任务内容不入历史）"

# 只看/只碰应用的动作（目标须在白名单内）；close/resume/flows 清单等不看应用内容的
# 动作不按应用圈（如实边界：activity 用户操作流读取是 OpenSense 既有面，不在此列）
APP_SCOPED_ACTIONS = frozenset({
    "goto", "click", "type", "fill", "back", "eval", "snapshot", "screenshot",
    "vault", "replay",
})


def _store_dir() -> Path:
    env = os.environ.get("SOULMATE_PRIVACY_DIR", "").strip()
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "data"


def _store_path() -> Path:
    return _store_dir() / "privacy_mode.json"


def _empty_store() -> dict:
    return {"version": 1, "enabled": False, "whitelist": []}


def _clean_entry(entry: str) -> str:
    s = str(entry or "").strip()
    if not s or len(s) > MAX_ENTRY:
        return ""
    return s


def _load_store() -> dict:
    path = _store_path()
    if not path.exists():
        return _empty_store()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as e:
        # 配置损坏=按「隐私模式关」回落？不——fail-closed 语义只在开启期生效，
        # 读不出时无法证明用户开了隐私模式；如实告警并回落关闭（安全底线另有
        # floors/审批，隐私模式是数据最小化面不是权限面）。
        logger.warning("[privacy-mode] 配置读不出，回落关闭: %s", e)
        return _empty_store()
    if not isinstance(data, dict):
        return _empty_store()
    store = _empty_store()
    store["enabled"] = bool(data.get("enabled"))
    wl = data.get("whitelist")
    if isinstance(wl, list):
        seen = []
        for e in wl[:MAX_WHITELIST]:
            e = _clean_entry(e)
            if e and e not in seen:
                seen.append(e)
        store["whitelist"] = seen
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


# ── 状态读写 ─────────────────────────────────────────────────────

def is_enabled() -> bool:
    return bool(_load_store().get("enabled"))


def snapshot() -> dict:
    store = _load_store()
    return {"enabled": store["enabled"], "whitelist": store["whitelist"],
            "max_whitelist": MAX_WHITELIST}


def set_enabled(on: bool) -> bool:
    def _m(store: dict) -> None:
        store["enabled"] = bool(on)

    _mutate(_m)
    logger.info("[privacy-mode] enabled=%s", bool(on))
    return bool(on)


def set_whitelist(entries) -> list:
    out: list = []
    for e in (entries or []):
        e = _clean_entry(e)
        if e and e not in out:
            out.append(e)
    if len(out) > MAX_WHITELIST:
        raise ValueError(f"白名单超界（最多 {MAX_WHITELIST} 项）")

    def _m(store: dict) -> None:
        store["whitelist"] = out

    _mutate(_m)
    return out


# ── 可见性边界判定（browser 工具面/应用通道/串流面共用同一判据）────────

def _entry_matches(entry: str, target: str) -> bool:
    """白名单项 × 目标（URL/文本）匹配：域名（含子域）/应用名提及/精确串。"""
    entry = str(entry or "").strip().lower()
    s = str(target or "")
    if not entry or not s:
        return False
    host = _prefs._host_of(s)
    if host and (host == entry or host.endswith("." + entry)):
        return True
    if host and _prefs._domain_match(host, entry):
        return True
    # 应用名/精确串提及（文本目标）
    if entry in s.lower():
        return True
    # 白名单项是应用名 → 应用注册表里的域名也算命中
    rec = _prefs._load_store().get("apps", {}).get(entry)
    if rec:
        if any(_prefs._domain_match(host, d) for d in rec.get("domains") or []):
            return True
        if len(entry) >= 2 and entry in s:
            return True
    return False


def check_app(target: str) -> tuple:
    """可见性判定 → (allowed, reason)。

    隐私模式关=放行（零行为变化）；开=目标命中白名单才放行。
    目标为空=fail-closed 拒绝（看不清=不碰）。
    """
    if not is_enabled():
        return True, ""
    store = _load_store()
    wl = store["whitelist"]
    s = str(target or "").strip()
    if not s:
        return False, ("🔒 隐私模式：当前应用不明，拒绝操作/查看"
                       "（fail-closed——白名单外/看不清就碰不到）")
    for entry in wl:
        if _entry_matches(entry, s):
            return True, ""
    brief = s if len(s) <= 60 else s[:57] + "..."
    return False, (
        f"🔒 隐私模式：「{brief}」不在可见应用白名单——本操作已拒绝"
        f"（任务只允许操作/看到白名单内应用；如需放开请在 设置→工具权限→隐私模式 白名单添加）"
    )


def check_screen(current_target: str) -> tuple:
    """Agent Screen 串流边界：白名单内应用才出帧（当前应用不明=拒绝，先截后挡=泄漏）。"""
    return check_app(current_target)


def redact_history_content(content: str) -> str:
    """不入历史：隐私模式开启期的会话内容 → 占位（真内容绝不落库）。"""
    if not is_enabled():
        return content
    return HISTORY_PLACEHOLDER


def redact_row(content: str, metadata=None, attachments=None):
    """历史行统一净化（所有 agent_messages 写入口共用）→ (content, metadata, attachments)。

    隐私模式开启期：内容→占位、附件→无、metadata 并入 privacy_redacted 标记；
    关闭期三者原样（零行为变化）。落库行的唯一净化真源——增量落库 UPDATE 与
    最终接管 UPDATE 同样要过这里（只堵 INSERT 会从进度行 UPDATE 漏，实测实证）。
    """
    if not is_enabled():
        return content, metadata, attachments
    try:
        _md = json.loads(metadata) if metadata else {}
        if not isinstance(_md, dict):
            _md = {}
    except Exception:  # noqa: BLE001 — 坏 JSON 不阻断净化
        _md = {}
    _md["privacy_redacted"] = True
    return HISTORY_PLACEHOLDER, json.dumps(_md, ensure_ascii=False), None


def memory_write_allowed() -> tuple:
    """隐私任务不写记忆/历史：MEMORY.md 面在隐私模式开启期拒写。"""
    if not is_enabled():
        return True, ""
    return False, ("🔒 隐私模式：本任务内容不写入记忆/历史——"
                   "隐私任务结束后再用 memory_append 记要跨会话留的东西")


# ── HTTP 面（acp-proxy app.py 挂载一次）：设置面板开关/白名单 ─────────

def install(app) -> None:
    """挂进 acp-proxy 的 FastAPI app（app.py 调一次）。

    - GET  /api/privacy-mode   {enabled, whitelist}
    - POST /api/privacy-mode   {enabled?, whitelist?}
    """

    @app.get("/api/privacy-mode")
    async def _privacy_get():
        return snapshot()

    @app.post("/api/privacy-mode")
    async def _privacy_set(req: dict):
        out: dict = {"ok": True}
        req = req or {}
        if "enabled" in req:
            out["enabled"] = set_enabled(bool(req.get("enabled")))
        if "whitelist" in req:
            try:
                out["whitelist"] = set_whitelist(req.get("whitelist") or [])
            except ValueError as e:
                return {"ok": False, "error": str(e), **snapshot()}
        out.update(snapshot())
        return out
