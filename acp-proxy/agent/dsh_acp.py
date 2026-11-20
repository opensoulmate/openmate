"""DeepSeek Harness (dsh) ACP stdio 桥 — npm @deepseek-ai/dsh 接入 acp-proxy。

`dsh --profile acp` 原生讲 ACP v1 stdio，本桥做最小协议翻译 + 子进程自愈，其余纯透传：

- session/load → session/resume 翻译（dsh 的 ACP 面只有 resume 没有 load）：
    · 会话就在本进程活着（dsh 回 "session is already active"）→ 按 load 语义
      成功回包 {sessionId}——会话可用可聊正是 load 的诉求，不是假成功；
    · cwd 不匹配（dsh 按持久化头严格校验）→ 依次尝试：同进程 session/new 记忆的
      cwd、请求自带 cwd、session/list 查持久化 cwd（跨进程重放/换目录场景）；
    · 仍未恢复 → 如实回 JSON-RPC error，绝不假成功。
- dsh 子进程自愈（2026-11-20 deep-test degrade 实测踩坑根修）：dsh 大脑被杀
  （SIGKILL/OOM）时本桥不退出——客户端帧先入队，重启 dsh 后重放 initialize +
  各已知会话的 resume，再按序放行队列 → "杀后端再发消息"自愈续答，不挂死不丢帧。
  （ws_acp 层 respawn 只救本桥自身死亡，救不了大脑死亡；桥内自愈补上这一层。）
- initialize 的 agentCapabilities.loadSession 补 true（本桥确实实现了 load）。
- 其余方法/通知双向逐帧透传（session/new、prompt、cancel、close、
  request_permission、session/update 等零改动）。

stdout 只走协议帧；日志（含 dsh 子进程 stderr 转发）一律 stderr。
凭据不落本文件：XIAOMI_API_KEY 由 ws_acp._inject_cred_env 注入子进程 env，
dsh 侧 provider 配置在 ~/.dsh/profiles/acp/cordis.patch.yml（apiKeyEnv 引用）。

用法：python -m agent.dsh_acp
"""

import json
import os
import subprocess
import sys
import threading
from collections import deque
from typing import TextIO, cast

DSH_BIN = os.environ.get("DSH_BIN", os.path.expanduser("~/.npm-global/bin/dsh"))
_INTERNAL_TIMEOUT = float(os.environ.get("DSH_ACP_INTERNAL_TIMEOUT", "60"))
_MAX_RESTARTS = int(os.environ.get("DSH_ACP_MAX_RESTARTS", "5"))
_RESTART_BACKOFF = float(os.environ.get("DSH_ACP_RESTART_BACKOFF", "1.5"))
_INTERNAL_ID_BASE = 1_000_000_000

_write_lock = threading.Lock()
_child_stdin: TextIO | None = None
_child_stdout: TextIO | None = None
_child_stderr: TextIO | None = None
# 子进程就绪门（自愈用）：False 时客户端帧只入队不下发
_ready_lock = threading.Lock()
_child_ready = False
_outbox: deque = deque()  # 等待放行的客户端帧（原始 JSON 字符串）
_answered_ids: deque = deque(maxlen=500)  # 已收到应答的请求 id（重放去重用）
_shutting_down = False
_proc_holder: list = []  # 当前 Popen（0 或 1 个元素）
_stdout_thread: threading.Thread | None = None  # 当前 stdout 泵（死亡排空用）

_pending_lock = threading.Lock()
# 内部请求（load 翻译/自愈重放用）：id → 回调(result, error)
_internal_handlers: dict = {}
# 已写入子进程但未获应答的客户端请求：id → 原始帧（死亡时回插队首防丢帧）
_outstanding: dict = {}
# 会话记忆：sessionId → cwd（同进程 resume cwd 候选 + 自愈重放依据）
_session_cwds: dict = {}
# session/new 请求追踪：id → cwd
_new_cwds: dict = {}
# initialize 响应补 loadSession 能力：id 集合
_init_ids: set = set()
_internal_seq = [_INTERNAL_ID_BASE]


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _child_alive() -> bool:
    proc = _proc_holder[0] if _proc_holder else None
    return proc is not None and proc.poll() is None


def _send_child_direct(obj: dict) -> None:
    """内部流量直发（自愈重放必须插队，不受就绪门限制）；失败改入队保序。"""
    raw = json.dumps(obj, ensure_ascii=False) + "\n"
    stdin = _child_stdin
    if stdin is None or not _child_alive():
        with _ready_lock:
            _outbox.appendleft(raw)
        return
    try:
        with _write_lock:
            stdin.write(raw)
            stdin.flush()
    except (BrokenPipeError, OSError, ValueError):
        with _ready_lock:
            _outbox.appendleft(raw)


