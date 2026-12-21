# -*- coding: utf-8 -*-
"""审批底线 floors — 提示前预闸门（借鉴 Hermes approval/floors.py，borrow-list #4）

决策永不进提示（decisions that never reach a prompt）：
1. 硬线拦截（hardline）：sudo -S 密码管道、递归删根/系统目录/家目录、fork bomb、
   裸块设备写入、mkfs/dd 毁盘、反弹 shell —— 任何模式、任何审批都不可放行。
2. 用户 deny glob 黑名单（审批弹窗「永不允许」落此清单，也可手工写 glob）：
   fnmatch glob，对去混淆变体匹配（`r\\m`、`git st"atus"`、`$'\\x72m'` 式引号/
   转义技巧绕不过）。
3. 永久命令允许清单（审批弹窗「总是允许」落此清单）：一次允许永不再问 —— 引擎
   返回 ask 也直接放行，不弹窗。复合命令（未加引号的 ;|&<>`$() ）不享此捷径，
   引号内的元字符是字面参数不受牵连（Hermes `_has_allowlist_shell_operator` 同语义）。

执行位置：在 yolo / 关审批 / 引擎任何模式之前 —— floors 是 PermissionGate.check
与 soulmate_agent._request_tool_approval 的共同前置。禁平行第二套权限：评估本体
仍是 opensoul src/immune/permission_engine.py，本模块只做「永不进提示」的窄预闸门，
deny/allow 之外的一切判定仍由引擎承担。

安全默认：清单配置文件存在但读不出/结构损坏 → 宁可全拦（policy-unverified），与
Hermes `_match_user_deny_rule` 的 FailedConfigRead 语义一致；文件不存在=没有规则，
不是读不出。

按用户级持久化：data/permission_floors/<user_id>.json（SOULMATE_FLOORS_DIR 可覆写
目录，测试用）；写入原子替换+跨进程 flock，读-改-写不丢条目。
"""

import fnmatch
import hashlib
import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

logger = logging.getLogger("acp-agent.permission_floors")

STORE_VERSION = 1
DEFAULT_USER = "default"

# ── 工具调用载荷提取 ─────────────────────────────────────────────

_COMMAND_KEYS = ("command", "cmd", "code", "script")


def command_of(tool_name: str, tool_args: dict) -> str:
    """调用载荷里的命令/代码文本（terminal 的 command、execute_code 的 code、
    batch_execute 的 script 等）。没有命令载荷的工具返回空串。"""
    if not isinstance(tool_args, dict):
        return ""
    for key in _COMMAND_KEYS:
        val = tool_args.get(key)
        if isinstance(val, str) and val.strip():
            return val
    return ""


def call_signature(tool_name: str, tool_args: dict) -> str:
    """调用签名（与 permission_gate._call_signature 同一实现，gate 侧从此处引用）：
    sha256(tool_name:args-json)[:24]。"""
    try:
        payload = json.dumps(tool_args, ensure_ascii=False, sort_keys=True)
    except (TypeError, ValueError):
        payload = str(tool_args)
    return hashlib.sha256(f"{tool_name}:{payload}".encode()).hexdigest()[:24]


# ── 去混淆变体（deny glob / hardline 的匹配面） ──────────────────

_ANSI_C_RE = re.compile(r"\$'((?:[^'\\]|\\.)*)'", re.DOTALL)
_ANSI_C_ESCAPES = {
    "n": "\n", "t": "\t", "r": "\r", "a": "\a", "b": "\b",
    "f": "\f", "v": "\v", "\\": "\\", "'": "'", '"': '"',
}


def _expand_ansi_c_quotes(s: str) -> str:
    """$'\\x72m' → 'rm'：ANSI-C 引号转义展开（Hermes ansi_c.expand_ansi_c_quotes 同义，
    保留外层单引号交给下一步引号剥离统一处理）。"""
    def _repl(m: re.Match) -> str:
        body = m.group(1)
        out: list[str] = []
        i = 0
        while i < len(body):
            ch = body[i]
            if ch == "\\" and i + 1 < len(body):
                nxt = body[i + 1]
                hex_m = re.match(r"[0-9a-fA-F]{2}", body[i + 2:i + 4] or "")
                if nxt == "x" and hex_m:
                    out.append(chr(int(hex_m.group(0), 16)))
                    i += 4
                    continue
                if nxt in "01234567":
                    oct_m = re.match(r"[0-7]{1,3}", body[i + 1:])
                    assert oct_m is not None
                    out.append(chr(int(oct_m.group(0), 8) & 0xFF))
                    i += 1 + len(oct_m.group(0))
                    continue
                out.append(_ANSI_C_ESCAPES.get(nxt, nxt))
                i += 2
                continue
            out.append(ch)
            i += 1
        return "'" + "".join(out) + "'"

    return _ANSI_C_RE.sub(_repl, s)


