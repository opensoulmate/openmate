"""Egress 凭据注入代理测试（Hermes 借鉴清单第 11 件）。

覆盖四件套：①凭据注入（真 key 换不透明 token、base 换代理路由、真 key 注入上游）
②出网白名单（非白名单真拦）③审计（谁何时出网到哪、结构性不记值）④注入点接线
护栏（ws_acp/_profile_env 真调用点）。全程用 TEST 假 key，不触真凭据。
"""
from __future__ import annotations

import http.server
import inspect
import json
import os
import threading

import httpx
import pytest

import egress_proxy as eg

TEST_KEY = "TEST-REAL-KEY-abc123"
GATEWAY_KEY = "TEST-GW-KEY-xyz789"


# ── 夹具：文件/端口/真 key 解析全隔离到 tmp ──────────────────────────────


@pytest.fixture(autouse=True)
def _isolate_egress(tmp_path, monkeypatch):
    monkeypatch.setenv("EGRESS_TOKENS_FILE", str(tmp_path / "egress_tokens.json"))
    monkeypatch.setenv("EGRESS_AUDIT_FILE", str(tmp_path / "egress_audit.json"))
    monkeypatch.setenv("EGRESS_POLICY_FILE", str(tmp_path / "egress_policy.json"))
    monkeypatch.setenv("EGRESS_PROXY_ENABLED", "1")
    monkeypatch.delenv("EGRESS_ALLOW_HOSTS", raising=False)
    monkeypatch.delenv("EGRESS_PROXY_PORT", raising=False)
    # 真 key 解析收口到 TEST 值（测试不触真凭据）
    monkeypatch.setattr(eg, "resolve_real_key",
                        lambda name: GATEWAY_KEY if name == "XIAOMI_API_KEY" else TEST_KEY)
    monkeypatch.setattr(eg, "known_real_key_values", lambda: {TEST_KEY, GATEWAY_KEY})
    eg.stop()  # 跨测试重置代理实例（端口/登记表随 tmp 重建）
    yield
    eg.stop()


@pytest.fixture()
def fake_upstream():
    """假上游 provider：记录收到的鉴权头，回 200 JSON。返回 (url, seen_auth)。"""
    seen: dict = {}

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            seen["auth"] = self.headers.get("Authorization") or ""
            seen["auth_count"] = len(self.headers.get_all("Authorization") or []) + \
                len(self.headers.get_all("x-api-key") or [])
            seen["x_api_key"] = self.headers.get("x-api-key") or ""
            seen["path"] = self.path
            seen["body"] = self.rfile.read(length) if length else b""
            body = json.dumps({"id": "chatcmpl-test", "choices": []}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}/v1"
    yield url, seen
    srv.shutdown()
    srv.server_close()


def _allow(monkeypatch, *hosts):
    monkeypatch.setenv("EGRESS_ALLOW_HOSTS", ",".join(hosts))


def _req(method: str, url: str, **kw):
    """直连请求（绕过环境 http_proxy 劫持——本仓已知坑）。"""
    kw.setdefault("timeout", 10)
    return httpx.request(method, url, trust_env=False, **kw)


def _wait_audit(predicate, timeout: float = 3.0):
    """审计落盘在响应完成后一瞬（异步于客户端）——轮询等待命中。"""
    import time
    deadline = time.time() + timeout
    while time.time() < deadline:
        hits = [r for r in eg.get_egress_audit() if predicate(r)]
        if hits:
            return hits
        time.sleep(0.05)
    return []


# ── ① 凭据注入 ─────────────────────────────────────────────────────────


def test_registry_mint_stable_token_and_perms(tmp_path):
    rec1 = eg.get_or_create_binding("LLM_API_KEY", "https://api.test-upstream.example/v1", actor="t")
    rec2 = eg.get_or_create_binding("LLM_API_KEY", "https://api.test-upstream.example/v1", actor="t")
    assert rec1["binding_id"] == rec2["binding_id"]  # 确定性绑定
    assert rec1["token"] == rec2["token"]  # token 稳定复用（配置文件型 CLI 需要）
    assert rec1["token"].startswith("omx_")
    assert eg.verify_presented_token(rec1, rec1["token"])
    assert not eg.verify_presented_token(rec1, "omx_forged")
    # 落盘 0600 且含 sha 不含明文？——明文按设计落盘（0600 凭据柜），sha 必在
    mode = os.stat(os.environ["EGRESS_TOKENS_FILE"]).st_mode & 0o777
    assert mode == 0o600
    raw = open(os.environ["EGRESS_TOKENS_FILE"]).read()
    assert rec1["token_sha256"] in raw


