# -*- coding: utf-8 -*-
"""cli_acp stdin 隔离回归钉（2026-11-21 根修"桥回合后自发退出"）。

病灶（strace 实证 /tmp/bridge_trace.txt）：_run_cli 的一次性 CLI 继承桥的 stdin
管道（共享同一 file description）→ node 系 CLI（qwen/gemini/copilot）给 fd 0 设
O_NONBLOCK，标志挂在共享 file description 上、CLI 退出后依然生效 → 桥下一次
read(0) 得 EAGAIN，Python io 层当作 EOF → 桥回合结束即干净退出(rc=0) → ws_acp
误判子进程死亡吃重启预算直至 max-restarts 断连（e2e_death_gap_replay qwen 路
实证）；CLI 活着期间还能从共享管道偷读后续帧（如 session/cancel）。

根修：_run_cli / git init 子进程一律 stdin=subprocess.DEVNULL（prompt 走 argv）。
"""
import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

import agent.cli_acp as cli_acp


def test_run_cli_isolates_stdin_with_devnull(monkeypatch):
    """契约钉：一次性 CLI 的 stdin 必须是 DEVNULL（不许继承桥的 stdin 管道）。"""
    captured = {}

    def fake_run(cmd, **kw):
        captured["cmd"] = cmd
        captured["kw"] = kw
        return subprocess.CompletedProcess(cmd, 0, stdout="ok\n", stderr="")

    monkeypatch.setattr(cli_acp.subprocess, "run", fake_run)
    monkeypatch.setattr(cli_acp, "_build_cmd", lambda p, pr: ["fake-cli"])
    monkeypatch.setattr(cli_acp, "_rpc", lambda obj: None)
    out = cli_acp._run_cli("qwen", "hi", "sid-1")
    assert out == "ok"
    assert captured["kw"].get("stdin") is subprocess.DEVNULL


def test_real_child_cannot_contaminate_stdin_flags(monkeypatch):
    """行为钉（真子进程）：子进程给 fd0 设 O_NONBLOCK（node 系 CLI 的行为）后，
    桥自己的 fd0 阻塞标志必须原样——共享 file description 是病灶，DEVNULL 是根修。
    若有人改回继承 stdin，此测试立刻红（fd0 被污染成非阻塞）。"""
    if not hasattr(os, "get_blocking"):
        pytest.skip("os.get_blocking 不可用")
    before = os.get_blocking(0)
    monkeypatch.setattr(
        cli_acp, "_build_cmd",
        lambda p, pr: [sys.executable, "-c",
                       "import os,sys; os.set_blocking(0, False); print('ok')"],
    )
    monkeypatch.setattr(cli_acp, "_rpc", lambda obj: None)
    out = cli_acp._run_cli("qwen", "hi", "sid-1")
    assert out == "ok"
    assert os.get_blocking(0) == before, "CLI 子进程污染了桥的 stdin O_NONBLOCK 标志（共享 file description）"


def test_build_cmd_git_init_also_isolated():
    """git init 子进程同样不得继承 stdin（同款污染面）。"""
    src = (Path(__file__).parent.parent / "agent" / "cli_acp.py").read_text(encoding="utf-8")
    assert src.count("stdin=subprocess.DEVNULL") >= 2  # _run_cli + git init 各一


def test_run_cli_reports_failure_honestly(monkeypatch):
    """顺手钉失败如实上报（不假成功）：CLI 非零退出必须抛 RuntimeError 带尾部输出。"""
    def fake_run(cmd, **kw):
        return subprocess.CompletedProcess(cmd, 3, stdout="", stderr="boom")

    monkeypatch.setattr(cli_acp.subprocess, "run", fake_run)
    monkeypatch.setattr(cli_acp, "_build_cmd", lambda p, pr: ["fake-cli"])
    with pytest.raises(RuntimeError, match="cli exit 3"):
        cli_acp._run_cli("qwen", "hi", "sid-1")