def _send_child(obj: dict) -> None:
    """客户端帧下发：未就绪（重启窗口）入队；死亡缝隙写失败→回插队首保序。"""
    global _child_ready
    raw = json.dumps(obj, ensure_ascii=False) + "\n"
    rid = obj.get("id")
    with _ready_lock:
        if not _child_ready:
            _outbox.append(raw)
            return
        stdin = _child_stdin
    if stdin is None or not _child_alive():
        with _ready_lock:
            _outbox.appendleft(raw)
            _child_ready = False  # 唤醒监督重启（若尚未察觉死亡）
        return
    try:
        with _write_lock:
            if rid is not None:
                # 先记在途后落笔：应答只可能出现在落笔之后，死亡回插按此对账
                with _pending_lock:
                    _outstanding[rid] = raw
            stdin.write(raw)
            stdin.flush()
    except (BrokenPipeError, OSError, ValueError):
        if rid is not None:
            with _pending_lock:
                _outstanding.pop(rid, None)
        # 死亡缝隙（SIGKILL 后内核尚未收口）：帧未被消费，回插队首随自愈重放
        with _ready_lock:
            _outbox.appendleft(raw)
            _child_ready = False
        return
    if not _child_alive():
        # 写后立即死亡：消费与否不可知，回插队首；已应答帧在放行时按 id 去重
        if rid is not None:
            with _pending_lock:
                _outstanding.pop(rid, None)
        with _ready_lock:
            _outbox.appendleft(raw)
            _child_ready = False


def _send_client(obj: dict) -> None:
    raw = json.dumps(obj, ensure_ascii=False) + "\n"
    with _write_lock:
        sys.stdout.write(raw)
        sys.stdout.flush()


def _reply(id_, result=None, error=None) -> None:
    msg = {"jsonrpc": "2.0", "id": id_}
    if error is not None:
        msg["error"] = error
    else:
        msg["result"] = result
    _send_client(msg)


def _internal_request(method: str, params: dict, callback) -> None:
    """发一条只对 dsh 的内部请求；响应经 pump 线程回调，绝不透传给客户端。"""
    with _pending_lock:
        _internal_seq[0] += 1
        rid = _internal_seq[0]
        _internal_handlers[rid] = callback
    timer = threading.Timer(_INTERNAL_TIMEOUT, _internal_timeout, args=(rid,))
    timer.daemon = True
    timer.start()
    _send_child_direct({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})


def _internal_timeout(rid: int) -> None:
    with _pending_lock:
        cb = _internal_handlers.pop(rid, None)
    if cb is not None:
        cb(None, {"code": -32000, "message": "dsh_acp internal request timed out"})


def _take_internal(rid):
    with _pending_lock:
        return _internal_handlers.pop(rid, None)


def _fail_pending(reason: str) -> None:
    """子进程死亡：把所有在途内部请求按失败回调掉（如实报错，不悬空）。"""
    with _pending_lock:
        handlers = list(_internal_handlers.items())
        _internal_handlers.clear()
    for _, cb in handlers:
        cb(None, {"code": -32000, "message": reason})


def _is_already_active(error) -> bool:
    return "already active" in str((error or {}).get("message", "")).lower()


def _is_cwd_mismatch(error) -> bool:
    return "cwd does not match" in str((error or {}).get("message", "")).lower()


# ─────────────────────────── session/load → session/resume ───────────────────────────

def _handle_load(msg: dict) -> None:
    """session/load 翻译为 session/resume（含 cwd 候选与 session/list 兜底发现）。"""
    id_ = msg.get("id")
    params = msg.get("params") or {}
    sid = str(params.get("sessionId") or params.get("session_id") or "")
    if not sid:
        _reply(id_, error={"code": -32602,
                           "message": "session/load requires sessionId (session_id)"})
        return
    mcp = params.get("mcpServers")
    if not isinstance(mcp, list):
        mcp = []

    # cwd 候选：同进程记忆 → 请求自带（ws_acp 注入 route cwd）→ 稍后 list 发现
    candidates: list = []
    remembered = _session_cwds.get(sid)
    if remembered:
        candidates.append(remembered)
    req_cwd = str(params.get("cwd") or "")
    if req_cwd and req_cwd not in candidates:
        candidates.append(req_cwd)

    state = {"list_tried": False}

    def finish_ok(extra: dict | None = None):
        result = {"sessionId": sid}
        if isinstance(extra, dict):
            result.update({k: v for k, v in extra.items() if k not in ("sessionId",)})
        _reply(id_, result=result)

    def attempt(idx: int):
        def on_response(result, error):
            if result is not None:
                _session_cwds[sid] = candidates[idx]  # 记住成功 cwd（自愈重放依据）
                finish_ok(result)
                return
            if _is_already_active(error):
                # 同进程活会话：load 诉求（可继续聊）已成立，如实成功
                _log(f"[dsh_acp] session/load {sid} → already active in-process, "
                     f"按 load 语义成功回包")
                finish_ok()
                return
            if _is_cwd_mismatch(error):
                if idx + 1 < len(candidates):
                    attempt(idx + 1)
                    return
                if not state["list_tried"]:
                    state["list_tried"] = True
                    discover_cwd()
                    return
            _log(f"[dsh_acp] session/load {sid} failed: {error}")
            _reply(id_, error=error)

        _internal_request("session/resume",
                          {"sessionId": sid, "cwd": candidates[idx], "mcpServers": mcp},
                          on_response)

    def discover_cwd():
        """跨进程兜底：session/list 查该会话持久化的真实 cwd 再 resume。"""
        def on_list(result, error):
            if result is None:
                _reply(id_, error={"code": -32000,
                                   "message": f"session/load failed: resume cwd mismatch "
                                              f"and session/list unavailable: {error}"})
                return
            entries = result.get("sessions") or []
            hit = next((e for e in entries if str(e.get("sessionId")) == sid), None)
            if not hit or not hit.get("cwd"):
                _reply(id_, error={"code": -32602,
                                   "message": f"session/load failed: session not resumable: {sid}"})
                return
            _log(f"[dsh_acp] session/load {sid} cwd 发现 → {hit['cwd']!r}")
            candidates.append(hit["cwd"])
            attempt(len(candidates) - 1)

        _internal_request("session/list", {}, on_list)

    if candidates:
        attempt(0)
    else:
        discover_cwd()