def test_relay_injects_real_key_upstream(monkeypatch, fake_upstream):
    """真 HTTP 往返：token 进代理 → 上游收到真 key（凭据注入生效）。"""
    upstream, seen = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    rec = eg.get_or_create_binding("LLM_API_KEY", upstream, actor="agent-x")
    base = eg.ensure_started()

    resp = _req("POST", f"{base}/e/{rec['binding_id']}/chat/completions",
                      headers={"Authorization": f"Bearer {rec['token']}"},
                      json={"model": "m", "messages": []}, timeout=10)
    assert resp.status_code == 200
    assert resp.json()["id"] == "chatcmpl-test"
    # ①真 key 注入生效：上游只见到真 key，token 不外泄
    assert seen["auth"] == f"Bearer {TEST_KEY}"
    assert rec["token"] not in seen["auth"]
    assert seen["auth_count"] == 1  # 注入只换值不加重复鉴权头（大小写头名不双发）
    assert seen["path"].endswith("/chat/completions")

    # 审计：allow + 上游 host + path（不记值）
    hits = _wait_audit(lambda r: r["decision"] == "allow" and r["reason"] == "ok"
                       and r["actor"] == "agent-x" and r["upstream_host"].startswith("127.0.0.1:"))
    assert hits


def test_relay_swaps_x_api_key_header(monkeypatch, fake_upstream):
    """Anthropic 口（x-api-key）同款换真 key。"""
    upstream, seen = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    rec = eg.get_or_create_binding("LLM_API_KEY", upstream)
    base = eg.ensure_started()
    resp = _req("POST", f"{base}/e/{rec['binding_id']}/v1/messages",
                      headers={"x-api-key": rec["token"]}, json={"m": 1}, timeout=10)
    assert resp.status_code == 200
    assert seen["x_api_key"] == TEST_KEY


def test_provision_env_zero_real_key_and_route_urls(monkeypatch, fake_upstream):
    """agent env 注入：真 key 零残留、token 就位、base=代理路由。"""
    upstream, _ = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    env = {
        "OPENAI_API_KEY": TEST_KEY,
        "OPENAI_API_BASE": upstream,
        "OPENAI_BASE_URL": upstream,
        "ANTHROPIC_API_KEY": TEST_KEY,
        "ANTHROPIC_BASE_URL": upstream + "/anthropic",
        "XIAOMI_API_KEY": TEST_KEY,
        "MIMO_API_KEY": TEST_KEY,
        "XIAOMI_BASE_URL": upstream,
        "GEMINI_API_KEY": GATEWAY_KEY,
        "GOOGLE_API_KEY": GATEWAY_KEY,
        "OPENAI_MODEL": "mimo-v2.6-pro",
        "WEIRD_LEAK": TEST_KEY,  # 未知别名的真 key 也要被兜底扫掉
    }
    bids = eg.provision_llm_env(env, actor="acp:soulmate")
    assert bids
    # 零真 key（agent 侧实证扫描判据）
    for k, v in env.items():
        assert v != TEST_KEY and v != GATEWAY_KEY, f"{k} 仍带真 key"
    assert env["WEIRD_LEAK"] == ""  # 兜底扫描 fail-closed
    # 不透明 token + 代理路由
    assert env["OPENAI_API_KEY"].startswith("omx_")
    assert env["ANTHROPIC_API_KEY"].startswith("omx_")
    assert env["GEMINI_API_KEY"].startswith("omx_")
    for ba in ("OPENAI_API_BASE", "OPENAI_BASE_URL", "XIAOMI_BASE_URL", "ANTHROPIC_BASE_URL"):
        assert env[ba].startswith(eg.relay_base_url() + "/e/"), ba
    # 代理路由真打通：拿 provision 的 env 走一遍真 HTTP，上游见真 key
    bid = env["OPENAI_API_BASE"].split("/e/")[1]
    resp = _req("POST", env["OPENAI_API_BASE"] + "/chat/completions",
                      headers={"Authorization": f"Bearer {env['OPENAI_API_KEY']}"},
                      json={"model": "m"}, timeout=10)
    assert resp.status_code == 200
    assert bid in [b for b in bids]


