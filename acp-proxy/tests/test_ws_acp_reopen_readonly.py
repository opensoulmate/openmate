# -*- coding: utf-8 -*-
""""打开会话=纯只读历史"回归钉（2026-11-21 用户报障"查看历史触发重复回复"）。

病灶（opencode 实证）：session/load 恢复把上一回合 user/thought/message 帧原样
重发（t=2.29s 一字不差回放"16"），客户端把它当新流渲染="打开又回复一遍"。
根修三层：
1. 铁律门：无在途 prompt（prompt_ids 空）时的内容类帧=历史回放，绝不投递观察窗；
   在途回合（含断tab中途回合跨窗续流）照常流式
2. 在途账本：session/prompt 上线即记入会话级 prompt_ids，同 id 纯应答（回合结束
   帧）销账——三重对账（应答销账/进程存活/回合结束帧）
3. 死亡重放对账：prompt 帧重放前先对账落库面——已答过的绝不重新 prompt，
   补投已有回复（chunk+同 id 应答）销账，同帧全局恰好一次
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from ws_acp import _ECHO_CONTENT_UPDATES, _is_echo_content_update

_SRC = (Path(__file__).parent.parent / "ws_acp.py").read_text(encoding="utf-8")


# ── 1. 历史回放识别 ─────────────────────────────────────────

def test_echo_content_types_cover_replay_surface():
    """opencode 实证回放面：user/thought/message 全在内容类集合里。"""
    for su in ("user_message_chunk", "agent_message_chunk", "agent_thought_chunk",
               "agent_thought", "agent_message", "tool_call", "tool_call_update"):
        assert su in _ECHO_CONTENT_UPDATES


def test_chrome_updates_not_echo():
    """chrome 类（available_commands_update 等）不是生成面，不受只读门限制。"""
    msg = {"jsonrpc": "2.0", "method": "session/update",
           "params": {"update": {"sessionUpdate": "available_commands_update"}}}
    assert not _is_echo_content_update(msg)
    assert not _is_echo_content_update({"jsonrpc": "2.0", "id": 5, "result": {}})
    assert not _is_echo_content_update({"jsonrpc": "2.0", "method": "session/cancel",
                                        "params": {}})
    assert not _is_echo_content_update("not a dict")


def test_content_update_is_echo():
    for su in ("agent_message_chunk", "user_message_chunk", "tool_call"):
        msg = {"jsonrpc": "2.0", "method": "session/update",
               "params": {"update": {"sessionUpdate": su}}}
        assert _is_echo_content_update(msg), su


# ── 2. 接线钉（写了≠接线了）─────────────────────────────────

def test_echo_gate_in_pump_line_before_window_delivery():
    """只读门必须在观察窗投递之前执行。"""
    pump = _SRC.index("async def _pump_line")
    gate = _SRC.index("_is_echo_content_update(_parsed)", pump)
    subs_gate = _SRC.index("ws_targets = entry.get", pump)
    assert pump < gate < subs_gate


def test_prompt_ids_recorded_and_settled():
    """三重对账：prompt 上线记账（ws_to_stdin 写前），同 id 纯应答销账。"""
    ws_pos = _SRC.index("async def ws_to_stdin")
    rec = _SRC.index('entry.setdefault("prompt_ids", set()).add(_rid)', ws_pos)
    write = _SRC.index("proc.stdin.write((raw +", rec)
    assert rec < write
    pump = _SRC.index("async def _pump_line")
    assert 'entry.get("prompt_ids", set()).discard(_pid)' in _SRC[pump:pump + 3000]


def test_prompt_ids_session_scoped_in_entry():
    """账本随会话共享（跨观察窗）：entry 持有 + 重连回填。"""
    assert '"prompt_ids": set()' in _SRC
    assert 'entry.setdefault("prompt_ids", set())' in _SRC


def test_replay_reconciles_store_before_reprompt():
    """死亡重放对账：已答过的绝不重新 prompt——先读落库面（_fetch_stored_assistant），
    命中=补投已有回复（_send_acp 补投+合成销账）；未命中才重写给新子进程。"""
    rep = _SRC.index("_items = ledger.replay_items()")
    fetch = _SRC.index("_fetch_stored_assistant(", rep)
    redeliver = _SRC.index("await _send_acp(_ws_t,", fetch)
    settle = _SRC.index('ledger.ack({"id": _rid, "result": {}})', redeliver)
    rewrite = _SRC.index("_rewrite.append(_raw)", settle)
    assert rep < fetch < redeliver < settle < rewrite


def test_replay_uses_ts_reconciliation():
    """对账用发送时刻（replay_items 带 ts）——assistant 行时间戳晚于发送时刻=已答过。"""
    assert "def replay_items" in _SRC
    rep = _SRC.index("_items = ledger.replay_items()")
    assert "_sts >= _ts" in _SRC[rep:rep + 2500]


def test_fetch_stored_assistant_never_blocks_replay():
    """对账读库失败=降级照旧重放（不阻断自愈）。"""
    fn = _SRC.index("async def _fetch_stored_assistant")
    body = _SRC[fn:fn + 1800]
    assert "return []" in body
    assert "except Exception" in body


# ── 3. 账本语义（ts/恰一次）──────────────────────────────────

def test_ledger_items_carry_ts_and_order():
    from ws_acp import _InflightLedger
    led = _InflightLedger()
    led.record(11, '{"a":1}')
    led.record(None, '{"b":2}')
    led.record(12, '{"c":3}')
    items = led.replay_items()
    assert [i[0] for i in items] == [11, None, 12]
    assert all(isinstance(i[2], float) and i[2] > 0 for i in items)
    assert [i[1] for i in items] == ['{"a":1}', '{"b":2}', '{"c":3}']


def test_ledger_exactly_once_after_synthetic_ack():
    """补投后销账=恰一次：第二次重放集不再含该帧。"""
    from ws_acp import _InflightLedger
    led = _InflightLedger()
    led.record(11, '{"prompt":1}')
    led.ack({"id": 11, "result": {}})   # 补投路径的合成销账同款
    assert led.replay_items() == []