def _strip_quote_chars(s: str) -> str:
    """去引号/反斜杠混淆：git st"atus" → git status，r\\m → rm，su\"\"do → sudo。"""
    return s.replace("'", "").replace('"', "").replace("\\", "")


def _collapse_ws(s: str) -> str:
    return " ".join(s.split())


def normalize_variants(command: str) -> list[str]:
    """命令的去混淆变体集合（全部按原文保留大小写，匹配时统一 lower）。

    覆盖：原文、ANSI-C 展开、去引号/反斜杠、空白归一的组合 —— `r\\m`、
    `git st"atus"`、`$'\\x72m'` 式技巧都在某个变体上还原成直白形。
    """
    if not command:
        return []
    bases = [command]
    expanded = _expand_ansi_c_quotes(command)
    if expanded != command:
        bases.append(expanded)
    variants: list[str] = []
    for base in bases:
        for cand in (base, _strip_quote_chars(base),
                     _collapse_ws(base), _collapse_ws(_strip_quote_chars(base))):
            if cand and cand not in variants:
                variants.append(cand)
    return variants


# ── 硬线拦截（无条件、永不进提示，对去混淆变体匹配） ──────────────
# (regex, description)。与 opensoul BUILTIN_HARD_DENY / permission_gate
# _DEGRADED_HARD_PATTERNS 同族毁机形 + Hermes 借鉴点名的 sudo -S 密码管道。
_HARDLINE_PATTERNS: tuple[tuple[str, str], ...] = (
    # sudo -S 密码管道（Hermes sudo_stdin guard 同义：禁止向 sudo -S 喂密码）
    (r"\|[^\n]*\bsudo\b[^\n]*?(?:\s-S\b|--stdin\b)",
     "password piping into 'sudo -S' (brute-force vector)"),
    (r"\bsudo\b[^\n]*?(?:\s-S\b|--stdin\b)[^\n]*?(?:<<<|<<|<\s)",
     "password redirection into 'sudo -S' (brute-force vector)"),
    # 递归删除根 / 系统目录 / 家目录
    (r"\brm\s+(?:-{1,2}(?:[a-zA-Z]*[rf][a-zA-Z]*|recursive|force)\s+){1,2}"
     r"/(?:\s|$|\*)",
     "recursive delete of root filesystem"),
    (r"\brm\s+(?:-{1,2}(?:[a-zA-Z]*[rf][a-zA-Z]*|recursive|force)\s+){1,2}"
     r"(?:/etc|/usr|/var|/boot|/bin|/sbin|/lib|/home|/root)(?:/\*?)?(?:\s|$)",
     "recursive delete of a system directory"),
    (r"\brm\s+(?:-{1,2}(?:[a-zA-Z]*[rf][a-zA-Z]*|recursive|force)\s+){1,2}"
     r"(?:~|\$HOME|\$\{HOME\})(?:/\*?)?(?:\s|$)",
     "recursive delete of home directory"),
    # fork bomb
    (r":\(\)\{\s*:\|:&\s*\};:", "fork bomb"),
    # 毁盘
    (r"\bmkfs(?:\.\w+)?\b", "mkfs filesystem format"),
    (r"\bdd\b[^|;&\n]*\bof=/dev/(?:sd|hd|vd|nvme|xvd|mmcblk)",
     "dd write to raw block device"),
    (r">\s*/dev/(?:sd|hd|vd|nvme|xvd|mmcblk)", "redirect to raw block device"),
    (r"\bchmod\s+-R\s+777\s+/(?:\s|$|\*)", "chmod 777 on root filesystem"),
    (r"\bchown\s+-R\s+/(?:\s|$|\*)", "chown of root filesystem"),
    # 反弹 shell
    (r"/dev/(?:tcp|udp)/", "reverse shell via /dev/tcp"),
    (r"\bnc(?:at)?\b[^\n]*\s-e\s", "reverse shell via netcat -e"),
)