def test_provision_idempotent_and_custom_key_not_hijacked(monkeypatch, fake_upstream):
    upstream, _ = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    env = {"OPENAI_API_KEY": TEST_KEY, "OPENAI_API_BASE": upstream}
    eg.provision_llm_env(env)
    token = env["OPENAI_API_KEY"]
    base = env["OPENAI_API_BASE"]
    eg.provision_llm_env(env)  # 幂等：二次收口不换 token 不换路由
    assert env["OPENAI_API_KEY"] == token
    assert env["OPENAI_API_BASE"] == base

    custom = {"OPENAI_API_KEY": "sk-user-byok-custom", "OPENAI_API_BASE": "https://my.own/v1"}
    eg.provision_llm_env(custom)
    assert custom["OPENAI_API_KEY"] == "sk-user-byok-custom"  # 自定义凭据不劫持
    assert custom["OPENAI_API_BASE"] == "https://my.own/v1"


def test_fail_closed_without_upstream(monkeypatch):
    """无上游可路由=清空真 key（绝不放真 key 出宿主），不是留着直连。"""
    env = {"OPENAI_API_KEY": TEST_KEY}  # 无 base、组无缺省
    eg.provision_llm_env(env, actor="t")
    assert env["OPENAI_API_KEY"] == ""


def test_disabled_switch_keeps_legacy(monkeypatch):
    monkeypatch.setenv("EGRESS_PROXY_ENABLED", "0")
    env = {"OPENAI_API_KEY": TEST_KEY, "OPENAI_API_BASE": "https://x/v1"}
    eg.provision_llm_env(env)
    assert env["OPENAI_API_KEY"] == TEST_KEY  # 显式关闭=回退旧行为（应急）


# ── ② 出网白名单 ───────────────────────────────────────────────────────


def test_host_allowlist_default_deny_and_wildcard(monkeypatch):
    monkeypatch.setenv("EGRESS_ALLOW_HOSTS", "api.openai.com,*.foo.com,127.0.0.1:4210")
    assert eg.host_allowed("https://api.openai.com/v1")
    assert eg.host_allowed("https://api.foo.com/v1")
    assert not eg.host_allowed("https://foo.com/v1")  # 裸域不吃通配
    assert not eg.host_allowed("https://evil.example.com/v1")  # 默认收紧：非白名单拒
    assert not eg.host_allowed("https://api.openai.com.evil.example.com/v1")
    assert eg.host_allowed("http://127.0.0.1:4210/v1beta")
    assert not eg.host_allowed("http://127.0.0.1:9999/v1")  # 端口钉死


def test_relay_denies_non_allowlisted_host(monkeypatch, fake_upstream):
    """非白名单真拦：真请求打代理 → 403 + 审计 deny。"""
    upstream, seen = fake_upstream
    _allow(monkeypatch, "api.openai.com")  # fake 上游不在名单
    rec = eg.get_or_create_binding("LLM_API_KEY", upstream, actor="agent-y")
    base = eg.ensure_started()
    resp = _req("POST", f"{base}/e/{rec['binding_id']}/chat/completions",
                      headers={"Authorization": f"Bearer {rec['token']}"},
                      json={"model": "m"}, timeout=10)
    assert resp.status_code == 403
    assert resp.json()["reason"] == "host_not_allowed"
    assert "auth" not in seen  # 请求根本没到上游
    hits = _wait_audit(lambda r: r["decision"] == "deny" and r["reason"] == "host_not_allowed"
                       and r["actor"] == "agent-y")
    assert hits