# ─────────────────────────── dsh stdout/stderr pump ───────────────────────────

def _pump_child_stdout() -> None:
    stdout = _child_stdout
    if stdout is None:
        return
    for line in stdout:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            _log(f"[dsh_acp] non-JSON from dsh (dropped): {line[:200]}")
            continue
        rid = msg.get("id")
        if rid is not None:
            cb = _take_internal(rid)
            if cb is not None:
                cb(msg.get("result"), msg.get("error"))
                continue
            if isinstance(rid, int) and rid > _INTERNAL_ID_BASE:
                # 内部请求应答但处理器已超时/消亡——绝不泄给客户端
                _log(f"[dsh_acp] dropped stale internal response id={rid}")
                continue
            _answered_ids.append(rid)
            with _pending_lock:
                _outstanding.pop(rid, None)
            with _pending_lock:
                is_init = rid in _init_ids
                new_cwd = _new_cwds.pop(rid, None)
            if is_init:
                # 本桥实现了 load（翻译到 resume）——能力如实补报
                _init_ids.discard(rid)
                result = msg.get("result")
                if isinstance(result, dict):
                    caps = result.setdefault("agentCapabilities", {})
                    if isinstance(caps, dict):
                        caps["loadSession"] = True
            if new_cwd is not None and isinstance(msg.get("result"), dict):
                sid = (msg["result"] or {}).get("sessionId")
                if sid:
                    _session_cwds[sid] = new_cwd
        _send_client(msg)


def _pump_child_stderr() -> None:
    stderr = _child_stderr
    if stderr is None:
        return
    for line in stderr:
        _log(f"[dsh] {line.rstrip()}")


# ─────────────────────────── client stdin pump ───────────────────────────

def _pump_client_stdin() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        method = msg.get("method")
        rid = msg.get("id")
        if method == "session/load" and rid is not None:
            _handle_load(msg)
            continue
        if method == "initialize" and rid is not None:
            with _pending_lock:
                _init_ids.add(rid)
        elif method == "session/new" and rid is not None:
            p = msg.get("params") or {}
            cwd = str(p.get("cwd") or "")
            with _pending_lock:
                _new_cwds[rid] = cwd or None
        _send_child(msg)


# ─────────────────────────── 子进程自愈（杀大脑不挂死） ───────────────────────────