_HARDLINE_RE = tuple((re.compile(p, re.IGNORECASE), d) for p, d in _HARDLINE_PATTERNS)

_HARDLINE_BLOCK_PREFIX = (
    "BLOCKED (hardline): {description}。该命令在无条件拦截清单（审批底线 floors）上，"
    "不能经 agent 执行——即使关审批/yolo/任何权限模式也不行。不要重试或改写它"
    "（引号/转义变体同样被识别）；如确实需要，请用户本人在自己的终端里执行。"
)


def hardline_match(command: str) -> Optional[tuple[str, str]]:
    """对全部去混淆变体跑硬线规则，返回 (description, regex) 或 None。"""
    for variant in normalize_variants(command):
        for regex, desc in _HARDLINE_RE:
            if regex.search(variant):
                return desc, regex.pattern
    return None


# ── 复合命令判定（允许清单捷径的安全闸） ─────────────────────────
# Hermes floors._has_allowlist_shell_operator 简化同语义：引号内/反斜杠转义的
# 元字符是字面参数（cargo bench -- '^a(b|c)$' 不算复合）；未加引号的
# ;|&<>` 换行、$(...)、双引号里的 $ ` 会让命令变成复合形 → 不享允许清单捷径。

_SHELL_CONTROL_CHARS = frozenset("\n\r;&|<>`$")
_REINTERPRETED_ARGUMENT_RE = re.compile(
    r"(?:^|[ \t])(?:-[^-\s]*[ce]|--(?:command|eval|exec))(?:[= \t]|$)")


def _has_allowlist_shell_operator(command: str) -> bool:
    command = _expand_ansi_c_quotes(command or "")
    quote = None  # None | "'" | '"'
    has_reinterpretable = False
    i = 0
    n = len(command)
    while i < n:
        ch = command[i]
        if ch == "\\" and quote != "'":
            nxt = command[i + 1] if i + 1 < n else ""
            if nxt in _SHELL_CONTROL_CHARS:
                has_reinterpretable = True
            i += 2
            continue
        if quote is not None:
            if ch == quote:
                quote = None
            elif quote == '"' and ch in ("`", "$"):
                return True  # 双引号内展开仍活跃
            elif ch in _SHELL_CONTROL_CHARS:
                has_reinterpretable = True
        elif ch in ("'", '"'):
            quote = ch
        elif ch == "$":
            if i + 1 < n and command[i + 1] == "(":
                return True
        elif ch in _SHELL_CONTROL_CHARS and ch not in "()":
            return True
        i += 1
    if quote is not None:
        return True  # 引号不闭合，形状不可推理
    return has_reinterpretable and bool(_REINTERPRETED_ARGUMENT_RE.search(command))


# ── 语义风险步（openSkydive Top3-① 借鉴）：发送/删除/支付/提交类先弹 Allow/Skip ──
# 挂在 floors 的「永不进提示」两段（硬线/deny）之后、审批链之前——Allow 永远
# 不能放行硬线或 deny（不破硬线语义）。
# 如实声明：按描述/参数文本判风险**会漏**（不带风险词的危险操作判不出）——兜底
# 仍是硬线/deny 清单与引擎审批，本判据只做「先问一步」的轻量前置，不是安全边界。
_RISK_CATEGORY_PATTERNS: tuple[tuple[str, str], ...] = (
    ("delete",
     r"(?:^|[^a-z])(?:rm|del|erase|shred|truncate|unlink|remove|purge|wipe|drop)"
     r"(?:[^a-z]|$)|删除|移除|清空|作废|注销|销毁|丢弃|erase"),
    ("send",
     r"(?:^|[^a-z])(?:send|mail|email|smtp|push|publish|tweet|upload|post|deliver|forward)"
     r"(?:[^a-z]|$)|发送|发给|发出|邮件|推送|上传|发布|群发|投稿|转发|寄出"),
    ("pay",
     r"(?:^|[^a-z])(?:pay|purchase|buy|order|checkout|transfer|billing|refund|topup)"
     r"(?:[^a-z]|$)|支付|付款|下单|购买|转账|充值|缴费|结算|买单|退款|打款"),
    ("submit",
     r"(?:^|[^a-z])(?:submit|apply|filing|confirm)"
     r"(?:[^a-z]|$)|提交|申报|报送|报名|确认提交|呈报|递交|上报"),
)
_RISK_RE = tuple((c, re.compile(p, re.IGNORECASE)) for c, p in _RISK_CATEGORY_PATTERNS)