def test_relay_denies_bad_token_and_unknown_binding(monkeypatch, fake_upstream):
    upstream, seen = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    rec = eg.get_or_create_binding("LLM_API_KEY", upstream)
    base = eg.ensure_started()
    r1 = _req("POST", f"{base}/e/{rec['binding_id']}/chat/completions",
                    headers={"Authorization": "Bearer ***"}, json={}, timeout=10)
    assert r1.status_code == 403 and r1.json()["reason"] == "bad_token"
    r2 = _req("POST", f"{base}/e/deadbeefdeadbeef/chat/completions",
                    headers={"Authorization": f"Bearer {rec['token']}"}, json={}, timeout=10)
    assert r2.status_code == 404 and r2.json()["reason"] == "unknown_binding"
    assert "auth" not in seen
    # 裸代理不成开放代理：无 binding 的任意路径一律拒
    r3 = _req("POST", f"{base}/chat/completions", json={}, timeout=10)
    assert r3.status_code == 404


def test_cred_missing_is_502(monkeypatch, fake_upstream):
    """真 key 解析不到=502 绝不无鉴权外发。"""
    upstream, seen = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    monkeypatch.setattr(eg, "resolve_real_key", lambda name: "")
    monkeypatch.setattr(eg, "known_real_key_values", lambda: set())
    rec = eg.get_or_create_binding("LLM_API_KEY", upstream)
    base = eg.ensure_started()
    resp = _req("POST", f"{base}/e/{rec['binding_id']}/chat/completions",
                      headers={"Authorization": f"Bearer {rec['token']}"}, json={}, timeout=10)
    assert resp.status_code == 502
    assert resp.json()["reason"] == "cred_missing"
    assert "auth" not in seen


# ── ③ 审计（不记值）────────────────────────────────────────────────────


def test_audit_whitelist_fields_and_no_values(monkeypatch, fake_upstream):
    upstream, _ = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    rec = eg.get_or_create_binding("LLM_API_KEY", upstream, actor="agent-z")
    base = eg.ensure_started()
    _req("POST", f"{base}/e/{rec['binding_id']}/chat/completions?api_key={rec['token']}",
               headers={"Authorization": f"Bearer {rec['token']}"}, json={"m": 1}, timeout=10)
    assert _wait_audit(lambda r: r["actor"] == "agent-z" and r["decision"] == "allow")
    raw = open(os.environ["EGRESS_AUDIT_FILE"]).read()
    # 结构性不记值：凭据值/token 原文零出现；path 剥 query
    assert TEST_KEY not in raw
    assert GATEWAY_KEY not in raw
    assert rec["token"] not in raw
    for r in eg.get_egress_audit():
        assert set(r.keys()) <= set(eg.AUDIT_KEYS)
        assert "?" not in r["path"]
    assert any(r["actor"] == "agent-z" and r["decision"] == "allow" for r in eg.get_egress_audit())


def test_status_has_no_secrets(monkeypatch, fake_upstream):
    upstream, _ = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    eg.get_or_create_binding("LLM_API_KEY", upstream)
    eg.ensure_started()
    st = eg.status()
    raw = json.dumps(st)
    assert TEST_KEY not in raw and GATEWAY_KEY not in raw
    assert st["enabled"] and st["running"] and st["bindings"] >= 1
    assert st["listen"].startswith("http://127.0.0.1:")


# ── ④ 注入点接线护栏（写了≠接线了）─────────────────────────────────────


def test_binding_identity_per_actor_audit_attribution(monkeypatch, fake_upstream):
    """绑定身份含 actor：两个 agent 各自 token，审计「谁」逐 agent 如实归因。"""
    upstream, _ = fake_upstream
    _allow(monkeypatch, "127.0.0.1")
    a = eg.get_or_create_binding("LLM_API_KEY", upstream, actor="acp:qwen")
    b = eg.get_or_create_binding("LLM_API_KEY", upstream, actor="acp:aider")
    assert a["binding_id"] != b["binding_id"] and a["token"] != b["token"]
    base = eg.ensure_started()
    _req("POST", f"{base}/e/{a['binding_id']}/chat/completions",
         headers={"Authorization": f"Bearer {a['token']}"}, json={"m": 1})
    _req("POST", f"{base}/e/{b['binding_id']}/chat/completions",
         headers={"Authorization": f"Bearer {b['token']}"}, json={"m": 1})
    hits_a = _wait_audit(lambda r: r["actor"] == "acp:qwen" and r["decision"] == "allow")
    hits_b = _wait_audit(lambda r: r["actor"] == "acp:aider" and r["decision"] == "allow")
    assert hits_a and hits_b


