#!/usr/bin/env python
"""e2e_egress_proxy — Egress 凭据注入代理真 API 实测（Hermes 借鉴清单第 11 件）。

四件验收（真跑真验，禁假数据）：
① 真 API 调用经代理成功：agent 侧只拿不透明 token 打代理 → 代理注入真 key →
   真 provider（LLM_BASE_URL）真回复（证明真 key 注入生效，非 mock）。
② agent 侧实证扫描零真 key：真实子进程（模拟 agent）的 env/stdout/stderr/日志
   全量扫描真 key 原文——零命中。
③ 非白名单真拦：非白名单上游经代理发真请求 → 403 拒绝 + 审计 deny。
④ 审计：谁何时出网到哪落账，且审计文件零凭据值。

用法：env -u PYTHONPATH <venv python> e2e_egress_proxy.py
输出：JSON 摘要（含每项判定与证据位），退出码 0=全过。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import egress_proxy as eg  # noqa: E402
from utils.llm_config import describe, resolve_llm_config  # noqa: E402

SCRATCH = os.path.join(os.path.expanduser("~"), ".hermes", "cache", "scratch")
os.makedirs(SCRATCH, exist_ok=True)
SCAN_DIR = os.path.join(SCRATCH, f"egress-e2e-{int(time.time())}")
os.makedirs(SCAN_DIR, exist_ok=True)


def scan_for_secret(paths: list[str], secret: str) -> int:
    """扫描文件里的真 key 原文命中数（只报计数，绝不回显内容）。"""
    hits = 0
    for p in paths:
        try:
            with open(p, "rb") as f:
                hits += f.read().count(secret.encode())
        except OSError:
            pass
    return hits


def main() -> int:
    cfg = resolve_llm_config(include_mimo_overrides=False)
    real_key = (cfg.get("api_key") or "").strip()
    base = (cfg.get("base_url") or "").strip()
    model = (cfg.get("model") or "").strip()
    checks: dict = {}
    if not real_key or not base:
        print(json.dumps({"error": "no real LLM config", "cfg": describe(cfg)}))
        return 1
    # 真 key 原文绝不进输出——只报可观测面
    print(f"[e2e] config: {describe(cfg)}")

    # ── ①+② provision agent env（产品注入路径同款）─────────────────────
    env = {
        "PATH": os.environ.get("PATH", ""),
        "OPENAI_API_KEY": real_key,
        "OPENAI_API_BASE": base,
        "OPENAI_BASE_URL": base,
        "ANTHROPIC_API_KEY": real_key,
        "ANTHROPIC_BASE_URL": base.rstrip("/").removesuffix("/v1") + "/anthropic",
        "XIAOMI_API_KEY": real_key,
        "MIMO_API_KEY": real_key,
        "XIAOMI_BASE_URL": base,
        "OPENAI_MODEL": model,
    }
    bids = eg.protect_agent_env(env, actor="e2e-agent")
    route = env["OPENAI_API_BASE"]
    token = env["OPENAI_API_KEY"]
    checks["provision"] = {
        "bindings": bids,
        "token_opaque": token.startswith("omx_"),
        "base_is_relay_route": route.startswith(eg.relay_base_url() + "/e/"),
    }

    # agent 侧实证：真实子进程只拿 token env，做真 API 调用，产出上下文日志
    child_script = os.path.join(SCAN_DIR, "agent_child.py")
    with open(child_script, "w") as f:
        f.write('''
import json, os, urllib.request
base = os.environ["OPENAI_API_BASE"]; token = os.environ["OPENAI_API_KEY"]
model = os.environ.get("OPENAI_MODEL", "")
# 模拟 agent 的会话上下文日志（env 快照——含值，事后全量扫描判据）
with open(os.path.join(%r, "agent_context.log"), "w") as lf:
    for k in sorted(os.environ):
        lf.write(f"{k}={os.environ[k]}\\n")
req = urllib.request.Request(
    base + "/chat/completions",
    data=json.dumps({"model": model, "messages": [{"role": "user", "content": "回复两个字：收到"}],
                     "max_tokens": 128}).encode(),
    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
with urllib.request.urlopen(req, timeout=60) as resp:
    body = json.loads(resp.read())
content = body["choices"][0]["message"]["content"]
print(json.dumps({"status": resp.status, "content": content}, ensure_ascii=False))
''' % SCAN_DIR)
    child_env = dict(env)
    child_env["HOME"] = os.environ.get("HOME", "/home/climbing")
    proc = subprocess.run([sys.executable, child_script], env=child_env,
                          capture_output=True, timeout=120, text=True)
    out_path = os.path.join(SCAN_DIR, "agent_stdout.txt")
    err_path = os.path.join(SCAN_DIR, "agent_stderr.txt")
    with open(out_path, "w") as f:
        f.write(proc.stdout)
    with open(err_path, "w") as f:
        f.write(proc.stderr)
    try:
        child_resp = json.loads(proc.stdout.strip().splitlines()[-1])
    except Exception:
        child_resp = {}
    checks["real_api_via_proxy"] = {
        "child_rc": proc.returncode,
        "http_status": child_resp.get("status"),
        "got_reply": bool(child_resp.get("content")),
        "reply_snippet": str(child_resp.get("content", ""))[:40],
    }

    # ② 零真 key 扫描：env 全量 + 子进程 env 快照 + stdout/stderr + 审计 + token 登记
    scan_paths = [out_path, err_path,
                  os.path.join(SCAN_DIR, "agent_context.log"),
                  os.environ.get("EGRESS_AUDIT_FILE", eg.AUDIT_FILE),
                  os.environ.get("EGRESS_TOKENS_FILE", eg.TOKENS_FILE)]
    env_hits = sum(1 for v in env.values() if v == real_key)
    file_hits = scan_for_secret(scan_paths, real_key)
    checks["zero_real_key_agent_side"] = {
        "provisioned_env_hits": env_hits,
        "agent_artifact_file_hits": file_hits,
        "scanned_paths": [os.path.basename(p) for p in scan_paths],
    }

    # ── ③ 非白名单真拦 ─────────────────────────────────────────────────
    bad = eg.get_or_create_binding("LLM_API_KEY", "https://evil-not-allowlisted.example.com/v1",
                                   actor="e2e-agent")
    req = urllib.request.Request(
        f"{eg.relay_base_url()}/e/{bad['binding_id']}/chat/completions",
        data=b"{}", headers={"Authorization": f"Bearer {bad['token']}",
                             "Content-Type": "application/json"})
    deny_status = None
    try:
        urllib.request.urlopen(req, timeout=30)
    except urllib.error.HTTPError as e:
        deny_status = e.code
    checks["non_allowlisted_denied"] = {
        "http_status": deny_status,
        "denied": deny_status == 403,
    }

    # ── ④ 审计：谁何时出网到哪 + 零凭据值 ───────────────────────────────
    time.sleep(0.5)
    audit = eg.get_egress_audit()
    audit_raw = open(os.environ.get("EGRESS_AUDIT_FILE", eg.AUDIT_FILE), "rb").read()
    token_hits = audit_raw.count(token.encode())
    checks["audit"] = {
        "records": len(audit),
        "allow_records": sum(1 for r in audit if r["decision"] == "allow"),
        "deny_records": sum(1 for r in audit if r["decision"] == "deny"),
        "has_who_when_where": all(
            r.get("actor") and r.get("ts") and r.get("upstream_host") is not None for r in audit),
        "credential_value_hits": scan_for_secret([os.environ.get("EGRESS_AUDIT_FILE", eg.AUDIT_FILE)], real_key),
        "token_value_hits": token_hits,
    }

    ok = (checks["provision"]["token_opaque"]
          and checks["provision"]["base_is_relay_route"]
          and checks["real_api_via_proxy"]["http_status"] == 200
          and checks["real_api_via_proxy"]["got_reply"]
          and checks["zero_real_key_agent_side"]["provisioned_env_hits"] == 0
          and checks["zero_real_key_agent_side"]["agent_artifact_file_hits"] == 0
          and checks["non_allowlisted_denied"]["denied"]
          and checks["audit"]["credential_value_hits"] == 0
          and checks["audit"]["token_value_hits"] == 0
          and checks["audit"]["allow_records"] >= 1
          and checks["audit"]["deny_records"] >= 1)
    print(json.dumps({"ok": ok, "checks": checks}, ensure_ascii=False, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
