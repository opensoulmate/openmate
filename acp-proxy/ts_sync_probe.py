# -*- coding: utf-8 -*-
"""时间同源e2e冒烟（2026-11-25）：真 WS→真 LLM→真入库，逐帧对表。
契约：用户行 timestamp=发端 _meta.client_ts；助手行 timestamp=随帧 _meta.ts（定格值）。
"""
import asyncio, json, os, sqlite3, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import jwt as pyjwt, websockets  # noqa: A001 与 triage_implicit_probe 同构
from triage_implicit_probe import JWT_SECRET, ACP_WS


class Conn:
    def __init__(self, ws):
        self.ws = ws; self.pending = {}; self.updates = []
        self._task = asyncio.create_task(self._loop())

    async def _loop(self):
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                mid = msg.get("id")
                if mid is not None and mid in self.pending:
                    self.pending.pop(mid).set_result(msg)
                elif msg.get("method") == "session/update":
                    self.updates.append(msg)
        except Exception:
            pass

    async def rpc(self, method, params, rid, timeout=120):
        fut = asyncio.get_event_loop().create_future()
        self.pending[rid] = fut
        await self.ws.send(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}))
        return await asyncio.wait_for(fut, timeout)


async def main():
    token = pyjwt.encode({"sub": "ts-sync-probe"}, JWT_SECRET, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode()
    client_ts = time.time() - 30  # 刻意取一个可辨认的过去值
    async with websockets.connect(f"{ACP_WS}?token={token}", max_size=20_000_000) as ws:
        conn = Conn(ws)
        r = await conn.rpc("initialize", {"protocolVersion": 1, "clientCapabilities": {}}, 1, 30)
        r = await conn.rpc("session/new", {"agent_id": "soulmate", "_meta": {"source": "test"}}, 2, 60)
        sid = ((r.get("result") or {}).get("sessionId")) or ((r.get("result") or {}).get("session_id"))
        print("session:", sid)
        pr = await conn.rpc("session/prompt",
                            {"sessionId": sid, "messageId": "ts-probe-1",
                             "prompt": [{"type": "text", "text": "只回复两个字：收到"}],
                             "_meta": {"client_ts": client_ts}}, 3, 300)
        print("prompt rpc:", json.dumps(pr, ensure_ascii=False)[:200])
        # 轮询等助手行落库（LLM 首token 2-4s，回合约10s内）
        for _ in range(30):
            await asyncio.sleep(2)
            dbp = sqlite3.connect(os.path.expanduser("~/opensoul/data/opensoul.db"))
            _rows = dbp.execute("SELECT role, timestamp FROM agent_messages WHERE session_id=? ORDER BY id", (sid,)).fetchall()
            dbp.close()
            if any(r_ == "assistant" for r_, _ in _rows):
                break
        chunk_ts = [((m.get("params") or {}).get("update") or {}).get("_meta", {}).get("ts")
                    for m in conn.updates]
        chunk_ts = [t for t in chunk_ts if t]
        print("chunk _meta.ts 样本:", chunk_ts[:3], "帧数:", len(chunk_ts))
        # 落库对表
        db = sqlite3.connect(os.path.expanduser("~/opensoul/data/opensoul.db"))
        rows = db.execute("SELECT role, timestamp FROM agent_messages WHERE session_id=? ORDER BY id", (sid,)).fetchall()
        print("落库行:", rows)
        user_ts = [t for r_, t in rows if r_ == "user"]
        asst_ts = [t for r_, t in rows if r_ == "assistant"]
        ok_user = bool(user_ts) and abs(user_ts[0] - client_ts) < 1e-6
        ok_asst = bool(asst_ts) and bool(chunk_ts) and abs(asst_ts[0] - chunk_ts[0]) < 1e-6
        print("用户行=发端client_ts:", ok_user, "| 助手行=随帧_meta.ts:", ok_asst)
        # 清理冒烟会话（source=test 已标记，但直接删干净）
        db.execute("DELETE FROM agent_messages WHERE session_id=?", (sid,))
        db.execute("DELETE FROM agent_sessions WHERE id=?", (sid,))
        db.commit()
        print("RESULT:", "PASS" if (ok_user and ok_asst) else "FAIL")
        conn._task.cancel()


asyncio.run(main())
