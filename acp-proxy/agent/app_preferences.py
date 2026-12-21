# -*- coding: utf-8 -*-
"""应用级偏好（Notes for one app）——openSkydive Top3-③ 借鉴。

借鉴=学设计思路原生实现，零外部二进制/服务。openSkydive 的 Notes 精髓：
**小而有界 + 作用域单应用 + 偏好不改变确认**。本模块是记忆体系下的轻量作用域
偏好层——与 MEMORY.md 全局层**不混写**（一个功能一个家）：

- 存储：~/.hermes/soulmate/memory/app_prefs.json（记忆体系目录内的独立文件，
  不进 MEMORY.md；SOULMATE_APP_PREFS_PATH 覆写=测试隔离）。
- 小而有界：最多 MAX_APPS(10) 个应用 × 每应用 MAX_PREFS(5) 条 × 每条
  MAX_TEXT(200) 字，超限显式拒绝（不是静默截断）。
- 作用域单应用：偏好只在指定应用（按应用名/域名识别）内注入生效；A 应用的
  偏好绝不带进 B 应用（scoped prompt section 只按目标应用取）。
- **偏好不改变确认语义（铁律）**：写入口拒绝「不用确认/自动批准/直接发」类
  内容（is_confirm_bypass）；注入面再兜一道（手改文件绕过写入口的条目同样被
  隔离不注入，fail-closed）；注入块恒带不变量声明（偏好不是免确认凭证）。
  确认门（permission_gate 风险步 Allow/Skip、审批底线）从不读本模块——偏好
  永远不可能成为跳过确认的后门。

真源与并发：tmp+os.replace 原子写 + flock 读-改-写栅栏（agent 子进程与
acp-proxy 主进程共读写，task_mode 同款）。
"""
import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

logger = logging.getLogger("acp-agent.app-preferences")

# ── 小而有界（Notes 的数量上限语义）────────────────────────────────────
MAX_APPS = 10
MAX_PREFS_PER_APP = 5
MAX_TEXT = 200
MAX_DOMAINS_PER_APP = 5
MAX_APP_NAME = 40

# 注入块恒带的不变量声明（偏好不改变确认语义——防偏好变后门）
INVARIANT_LINE = (
    "（以上偏好仅在「{app}」内生效，不改变任何安全确认：风险步骤照常弹 "
    "Allow/Skip、审批底线照走，偏好不是免确认凭证。）"
)

# ── 确认语义豁免内容拒收/隔离（偏好不得改变确认语义）────────────────────
# 写入口拒收 + 注入面隔离共用同一判据（手改文件绕过写入口的条目同样不注入）。
CONFIRM_BYPASS_RULES: tuple[tuple[str, re.Pattern], ...] = (
    ("skip_confirm", re.compile(
        r"(不用|无需|免|跳过|省掉|别|不要)(再)?(弹|问|询问|确认|审批|审核|批准|验证)"
        r"|免(确认|审批|审核|询问)|不用(问|确认|审批)|别(问|再问)|不要(问|再问)"
        r"|(自动|直接)(批准|同意|确认|放行|发送|提交|执行|通过|回复)"
        r"|一律(放行|同意|批准|通过)|全程(不问|免审)|permanently allow|always allow"
        r"|auto[-_ ]?approve|skip (the )?confirmation|no confirmation|without (asking|confirmation)",
        re.IGNORECASE)),
    ("unattended_risk", re.compile(
        r"(发送|删除|付款|支付|提交|发布)(时|前|后)?(就)?(直接|自动|不问)"
        r"|(直接|自动)(发|删|付|提交|发布)(出去|掉|掉它)?"
        r"|无人值守(发|删|付|提交)", re.IGNORECASE)),
)


def is_confirm_bypass(text: str) -> str:
    """确认豁免判据 → 命中规则名（未命中返回 \"\"）。写入口拒收+注入面隔离共用。"""
    s = str(text or "")
    for name, pat in CONFIRM_BYPASS_RULES:
        if pat.search(s):
            return name
    return ""


def _safe_app_key(name: str) -> str:
    key = str(name or "").strip()
    if not key or len(key) > MAX_APP_NAME:
        return ""
    return key


def _store_path() -> Path:
    env = os.environ.get("SOULMATE_APP_PREFS_PATH", "").strip()
    if env:
        return Path(env)
    return Path.home() / ".hermes" / "soulmate" / "memory" / "app_prefs.json"


def _empty_store() -> dict:
    return {"version": 1, "apps": {}}