# 风险扫描面：工具名 + 命令/代码 + 语义参数键（不扫自由文本载荷——文件正文/
# 输入值里的"删除"两个字不是删除操作）。browser 的 type/fill 是数据录入，
# 风险在随后的 click（提交/发送按钮）上，故其 text（键入值）不进扫描面。
_RISK_SCAN_KEYS = ("action", "op", "text", "selector", "title", "name",
                   "url", "to", "subject", "target", "path", "label")


def risk_surface(tool_name: str, tool_args: dict) -> str:
    """风险判据的文本面：工具名+命令/代码+语义参数键（有意窄，见上）。"""
    parts = [str(tool_name or "")]
    cmd = command_of(tool_name, tool_args)
    if cmd:
        parts.append(cmd)
    if isinstance(tool_args, dict):
        action = str(tool_args.get("action") or "").strip().lower()
        for key in _RISK_SCAN_KEYS:
            if key in ("text", "label") and str(tool_name or "") == "browser" \
                    and action in ("type", "fill"):
                continue
            val = tool_args.get(key)
            if isinstance(val, str):
                parts.append(val)
    return " ".join(parts)


def risk_step(tool_name: str, tool_args: dict) -> Optional[str]:
    """语义风险分类：send/delete/pay/submit 或 None（非风险步）。

    命中即风险步 → 调用侧先弹 Allow/Skip；判据按描述判，会漏（见上声明）。
    """
    surface = risk_surface(tool_name, tool_args)
    if not surface.strip():
        return None
    for category, regex in _RISK_RE:
        if regex.search(surface):
            return category
    return None


# ── 清单条目：构造与匹配 ─────────────────────────────────────────

_GLOB_CHARS_RE = re.compile(r"([*?\[])")

_ENTRY_CALL_PREFIX = "call:"
_ENTRY_TOOL_PREFIX = "tool:"


def _escape_glob(text: str) -> str:
    """把真实命令文本转义成「精确匹配」glob（fnmatch 无官方转义，字符类包裹法）：
    * → [*]，? → [?]，[ → [[]。手工写入的裸 glob（含未转义元字符）仍是 glob。"""
    return _GLOB_CHARS_RE.sub(r"[\1]", text)


def entry_key(tool_name: str, tool_args: dict) -> str:
    """「总是允许/永不允许」按钮落清单时的条目键：
    命令类工具 → 空白归一后的命令文本（转义 glob 元字符=精确匹配）；
    无命令载荷的工具 → call:<调用签名>（同参重放命中）。"""
    cmd = _collapse_ws(command_of(tool_name, tool_args))
    if cmd:
        return _escape_glob(cmd)
    return _ENTRY_CALL_PREFIX + call_signature(tool_name, tool_args)


def _entry_matches(entry_key_str: str, tool_name: str, variants: list[str],
                   sig: str) -> bool:
    """条目 ↔ 调用匹配：call:<sig> 精确、tool:<name> 精确、其余按 glob 匹配
    去混淆变体（case-insensitive）。"""
    key = entry_key_str.strip()
    if not key:
        return False
    if key.startswith(_ENTRY_CALL_PREFIX):
        return key == _ENTRY_CALL_PREFIX + sig
    if key.startswith(_ENTRY_TOOL_PREFIX):
        return key == _ENTRY_TOOL_PREFIX + tool_name
    for variant in variants:
        if fnmatch.fnmatchcase(variant.lower().strip(), key.lower()):
            return True
    return False


# ── 按用户级持久化清单 ───────────────────────────────────────────

import fcntl  # noqa: E402  （跨进程读-改-写栅栏，放在标准导入尾部按字母序不适用故单列）


class PolicyUnverified(Exception):
    """清单配置存在但读不出（损坏/无权限/结构非法）→ 安全默认宁可全拦。"""


def _store_dir() -> Path:
    env = os.environ.get("SOULMATE_FLOORS_DIR", "").strip()
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "data" / "permission_floors"


def _safe_user(user_id: str) -> str:
    uid = (user_id or "").strip() or DEFAULT_USER
    if re.fullmatch(r"[A-Za-z0-9_.\-]+", uid):
        return uid
    return "u-" + hashlib.sha256(uid.encode()).hexdigest()[:16]


def _store_path(user_id: str) -> Path:
    return _store_dir() / f"{_safe_user(user_id)}.json"


