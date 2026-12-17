"""egress_proxy — Egress 凭据注入代理（iron-proxy 思路，Hermes 借鉴清单第 11 件）。

远程执行侧（agent 子进程 / CLI agent）只持**不透明代理 token**；真 API key 永远
留在宿主侧本代理里——agent 调外部 API 时把请求打到本代理路由（http://127.0.0.1:
<port>/e/<binding_id>），代理在宿主侧把 token 换成真 key 再转发上游。agent 的
env/上下文/日志零真 key；token 泄露 ≠ 真 key 泄露（token 只在本代理、只对绑定的
上游、只在白名单内可用）。

四件套（对应任务验收）：
①凭据注入：protect_agent_env()/provision_group() 在 spawn 注入点把真 key 别名值
  换成 token、把 base_url 别名换成代理路由；真 key 在**请求时**从单一真源解析
  （utils.llm_config 口径：opensoul/.env → acp-proxy/.env → 进程环境，XIAOMI_*
  另有 gland 口径 ~/.hermes/.env 兜底）注入 Authorization/x-api-key 等鉴权位。
②出网白名单：上游 host 必须命中白名单（默认收紧：内置名单 + EGRESS_ALLOW_HOSTS
  / data/egress_policy.json 覆盖，支持 `*.foo.com` 通配与 `host:port` 钉端口），
  非白名单请求一律 403 拒绝——请求时逐次校验（绑定上游也可能后被移出名单）。
③审计：谁（actor）何时（ts）出网到哪（upstream host + path）+裁决（allow/deny）
  ——白名单字段构造（vault_audit 同款纪律），凭据值/token 值**结构性进不来**；
  path 剥 query，鉴权头只字不收。
④状态面：status()/get_egress_audit() 供 /api/egress/* 观测。

威胁模型（与 iron-proxy 同款）：边界=agent 子进程（远程执行侧）。宿主进程内的
LLM 调用照旧直用 .env 真 key（不属本层）。手动在宿主终端跑 CLI agent 不在边界内
（注意：配置文件型 CLI 的 baseUrl 会被渲染成代理路由，手动跑需经服务或临时关
EGRESS_PROXY_ENABLED）。

开关：EGRESS_PROXY_ENABLED=0 显式回退旧行为（真 key 直注入，仅应急）；默认开启。
代理端口：EGRESS_PROXY_PORT（默认 8390，被占自动落回临时端口并记日志）。
"""
from __future__ import annotations

import hashlib
import hmac
import http.server
import json
import logging
import os
import re
import secrets
import threading
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

from utils.llm_config import parse_int, resolve_env_value

logger = logging.getLogger("acp.egress")

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_USER_HOME = os.environ.get("USER_HOME", "/home/climbing")

# 落盘三件（全部在 gitignore 的 acp-proxy/data/ 下；测试用 env 覆盖隔离）
TOKENS_FILE = os.environ.get("EGRESS_TOKENS_FILE") or os.path.join(_BASE_DIR, "data", "egress_tokens.json")
AUDIT_FILE = os.environ.get("EGRESS_AUDIT_FILE") or os.path.join(_BASE_DIR, "data", "egress_audit.json")
POLICY_FILE = os.environ.get("EGRESS_POLICY_FILE") or os.path.join(_BASE_DIR, "data", "egress_policy.json")

DEFAULT_BIND = "127.0.0.1"
DEFAULT_PORT = parse_int(os.environ.get("EGRESS_PROXY_PORT", ""), 8390)

# 默认出网白名单（收紧：只放本系统大脑/常用 provider + 本地 gemini-gw）。
# 通配 `*.foo.com` 只匹配子域不匹配裸域；`host:port` 钉死端口。
DEFAULT_ALLOW_HOSTS = (
    "token-plan-cn.xiaomimimo.com",
    "api.xiaomimimo.com",
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "api.deepseek.com",
    "openrouter.ai",
    "*.openrouter.ai",
    "api.mistral.ai",
    "api.groq.com",
    "api.together.xyz",
    "api.x.ai",
    "inference.nousresearch.com",
    "127.0.0.1:4210",  # 本地 gemini-gw（宿主侧网关，本身持真 key）
)

# 鉴权位（iron-proxy "covered auth schemes" 同款）：token 出现在这些头/query 值里才换真 key
_AUTH_HEADERS = ("authorization", "x-api-key", "api-key", "x-goog-api-key", "x-auth-token")
_TOKEN_PREFIX = "omx_"