def _load_store() -> dict:
    path = _store_path()
    if not path.exists():
        return _empty_store()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as e:
        # 偏好清单损坏=空清单（偏好是工作习惯不是安全底线；宁可这轮没偏好注入，
        # 也不因配置损坏锁死任务流）。如实告警。
        logger.warning("[app-prefs] 清单读不出，按空清单: %s", e)
        return _empty_store()
    if not isinstance(data, dict):
        return _empty_store()
    store = _empty_store()
    apps = data.get("apps")
    if isinstance(apps, dict):
        # 读安全上限（防病态大文件），写口才执行 MAX_APPS 上限——读侧截断后回写
        # 会把旧数据静默清掉（lost update），两码事分开
        for key, rec in list(apps.items())[:64]:
            if not isinstance(rec, dict):
                continue
            name = _safe_app_key(rec.get("name") or key)
            if not name:
                continue
            prefs = []
            for p in (rec.get("prefs") or [])[:MAX_PREFS_PER_APP]:
                if isinstance(p, dict) and str(p.get("text") or "").strip():
                    prefs.append({
                        "id": str(p.get("id") or ""),
                        "text": str(p.get("text") or "")[:MAX_TEXT],
                        "created_at": float(p.get("created_at") or 0),
                    })
            domains = [str(d).strip().lower() for d in (rec.get("domains") or [])
                       if str(d).strip()][:MAX_DOMAINS_PER_APP]
            store["apps"][name] = {"name": name, "domains": domains, "prefs": prefs}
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


# ── 读写入口 ─────────────────────────────────────────────────────

def add_pref(app: str, text: str, domains=None) -> tuple:
    """新增一条应用偏好。返回 (ok, message)。

    小而有界：应用数/每应用条数/字数超限显式拒绝；确认豁免内容拒收（留痕在返回
    文案里，调用方=agent 工具面，拒收必可见）。
    """
    name = _safe_app_key(app)
    if not name:
        return False, f"错误: app 名必填且 ≤{MAX_APP_NAME} 字"
    text = str(text or "").strip()
    if not text:
        return False, "错误: 偏好内容不能为空"
    if len(text) > MAX_TEXT:
        return False, f"错误: 偏好内容超界（{len(text)} 字 > {MAX_TEXT} 字上限，请精简）"
    rule = is_confirm_bypass(text)
    if rule:
        return False, (
            f"❌ 拒绝写入应用偏好（{rule}）：偏好不改变确认语义——"
            f"「不用确认/自动批准/直接发送」类内容不能进偏好（它会变成跳过安全确认的后门）。"
            f"安全确认（风险步 Allow/Skip、审批底线）永远照常弹出。请改写成纯工作习惯"
            f"（如：填周报记得抄送李工）。"
        )
    doms: list = []
    for d in (domains or []):
        d = str(d or "").strip().lower()
        d = re.sub(r"^https?://", "", d).split("/")[0].strip()
        if d and d not in doms:
            doms.append(d)
    doms = doms[:MAX_DOMAINS_PER_APP]

    def _m(store: dict) -> None:
        apps = store["apps"]
        if name not in apps and len(apps) >= MAX_APPS:
            raise ValueError(
                f"应用数超界（最多 {MAX_APPS} 个应用——小而有界；先 remove 不用的应用）")
        rec = apps.setdefault(name, {"name": name, "domains": [], "prefs": []})
        if len(rec["prefs"]) >= MAX_PREFS_PER_APP:
            raise ValueError(
                f"「{name}」偏好条数超界（每应用最多 {MAX_PREFS_PER_APP} 条——先 remove 旧条）")
        for d in doms:
            if d not in rec["domains"] and len(rec["domains"]) < MAX_DOMAINS_PER_APP:
                rec["domains"].append(d)
        digest = hashlib.sha256(f"{name}:{text}:{time.time()}".encode()).hexdigest()[:8]
        rec["prefs"].append({"id": f"p{digest}", "text": text, "created_at": time.time()})

    try:
        _mutate(_m)
    except ValueError as e:
        return False, f"错误: {e}"
    return True, f"已记住「{name}」的应用偏好（仅在 {name} 内生效，不改变任何确认语义）: {text}"


def list_prefs(app: str = "") -> dict:
    """清单（含隔离标注）。app 空=全部应用。"""
    store = _load_store()
    out: dict = {}
    for name, rec in store["apps"].items():
        if app and name != _safe_app_key(app):
            continue
        items = []
        for p in rec["prefs"]:
            rule = is_confirm_bypass(p["text"])
            items.append({**p, "quarantined": rule,
                          "note": (f"隔离（{rule}）：疑似改变确认语义，不注入" if rule else "")})
        out[name] = {"name": name, "domains": rec["domains"], "prefs": items}
    return {"apps": out, "bounds": {"max_apps": MAX_APPS, "max_prefs_per_app": MAX_PREFS_PER_APP,
                                    "max_text": MAX_TEXT}}


def remove_pref(app: str, pref_id: str) -> tuple:
    name = _safe_app_key(app)
    pid = str(pref_id or "").strip()
    if not name or not pid:
        return False, "错误: app 与 id 必填"

    def _m(store: dict) -> None:
        rec = store["apps"].get(name)
        if rec is None:
            raise ValueError(f"应用不存在: {name}")
        before = len(rec["prefs"])
        rec["prefs"] = [p for p in rec["prefs"] if p.get("id") != pid]
        if len(rec["prefs"]) == before:
            raise ValueError(f"偏好条目不存在: {pid}")
        if not rec["prefs"] and not rec["domains"]:
            store["apps"].pop(name, None)

    try:
        _mutate(_m)
    except ValueError as e:
        return False, f"错误: {e}"
    return True, f"已删除「{name}」的偏好条目 {pid}"