def test_ws_acp_inject_cred_env_wiring(monkeypatch, tmp_path):
    """ws_acp._inject_cred_env 真调用点：输出 env 零真 key、base=代理路由。"""
    import utils.llm_config as lc
    import ws_acp

    upstream = "https://api.test-upstream.example/v1"
    monkeypatch.setattr(lc, "resolve_llm_config",
                        lambda **kw: {"api_key": TEST_KEY, "base_url": upstream,
                                      "model": "mimo-v2.6-pro", "max_tokens": 100,
                                      "context_window": 1000, "input_limit": 0,
                                      "key_source": "file"})
    # gland 口径也指到假文件（禁触真 ~/.hermes/.env）
    home = tmp_path / "home"
    (home / ".hermes").mkdir(parents=True)
    (home / ".hermes" / ".env").write_text(f"XIAOMI_API_KEY=*** XIAOMI_BASE_URL={upstream}\n")
    monkeypatch.setattr(ws_acp, "_USER_HOME", str(home))
    monkeypatch.setattr(eg, "gw_upstream", lambda: "http://127.0.0.1:4210")

    env = ws_acp._inject_cred_env({}, actor="acp:qwen")
    for k, v in env.items():
        assert v != TEST_KEY, f"{k} 仍带真 key"
    assert env["OPENAI_API_KEY"].startswith("omx_")
    assert env["XIAOMI_API_KEY"].startswith("omx_")
    assert env["ANTHROPIC_API_KEY"].startswith("omx_")
    assert env["OPENAI_API_BASE"].startswith(eg.relay_base_url() + "/e/")
    # 引擎注入口别名（utils/llm_config.resolve_agent_llm_config 只读 OPENAI_BASE_URL）
    # 必须同样收到代理路由——缺它=引擎回落静态真上游+代理 token→401 Invalid API Key
    # （借鉴清单第 11 件真跑暴露的第三处缺口，此断言即回归钉）
    assert env["OPENAI_BASE_URL"].startswith(eg.relay_base_url() + "/e/")
    assert env["ANTHROPIC_BASE_URL"].startswith(eg.relay_base_url() + "/e/")

    # gemini 口：_apply_brain_env 也收口（token + 代理路由=gemini-gw 绑定）
    gem_env = ws_acp._inject_cred_env({}, actor="acp:gemini")
    ws_acp._apply_brain_env({"brain_env": "gemini"}, gem_env, actor="acp:gemini")
    for k, v in gem_env.items():
        assert v != TEST_KEY and v != GATEWAY_KEY, f"{k} 仍带真 key"
    assert gem_env["GOOGLE_GEMINI_BASE_URL"].startswith(eg.relay_base_url() + "/e/")
    assert gem_env["GEMINI_API_KEY"].startswith("omx_")
    # 同一绑定（token 一致）：gemini-gw 上游 + XIAOMI_API_KEY 真源
    bid = gem_env["GOOGLE_GEMINI_BASE_URL"].split("/e/")[1]
    rec = eg.find_binding(bid)
    assert rec is not None
    assert rec["upstream"] == "http://127.0.0.1:4210"
    assert rec["token"] == gem_env["GEMINI_API_KEY"]


def test_ws_chat_and_cli_acp_wiring():
    """护栏：两个注入点真调用 protect_agent_env（存在性断言，防回归拆线）。"""
    import agent.cli_acp as cli_acp
    import ws_chat

    assert "protect_agent_env" in inspect.getsource(ws_chat.run_agent_proxy)
    src = inspect.getsource(cli_acp._profile_env)
    assert "protect_agent_env" in src