def _empty_store(user_id: str) -> dict:
    return {"version": STORE_VERSION, "user_id": user_id or DEFAULT_USER,
            "deny": [], "always_allow": []}


def _parse_entries(raw, field: str, path: Path) -> list[dict]:
    """条目容忍两种形态：手工写的纯字符串 glob / 弹窗落的 {pattern, source, created_at}。
    结构非法（字段不是列表）= 配置读不出 → PolicyUnverified（宁可全拦）。"""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise PolicyUnverified(f"{path}: '{field}' 不是列表")
    out: list[dict] = []
    for item in raw:
        if isinstance(item, str):
            pattern = item.strip()
            if pattern:
                out.append({"pattern": pattern, "source": "config",
                            "created_at": ""})
        elif isinstance(item, dict):
            pattern = str(item.get("pattern") or "").strip()
            if pattern:
                out.append({
                    "pattern": pattern,
                    "source": str(item.get("source") or "config"),
                    "created_at": str(item.get("created_at") or ""),
                })
        else:
            raise PolicyUnverified(f"{path}: '{field}' 条目类型非法（{type(item).__name__}）")
    return out


def _load_store(user_id: str) -> dict:
    """读用户清单。文件不存在=无规则（合法空清单）；存在但读不出/损坏=
    PolicyUnverified（安全默认宁可全拦）。"""
    path = _store_path(user_id)
    if not path.exists():
        return _empty_store(user_id)
    try:
        raw_text = path.read_text(encoding="utf-8")
        data = json.loads(raw_text)
    except (OSError, UnicodeDecodeError) as e:
        raise PolicyUnverified(f"{path}: 读不出（{e}）") from e
    except json.JSONDecodeError as e:
        raise PolicyUnverified(f"{path}: JSON 损坏（{e}）") from e
    if not isinstance(data, dict):
        raise PolicyUnverified(f"{path}: 根结构不是对象")
    store = _empty_store(user_id)
    store["deny"] = _parse_entries(data.get("deny"), "deny", path)
    store["always_allow"] = _parse_entries(data.get("always_allow"), "always_allow", path)
    return store


