"""通道层回归基线（2026-12-19 用户令：结构性消灭「已送达但永无回复」）。

锁死的契约（谁改这条链都会被咬住）：
① 就绪门：READY 前显式拒收消息（ChannelNotReadyError），门失败=显式死亡（无 HUNG 态）。
② 送达收敛：被接受的请求帧恰一终态——回复，或通道死亡时合成 AGENT_CHANNEL_DIED 显式失败。
③ 启动源真源化：注册表钉死二进制，PATH 漂移/pip 残留/版本不可报=SpawnSourceError 显式拒启动。
④ 监管子进程契约：spawn env 带 HERMES_SUPERVISED_CHILD=1（补更尾结构上不进启动路径）。
⑤ 收尸：门超时/死亡后进程组必被回收（无孤儿、无僵尸）。
⑥ 卡死补更尾收尸（StuckTailReaper，下水道）：超龄（>30min，Desktop 同款上限）的
   source_completion claim 整树收割，围栏必落；非补更尾（用户显式 update）绝不碰。
"""

import asyncio
import json
import os
import sys
import textwrap
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agent.agent_channel import (  # noqa: E402
    SUPERVISED_ENV,
    AgentChannel,
    ChannelDeadError,
    ChannelManager,
    ChannelNotReadyError,
    ChannelState,
    SpawnSourceError,
    StuckTailReaper,
    resolve_spawn_plan,
)

# ── 确定性假 agent：一个真子进程，ACP JSON 行协议，行为由测试脚本钉死 ──────
_ECHO_AGENT = textwrap.dedent("""
    import json, os, sys, time
    mode = os.environ.get("FAKE_AGENT_MODE", "normal")
    if mode == "hang_startup":
        time.sleep(300)  # 就绪门前卡死（永不答 initialize）
    if mode == "slow_die":
        DIE_AFTER = float(os.environ.get("FAKE_DIE_AFTER", "0.3"))
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            m = json.loads(line)
        except Exception:
            continue
        if m.get("method") == "initialize":
            if mode == "silent":
                continue  # 永不应答（门超时）
            print(json.dumps({"jsonrpc": "2.0", "id": m.get("id"), "result": {
                "protocolVersion": 1, "supervised": os.environ.get("HERMES_SUPERVISED_CHILD")}}),
                flush=True)
        elif m.get("method") == "session/prompt":
            rid = m.get("id")
            if mode == "die_on_prompt":
                sys.exit(7)  # 收下消息即死（不回复）
            if mode == "slow_die":
                time.sleep(DIE_AFTER)
                sys.exit(8)
            print(json.dumps({"jsonrpc": "2.0", "id": rid,
                              "result": {"stopReason": "endTurn"}}), flush=True)
        elif m.get("method") == "session/notify_only":
            pass  # 通知帧：不产生应答
""")


def _fake_route(mode: str = "normal", *, gate_timeout: float = 5.0, tmp_path=None) -> dict:
    script = Path(tmp_path) / f"fake_agent_{mode}.py"
    script.write_text(_ECHO_AGENT, encoding="utf-8")
    env = dict(os.environ)
    env["FAKE_AGENT_MODE"] = mode
    return {"cmd": [sys.executable, "-u", str(script)], "cwd": str(tmp_path),
            "transport": "stdio", "env": env}


def _run(coro, timeout=30.0):
    return asyncio.run(asyncio.wait_for(coro, timeout=timeout))


async def _drain(sub, want: int, timeout: float = 5.0):
    got = []
    deadline = time.time() + timeout
    while len(got) < want and time.time() < deadline:
        try:
            msg = await asyncio.wait_for(sub.queue.get(), timeout=0.5)
        except asyncio.TimeoutError:
            continue
        if msg is None:
            break
        got.append(json.loads(msg))
    return got


# ── ① 就绪门 ─────────────────────────────────────────────────────────────
def test_ready_gate_then_roundtrip(tmp_path):
    """就绪门通过 → 请求恰一终态（回复）；监管 env 已注入（④）。"""
    async def main():
        route = _fake_route(tmp_path=tmp_path)
        ch = AgentChannel("fake", route, "k1", gate_timeout=5.0)
        await ch.start(dict(os.environ, **route["env"]))
        assert ch.state is ChannelState.READY
        sub = ch.subscribe()
        # ④ 结构性：监管子进程契约 env 必须已进子进程（补更尾不进启动路径的证据）
        await ch.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                   "params": {}}), owner=sub, rid=1)
        got = await _drain(sub, 1)
        assert got and got[0]["id"] == 1
        assert got[0]["result"]["supervised"] == SUPERVISED_ENV["HERMES_SUPERVISED_CHILD"]
        await ch.close()
    _run(main())