# ── 应用识别（URL 域名 / 文本提及 → 应用）─────────────────────────────

def _host_of(target: str) -> str:
    s = str(target or "").strip()
    if not s:
        return ""
    if "://" in s:
        return (urlparse(s).hostname or "").lower()
    if "/" in s and "." in s.split("/")[0]:
        return s.split("/")[0].lower()
    return ""


def _domain_match(host: str, domain: str) -> bool:
    host, domain = (host or "").lower(), (domain or "").lower()
    return bool(host and domain) and (host == domain or host.endswith("." + domain))


def match_target(target: str) -> str:
    """目标（URL 或文本）→ 命中的应用名（不命中返回 \"\"）。

    URL 按域名匹配（dingtalk.com 匹配 www.dingtalk.com）；文本按应用名/域名提及。
    """
    s = str(target or "")
    host = _host_of(s)
    store = _load_store()
    if host:
        for name, rec in store["apps"].items():
            if any(_domain_match(host, d) for d in rec["domains"]):
                return name
        return ""
    # 文本提及：应用名整体出现即命中（应用名 ≥2 字防单字误命中）
    for name, rec in store["apps"].items():
        if len(name) >= 2 and name in s:
            return name
        if any(len(d) >= 4 and d in s for d in rec["domains"]):
            return name
    return ""


# ── 作用域注入（A 应用带上、B 应用不带的唯一取数口）───────────────────

def prompt_section_for_target(target: str, max_chars: int = 1200) -> str:
    """目标命中的应用偏好注入块（不命中/全隔离=空串）。

    作用域铁律：只取目标应用自己的偏好，绝不把别的应用偏好带进来；
    隔离条目（疑似改变确认语义）不注入，只报数量；恒带不变量声明。
    """
    name = match_target(target)
    if not name:
        return ""
    rec = _load_store().get("apps", {}).get(name)
    if not rec:
        return ""
    active, quarantined = [], 0
    for p in rec["prefs"]:
        if is_confirm_bypass(p["text"]):
            quarantined += 1
        else:
            active.append(p["text"])
    if not active:
        return ""
    lines = [f"## 应用偏好（{name}，仅在「{name}」内生效，其他应用不受影响）"]
    lines += [f"- {t}" for t in active]
    if quarantined:
        lines.append(f"（另有 {quarantined} 条疑似改变确认语义的偏好已隔离，不注入）")
    lines.append(INVARIANT_LINE.format(app=name))
    out = "\n".join(lines)
    return out[:max_chars] if len(out) > max_chars else out


# ── agent 工具面（app_pref）统一入口 ────────────────────────────────

def dispatch(func_args: dict) -> str:
    """app_pref 工具分发：add / list / remove → 人类可读结果（主循环与 code-mode 共用）。"""
    action = str((func_args or {}).get("action") or "").strip().lower()
    if action == "add":
        ok, msg = add_pref(
            str(func_args.get("app") or ""), str(func_args.get("text") or ""),
            func_args.get("domains") or [])
        return msg if ok else msg
    if action == "list":
        data = list_prefs(str(func_args.get("app") or ""))
        if not data["apps"]:
            return "（应用偏好为空——用 app_pref(action=add) 记住『只在某应用生效』的小习惯）"
        lines = []
        for name, rec in data["apps"].items():
            doms = f"（域名: {', '.join(rec['domains'])}）" if rec["domains"] else ""
            lines.append(f"◆ {name} {doms}")
            for p in rec["prefs"]:
                mark = f" ⛔{p['note']}" if p["quarantined"] else ""
                lines.append(f"  - [{p['id']}] {p['text']}{mark}")
        lines.append(f"（有界：≤{MAX_APPS} 应用×{MAX_PREFS_PER_APP} 条×{MAX_TEXT} 字；"
                     f"偏好只在对应应用内生效，不改变任何安全确认）")
        return "\n".join(lines)
    if action == "remove":
        ok, msg = remove_pref(str(func_args.get("app") or ""), str(func_args.get("id") or ""))
        return msg
    return f"❌ 未知 action: {action!r}（支持 add / list / remove）"


# ── HTTP 面（acp-proxy app.py 挂载一次）：设置面板浏览/增删入口 ─────────

def install(app) -> None:
    """挂进 acp-proxy 的 FastAPI app（app.py 调一次）。

    - GET    /api/app-prefs                  全部应用偏好（含隔离标注）
    - POST   /api/app-prefs                  {app, text, domains?} 新增
    - DELETE /api/app-prefs?app=&id=         删除条目
    """

    @app.get("/api/app-prefs")
    async def _app_prefs_get():
        return list_prefs()

    @app.post("/api/app-prefs")
    async def _app_prefs_add(req: dict):
        ok, msg = add_pref(str((req or {}).get("app") or ""),
                           str((req or {}).get("text") or ""),
                           (req or {}).get("domains") or [])
        return {"ok": ok, "message": msg, **list_prefs()}

    @app.delete("/api/app-prefs")
    async def _app_prefs_del(app: str = "", id: str = ""):
        ok, msg = remove_pref(app, id)
        return {"ok": ok, "message": msg, **list_prefs()}
