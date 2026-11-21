# -*- coding: utf-8 -*-
"""ws_acp 写路径防丢帧账本回归钉（2026-11-21 根修"死亡缝隙约300ms丢帧"）。

病灶（deepseek-harness 路实证移交，deep-test degrade 挂死 240s）：
- 子进程死亡→respawn 窗口内写入的帧死在旧管道里静默丢失（written-but-unanswered）
- 写失败的帧被 ws_to_stdin 兜底 except 直接吞掉
- t1 写异常被误判成"WS 摘除"直接 break 主循环 → 客户端挂死等响应
- pty 路由 respawn 用 PIPE 起新进程却继续往旧 master_fd 写=写进死 pty

本钉三层：
1. _InflightLedger 语义：写前记账/纯应答销账/通知销账/死亡重放保序/名字空间隔离
2. 死亡缝隙场景账本行为：写失败帧不丢、已应答帧不重放、重放集保发送原序
3. ws_acp 接线钉：ws_to_stdin 记账+抢救、主循环 stdin_dead 识别、respawn 重放、
   pty 重开、注册表同步——断一根线就在这里红。
"""
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from ws_acp import _InflightLedger, _StdinDead


REQ = '{"jsonrpc":"2.0","id":11,"method":"session/prompt","params":{"text":"A"}}'
REQ2 = '{"jsonrpc":"2.0","id":12,"method":"session/prompt","params":{"text":"B"}}'
NOTIF = '{"jsonrpc":"2.0","method":"session/cancel_note","params":{}}'


# ─────────────────────────── 1. 账本语义 ───────────────────────────

def test_request_acked_then_replay_empty():
    led = _InflightLedger()
    led.record(11, REQ)
    assert led.replay_raws() == [REQ]
    led.ack({"jsonrpc": "2.0", "id": 11, "result": {"stopReason": "endTurn"}})
    assert led.replay_raws() == []
    assert len(led) == 0


def test_error_response_also_acks():
    """应答可以是 error——同样销账（帧已被子进程处理，重放=二次执行）。"""
    led = _InflightLedger()
    led.record(11, REQ)
    led.ack({"jsonrpc": "2.0", "id": 11, "error": {"code": -32601, "message": "x"}})
    assert led.replay_raws() == []


def test_notification_delivered_dropped():
    led = _InflightLedger()
    seq = led.record(None, NOTIF)
    led.drop(seq)  # 写入成功即销账
    assert led.replay_raws() == []


def test_notification_write_failed_survives():
    """写失败的通知帧不 drop → 死亡重放补投。"""
    led = _InflightLedger()
    led.record(None, NOTIF)  # 无 drop=写失败/被取消
    assert led.replay_raws() == [NOTIF]


def test_agent_request_never_acks_client_request():
    """id 命名空间隔离：agent→客户端请求（带 method）即使同 id 也不销账；
    只有纯应答（result/error 且无 method）才销账。"""
    led = _InflightLedger()
    led.record(5, REQ)
    led.ack({"jsonrpc": "2.0", "id": 5, "method": "session/request_permission",
             "params": {}})  # agent 发起的请求，不是应答
    assert led.replay_raws() == [REQ]
    led.ack({"jsonrpc": "2.0", "id": 5, "result": {}})  # 纯应答=销账
    assert led.replay_raws() == []


def test_ack_ignores_frames_without_result_or_error():
    led = _InflightLedger()
    led.record(7, REQ)
    led.ack({"jsonrpc": "2.0", "id": 7})  # 既非应答也非请求——不销账
    led.ack({"jsonrpc": "2.0", "id": None, "result": {}})  # id 空——不销账
    led.ack({"jsonrpc": "2.0", "method": "session/update", "params": {}})  # 无 id
    assert led.replay_raws() == [REQ]


def test_ack_unknown_id_is_noop():
    led = _InflightLedger()
    led.ack({"jsonrpc": "2.0", "id": 999, "result": {}})  # 不炸
    assert led.replay_raws() == []


def test_replay_preserves_send_order():
    led = _InflightLedger()
    led.record(11, REQ)
    led.record(None, NOTIF)
    led.record(12, REQ2)
    assert led.replay_raws() == [REQ, NOTIF, REQ2]


def test_death_gap_scenario():
    """死亡缝隙全场景：f1 已应答（不重放）、f2 写进死管道（重放）、
    f3 通知写失败（重放）、f4 正常在途（重放）——重放集保发送原序。"""
    led = _InflightLedger()
    led.record(11, REQ)
    led.ack({"jsonrpc": "2.0", "id": 11, "result": {}})      # f1 已答
    led.record(12, REQ2)                                     # f2 写失败→留账
    seq_n = led.record(None, NOTIF)                          # f3 通知写失败→留账
    assert seq_n is not None
    led.record(13, '{"jsonrpc":"2.0","id":13,"method":"session/prompt","params":{"text":"C"}}')
    assert led.replay_raws() == [REQ2, NOTIF,
                                 '{"jsonrpc":"2.0","id":13,"method":"session/prompt","params":{"text":"C"}}']


