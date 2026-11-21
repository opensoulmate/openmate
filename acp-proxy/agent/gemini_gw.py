#!/usr/bin/env python3
"""gemini-gw 启动包装：把 gland 口径凭据注入 env 后 exec litellm-proxy。

单独存在的原因：litellm proxy 的 config 用 os.environ 引用凭据（零硬编码、
不落 git），而 systemd 单元不读 ~/.hermes/.env——本包装按 ws_acp._inject_cred_env
同款白名单口径读取注入。值只进子进程 env，不打印不落盘。
"""
import os
import sys

HOME = os.environ.get("USER_HOME", "/home/climbing")
WHITELIST = ("XIAOMI_API_KEY", "XIAOMI_BASE_URL")
DEFAULT_BASE = "https://token-plan-cn.xiaomimimo.com/v1"

def main() -> None:
    env = dict(os.environ)
    try:
        with open(os.path.join(HOME, ".hermes", ".env")) as f:
            for line in f:
                k, sep, v = line.strip().partition(chr(61))
                if sep and k in WHITELIST:
                    env.setdefault(k, v.strip().strip('"').strip("'"))
    except OSError as e:
        print(f"[gemini-gw] .env read failed: {e}", file=sys.stderr, flush=True)
    env.setdefault("XIAOMI_BASE_URL", DEFAULT_BASE)
    if not env.get("XIAOMI_API_KEY"):
        print("[gemini-gw] XIAOMI_API_KEY missing — gateway will reject calls",
              file=sys.stderr, flush=True)

    cfg = os.path.join(HOME, "openmate", "acp-proxy", "agent", "gemini_gw.yaml")
    # 服务端入口是 bin/litellm（--config 起 proxy）；bin/litellm-proxy 是管理客户端
    # （只有 keys/models 等子命令），不能当服务端（2026-11-21 实测）。
    # 优先独立 uv tool 安装（litellm[proxy] 依赖齐全）；open-interpreter 的工具 venv
    # 共享安装缺 [proxy] 依赖（websockets），仅作兜底。
    litellm = ""
    for cand in (
        os.path.join(HOME, ".local", "share", "uv", "tools", "litellm", "bin", "litellm"),
        os.path.join(HOME, ".local", "share", "uv", "tools", "open-interpreter", "bin", "litellm"),
    ):
        if os.path.exists(cand):
            litellm = cand
            break
    if not litellm:
        print("[gemini-gw] litellm binary not found", file=sys.stderr, flush=True)
        sys.exit(1)
    os.execve(litellm,
              [litellm, "--config", cfg, "--host", "127.0.0.1",
               "--port", os.environ.get("GEMINI_GW_PORT", "4210")],
              env)

if __name__ == "__main__":
    main()