def _start_proc() -> subprocess.Popen:
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)  # node 子进程不需要，防宿主污染
    proc = subprocess.Popen(
        [DSH_BIN, "--profile", "acp"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, bufsize=1, env=env,
    )
    global _child_stdin, _child_stdout, _child_stderr
    _child_stdin = cast(TextIO, proc.stdin)
    _child_stdout = cast(TextIO, proc.stdout)
    _child_stderr = cast(TextIO, proc.stderr)
    _proc_holder[:] = [proc]
    global _stdout_thread
    _stdout_thread = threading.Thread(target=_pump_child_stdout, daemon=True)
    threading.Thread(target=_pump_child_stderr, daemon=True).start()
    _stdout_thread.start()
    return proc


def _flush_outbox() -> None:
    # 全程持 _ready_lock（内部按固定顺序取 _write_lock）：放行与新帧下发严格串行，
    # 排队帧永远先于重启后新帧到达 dsh（顺序即正确性）
    global _outbox, _child_ready
    with _ready_lock:
        queued = list(_outbox)
        _outbox = deque()
        # 按 id 去重：死亡缝隙回插的帧若已得到应答，不再重复下发
        answered = set(_answered_ids)
        out = []
        for raw in queued:
            try:
                mid = json.loads(raw).get("id")
            except (json.JSONDecodeError, ValueError):
                mid = None
            if mid is not None and mid in answered:
                _log(f"[dsh_acp] 放行时去重已应答帧 id={mid}")
                continue
            out.append(raw)
        if out:
            _log(f"[dsh_acp] 放行重启窗口排队帧 {len(out)} 条")
        with _write_lock:
            stdin = _child_stdin
            if stdin is not None:
                for raw in out:
                    stdin.write(raw)
                stdin.flush()
        _child_ready = True


def _replay_after_restart(done_cb) -> None:
    """重启 dsh 后：initialize（内部）→ 已知会话逐一 resume → 放行队列。"""
    sids = dict(_session_cwds)
    if not sids:
        done_cb()
        return
    remaining = [len(sids)]
    lock = threading.Lock()

    def one_done():
        with lock:
            remaining[0] -= 1
            n = remaining[0]
        if n <= 0:
            done_cb()

    def on_init(result, error):
        if result is None:
            _log(f"[dsh_acp] 自愈 initialize 失败: {error}")
            done_cb()
            return
        for sid, cwd in sids.items():
            def on_resume(_r, _e, _sid=sid):
                _log(f"[dsh_acp] 自愈重放 resume {_sid}: "
                     f"{'ok' if _e is None else _e}")
                one_done()
            _internal_request("session/resume",
                              {"sessionId": sid, "cwd": cwd, "mcpServers": []},
                              on_resume)

    _internal_request("initialize", {"protocolVersion": 1}, on_init)


def _supervise(first_proc: subprocess.Popen) -> None:
    """dsh 大脑自愈：死亡→清在途→重启→重放→放行队列。桥自身不退出。"""
    global _child_ready, _outbox
    proc = first_proc
    restarts = 0
    while True:
        code = proc.wait()
        if _shutting_down:
            return
        restarts += 1
        # 先排空 stdout 泵（死亡前已写未读的应答仍会被处理并销账），再对账回插
        t = _stdout_thread
        if t is not None:
            t.join(timeout=5)
        _fail_pending(f"dsh child exited (code={code}) during request; restarting")
        # 在途未应答的客户端请求=可能死于死亡缝隙的丢帧 → 按原序回插队首，
        # 重启重放后补发；已应答帧由 _answered_ids 在放行时兜底去重
        with _pending_lock:
            orphans = list(_outstanding.values())
            _outstanding.clear()
        if orphans:
            _log(f"[dsh_acp] 死亡对账：{len(orphans)} 条在途未应答帧回插队首")
            with _ready_lock:
                for raw in reversed(orphans):
                    _outbox.appendleft(raw)
        with _ready_lock:
            _child_ready = False
        if restarts > _MAX_RESTARTS:
            _log(f"[dsh_acp] dsh 重启 {restarts - 1} 次仍死，放弃（交 ws_acp 层兜底）")
            # 队列帧逐条如实报错，然后退出让 ws_acp respawn 本桥
            with _ready_lock:
                queued = list(_outbox)
                _outbox = deque()
            for raw in queued:
                try:
                    m = json.loads(raw)
                    if m.get("id") is not None:
                        _reply(m["id"], error={"code": -32000,
                                               "message": "dsh harness unavailable after repeated restarts"})
                except (json.JSONDecodeError, ValueError):
                    pass
            os._exit(1)
        _log(f"[dsh_acp] dsh 子进程死亡 (code={code}) → 自愈重启 {restarts}/{_MAX_RESTARTS}")
        import time
        time.sleep(_RESTART_BACKOFF * restarts)
        if _shutting_down:
            return
        proc = _start_proc()
        done = threading.Event()

        def on_ready():
            _flush_outbox()
            done.set()

        _replay_after_restart(on_ready)
        done.wait(_INTERNAL_TIMEOUT * 2)


def main() -> None:
    global _child_ready, _shutting_down
    proc = _start_proc()
    with _ready_lock:
        _child_ready = True
    _log(f"[dsh_acp] ready dsh={DSH_BIN} pid={proc.pid}")
    threading.Thread(target=_supervise, args=(proc,), daemon=True).start()
    try:
        _pump_client_stdin()
    finally:
        _shutting_down = True
        _log("[dsh_acp] client stdin EOF → shutting down dsh")
        cur = _proc_holder[0] if _proc_holder else None
        try:
            if cur is not None and cur.stdin is not None:
                cur.stdin.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            if cur is not None:
                cur.wait(timeout=15)
        except Exception:  # noqa: BLE001
            if cur is not None:
                cur.kill()
        sys.exit(0)


if __name__ == "__main__":
    main()