def _save_store(user_id: str, store: dict) -> None:
    """原子写（tmp + os.replace）。"""
    path = _store_path(user_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    store = dict(store)
    store["version"] = STORE_VERSION
    store["user_id"] = user_id or DEFAULT_USER
    store["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    tmp.write_text(json.dumps(store, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    os.replace(tmp, path)


_modify_lock = threading.Lock()


def _mutate_store(user_id: str, mutate) -> dict:
    """读-改-写（进程内锁 + 跨进程 flock 栅栏），返回改后的 store。"""
    path = _store_path(user_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    with _modify_lock:
        lock_path = path.with_name(path.name + ".lock")
        with open(lock_path, "a+", encoding="utf-8") as lock_f:
            fcntl.flock(lock_f.fileno(), fcntl.LOCK_EX)
            try:
                store = _load_store(user_id)
                mutate(store)
                _save_store(user_id, store)
                return store
            finally:
                fcntl.flock(lock_f.fileno(), fcntl.LOCK_UN)


def _remove_entry(entries: list[dict], key: str) -> None:
    entries[:] = [e for e in entries if e.get("pattern") != key]


def record_always_allow(user_id: str, tool_name: str, tool_args: dict,
                        source: str = "modal") -> str:
    """「总是允许」：落永久允许清单（同条目的 deny/永不允许 同时撤下——用户最新
    决定优先）。返回落盘条目键。"""
    key = entry_key(tool_name, tool_args)

    def _mutate(store: dict) -> None:
        _remove_entry(store["deny"], key)
        if not any(e.get("pattern") == key for e in store["always_allow"]):
            store["always_allow"].append({
                "pattern": key, "source": source,
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            })

    _mutate_store(user_id, _mutate)
    logger.info("[floors] always-allow recorded: user=%s entry=%r", user_id, key)
    return key


def record_never_allow(user_id: str, tool_name: str, tool_args: dict,
                       source: str = "modal") -> str:
    """「永不允许」：落 deny 黑名单（同条目的 always_allow 同时撤下——用户最新
    决定优先）。返回落盘条目键。"""
    key = entry_key(tool_name, tool_args)

    def _mutate(store: dict) -> None:
        _remove_entry(store["always_allow"], key)
        if not any(e.get("pattern") == key for e in store["deny"]):
            store["deny"].append({
                "pattern": key, "source": source,
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            })

    _mutate_store(user_id, _mutate)
    logger.info("[floors] never-allow recorded: user=%s entry=%r", user_id, key)
    return key


def snapshot(user_id: str) -> dict:
    """当前用户清单快照（审计/测试/前端展示用）。

    配置读不出时抛 PolicyUnverified（调用方决定是否宁可全拦）。"""
    return _load_store(user_id)


# ── 评估入口 ─────────────────────────────────────────────────────

@dataclass
class FloorsDecision:
    """floors 预闸门判定。verdict: block=无条件拦 / bypass=永久允许清单直放
    （跳过弹窗，引擎 deny 仍生效）/ pass=交给引擎与审批流程。"""
    verdict: str
    reason: str = ""
    rule_source: str = ""
    rule_content: str = ""


def evaluate_preflight(user_id: str, tool_name: str, tool_args: dict) -> FloorsDecision:
    """floors「永不进提示」两段：硬线 + 用户 deny/永不允许。verdict: block | pass。

    这两段的判定绝不弹窗（决策永不进提示）——风险步 Allow/Skip 挂在本函数之后：
    Allow 永远不能放行 block（不破硬线语义）。配置读不出 → 一律 block。
    """
    try:
        store = _load_store(user_id)
    except PolicyUnverified as e:
        return FloorsDecision(
            verdict="block",
            reason=(
                "审批清单配置读不出（损坏或无权限），按安全默认宁可全拦："
                f"{e}。请修复该文件（或删除后重新配置 deny/允许清单），"
                "修复前所有工具调用一律拦截。"),
            rule_source="floors:policy-unverified",
            rule_content=str(e),
        )

    cmd = command_of(tool_name, tool_args)
    variants = normalize_variants(cmd)
    sig = call_signature(tool_name, tool_args)

    # 1. 硬线（对去混淆变体匹配，引号技巧绕不过）
    hit = hardline_match(cmd)
    if hit is not None:
        description, pattern = hit
        return FloorsDecision(
            verdict="block",
            reason=_HARDLINE_BLOCK_PREFIX.format(description=description),
            rule_source="floors:hardline",
            rule_content=pattern,
        )

    # 2. 用户 deny 黑名单 + 「永不允许」（glob 对去混淆变体匹配）
    for entry in store["deny"]:
        key = entry.get("pattern") or ""
        if _entry_matches(key, tool_name, variants, sig):
            return FloorsDecision(
                verdict="block",
                reason=(
                    f"BLOCKED: 命中用户 deny 规则（审批底线 deny 清单）'{key}'。"
                    "该操作被用户明确禁止，不能经 agent 执行——改写/引号变体同样"
                    "命中此规则。不要重试或换花样调用；如需放行请用户本人调整"
                    "deny 清单或审批决定。"),
                rule_source="floors:user-deny",
                rule_content=key,
            )
    return FloorsDecision(verdict="pass")


def evaluate(user_id: str, tool_name: str, tool_args: dict) -> FloorsDecision:
    """floors 评估：hardline → deny/永不允许 → always-allow（deny 恒胜 allow，
    与 Hermes「无条件块先于允许清单」同序）。配置读不出 → 一律 block。"""
    pre = evaluate_preflight(user_id, tool_name, tool_args)
    if pre.verdict == "block":
        return pre
    try:
        store = _load_store(user_id)
    except PolicyUnverified as e:  # 二次读损坏（极罕见）→ 与 preflight 同款宁可全拦
        return FloorsDecision(
            verdict="block",
            reason=f"审批清单配置读不出（损坏或无权限），按安全默认宁可全拦：{e}",
            rule_source="floors:policy-unverified",
            rule_content=str(e),
        )

    cmd = command_of(tool_name, tool_args)
    variants = normalize_variants(cmd)
    sig = call_signature(tool_name, tool_args)

    # 3. 永久允许清单（一次允许永不再问；带命令载荷的复合命令不享捷径）
    if not (cmd and _has_allowlist_shell_operator(cmd)):
        for entry in store["always_allow"]:
            key = entry.get("pattern") or ""
            if _entry_matches(key, tool_name, variants, sig):
                return FloorsDecision(
                    verdict="bypass",
                    reason=f"用户永久允许清单命中 '{key}'（一次允许永不再问）",
                    rule_source="floors:always-allow",
                    rule_content=key,
                )

    return FloorsDecision(verdict="pass")