# ── 策略（白名单/开关/端口）─────────────────────────────────────────────


def load_policy() -> dict:
    """解析策略：data/egress_policy.json > 环境变量 > 内置默认。

    返回 {enabled, allow_hosts, port, bind}；坏 JSON/坏值容错回默认（禁 import 炸）。
    """
    allow = list(DEFAULT_ALLOW_HOSTS)
    enabled = True
    port = DEFAULT_PORT
    try:
        with open(POLICY_FILE) as f:
            cfg = json.load(f)
        if isinstance(cfg, dict):
            if isinstance(cfg.get("allow_hosts"), list):
                allow = [str(h).strip() for h in cfg["allow_hosts"] if str(h).strip()]
            if "enabled" in cfg:
                enabled = bool(cfg["enabled"])
            port = parse_int(str(cfg.get("port", "")), port)
    except FileNotFoundError:
        pass
    except Exception as e:  # noqa: BLE001 — 坏策略文件回默认，不炸业务
        logger.warning(f"[egress] policy file unreadable, using defaults: {e}")
    if os.environ.get("EGRESS_ALLOW_HOSTS", "").strip():
        allow = [h.strip() for h in os.environ["EGRESS_ALLOW_HOSTS"].split(",") if h.strip()]
    env_enabled = os.environ.get("EGRESS_PROXY_ENABLED", "").strip().lower()
    if env_enabled in ("0", "false", "off", "no"):
        enabled = False
    elif env_enabled in ("1", "true", "on", "yes"):
        enabled = True
    port = parse_int(os.environ.get("EGRESS_PROXY_PORT", ""), port)
    return {"enabled": enabled, "allow_hosts": allow, "port": port, "bind": DEFAULT_BIND}


def enabled() -> bool:
    return bool(load_policy()["enabled"])


def host_allowed(upstream: str, allow_hosts: list[str] | None = None) -> bool:
    """上游 URL 是否命中白名单（hostname 匹配 + 可选端口钉死）。"""
    sp = urlsplit(upstream or "")
    host = (sp.hostname or "").lower()
    if not host:
        return False
    port = sp.port or (443 if sp.scheme == "https" else 80)
    for raw in (allow_hosts if allow_hosts is not None else load_policy()["allow_hosts"]):
        entry = str(raw).strip().lower()
        if not entry:
            continue
        eport = None
        if ":" in entry:
            entry, p = entry.rsplit(":", 1)
            if p.isdigit():
                eport = int(p)
        if eport is not None and eport != port:
            continue
        if entry.startswith("*."):
            if host.endswith(entry[1:]) and host != entry[2:]:
                return True
        elif host == entry:
            return True
    return False


# ── 审计（谁何时出网到哪，不记凭据值）────────────────────────────────────

AUDIT_KEYS = (
    "ts", "actor", "session_id", "binding_id", "upstream_host",
    "method", "path", "status", "decision", "reason", "latency_ms",
)
AUDIT_MAX = 500
_AUDIT_LOCK = threading.Lock()


def _audit_path() -> str:
    return os.environ.get("EGRESS_AUDIT_FILE") or AUDIT_FILE


def record_egress(evt: dict) -> dict:
    """写一条出网审计（白名单字段构造——凭据值/token 值结构性无法入账）。

    decision ∈ {allow, deny}；reason ∈ {ok, bad_route, unknown_binding, bad_token,
    host_not_allowed, cred_missing, upstream_error, mint}。error 细节只留类型名。
    """
    evt = evt if isinstance(evt, dict) else {}
    host = str(evt.get("upstream_host", "") or "")
    if "@" in host:  # 防 userinfo 混入
        host = host.split("@", 1)[1]
    rec = {
        "ts": float(evt.get("ts") or time.time()),
        "actor": str(evt.get("actor", "") or "")[:64] or "agent",
        "session_id": str(evt.get("session_id", "") or "")[:64],
        "binding_id": str(evt.get("binding_id", "") or "")[:16],
        "upstream_host": host[:120],
        "method": str(evt.get("method", "") or "")[:8].upper(),
        "path": str(evt.get("path", "") or "").split("?", 1)[0][:200],  # query 剥掉（可能带 key）
        "status": int(evt.get("status") or 0),
        "decision": str(evt.get("decision", "") or "")[:8],
        "reason": str(evt.get("reason", "") or "")[:24],
        "latency_ms": int(evt.get("latency_ms") or 0),
    }
    with _AUDIT_LOCK:
        items = _load_audit()
        items.append(rec)
        try:
            target = _audit_path()
            os.makedirs(os.path.dirname(target), exist_ok=True)
            tmp = target + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(items[-AUDIT_MAX:], f, ensure_ascii=False, indent=1)
            os.chmod(tmp, 0o600)
            os.replace(tmp, target)
        except Exception:  # noqa: BLE001 — 审计落盘失败不阻塞出网
            pass
    return rec