def test_write_before_ready_rejected_explicitly(tmp_path):
    """READY 前写入=显式拒绝（未接受=未送达，绝不收下不答）。"""
    async def main():
        route = _fake_route(tmp_path=tmp_path)
        ch = AgentChannel("fake", route, "k2", gate_timeout=5.0)
        with pytest.raises(ChannelNotReadyError):
            await ch.write("{}", rid=1)
        assert ch.state is ChannelState.COLD  # 从未半开
        await ch.close()
    _run(main())


def test_gate_timeout_is_dead_not_hung(tmp_path):
    """永不应答的 agent：就绪门超时 → DEAD（无 HUNG 态）+ 进程组被收尸（⑤）。"""
    async def main():
        route = _fake_route("silent", tmp_path=tmp_path)
        ch = AgentChannel("fake", route, "k3", gate_timeout=1.5)
        with pytest.raises(ChannelDeadError):
            await ch.start(dict(os.environ, **route["env"]))
        assert ch.state is ChannelState.DEAD
        pid = ch.proc.pid
        await asyncio.sleep(0.8)  # 收尸升级窗口
        with pytest.raises(OSError):
            os.kill(pid, 0)  # 进程组已回收，无孤儿
    _run(main(), timeout=20)


# ── ② 送达收敛：恰一终态 ─────────────────────────────────────────────────
def test_death_converges_pending_to_explicit_failure(tmp_path):
    """收下消息即死的 agent：在途请求收敛为 AGENT_CHANNEL_DIED 显式失败帧。"""
    async def main():
        route = _fake_route("die_on_prompt", tmp_path=tmp_path)
        ch = AgentChannel("fake", route, "k4", gate_timeout=5.0)
        await ch.start(dict(os.environ, **route["env"]))
        sub = ch.subscribe()
        await ch.write(json.dumps({"jsonrpc": "2.0", "id": 42, "method": "session/prompt",
                                   "params": {}}), owner=sub, rid=42)
        got = await _drain(sub, 1, timeout=5.0)
        assert len(got) == 1, "恰一终态"
        err = got[0]["error"]
        assert err["data"]["code"] == "AGENT_CHANNEL_DIED"
        assert got[0]["id"] == 42
        assert ch.state is ChannelState.DEAD
    _run(main(), timeout=20)


def test_exactly_one_terminal_even_if_more_frames_arrive(tmp_path):
    """终态恰一：同一 rid 只会收到一个应答帧（重复投递=违反收敛）。"""
    async def main():
        route = _fake_route(tmp_path=tmp_path)
        ch = AgentChannel("fake", route, "k5", gate_timeout=5.0)
        await ch.start(dict(os.environ, **route["env"]))
        sub = ch.subscribe()
        await ch.write(json.dumps({"jsonrpc": "2.0", "id": 7, "method": "session/prompt",
                                   "params": {}}), owner=sub, rid=7)
        got = await _drain(sub, 2, timeout=2.0)  # 等 2 个：只应有 1 个
        assert len(got) == 1 and got[0]["id"] == 7
        await ch.close()
    _run(main(), timeout=20)


# ── ③ 启动源真源化 ───────────────────────────────────────────────────────
def test_spawn_source_refuses_path_drift(tmp_path, monkeypatch):
    """hermes 路由注册表值≠正版钉死入口 → 显式 SpawnSourceError（禁静默换二进制）。"""
    monkeypatch.setattr("agent.agent_channel.PINNED_HERMES_BIN", "/pinned/hermes")
    with pytest.raises(SpawnSourceError):
        resolve_spawn_plan("hermes", {"cmd": [str(tmp_path / "hermes"), "acp"]})


def test_spawn_source_refuses_residual_prefix(tmp_path, monkeypatch):
    """hermes 正版入口若落在残留区（配置错误）→ 显式拒绝；非 hermes 解释器不受误伤。"""
    fake_local = tmp_path / ".local" / "bin"
    fake_local.mkdir(parents=True)
    binary = fake_local / "hermes"
    binary.write_text("#!/bin/sh\necho v1\n")
    binary.chmod(0o755)
    monkeypatch.setattr("agent.agent_channel._RESIDUAL_BIN_PREFIXES", (str(fake_local),))
    monkeypatch.setattr("agent.agent_channel.PINNED_HERMES_BIN", str(binary))
    with pytest.raises(SpawnSourceError):
        resolve_spawn_plan("hermes", {"cmd": [str(binary), "acp"]})
    # 非 hermes 路由：同一目录的解释器类二进制不被误伤（真源化钉死的是 hermes 家族）
    py = fake_local / "python"
    py.write_text("#!/bin/sh\necho py\n")
    py.chmod(0o755)
    plan = resolve_spawn_plan("fake", {"cmd": [str(py)]}, probe_version=False)
    assert plan.argv[0] == str(py)


