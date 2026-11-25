# -*- coding: utf-8 -*-
"""存量消息时间戳回填（2026-11-25）：按 journal [LLM RAW] 首块时刻回填 assistant 行
timestamp（=消息开始显示时刻，与新链路 _msg_stamp 同语义）。
证据规则：journal 首个匹配 delta 时刻（内容前缀匹配+时间窗）；无证据不改（禁猜）。
7801 特例：用户截图实证 2026-11-24 22:02:38.046 → 精确回填。
用法: journalctl --user -u acp-proxy-a -u acp-proxy-b --since '2026-11-19' | python3 backfill_msg_ts.py [--apply]
"""
import re, sys, sqlite3, os
from datetime import datetime, timezone, timedelta

TZ = timezone(timedelta(hours=8))
APPLY = "--apply" in sys.argv
PAT = re.compile(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),\d+ \[acp-agent\.llm\] DEBUG: \[LLM RAW\] content='(.*)'")

# 1) 解析 journal：前缀索引（内容前12字符 → [时刻]）
frags = []
for line in sys.stdin:
    m = PAT.search(line)
    if not m:
        continue
    ts = datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ).timestamp()
    text = (m.group(2) or "")
    # journal 里 delta 是 repr 转义（\n \t \' 等）：归一化=去掉全部空白与反斜杠，
    # 只比字面内容，换行/引号差异不失配
    norm = "".join(ch for ch in text if not ch.isspace() and ch != "\\")[:20]
    if len(norm) < 6:
        continue
    frags.append((ts, norm))
print(f"journal delta 碎块: {len(frags)} 条", file=sys.stderr)

db = sqlite3.connect(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), '..', 'opensoul', 'data', 'opensoul.db'))
db.row_factory = sqlite3.Row
rows = db.execute("SELECT id, session_id, content, timestamp FROM agent_messages WHERE role='assistant' AND timestamp >= ? ORDER BY id",
                  (datetime(2026, 11, 19, tzinfo=TZ).timestamp(),)).fetchall()
print(f"窗口内 assistant 行: {len(rows)}", file=sys.stderr)

changed = 0
for r in rows:
    content = (r["content"] or "").strip()
    if len(content) < 12:
        continue
    new_ts = None
    if r["id"] == 7801:
        new_ts = datetime(2026, 11, 24, 22, 2, 38, 46000, tzinfo=TZ).timestamp()  # 用户截图精确值
    else:
        # 碎块包含式匹配：本条正文开头120字（去空白归一化）内出现的 journal 碎块
        # =其首块候选；窗口[row-300s, row+2s]——回复生成至多5分钟内、碎块不晚于行落库
        head = "".join(ch for ch in content[:200] if not ch.isspace() and ch != "\\")[:120]
        cands = [t for t, frag in frags
                 if frag in head and r["timestamp"] - 300 < t <= r["timestamp"] + 2]
        if cands:
            new_ts = min(cands)
    if new_ts and abs(new_ts - r["timestamp"]) > 0.5:
        print(f"id={r['id']} {datetime.fromtimestamp(r['timestamp'], TZ):%m-%d %H:%M:%S.%f}"[:-3] +
              f" -> {datetime.fromtimestamp(new_ts, TZ):%m-%d %H:%M:%S.%f}"[:-3] + f" (Δ{r['timestamp']-new_ts:+.1f}s)")
        if APPLY:
            db.execute("UPDATE agent_messages SET timestamp=? WHERE id=?", (new_ts, r["id"]))
        changed += 1
if APPLY:
    db.commit()
print(("已回填" if APPLY else "试算") + f" {changed} 行")