def _load_audit() -> list[dict]:
    try:
        with open(_audit_path()) as f:
            data = json.load(f)
        return [r for r in data if isinstance(r, dict)][-AUDIT_MAX:]
    except Exception:  # noqa: BLE001
        return []


def get_egress_audit(since: float = 0.0) -> list[dict]:
    """取 since（含）之后的审计（时间倒序）。"""
    try:
        since_f = float(since or 0.0)
    except (TypeError, ValueError):
        since_f = 0.0
    with _AUDIT_LOCK:
        out = [r for r in _load_audit() if float(r.get("ts", 0) or 0) >= since_f]
    return sorted(out, key=lambda r: float(r.get("ts", 0) or 0), reverse=True)


# ── 真 key 解析（请求时，宿主侧单一真源）────────────────────────────────


def resolve_real_key(cred_name: str) -> str:
    """按凭据名解析真 key（.env 文件 > 进程环境 > gland ~/.hermes/.env）。

    key 原文绝不进日志/审计/状态面。解析不到返回 ""（上游将 502 cred_missing）。
    """
    name = (cred_name or "").strip()
    if not name:
        return ""
    v, _src = resolve_env_value([name])
    if v:
        return v
    try:
        with open(os.path.join(_USER_HOME, ".hermes", ".env")) as f:
            for line in f:
                line = line.strip()
                if line.startswith(name + "="):
                    v = line.split("=", 1)[1].strip().strip('"').strip("'")
                    if v:
                        return v
    except OSError:
        pass
    return ""


def known_real_key_values() -> set[str]:
    """本系统已知真 key 值集合（防泄露兜底扫描的判据；空值不入集）。"""
    out = set()
    for name in ("LLM_API_KEY", "XIAOMI_API_KEY"):
        v = resolve_real_key(name)
        if v:
            out.add(v)
    return out


# ── token 登记表（token 只存 sha256，明文只在铸造时回给调用方一次…）──────
# 实际上为了跨 spawn/跨重启复用同一 token（配置文件型 CLI 的 envKey 引用需要稳定
# token），明文落 0600 文件——与 .env 同一安全域（宿主侧凭据柜），且文件在
# gitignore 的 data/ 下。泄漏该文件=泄漏代理 token（≠真 key，仍受白名单约束）。

_REG_LOCK = threading.Lock()
_FLOCK_PATH = None  # 跨进程（a/b 双实例）文件锁


def _tokens_path() -> str:
    return os.environ.get("EGRESS_TOKENS_FILE") or TOKENS_FILE


def _binding_id(cred_name: str, upstream: str, actor: str = "") -> str:
    """绑定身份 = (cred, upstream, actor)——actor 入身份才能让审计「谁」逐 agent
    如实归因（共享绑定时「谁」只会是首个铸造者，后来者全被冒名）。"""
    return hashlib.sha1(f"{cred_name}\n{upstream}\n{actor}".encode()).hexdigest()[:16]


def _with_file_lock(fn):
    """跨进程文件锁（fcntl）：a/b 双实例同写一张登记表不互相吞条目。"""
    import functools
    import fcntl

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        path = _tokens_path() + ".lock"
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "a+") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            try:
                return fn(*args, **kwargs)
            finally:
                fcntl.flock(lf, fcntl.LOCK_UN)
    return wrapper


@_with_file_lock
def _read_bindings() -> dict:
    try:
        with open(_tokens_path()) as f:
            data = json.load(f)
        return data.get("bindings") if isinstance(data.get("bindings"), dict) else {}
    except Exception:  # noqa: BLE001
        return {}


