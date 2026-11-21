"""Open Interpreter (Rust/Codex fork) ACP stdio 薄桥 — 只做一件事：丢弃 codex-acp
的"end-of-message 复读块"，其余零改动双向透传。

背景（2026-11-21 实测；openinterpreter#1926 报告者同款确认"the ACP relay drops
only the duplicated end-of-message chunk"）：`interpreter acp` 在每条消息流结束后
补发一对收尾帧——整段 thought 摘要 + 整条 message 全文复读（该 agent_message_chunk
的文本 == 前面流式 delta 的完整拼接）→ ACP 客户端把消息显示两遍（"42"→"4242"、
"已记"→"已记已记"，深测/探针两轮实证）。model_reasoning_summary 配置压不住。

判重规则（免前瞻、不误杀合法同文 delta）：实测收尾对的顺序恒为
[message deltas] → [thought 摘要] → [message 复读] → [turn 终]——
  · agent_thought_chunk 置 post_thought 标志（不清空已拼文本）；
  · agent_message_chunk 文本 == 本消息流已拼全文 且 post_thought → 复读，丢弃；
  · 否则为合法 delta，拼接并透传；同文 delta（如 "42"+"42"）不受影响——
    它们不带 post_thought 标志。
turn 边界（session/prompt 请求、turn 应答）清状态。

子进程死亡 → 本桥随退：ws_acp respawn 会重启桥+大脑并重放 initialize +
session/load（interpreter 原生 loadSession=true），会话自愈在 ws_acp 层闭环。
stdout 只走协议帧；日志（含子进程 stderr）一律 stderr。
凭据不落本文件：XIAOMI_API_KEY 由 ws_acp._inject_cred_env 注入子进程 env，
大脑配置在 ~/.openinterpreter/config.toml（env_key 引用）。

用法：python -m agent.oi_acp
"""

import json
import os
import subprocess
import sys

OI_BIN = os.environ.get("OI_BIN", os.path.expanduser("~/.local/bin/interpreter"))

_state = {"accum": "", "post_thought": False}


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _reset_turn() -> None:
    _state["accum"] = ""
    _state["post_thought"] = False


def _forward(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _filter_agent_frame(m: dict) -> None:
    """agent→client 单帧过滤：丢 end-of-message 复读，其余原样转发。"""
    method = m.get("method")
    if method != "session/update":
        if "id" in m:  # turn 应答 → turn 边界
            _reset_turn()
        _forward(m)
        return
    u = (m.get("params") or {}).get("update") or {}
    kind = u.get("sessionUpdate")
    content = u.get("content") or {}
    if kind == "agent_thought_chunk" and content.get("type") == "text":
        _state["post_thought"] = True
        _forward(m)
        return
    if kind == "agent_message_chunk" and content.get("type") == "text":
        text = content.get("text") or ""
        if (text and _state["post_thought"] and text == _state["accum"]):
            _log(f"[oi_acp] dropped end-of-message replay chunk ({len(text)} chars)")
            _state["post_thought"] = False
            return  # 复读块：丢弃
        _state["accum"] += text
        _state["post_thought"] = False
        _forward(m)
        return
    _forward(m)


def main() -> None:
    _log(f"[oi_acp] spawn: {OI_BIN} acp")
    proc = subprocess.Popen(
        [OI_BIN, "acp"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None,
        cwd=os.path.expanduser("~"),
    )
    assert proc.stdin is not None and proc.stdout is not None
    child_stdin = proc.stdin  # 收窄类型：子进程 stdin 一定存在
    child_stdout = proc.stdout

    # 客户端→大脑：原始字节透传（不解析不改动）；session/prompt 帧清 turn 状态
    def pump_in() -> None:
        for line in sys.stdin:
            try:
                m = json.loads(line)
                if m.get("method") == "session/prompt":
                    _reset_turn()
            except json.JSONDecodeError:
                pass
            try:
                child_stdin.write(line.encode("utf-8") if isinstance(line, str) else line)
                child_stdin.flush()
            except (BrokenPipeError, ValueError):
                break
        try:
            child_stdin.close()
        except Exception:
            pass

    import threading
    threading.Thread(target=pump_in, daemon=True).start()

    # 大脑→客户端：逐行解析、过滤、转发；stdout EOF=大脑死亡 → 桥随退
    for line in child_stdout:
        s = line.decode("utf-8", "replace").strip()
        if not s:
            continue
        try:
            m = json.loads(s)
        except json.JSONDecodeError:
            _log(f"[oi_acp] non-rpc stdout: {s[:200]}")
            continue
        _filter_agent_frame(m)
    rc = proc.wait()
    _log(f"[oi_acp] child exited rc={rc}; bridge exit (ws_acp respawn covers restart)")
    sys.exit(rc if rc else 0)


if __name__ == "__main__":
    main()
