"""Agent 通道 —— 会话消息的结构性归宿（一个功能一个家）。

设计目标（用户令 2026-12-19）：让「已送达但永无回复」这类故障**在结构上不可能发生**，
不是坏了去救。三条结构性保证 + 一条下水道：

① 消息永不押在冷启动进程的命上（常驻通道 + 就绪门）：
   通道只有走完就绪门（spawn → ACP initialize 握手实证）才进入 READY，READY 之前
   拒绝接受任何消息（显式拒绝，绝不收下不答）。就绪宣告制源自 Hermes Desktop
   `apps/desktop/electron/backend-ready.ts`（后端打印 HERMES_BACKEND_READY 前不放行
   连接；冷启动有预算、补更有宽限但从不静默）；拨号门语义源自
   `apps/desktop/src/api/dial-readiness.ts`（"an open socket that never becomes ready
   is not a healthy connection"）。
② 启动期补更任务在结构上不可能挡会话：
   hermes 系子进程一律带 HERMES_SUPERVISED_CHILD=1（平台自家监管子进程契约，
   `hermes_cli/venv_sync.py::_supervised_child`：补更尾留给 `hermes update`，
   "a sticky marker would re-run the tail (and its environment builds) on each boot"
   ——监管子进程从不跑补更尾）。补更由 RepairLane 在通道就绪**之后**的旁路修完，
   带硬超时失败快，与消息通道零耦合。
③ 每条被接受的消息必然收敛到唯一终态（回复 或 显式失败），状态机里没有"悬挂"：
   请求帧（带 id）写入即挂 ticket，通道死亡时为每张未结 ticket 合成显式失败帧
   （JSON-RPC error，code=AGENT_CHANNEL_DIED）——语义对齐 Hermes 文档
   `user-guide/sessions`："A gateway crash is different from a client disconnect:
   interrupted work becomes `unknown` rather than being automatically replayed"。
   在途工作崩溃=显式终态，绝不静默、绝不盲目重放。
④ 看门狗只收尸（garbage collection，绝不承担正确性）：
   进程组收尸（start_new_session + killpg，`apps/desktop/electron/backend-child.ts`
   同款：优雅退出→SIGKILL 升级→有界等待）；僵尸收割（waitpid 防泄漏）；
   修复道 RepairLane 的硬超时击杀。正确性全由①②③结构保证。

状态机（无 HUNG 态，"悬挂"不存在）：

    COLD ──start()──▶ STARTING ──就绪门通过──▶ READY ──close()──▶ CLOSING ──▶ DEAD
                        │                        │
                        └──门失败/超时──▶ DEAD ◀──┘（死亡=在途 ticket 全部合成显式失败）

启动二进制真源化（用户令②）：agent 启动命令**只**来自注册表（AGENT_ROUTES），
spawn 前自检（路径存在/可执行/版本可报/拒绝 PATH 漂移残留——~/.local/bin/hermes
pip 残留与 venv/bin/hermes 陈旧 3.11 venv 均实证拒绝）；自检失败=显式 SpawnSourceError
拒启动，绝不静默退回错误二进制。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger("agent.channel")

_USER_HOME = os.environ.get("USER_HOME", "/home/climbing")

# ── 注册表真源：hermes 系启动二进制钉死（唯一真源=本常量 + env 覆盖）──────────
# 实测证据（2026-12-19）：
#   ~/.local/bin/hermes              = pip 残留（/usr/bin/python + 陈旧 hermes_cli），
#                                      已知勿用；历史事故的 spawn 入口就是它。
#   ~/.hermes/hermes-agent/venv/bin  = 陈旧 3.11 venv（acp extras 缺失，
#                                      "The ACP server can't start: its protocol
#                                      packages are missing"），实测拒绝。
#   ~/.hermes/hermes-agent/.hermes/bin/hermes = publish_launchers 发布的正版入口
#                                      （git install，托管 Python 3.14.9，实测
#                                      initialize 2.1s 就绪）。
PINNED_HERMES_BIN = os.environ.get(
    "HERMES_ACPPROXY_BIN",
    os.path.join(_USER_HOME, ".hermes", "hermes-agent", ".hermes", "bin", "hermes"),
)
# PATH 漂移拒绝清单（绝对路径前缀）：**hermes 系**启动二进制命中即显式拒绝
# （绝不静默换二进制）。其他 agent 的解释器/CLI 允许住在这些目录（如 uv 工具），
# 不误伤——真源化钉死的是"注册表说用谁就用谁"+自检，不是一刀切禁目录。
_RESIDUAL_BIN_PREFIXES = (
    os.path.join(_USER_HOME, ".local", "bin"),            # pip/uv 残留区
    os.path.join(_USER_HOME, ".hermes", "hermes-agent", "venv"),  # 陈旧 venv（3.11）
)

# 监管子进程契约 env（venv_sync._supervised_child 认这两键）：补更尾留给
# `hermes update`，启动路径结构上不可能被补更/依赖构建阻塞。
SUPERVISED_ENV = {
    "HERMES_SUPERVISED_CHILD": "1",
    "HERMES_S6_SUPERVISED_CHILD": "1",
}

# 补更 pending 标记（venv_sync.completion_pending_path 同址）与在途更新围栏标记
_INSTALL_STATE_CANDIDATES = [
    os.path.join(_USER_HOME, ".hermes", "installs"),
]
_UPDATE_FENCE_MARKER = os.path.join(_USER_HOME, ".hermes", ".hermes-update-in-progress")
_TAIL_SCRIPT = os.path.join(_USER_HOME, ".hermes", "hermes-agent", "hermes_cli",
                            "source_completion.py")


class ChannelState(str, Enum):
    COLD = "cold"
    STARTING = "starting"
    READY = "ready"
    CLOSING = "closing"
    DEAD = "dead"


class SpawnSourceError(RuntimeError):
    """启动源自检失败：显式拒启动（禁静默退回错误二进制）。"""


class ChannelDeadError(RuntimeError):
    """通道已死（写入方据此走显式失败，绝不静默丢）。"""


class ChannelNotReadyError(RuntimeError):
    """通道未就绪：消息被显式拒绝（就绪门前绝不收下不答）。"""


@dataclass
class SpawnPlan:
    argv: list[str]
    cwd: str
    reason: str = ""          # 自检结论（日志/审计用）


_version_probe_cache: dict[tuple[str, float], tuple[float, Optional[str]]] = {}
_VERSION_PROBE_TTL = 3600.0


def _is_residual(path: str) -> bool:
    ap = os.path.abspath(path)
    return any(ap.startswith(p + os.sep) or ap == p for p in _RESIDUAL_BIN_PREFIXES)


def resolve_spawn_plan(agent_id: str, route: dict, *, probe_version: bool = True) -> SpawnPlan:
    """启动源真源化：注册表唯一决定启动命令，spawn 前自检。

    - hermes 系：只认钉死入口（PINNED_HERMES_BIN），PATH 解析到别处=显式拒绝
      （拒绝 ~/.local/bin 残留这类 PATH 漂移）。
    - 通用：裸命令经 which 解析后同样过残留拒绝清单；绝对路径必须存在+可执行。
    - 版本可报：钉死入口 spawn 前跑一次 --version（带超时，结果缓存 1h），
      版本报不出=自检失败拒启动。
    自检失败抛 SpawnSourceError（显式，绝不静默回退）。
    """
    cmd = route.get("cmd") or []
    if not cmd:
        raise SpawnSourceError(f"agent {agent_id!r}: 注册表缺 cmd（启动真源缺失）")
    argv0 = cmd[0]
    is_hermes = agent_id.split(":", 1)[0] in ("hermes",) or route.get("pin_binary") == "hermes"

    if is_hermes:
        # hermes 系二进制钉死：注册表值必须就是正版入口——PATH 漂移（which 解析到
        # ~/.local/bin 残留、陈旧 venv）一律显式拒绝，绝不静默换二进制。
        resolved = os.path.abspath(os.path.expanduser(argv0))
        if resolved != os.path.abspath(PINNED_HERMES_BIN):
            raise SpawnSourceError(
                f"agent {agent_id!r}: 启动二进制非正版入口——注册表值 {resolved}，"
                f"正版={PINNED_HERMES_BIN}（拒绝 PATH 漂移/pip 残留，绝不静默换二进制）")
        path = resolved
        if _is_residual(path):
            raise SpawnSourceError(
                f"agent {agent_id!r}: 正版入口自身落在残留区 {path}（配置错误），拒绝启动")
    elif os.path.isabs(os.path.expanduser(argv0)):
        path = os.path.abspath(os.path.expanduser(argv0))
    else:
        found = shutil.which(argv0)
        if not found:
            raise SpawnSourceError(f"agent {agent_id!r}: 启动命令 {argv0!r} 不在 PATH（自检失败拒启动）")
        path = os.path.abspath(found)
    if not os.path.isfile(path) or not os.access(path, os.X_OK):
        raise SpawnSourceError(f"agent {agent_id!r}: 启动二进制不存在/不可执行: {path}")

    if probe_version:
        mtime = os.stat(path).st_mtime
        key = (path, mtime)
        cached = _version_probe_cache.get(key)
        if cached is None or time.time() - cached[0] > _VERSION_PROBE_TTL:
            version: Optional[str] = None
            try:
                out = subprocess.run([path, "--version"], capture_output=True, text=True,
                                     timeout=20, cwd=route.get("cwd") or _USER_HOME)
                if out.returncode == 0 and (out.stdout or out.stderr).strip():
                    version = (out.stdout or out.stderr).strip().splitlines()[0][:200]
            except Exception as exc:  # noqa: BLE001
                raise SpawnSourceError(
                    f"agent {agent_id!r}: 版本自检失败（{path} --version: {exc}）拒启动") from exc
            if not version:
                raise SpawnSourceError(
                    f"agent {agent_id!r}: 版本自检失败（{path} --version 无输出）拒启动")
            _version_probe_cache[key] = (time.time(), version)
        cached = _version_probe_cache[key]
        reason = f"binary={path} version={cached[1]!r} (probe cached)"
    else:
        reason = f"binary={path} (version probe skipped)"

    argv = [path] + list(cmd[1:])
    return SpawnPlan(argv=argv, cwd=str(route.get("cwd") or _USER_HOME), reason=reason)


# ── ④ 下水道：卡死补更尾收尸人（StuckTailReaper）——只收尸，绝不承担正确性 ──
# 平台补更尾（source_completion.py --finish-update）的挂死路径实证（2026-12-19
# 事故）：node-deps.mjs → electron/install.js 从 GitHub 下载 Electron 二进制，
# ESTAB 连接挂 29 分钟无超时（wchan=ep_poll）；活的 checkout claim
# （~/.hermes/.hermes-update-in-progress）把 gateway ensure 钉在
# "draining: update_paused"，全部 session/new 显式被拒（=「已送达永无回复」的
# 第二层病灶）。平台自身对补更尾的宽限上限=Desktop SOURCE_COMPLETION_MAX_TOTAL_MS
# 30min（apps/desktop/electron/backend-ready.ts：banner 在则续期，封顶 30min）。
#
# 本组件按同一上限收尸：claim 主人=source_completion.py 进程组 且 claim 超龄
# → SIGKILL 整树，围栏随尸体必落。`hermes update`（用户显式操作）的 claim 绝不碰
# （只认 source_completion 尾）。收尸不是正确性依赖：通道/消息路径结构上从不看它
# （监管子进程契约跳过补更尾；消息收敛不靠收尸）。
_COMPLETION_TAIL_REAP_AGE = 30 * 60.0  # 对齐 Desktop SOURCE_COMPLETION_MAX_TOTAL_MS


def _is_completion_tail_pid(pid: int) -> bool:
    """claim 主人是否为补更尾进程（只认 source_completion，绝不动用户显式 update）。"""
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as fh:
            cmd = fh.read().replace(b"\x00", b" ").decode(errors="replace")
    except OSError:
        return False
    return "source_completion" in cmd


def _kill_tree(pid: int) -> None:
    """收尸：pid 及其后代整树 SIGKILL（先收集后杀，防漏网）。"""
    victims = {pid}
    try:
        import subprocess as _sp
        out = _sp.run(["ps", "-eo", "pid=,ppid="], capture_output=True, text=True,
                      timeout=10).stdout
        rows = [(int(a), int(b)) for a, b in (ln.split() for ln in out.splitlines()
                                              if len(ln.split()) == 2)]
        grew = True
        while grew:
            grew = False
            for p, pp in rows:
                if pp in victims and p not in victims:
                    victims.add(p)
                    grew = True
    except Exception:  # noqa: BLE001
        pass
    for p in victims:
        try:
            os.kill(p, signal.SIGKILL)
        except OSError:
            pass


class StuckTailReaper:
    """卡死补更尾收尸人（④ 下水道）。check() 幂等、便宜，由通道管理器随手踢。"""

    def __init__(self, *, max_age: float = _COMPLETION_TAIL_REAP_AGE,
                 min_interval: float = 60.0) -> None:
        self.max_age = max_age
        self.min_interval = min_interval
        self._last_check = 0.0

    def check(self, *, force: bool = False) -> list[int]:
        """返回本次收割的 claim 主人 pid 列表（空=无可收割）。"""
        now = time.time()
        if not force and now - self._last_check < self.min_interval:
            return []
        self._last_check = now
        reaped: list[int] = []
        try:
            raw = open(_UPDATE_FENCE_MARKER).read().splitlines()
        except OSError:
            return []
        try:
            age = now - os.stat(_UPDATE_FENCE_MARKER).st_mtime
        except OSError:
            return []
        for line in raw:
            line = line.strip()
            if not line.isdigit():
                continue
            pid = int(line)
            try:
                os.kill(pid, 0)  # claim 主人活着才有围栏
            except OSError:
                continue
            if age < self.max_age:
                continue  # 尚未超龄：可能是健康的长尾（平台宽限 30min 同款）
            if not _is_completion_tail_pid(pid):
                continue  # 只收补更尾的尸；用户显式 hermes update 绝不碰
            logger.warning("[channel] stuck-tail reaper: claim owner pid=%s "
                           "(source_completion) aged %.0fs > %.0fs — reaping the tree",
                           pid, age, self.max_age)
            _kill_tree(pid)
            reaped.append(pid)
        return reaped


# 向后兼容别名（早期草稿名；语义=收尸人）
RepairLane = StuckTailReaper


# ── 通道本体 ──────────────────────────────────────────────────────────────
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]")
_GATE_ID = "__channel_gate__"


@dataclass
class _Ticket:
    rid: Any
    owner: Optional["Subscription"]
    raw: str
    ts: float = field(default_factory=time.time)
    done: bool = False
    event: asyncio.Event = field(default_factory=asyncio.Event)  # 恰一终态信号

    async def settled(self, timeout: Optional[float] = None) -> bool:
        """等待恰一终态（回复 或 合成显式失败）。True=已收敛。"""
        if timeout is None:
            await self.event.wait()
            return True
        try:
            await asyncio.wait_for(self.event.wait(), timeout)
            return True
        except asyncio.TimeoutError:
            return False


class Subscription:
    """一个会话（ws_acp 连接）对通道的订阅：帧队列 + sessionId 绑定。"""

    def __init__(self, channel: "AgentChannel") -> None:
        self.channel = channel
        self.queue: asyncio.Queue[Optional[str]] = asyncio.Queue()
        self.sid: Optional[str] = None

    def bind_sid(self, sid: str) -> None:
        self.sid = sid

    def deliver(self, msg: str) -> None:
        self.queue.put_nowait(msg)

    def end(self) -> None:
        try:
            self.queue.put_nowait(None)  # 结束哨兵
        except Exception:  # noqa: BLE001
            pass

    async def frames(self):
        """产出 (msg)；None=通道侧流结束（对齐 stdout_to_ws 的 EOF 语义）。"""
        while True:
            msg = await self.queue.get()
            if msg is None:
                return
            yield msg


class AgentChannel:
    """常驻 agent 通道：spawn/pty/就绪门/写入收敛/收尸，一处归一。"""

    def __init__(self, agent_id: str, route: dict, key: str,
                 *, gate_timeout: float = 60.0) -> None:
        self.agent_id = agent_id
        self.route = route
        self.key = key
        self.state = ChannelState.COLD
        self.gate_timeout = gate_timeout
        self.proc: Optional[asyncio.subprocess.Process] = None
        self.master_fd: Optional[int] = None
        self.use_pty = route.get("transport") == "pty"
        self.plan: Optional[SpawnPlan] = None
        self.subs: list[Subscription] = []
        self._rid_owner: dict[Any, _Ticket] = {}
        self._tasks: list[asyncio.Task] = []
        self._start_future: Optional[asyncio.Future] = None
        self._gate_frame: Optional[dict] = None
        self._dead_reason: str = ""
        self.started_at: float = 0.0
        self.last_activity: float = 0.0   # GC 兜底判据（收尸用，不承担正确性）

    # ── 生命周期 ─────────────────────────────────────────────────────────
    async def start(self, env: Optional[dict] = None) -> None:
        if self.state is ChannelState.READY:
            return
        if self._start_future is not None:
            await asyncio.shield(self._start_future)
            return
        self._start_future = asyncio.get_event_loop().create_future()
        try:
            await self._start_inner(env)
            self._start_future.set_result(None)
        except BaseException as exc:  # noqa: BLE001
            self._start_future.set_exception(exc)
            self._start_future = None
            raise

    async def _start_inner(self, env: Optional[dict]) -> None:
        self.state = ChannelState.STARTING
        self.started_at = time.time()
        # 启动源真源化：注册表唯一决定 + 自检（失败=显式拒启动）
        self.plan = resolve_spawn_plan(self.agent_id, self.route)
        logger.info("[channel] %s spawn preflight OK: %s", self.key, self.plan.reason)

        run_env = dict(os.environ if env is None else env)
        # ② 结构性：监管子进程契约——补更尾永不在本进程启动路径上
        if self.route.get("supervised_env", True):
            run_env.update(SUPERVISED_ENV)

        if self.use_pty:
            import pty
            import termios

            master_fd, slave_fd = pty.openpty()
            attrs = termios.tcgetattr(slave_fd)
            attrs[3] &= ~termios.ECHO & ~termios.ICANON
            termios.tcsetattr(slave_fd, termios.TCSANOW, attrs)
            self.master_fd = master_fd
            self.proc = await asyncio.create_subprocess_exec(
                *self.plan.argv, stdin=slave_fd, stdout=slave_fd, stderr=slave_fd,
                cwd=self.plan.cwd, env=run_env, start_new_session=True)
            os.close(slave_fd)
        else:
            self.proc = await asyncio.create_subprocess_exec(
                *self.plan.argv, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                cwd=self.plan.cwd, env=run_env, start_new_session=True)
            if self.proc.stdout is not None:
                setattr(self.proc.stdout, "_limit", 1024 * 1024)
        logger.info("[channel] %s spawned pid=%s pty=%s", self.key, self.proc.pid, self.use_pty)

        self._tasks.append(asyncio.create_task(self._reader()))
        self._tasks.append(asyncio.create_task(self._stderr_drain()))

        # 就绪门（Desktop HERMES_BACKEND_READY 宣告制的 ACP 等价物）：
        # 真发 initialize，认 JSON-RPC 应答才算 READY；门失败=显式死亡（绝不半开）。
        probe = json.dumps({"jsonrpc": "2.0", "id": _GATE_ID, "method": "initialize",
                            "params": {"protocolVersion": 1,
                                       "clientInfo": {"name": "openmate-proxy", "version": "0"}}})
        self._write_raw(probe + "\n")  # 行协议：帧必须以换行终结
        deadline = time.time() + self.gate_timeout
        while time.time() < deadline:
            if self._gate_frame is not None:
                if "result" in self._gate_frame:
                    self.state = ChannelState.READY
                    logger.info("[channel] %s READY (gate passed in %.1fs)",
                                self.key, time.time() - self.started_at)
                    return
                self._die(f"readiness gate: initialize rejected: "
                          f"{str(self._gate_frame.get('error'))[:200]}")
                raise ChannelDeadError(f"{self.key}: 就绪门被拒：{self._dead_reason}")
            if self.state is ChannelState.DEAD:
                raise ChannelDeadError(f"{self.key}: 就绪门前死亡：{self._dead_reason}")
            await asyncio.sleep(0.05)
        self._die(f"readiness gate timeout ({self.gate_timeout}s)")
        raise ChannelDeadError(f"{self.key}: 就绪门超时，显式拒绝就绪（消息通道从未半开）")

    def subscribe(self) -> Subscription:
        sub = Subscription(self)
        self.subs.append(sub)
        return sub

    def unsubscribe(self, sub: Subscription) -> None:
        try:
            self.subs.remove(sub)
        except ValueError:
            pass

    # ── 写入路径（③ 送达收敛：接受即挂 ticket，死亡必出显式终态）──────────
    async def write(self, raw: str, *, owner: Optional[Subscription] = None,
                    rid: Any = None) -> Optional[_Ticket]:
        if self.state is not ChannelState.READY:
            raise ChannelNotReadyError(
                f"{self.key}: 通道未就绪（{self.state.value}），消息被显式拒绝（未接受=未送达）")
        ticket = None
        if rid is not None:
            ticket = _Ticket(rid=rid, owner=owner or (self.subs[0] if self.subs else None), raw=raw)
            self._rid_owner[rid] = ticket
        try:
            self._write_raw(raw if raw.endswith("\n") else raw + "\n")
        except Exception as exc:  # noqa: BLE001
            if ticket is not None:
                self._rid_owner.pop(rid, None)
                ticket.event.set()  # 恰一终态：失败由写入方补（ws_acp 出显式失败帧）
            self._die(f"write path died: {exc!r}")
            raise ChannelDeadError(f"{self.key}: 写路径死亡，消息转显式失败终态") from exc
        self.last_activity = time.time()
        return ticket

    def _write_raw(self, data: str) -> None:
        payload = data.encode() if isinstance(data, str) else data
        if self.use_pty:
            assert self.master_fd is not None
            os.write(self.master_fd, payload)
        else:
            assert self.proc is not None and self.proc.stdin is not None
            self.proc.stdin.write(payload)

    # ── 读路径：帧路由（响应按 rid 归主；通知按 sessionId 归订阅）──────────
    async def _reader(self) -> None:
        loop = asyncio.get_event_loop()
        line_buf = ""
        byte_buf = b""
        try:
            while True:
                if self.use_pty:
                    assert self.master_fd is not None
                    raw = await loop.run_in_executor(None, os.read, self.master_fd, 65536)
                    if not raw:
                        break
                    line_buf += _ANSI_RE.sub("", raw.decode(errors="replace"))
                    while "\n" in line_buf:
                        line, line_buf = line_buf.split("\n", 1)
                        self._dispatch_line(line.strip())
                else:
                    assert self.proc is not None and self.proc.stdout is not None
                    raw = await self.proc.stdout.read(65536)
                    if not raw:
                        break
                    byte_buf += raw
                    while b"\n" in byte_buf:
                        line, byte_buf = byte_buf.split(b"\n", 1)
                        self._dispatch_line(line.decode(errors="replace").strip())
            if byte_buf.strip():
                self._dispatch_line(byte_buf.decode(errors="replace").strip())
        except Exception as exc:  # noqa: BLE001
            if self.state not in (ChannelState.DEAD, ChannelState.CLOSING):
                logger.debug("[channel] %s reader: %r", self.key, exc)
        finally:
            if self.state not in (ChannelState.DEAD, ChannelState.CLOSING):
                reason = f"process exited (rc={self.proc.returncode if self.proc else '?'})"
                self._die(reason)

    def _dispatch_line(self, msg: str) -> None:
        if not msg:
            return
        try:
            parsed = json.loads(msg)
        except (json.JSONDecodeError, ValueError):
            logger.debug("[channel] %s skip non-JSON: %s", self.key, msg[:120])
            return
        if not isinstance(parsed, dict):
            return
        self.last_activity = time.time()
        rid = parsed.get("id")
        is_response = rid is not None and "method" not in parsed and (
            "result" in parsed or "error" in parsed)

        if is_response and rid == _GATE_ID:
            self._gate_frame = parsed
            return

        if is_response:
            ticket = self._rid_owner.pop(rid, None)
            if ticket is not None:
                ticket.done = True
                ticket.event.set()  # 恰一终态：真实应答
                if ticket.owner is not None:
                    ticket.owner.deliver(msg)
                return
            # 未知 id（如 session/load 历史回放应答）：广播给全部订阅
            self._broadcast(msg)
            return

        # 通知/agent→客户端请求：按 params.sessionId 归订阅
        sid = str((parsed.get("params") or {}).get("sessionId") or "") or None
        targets = [s for s in self.subs if sid and s.sid == sid]
        if not targets:
            # 未绑定（sid 尚未捕获）或无 sid：广播（宁可多投给会话泵，泵侧有回放过滤）
            targets = list(self.subs)
        for sub in targets:
            sub.deliver(msg)

    def _broadcast(self, msg: str) -> None:
        for sub in list(self.subs):
            sub.deliver(msg)

    async def _stderr_drain(self) -> None:
        """stderr → 日志（迁移自 ws_acp.stderr_drain，一个功能一个家）。

        2026-12-01 根修语义原样保留：DEBUG 噪声行聚合计数（每 30s 一条汇总），
        其余行令牌桶限流 200 行/s（突发 400），超限丢弃计数；WARNING/ERROR 直通；
        单行截断 2000 字符。分块切行（_feed_line_buf 同款字节切行）防超长单行。
        """
        ebuf = b""
        budget = 400.0
        refill = 200.0
        last_ts = time.time()
        dropped = 0
        noise: dict[str, int] = {}
        last_summary = time.time()

        def _flush_summary() -> None:
            nonlocal dropped, noise, last_summary
            if dropped or noise:
                top = sorted(noise.items(), key=lambda kv: -kv[1])[:3]
                logger.info(f"[{self.key}] stderr 中继聚合: 丢弃 {dropped} 行"
                            + (f"｜噪声 top={top}" if top else ""))
            dropped = 0
            noise = {}
            last_summary = time.time()

        try:
            if self.use_pty or self.proc is None or self.proc.stderr is None:
                return
            while True:
                raw = await self.proc.stderr.read(65536)
                if not raw:
                    break
                ebuf += raw
                while b"\n" in ebuf:
                    line, ebuf = ebuf.split(b"\n", 1)
                    s = line.decode(errors="replace").strip()
                    if not s:
                        continue
                    if len(s) > 2000:
                        s = s[:2000] + "…(stderr截断)"
                    now = time.time()
                    budget = min(400.0, budget + (now - last_ts) * refill)
                    last_ts = now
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
                        logger.info(f"[{self.key}] stderr: {s}")
                    else:
                        dropped += 1
                    if now - last_summary > 30:
                        _flush_summary()
        except Exception:  # noqa: BLE001
            pass
        _flush_summary()

    # ── 死亡与收尸（③ 合成显式终态 + ④ 进程组收尸）────────────────────────
    def _die(self, reason: str) -> None:
        if self.state is ChannelState.DEAD:
            return
        self.state = ChannelState.DEAD
        self._dead_reason = reason
        logger.warning("[channel] %s DEAD: %s", self.key, reason)
        # ③ 送达收敛：在途请求全部合成显式失败帧（唯一终态，绝不悬挂、绝不盲目重放）
        for rid, ticket in list(self._rid_owner.items()):
            self._rid_owner.pop(rid, None)
            ticket.done = True
            ticket.event.set()  # 恰一终态：合成失败
            if ticket.owner is None:
                continue
            fail = {"jsonrpc": "2.0", "id": rid, "error": {
                "code": -32603, "message": "Agent 通道已断开：本条消息未获回复（显式失败终态），请重试",
                "data": {"code": "AGENT_CHANNEL_DIED", "reason": reason[:200]}}}
            try:
                ticket.owner.deliver(json.dumps(fail, ensure_ascii=False))
            except Exception:  # noqa: BLE001
                pass
        self._reap_corpse()
        for sub in list(self.subs):
            sub.end()

    def _reap_corpse(self) -> None:
        """④ 收尸（garbage collection only）：进程组击杀 + 有界等待 + 僵尸收割。"""
        proc = self.proc
        if self.master_fd is not None:
            try:
                os.close(self.master_fd)
            except OSError:
                pass
            self.master_fd = None
        if proc is None or proc.returncode is not None:
            return
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            try:
                proc.terminate()
            except Exception:  # noqa: BLE001
                pass

        async def _escalate() -> None:
            try:
                await asyncio.wait_for(proc.wait(), timeout=5.0)
            except asyncio.TimeoutError:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    try:
                        proc.kill()
                    except Exception:  # noqa: BLE001
                        pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=3.0)
                except asyncio.TimeoutError:
                    pass
            self._harvest_zombies()

        asyncio.create_task(_escalate())

    @staticmethod
    def _harvest_zombies() -> None:
        """僵尸收割：清掉本进程名下已死未收的直接子进程（下水道职责）。"""
        try:
            while True:
                pid, _ = os.waitpid(-1, os.WNOHANG)
                if pid == 0:
                    return
        except ChildProcessError:
            return
        except OSError:
            return

    async def close(self) -> None:
        if self.state in (ChannelState.DEAD, ChannelState.CLOSING):
            return
        self.state = ChannelState.CLOSING
        self._die("closed by manager")

    @property
    def dead_reason(self) -> str:
        return self._dead_reason


# ── 通道管理器：常驻（shared）/按会话（per-session）两种宿命，一处归一 ──────
class ChannelManager:
    def __init__(self, *, repair_lane: Optional[StuckTailReaper] = None) -> None:
        self._channels: dict[str, AgentChannel] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self.reaper = repair_lane or StuckTailReaper()  # ④ 下水道：只收尸

    @staticmethod
    def _key(agent_id: str, route: dict, session_key: str) -> str:
        if route.get("channel") == "shared":
            return f"{agent_id}::shared"
        return f"{agent_id}::{session_key or 'anon'}"

    async def acquire(self, agent_id: str, route: dict, session_key: str,
                      env: Optional[dict] = None,
                      *, gate_timeout: float = 60.0) -> tuple[AgentChannel, Subscription]:
        key = self._key(agent_id, route, session_key)
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            ch = self._channels.get(key)
            if ch is not None and ch.state is ChannelState.DEAD:
                self._channels.pop(key, None)
                ch = None
            if ch is None:
                ch = AgentChannel(agent_id, route, key, gate_timeout=gate_timeout)
                self._channels[key] = ch
            await ch.start(env)
            sub = ch.subscribe()
            # ④ 下水道随手踢：收不收尸与消息路径零耦合（正确性不依赖它）
            try:
                self.reaper.check()
            except Exception as exc:  # noqa: BLE001
                logger.debug("[channel] reaper check failed: %r", exc)
            return ch, sub

    def channel_for(self, agent_id: str, route: dict, session_key: str) -> Optional[AgentChannel]:
        return self._channels.get(self._key(agent_id, route, session_key))

    def readiness(self, agent_id: str, route: dict) -> dict:
        """产品面就绪门判据：只有实证就绪（READY）的共享通道才配出现在可对话列表。"""
        if route.get("channel") != "shared":
            return {"ready": True, "state": "on-demand"}
        ch = self._channels.get(self._key(agent_id, route, ""))
        if ch is None:
            return {"ready": False, "state": ChannelState.COLD.value}
        return {"ready": ch.state is ChannelState.READY, "state": ch.state.value}

    def dead_channels(self) -> list[AgentChannel]:
        return [c for c in self._channels.values() if c.state is ChannelState.DEAD]

    def reap_dead(self) -> int:
        """④ 下水道：清掉死通道登记（收尸，不影响正确性）。"""
        n = 0
        for key, ch in list(self._channels.items()):
            if ch.state is ChannelState.DEAD:
                self._channels.pop(key, None)
                n += 1
        return n


# 进程级单例（ws_acp 与 HTTP 端点共享同一批通道）
MANAGER = ChannelManager()