@_with_file_lock
def _write_bindings(bindings: dict) -> None:
    try:
        target = _tokens_path()
        os.makedirs(os.path.dirname(target), exist_ok=True)
        tmp = target + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"bindings": bindings}, f, ensure_ascii=False, indent=1)
        os.chmod(tmp, 0o600)
        os.replace(tmp, target)
    except Exception as e:  # noqa: BLE001
        logger.error(f"[egress] token registry write failed: {e}")


def get_or_create_binding(cred_name: str, upstream: str, actor: str = "", session_id: str = "") -> dict:
    """取（或铸造）(cred_name, upstream) 的稳定绑定——binding_id 确定性，token 稳定复用。"""
    cred_name = (cred_name or "").strip()
    upstream = (upstream or "").strip().rstrip("/")
    actor = (actor or "").strip()[:64] or "agent"
    bid = _binding_id(cred_name, upstream, actor)
    with _REG_LOCK:
        bindings = _read_bindings()
        rec = bindings.get(bid)
        if rec and rec.get("token"):
            return dict(rec, binding_id=bid)
        token = _TOKEN_PREFIX + secrets.token_hex(24)
        rec = {
            "cred_name": cred_name,
            "upstream": upstream,
            "token": token,
            "token_sha256": hashlib.sha256(token.encode()).hexdigest(),
            "actor": actor,
            "session_id": (session_id or "")[:64],
            "created": time.time(),
        }
        bindings[bid] = rec
        _write_bindings(bindings)
    return dict(rec, binding_id=bid)


def find_binding(binding_id: str) -> dict | None:
    rec = _read_bindings().get(str(binding_id or ""))
    return dict(rec, binding_id=binding_id) if rec else None


def verify_presented_token(rec: dict, presented: str) -> bool:
    """恒时比较 sha256；token 原文不进日志。"""
    if not presented:
        return False
    got = hashlib.sha256(presented.encode()).hexdigest()
    return hmac.compare_digest(got, str(rec.get("token_sha256") or ""))


# ── 代理路由 URL ─────────────────────────────────────────────────────────

_SERVER = None
_SERVER_THREAD = None
_START_LOCK = threading.Lock()
_ACTUAL_PORT: int | None = None


def relay_base_url() -> str:
    port = _ACTUAL_PORT if _ACTUAL_PORT else load_policy()["port"]
    return f"http://{DEFAULT_BIND}:{port}"


def route_url(binding_id: str) -> str:
    return f"{relay_base_url()}/e/{binding_id}"


def route_url_for(cred_name: str, upstream: str, actor: str = "", session_id: str = "") -> str:
    """(cred_name, upstream, actor) 的代理路由 URL（先确保存活再出 URL）。"""
    ensure_started()
    rec = get_or_create_binding(cred_name, upstream, actor, session_id)
    return route_url(rec["binding_id"])


# ── 出网代理（宿主侧注入真 key + 白名单 + 审计）─────────────────────────

_HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade",
}