def test_settle_replayed_notifications_keeps_requests():
    led = _InflightLedger()
    led.record(11, REQ)
    led.record(None, NOTIF)
    led.settle_replayed_notifications()
    assert led.replay_raws() == [REQ]  # 通知已重投清账；请求留账等应答


def test_replayed_request_survives_second_death_until_acked():
    """重放后仍留账：新子进程再死，请求继续随下轮重放（应答前绝不掉账）。"""
    led = _InflightLedger()
    led.record(11, REQ)
    assert led.replay_raws() == [REQ]
    led.settle_replayed_notifications()
    assert led.replay_raws() == [REQ]
    led.ack({"jsonrpc": "2.0", "id": 11, "result": {}})
    assert led.replay_raws() == []


def test_duplicate_id_last_seq_wins():
    """同 id 双帧（客户端违规）：销账清最新映射，不炸不串。"""
    led = _InflightLedger()
    led.record(11, REQ)
    led.record(11, REQ2)
    led.ack({"jsonrpc": "2.0", "id": 11, "result": {}})
    assert len(led) <= 1  # 至少清掉映射帧；遗留帧允许（重放可补投）


def test_stdin_dead_exception_type():
    assert issubclass(_StdinDead, Exception)
    with pytest.raises(_StdinDead):
        raise _StdinDead("pipe dead")


# ─────────────────────────── 2. ws_acp 接线钉 ───────────────────────────

_SRC = (Path(__file__).parent.parent / "ws_acp.py").read_text(encoding="utf-8")


def test_wiring_ws_to_stdin_records_before_write():
    """写前记账：ledger.record 必须在 stdin/pty 写之前出现。"""
    rec = _SRC.index("ledger.record(_rid, raw)")
    write = _SRC.index("proc.stdin.write((raw +", rec)
    assert rec < write


def test_wiring_write_failure_raises_stdin_dead():
    """写失败必须抛 _StdinDead（旧代码兜底 except 吞帧+误判 WS 摘除=挂死）。"""
    assert "raise _StdinDead(" in _SRC
    assert re.search(r"except _StdinDead:\s*\n\s*raise", _SRC)  # 不得被兜底 except 吞掉


def test_wiring_cancel_salvages_frame():
    """重启环取消写泵：帧留账本随重放（CancelledError 分支存在且 re-raise）。"""
    assert "except asyncio.CancelledError:" in _SRC
    assert "帧入防丢账本待重放" in _SRC


def test_wiring_main_loop_distinguishes_stdin_dead():
    """stdin_dead ≠ ws_disconnected：写管道死亡必须走 respawn 分支。"""
    assert "stdin_dead" in _SRC
    assert "isinstance(_t1_exc, _StdinDead)" in _SRC
    assert "and not stdin_dead" in _SRC


def test_wiring_respawn_replays_ledger():
    """respawn 后必须重放账本（顺序：session/load 恢复在前，用户帧重放在后；
    2026-11-21 铁律①后口径：replay_items 带 ts 对账，已答过的补投不重prompt）。"""
    load_replay = _SRC.index("replayed initialize+session/load")
    frame_replay = _SRC.index("ledger.replay_items()")
    assert load_replay < frame_replay
    assert "ledger.settle_replayed_notifications()" in _SRC


def test_wiring_pty_respawn_reopens_pty():
    """pty 路由 respawn 必须重开 pty（旧代码 PIPE 起进程往旧 master_fd 写=全丢）。"""
    assert _SRC.count("pty.openpty()") >= 2  # 初始 spawn + respawn 各一


def test_wiring_registry_synced_on_respawn():
    """respawn 后 entry['proc'] 必须同步（否则 _reap_detached/重连看死进程双生成）。"""
    assert 'entry["proc"] = proc' in _SRC


def test_wiring_ack_in_pump_line():
    """销账在输出泵（无观察窗的后台应答同样销账）。"""
    pump = _SRC.index("async def _pump_line")
    ack = _SRC.index("ledger.ack(", pump)
    subs_check = _SRC.index("ws_targets = entry.get", pump)
    assert ack < subs_check  # 销账必须在"无窗只排空"早退之前


def test_wiring_buffered_initial_frames_recorded():
    """初始缓冲帧（initialize/session/new）同样入账——死在应答前可随重放补投。"""
    assert _SRC.count("ledger.record(") >= 2
