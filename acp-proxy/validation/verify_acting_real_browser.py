#!/usr/bin/env python3
"""verify_acting_real_browser — 真机实测：真 chromium + 真 DOM 读回 + 真执行通道。

操作回执 ✓/× + 操作后新帧核验（Verifying After Acting）的真机验收：
- 真多步表单任务，故意填错一步（选择器误指）→ 核验真的抓住并停在该步（后续步不执行、
  不自夸完成）；
- 全对全核验通过 + 操作后新帧真实落盘（>0 字节）；
- 30 步长任务：每 8 步简报固定位重述，末段（第 30 步）简报真的还在（目标+预算信号）。

真机通道：系统 chromium（CDP 附加）+ 真 browser_worker（Playwright 子进程，JSONL 协议）
+ 真 execute_flow_steps / make_run_action_verifier（与生产同一条代码路径）。
用法：python3 validation/verify_acting_real_browser.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ACP_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ACP_ROOT))

import flow_receipts as fr                      # noqa: E402
from agent.browser_tools import BrowserTools    # noqa: E402
from agent.context_injector import (            # noqa: E402
    BRIEFING_MARKER, TaskBriefing,
)

PASS = 0
FAIL = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  PASS {name}")
    else:
        FAIL += 1
        print(f"  FAIL {name}  {detail}")


FORM_HTML = """<!doctype html><html><head><meta charset="utf-8"><title>报销单</title></head>
<body><form>
姓名 <input id="name"><br>
金额 <input id="amount"><br>
事由 <input id="reason"><br>
{long_fields}
<button id="submit" type="button">提交</button>
</form></body></html>"""

LONG_FIELDS = "\n".join(f'字段{i} <input id="f{i}"><br>' for i in range(1, 31))


def start_chromium(tmp: Path) -> tuple[subprocess.Popen, str]:
    """起系统 chromium（远程调试口）→ CDP 附加真浏览器（browser_worker 既有通道）。"""
    port = "9333"
    proc = subprocess.Popen(
        ["/usr/sbin/chromium", "--headless=new", f"--remote-debugging-port={port}",
         "--no-sandbox", "--disable-gpu", "--window-size=1024,768",
         f"--user-data-dir={tmp / 'chr-profile'}", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    for _ in range(40):                       # 有界等待 CDP 就绪（≤8s）
        try:
            import urllib.request
            with urllib.request.urlopen(f"{base}/json/version", timeout=1) as r:
                if r.status == 200:
                    return proc, base
        except Exception:
            time.sleep(0.2)
    proc.kill()
    raise RuntimeError("chromium CDP 未就绪")


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="acting-real-"))
    fr.RECEIPTS_FILE = tmp / "receipts.json"
    chr_proc = None
    tools = None
    try:
        chr_proc, cdp = start_chromium(tmp)
        print(f"真机通道：chromium CDP {cdp} + 真 browser_worker（Playwright 子进程）")
        os.environ["SOULMATE_BROWSER_CDP_URL"] = cdp
        tools = BrowserTools(python="/usr/bin/python",
                             worker_path=str(ACP_ROOT / "agent" / "browser_worker.py"),
                             timeout_s=30.0, shot_dir=str(tmp / "shots"))

        page = tmp / "form.html"
        page.write_text(FORM_HTML.format(long_fields=LONG_FIELDS), encoding="utf-8")
        url = page.as_uri()

        def run_full(a, p, secret=False):
            out = tools.run(a, p, mode="worker", secret=secret)
            return (not out.lstrip().startswith(("❌", "⚠️"))), out

        # ── 场景 A：真多步任务填错一步 → 核验真的抓住并停步 ──────────────
        print("场景 A：3 步表单任务，第 2 步 fill 选择器误指（填错格子）")
        steps = [{"action": "goto", "url": url},
                 {"action": "fill", "selector": "#name", "value": "张三"},
                 {"action": "fill", "selector": "#amount", "value": "300"},
                 {"action": "click", "selector": "#submit"}]

        def tampered(a, p, secret=False):
            p = dict(p or {})
            if a in ("fill", "type") and p.get("selector") == "#amount":
                p["selector"] = "#name"        # 填错一步：误填到姓名格（真实 DOM 里发生）
            return run_full(a, p, secret)

        out = fr.execute_flow_steps(
            steps, {}, tampered, engine="headless", flow_name="真机报销",
            verify=fr.make_run_action_verifier(tampered, shot_dir=str(tmp / "shots-a")))
        check("A 填错真拦：核验未通过→整体失败", not out["ok"] and "核验未通过" in out["error"],
              out["error"])
        check("A 停在该步不自夸完成",
              "第3步" in out["error"] and "停在该步" in out["error"]
              and "不自夸完成" in out["error"], out["error"])
        rc = fr.get_receipts(0)
        rec3 = [r for r in rc if r["step_index"] == 3][0]
        check("A 真 DOM 读回差异进回执（verify=failed）",
              rec3["verify"] == fr.VERIFY_FAILED and "读回不一致" in rec3["verify_detail"],
              str(rec3))
        check("A 后续步未执行（第4步 click 未派发）",
              out["executed"] == 3 and out["planned"] == 4
              and "未执行步骤" in out["report"], out["report"])

        # ── 场景 B：全对全核验通过 + 操作后新帧真实落盘 ────────────────
        print("场景 B：同任务全对执行，关键步逐个核验")
        fr.RECEIPTS_FILE = tmp / "receipts-b.json"
        out2 = fr.execute_flow_steps(
            steps, {}, run_full, engine="headless", flow_name="真机报销",
            verify=fr.make_run_action_verifier(run_full, shot_dir=str(tmp / "shots-b")))
        check("B 全步成功且全部核验✓", out2["ok"] and out2["executed"] == 4
              and all(r["verify"] == fr.VERIFY_PASSED for r in fr.get_receipts(0)),
              out2["report"])
        frames = [r["frame"] for r in fr.get_receipts(0)]
        check("B 操作后新帧真实落盘（>0 字节）",
              all(f and Path(f).exists() and Path(f).stat().st_size > 0 for f in frames),
              str(frames))
        check("B ✓ 显式回执逐步", all("✓回执" in r for r in out2["results"]), str(out2["results"]))

        # ── 场景 C：30 步长任务（真浏览器 30 次填单）→ 末段简报还在 ──────
        print("场景 C：30 步长任务（真 DOM 30 次填单）+ 简报固定位重述")
        fr.RECEIPTS_FILE = tmp / "receipts-c.json"
        brief = TaskBriefing(goal="把 30 个字段填进报销单，金额口径=含税总额",
                             constraints=["金额不得超过 5000", "填完核对再提交"],
                             steps_budget=30, every_n=8)
        long_steps = [{"action": "goto", "url": url}] + [
            {"action": "fill", "selector": f"#f{i}", "value": f"值{i}"} for i in range(1, 30)]
        recites = []

        def run_with_briefing(a, p, secret=False):
            ok, out_s = run_full(a, p, secret)
            return ok, out_s

        verify = fr.make_run_action_verifier(run_full, shot_dir=str(tmp / "shots-c"))
        for idx, s in enumerate(long_steps, 1):
            step_out = fr.execute_flow_steps(
                [s], {}, run_with_briefing, engine="headless", flow_name="真机长任务",
                verify=verify)
            brief.note_step(idx, action=s.get("action", ""),
                            selector=s.get("selector", ""), submit=False)
            if not step_out["ok"]:
                check(f"C 第{idx}步真机执行成功", False, step_out["error"])
                break
            if brief.recite_due(idx):
                recites.append((idx, brief.block()))
        check("C 每 N 步重述+预算末步（8/16/24/29…30 步长任务）",
              [i for i, _ in recites] == [8, 16, 24, 30], str([i for i, _ in recites]))
        last = recites[-1][1] if recites else ""
        check("C 30 步末段简报真的还在（目标锚定）",
              BRIEFING_MARKER in last and "把 30 个字段填进报销单" in last, last)
        check("C 预算信号（步数 30/30）", "已执行 30 步 / 预算 30 步" in last, last)
        check("C 未保存提醒如实（填未提交）", "未保存提醒" in last, last)

        print(f"\n== 真机结果: {PASS} PASS / {FAIL} FAIL ==")
        return 0 if FAIL == 0 else 1
    finally:
        if tools is not None:
            try:
                tools.run("close", {}, mode="worker")
                if tools._worker is not None:
                    tools._worker.close()
            except Exception:
                pass
        if chr_proc is not None:
            chr_proc.terminate()
            try:
                chr_proc.wait(timeout=5)
            except Exception:
                chr_proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)   # 测试产物用完即删（禁留存）


if __name__ == "__main__":
    sys.exit(main())
