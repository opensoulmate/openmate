# -*- coding: utf-8 -*-
"""WS 断开回复落库回归钉（2026-11-21 根修①"断tab回复丢"）。

病灶（UI 路移交实证）：assistant 回复流持久化依赖客户端在线——
1. observe_agent 挂在 _process_line（按观察窗调用、无窗早退整个跳过）→
   tab 切走后 assistant 增量零观察 → 回合收口空文本 → 回复不落库
2. WS 摘除路径无条件 traj_relay.close() → turn 状态即刻销毁（判error）→
   后台继续生成的回复流永久丢失（user 消息落了、agent 回复丢）
根修：观察与观察窗解耦（_pump_line 会话级恰一次）+ 观察者随会话（entry 持有、
重连复用）+ keep_running（后台生成中）绝不收口。
"""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

_SRC = (Path(__file__).parent.parent / "ws_acp.py").read_text(encoding="utf-8")


def test_observe_agent_in_pump_line_before_window_gate():
    """观察必须在"无观察窗只排空"早退之前执行——否则断tab回复零观察。"""
    pump = _SRC.index("async def _pump_line")
    observe = _SRC.index("traj_relay.observe_agent", pump)
    subs_gate = _SRC.index("ws_targets = entry.get", pump)
    early_return = _SRC.index("return  # 无观察窗", pump)
    assert pump < observe < subs_gate < early_return


def test_observe_agent_not_per_window_anymore():
    """_process_line 里不得再有 observe_agent 调用（曾按窗重复记账+无窗跳过）。"""
    proc_line = _SRC.index("async def _process_line")
    pump = _SRC.index("async def _pump_line")
    body = _SRC[proc_line:pump]
    assert not re.search(r"traj_relay\.observe_agent\(", body)


def test_detach_does_not_close_relay():
    """keep_running（观察窗摘除、后台生成继续）绝不收口 relay。"""
    assert "if traj_relay is not None and not keep_running:" in _SRC
    gated = _SRC.index("if traj_relay is not None and not keep_running:")
    assert "await traj_relay.close()" in _SRC[gated:gated + 600]


def test_relay_is_session_scoped_in_entry():
    """观察者随会话不随观察窗：entry 持有 + 重连复用。"""
    assert '"traj_relay": traj_relay' in _SRC                 # entry 创建时持有
    assert 'entry["traj_relay"] = traj_relay' in _SRC         # 兜底回填
    assert 'entry.get("traj_relay") is not None' in _SRC      # 重连复用
    reuse = _SRC.index('entry.get("traj_relay") is not None')
    assert reuse > _SRC.index("if reattached:")               # 在重连分支内


def test_reap_closes_relay_on_true_session_end():
    """会话真终结（空闲回收）才收口——不悬挂 worker。"""
    reap = _SRC.index("async def _reap_detached")
    assert "traj_relay" in _SRC[reap:reap + 2500]


def test_relay_finalize_persists_assistant_text():
    """relay 收口必须落 assistant 消息（内容级真源，非 trajectory 截断面）。"""
    relay_src = (Path(__file__).parent.parent / "agent" / "relay_trajectory.py").read_text(encoding="utf-8")
    finish = relay_src.index("async def _finish")
    persist = relay_src.index("persist_chat_messages", finish)
    assert '"role": "assistant"' in relay_src[persist:persist + 600]


def test_relay_user_message_persisted_at_turn_start():
    relay_src = (Path(__file__).parent.parent / "agent" / "relay_trajectory.py").read_text(encoding="utf-8")
    start = relay_src.index("async def _start")
    persist = relay_src.index("persist_chat_messages", start)
    assert '"role": "user"' in relay_src[persist:persist + 600]