class _EgressHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "OpenSoulEgress/1.0"

    def log_message(self, format, *args):  # noqa: A002 — 基类签名；默认 stderr 日志可能带 query
        logger.debug("[egress-http] " + format, *args)

    # 方法全覆盖（LLM 面至少 POST/GET，工具面可能 PUT/DELETE/PATCH）
    def do_GET(self):
        self._handle()

    def do_POST(self):
        self._handle()

    def do_PUT(self):
        self._handle()

    def do_DELETE(self):
        self._handle()

    def do_PATCH(self):
        self._handle()

    def do_HEAD(self):
        self._handle()

    # ── 内部 ──
    def _deny(self, status: int, reason: str, *, binding_id="", upstream_host="", rec=None):
        body = json.dumps({"error": "egress_denied", "reason": reason}, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        record_egress({
            "actor": (rec or {}).get("actor", "agent"), "session_id": (rec or {}).get("session_id", ""),
            "binding_id": binding_id, "upstream_host": upstream_host,
            "method": self.command, "path": self.path, "status": status,
            "decision": "deny", "reason": reason,
        })

    def _read_body(self) -> bytes:
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            chunks = []
            while True:
                size_line = self.rfile.readline().strip()
                size = int(size_line.split(b";", 1)[0] or b"0", 16)
                if size == 0:
                    self.rfile.readline()  # 尾部 CRLF
                    break
                chunks.append(self.rfile.read(size))
                self.rfile.readline()
            return b"".join(chunks)
        length = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(length) if length > 0 else b""

    def _handle(self):
        sp = urlsplit(self.path)
        if sp.path == "/healthz":
            body = json.dumps({"ok": True, "service": "egress-proxy"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        # 路由形如 /e/<binding_id>/<rest...>
        parts = sp.path.split("/", 3)  # ['', 'e', '<bid>', '<rest>']
        if len(parts) < 3 or parts[1] != "e" or not parts[2]:
            self._deny(404, "bad_route")
            return
        binding_id = parts[2]
        rest = "/" + parts[3] if len(parts) > 3 else ""

        rec = find_binding(binding_id)
        if not rec:
            self._deny(404, "unknown_binding", binding_id=binding_id)
            return

        upstream = str(rec.get("upstream") or "")
        upstream_host = (urlsplit(upstream).hostname or "") + (
            f":{urlsplit(upstream).port}" if urlsplit(upstream).port else "")

        # ① token 鉴权：token 只出现在鉴权头/query 值里（原文不入日志/审计）
        presented = ""
        for h in _AUTH_HEADERS:
            val = self.headers.get(h) or ""
            for cand in val.replace(",", " ").split():
                cand = cand.strip().strip('"')
                if cand.lower().startswith("bearer "):
                    cand = cand[7:]
                if cand.startswith(_TOKEN_PREFIX):
                    presented = cand
                    break
            if presented:
                break
        if not presented:
            for _k, v in parse_qsl(sp.query, keep_blank_values=True):
                if v.startswith(_TOKEN_PREFIX):
                    presented = v
                    break
        if not presented or not verify_presented_token(rec, presented):
            self._deny(403, "bad_token", binding_id=binding_id, upstream_host=upstream_host, rec=rec)
            return

        # ② 出网白名单（请求时逐次校验——默认收紧，非白名单拒）
        if not host_allowed(upstream):
            self._deny(403, "host_not_allowed", binding_id=binding_id,
                       upstream_host=upstream_host, rec=rec)
            return

        # ③ 真 key 注入（宿主侧，请求时解析；缺失=502 绝不无鉴权外发）
        real_key = resolve_real_key(str(rec.get("cred_name") or ""))
        if not real_key:
            self._deny(502, "cred_missing", binding_id=binding_id, upstream_host=upstream_host)
            return

        body = self._read_body()
        fwd_headers = {}
        has_auth = False
        for k, v in self.headers.items():
            lk = k.lower()
            if lk in _HOP_BY_HOP or lk in ("host", "content-length", "accept-encoding"):
                continue
            if lk in _AUTH_HEADERS:
                if presented and presented in v:
                    v = v.replace(presented, real_key)  # ← 凭据注入点（token→真 key）
                if v:
                    has_auth = True
            fwd_headers[k] = v
        fwd_headers.setdefault("Accept-Encoding", "identity")
        if not has_auth:
            fwd_headers["Authorization"] = f"Bearer {real_key}"

        target = upstream.rstrip("/") + rest
        if sp.query:
            q = [(k, real_key if (v == presented and presented) else v)
                 for k, v in parse_qsl(sp.query, keep_blank_values=True)]
            target += "?" + urlencode(q)

        t0 = time.time()
        status = 502
        headers_sent = False
        reason = "ok"
        try:
            with httpx.Client(timeout=httpx.Timeout(15.0, read=600.0), trust_env=False) as client:
                with client.stream(self.command, target, headers=fwd_headers, content=body or None) as resp:
                    self.send_response(resp.status_code)
                    headers_sent = True
                    has_len = "content-length" in resp.headers
                    for k, v in resp.headers.items():
                        lk = k.lower()
                        if lk in _HOP_BY_HOP or (lk == "content-length" and not has_len):
                            continue
                        self.send_header(k, v)
                    if not has_len:
                        self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    for chunk in resp.iter_raw():
                        if not chunk:
                            continue
                        if not has_len:
                            self.wfile.write(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")
                        else:
                            self.wfile.write(chunk)
                        self.wfile.flush()
                    if not has_len:
                        self.wfile.write(b"0\r\n\r\n")
                        self.wfile.flush()
                    status = resp.status_code
        except Exception as e:  # noqa: BLE001 — 上游故障=502，错误类型名入审计（值不入）
            logger.warning(f"[egress] upstream error ({type(e).__name__}) -> {upstream_host}")
            reason = "upstream_error"
            if not headers_sent:
                body_err = json.dumps({"error": "egress_upstream_error", "type": type(e).__name__}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body_err)))
                self.end_headers()
                self.wfile.write(body_err)

        record_egress({
            "actor": rec.get("actor", "agent"), "session_id": rec.get("session_id", ""),
            "binding_id": binding_id, "upstream_host": upstream_host,
            "method": self.command, "path": self.path, "status": status,
            "decision": "allow", "reason": reason,
            "latency_ms": int((time.time() - t0) * 1000),
        })


def ensure_started(port: int | None = None) -> str:
    """启动代理（幂等，daemon 线程）；返回 base URL。端口被占自动落回临时端口。"""
    global _SERVER, _SERVER_THREAD, _ACTUAL_PORT
    with _START_LOCK:
        if _SERVER is not None:
            return relay_base_url()
        policy = load_policy()
        want = int(port or policy["port"])
        srv = None
        for candidate in (want, 0):
            try:
                srv = http.server.ThreadingHTTPServer((policy["bind"], candidate), _EgressHandler)
                srv.daemon_threads = True
                break
            except OSError as e:
                logger.warning(f"[egress] bind {policy['bind']}:{candidate} failed: {e}")
        if srv is None:
            raise RuntimeError("egress proxy failed to bind any port")
        _ACTUAL_PORT = int(srv.server_address[1])
        _SERVER = srv
        _SERVER_THREAD = threading.Thread(target=srv.serve_forever, daemon=True, name="egress-proxy")
        _SERVER_THREAD.start()
        logger.info(f"[egress] credential-injection proxy listening on {relay_base_url()}")
        return relay_base_url()


def stop() -> None:
    """停代理（测试/重启用）。"""
    global _SERVER, _SERVER_THREAD, _ACTUAL_PORT
    with _START_LOCK:
        if _SERVER is not None:
            try:
                _SERVER.shutdown()
                _SERVER.server_close()
            except Exception:  # noqa: BLE001
                pass
        _SERVER = None
        _SERVER_THREAD = None
        _ACTUAL_PORT = None


# ── agent env 凭据注入（spawn 注入点收口）────────────────────────────────

# 标准凭据组：(key 别名, base 别名, 上游缺省, cred 真源名)。
# 上游取 base 别名现值（调用方刚注入的真 base）；缺省仅 gemini 组（gemini-gw，
# 运行时解析——GEMINI_GW_URL 可随时改）。
_GW_DEFAULT = "http://127.0.0.1:4210"


def gw_upstream() -> str:
    return (os.environ.get("GEMINI_GW_URL") or _GW_DEFAULT).strip().rstrip("/")


_CRED_GROUPS = (
    (("OPENAI_API_KEY",), ("OPENAI_API_BASE", "OPENAI_BASE_URL"), "", "LLM_API_KEY"),
    (("XIAOMI_API_KEY", "XIAOMI_TOKEN_PLAN_CN_API_KEY", "MIMO_API_KEY"),
     ("XIAOMI_BASE_URL",), "", "LLM_API_KEY"),
    (("ANTHROPIC_API_KEY",), ("ANTHROPIC_BASE_URL",), "", "LLM_API_KEY"),
    (("COPILOT_PROVIDER_API_KEY",), ("COPILOT_PROVIDER_BASE_URL",), "", "LLM_API_KEY"),
    (("GEMINI_API_KEY", "GOOGLE_API_KEY"), ("GOOGLE_GEMINI_BASE_URL",), "", "XIAOMI_API_KEY"),
)


def provision_group(env: dict, key_aliases, base_aliases, *, upstream: str,
                    cred_name: str = "LLM_API_KEY", actor: str = "", session_id: str = "") -> str:
    """把 env[key_aliases] 的真 key 换成不透明 token、base_aliases 换成代理路由。

    语义（与原 setdefault 注入契约兼容）：
    - key 别名现值 ∈ {空, 已知真 key, 本绑定 token} → 换成 token；
    - 现值是**别的**非空值（调用方显式自定义 key）→ 整组跳过不动（自定义凭据不劫持）；
    - base 别名非空 → 重写为代理路由；空的不动（如 gemini 组 GOOGLE_* 空缺省）。
    返回 binding_id（未启用/跳过返回 ""）。
    """
    if not enabled():
        return ""
    key_aliases = tuple(key_aliases)
    base_aliases = tuple(base_aliases)
    upstream = (upstream or "").strip().rstrip("/")
    # 幂等：上游若已是代理路由 URL（二次收口/跨段复用）→ 还原真上游再算绑定，
    # 否则会拿路由地址当上游另铸绑定（token 每次一换，配置文件型 CLI 必坏）。
    m = re.match(r"^https?://[^/]+/e/([0-9a-f]{16})$", upstream)
    if m:
        prev = find_binding(m.group(1))
        if prev:
            upstream = str(prev.get("upstream") or "").rstrip("/")
    if not upstream:
        # 无上游无法路由——fail-closed：清空 key 别名，绝不放真 key 出宿主
        for ka in key_aliases:
            if env.get(ka) and env[ka] in known_real_key_values():
                env[ka] = ""
                logger.error(f"[egress] {ka} 无上游可路由，fail-closed 清空（勿放真 key 出宿主）")
        return ""
    rec = get_or_create_binding(cred_name, upstream, actor, session_id)
    token = rec["token"]
    known = known_real_key_values()
    for ka in key_aliases:
        cur = env.get(ka, "")
        # 空/已知真 key/本绑定 token/他组旧 token → 收口成本组 token；
        # 其他非空值=调用方显式自定义凭据 → 整组不动（自定义 key 不劫持）
        if not cur or cur in known or cur == token or cur.startswith(_TOKEN_PREFIX):
            if cur:
                env[ka] = token
        else:
            return ""  # 自定义 key：整组不动
    for ba in base_aliases:
        if env.get(ba):
            ensure_started()  # 先起监听再出路由 URL——端口实占后才定 URL，禁拿默认端口先铸
            env[ba] = route_url(rec["binding_id"])
    return rec["binding_id"]


def provision_llm_env(env: dict, *, actor: str = "", session_id: str = "") -> list[str]:
    """标准 LLM 凭据组批量注入（ws_acp/ws_chat/cli_acp 注入点共用）。

    只动 env 里已有非空 key 值的组；上游=该组 base 别名现值（或组缺省）。
    """
    if not enabled():
        return []
    out = []
    for key_aliases, base_aliases, default_upstream, cred_name in _CRED_GROUPS:
        if not any(env.get(ka) for ka in key_aliases):
            continue
        upstream = next((env[ba] for ba in base_aliases if env.get(ba)), "") or default_upstream
        if not upstream and "GEMINI_API_KEY" in key_aliases:
            upstream = gw_upstream()  # gemini 组缺省=本地 gemini-gw
        bid = provision_group(env, key_aliases, base_aliases, upstream=upstream,
                              cred_name=cred_name, actor=actor, session_id=session_id)
        if bid and bid not in out:
            out.append(bid)
    scrub_known_real_keys(env, actor=actor)
    return out


def scrub_known_real_keys(env: dict, *, actor: str = "") -> int:
    """兜底防线：env 任何值==已知真 key → 清空并报 ERROR（真 key 永不出宿主）。

    调用点收口之外的注入源也拦得住；只匹配**已知**真 key 值，不误伤自定义凭据。
    """
    known = known_real_key_values()
    hits = 0
    for k in list(env.keys()):
        v = env.get(k)
        if isinstance(v, str) and v and v in known:
            env[k] = ""
            hits += 1
            logger.error(f"[egress] real credential leaked into agent env: {k} (actor={actor}) — scrubbed")
    return hits


def protect_agent_env(env: dict, *, actor: str = "", session_id: str = "") -> list[str]:
    """spawn 前一站式收口：标准组注入 + 兜底扫描。"""
    if not enabled():
        return []
    try:
        return provision_llm_env(env, actor=actor, session_id=session_id)
    except Exception as e:  # noqa: BLE001 — fail-closed：出错也绝不放真 key 出宿主
        logger.error(f"[egress] protect_agent_env failed ({type(e).__name__}), scrubbing real keys")
        scrub_known_real_keys(env, actor=actor)
        return []


# ── 状态面 ──────────────────────────────────────────────────────────────


def status() -> dict:
    """观测面（零秘密）：开关/监听/白名单/绑定数/审计数。"""
    policy = load_policy()
    bindings = _read_bindings()
    return {
        "enabled": policy["enabled"],
        "running": _SERVER is not None,
        "listen": relay_base_url() if _SERVER else "",
        "allow_hosts": policy["allow_hosts"],
        "bindings": len(bindings),
        "audit_records": len(_load_audit()),
    }