def test_spawn_source_refuses_unreportable_version(tmp_path):
    """版本自检跑不通 → 显式拒启动（路径存在但版本不可报不算合格启动源）。"""
    binary = tmp_path / "broken"
    binary.write_text("#!/bin/sh\nexit 1\n")
    binary.chmod(0o755)
    with pytest.raises(SpawnSourceError):
        resolve_spawn_plan("x", {"cmd": [str(binary)]})


# ── ⑤ 收尸 + 通道管理器 ─────────────────────────────────────────────────
def test_manager_shared_dedup_and_corpse_reap(tmp_path):
    """shared 路由多会话共享一条通道（Desktop 同款常驻）；close 后进程组回收。"""
    async def main():
        mgr = ChannelManager()
        route = dict(_fake_route(tmp_path=tmp_path), channel="shared")
        env = dict(os.environ, **route["env"])
        ch1, sub1 = await mgr.acquire("fake", route, "s1", env)
        ch2, sub2 = await mgr.acquire("fake", route, "s2", env)
        assert ch1 is ch2 and sub1 is not sub2  # 一条通道，多路订阅
        assert mgr.readiness("fake", route) == {"ready": True, "state": "ready"}
        pid = ch1.proc.pid
        await ch1.close()
        assert mgr.readiness("fake", route)["ready"] is False
        assert mgr.reap_dead() == 1
        await asyncio.sleep(0.8)
        with pytest.raises(OSError):
            os.kill(pid, 0)
    _run(main(), timeout=20)


# ── ④ 下水道：卡死补更尾收尸（不承担正确性）──────────────────────────────
def test_stuck_tail_reaper_kills_aged_completion_claim(tmp_path, monkeypatch):
    """超龄（>30min 平台同款上限）的补更尾 claim → 整树收割，围栏随尸体落下。"""
    import signal as _sig
    victim = __import__("subprocess").Popen([sys.executable, "-c", "import time; time.sleep(300)"])
    fence = tmp_path / "fence"
    fence.write_text(f"{victim.pid}\n")
    monkeypatch.setattr("agent.agent_channel._UPDATE_FENCE_MARKER", str(fence))
    monkeypatch.setattr("agent.agent_channel._is_completion_tail_pid", lambda pid: True)
    os.utime(fence, (time.time() - 3600, time.time() - 3600))  # claim 超龄 1h
    reaper = StuckTailReaper(max_age=1800.0, min_interval=0.0)
    reaped = reaper.check(force=True)
    assert victim.pid in reaped, "超龄补更尾必须被收割"
    time.sleep(0.5)
    assert victim.poll() is not None, "尸必须收掉（进程已死）"


def test_reaper_never_touches_fresh_or_non_tail_claims(tmp_path, monkeypatch):
    """未超龄的健康长尾 / 非补更尾（用户显式 hermes update）→ 绝不碰。"""
    victim = __import__("subprocess").Popen([sys.executable, "-c", "import time; time.sleep(300)"])
    try:
        fence = tmp_path / "fence"
        fence.write_text(f"{victim.pid}\n")
        monkeypatch.setattr("agent.agent_channel._UPDATE_FENCE_MARKER", str(fence))
        monkeypatch.setattr("agent.agent_channel._is_completion_tail_pid", lambda pid: True)
        # 未超龄：即使认定是补更尾也不收（平台 30min 宽限同款）
        reaper = StuckTailReaper(max_age=1800.0, min_interval=0.0)
        assert reaper.check(force=True) == []
        # 超龄但非补更尾（用户显式 update）：绝不碰
        os.utime(fence, (time.time() - 3600, time.time() - 3600))
        monkeypatch.setattr("agent.agent_channel._is_completion_tail_pid", lambda pid: False)
        assert reaper.check(force=True) == []
        assert victim.poll() is None, "非补更尾 claim 绝不收割"
    finally:
        victim.kill()
        victim.wait()
