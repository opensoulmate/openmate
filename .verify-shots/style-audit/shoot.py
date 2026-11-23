#!/usr/bin/env python3
"""Screenshot walker: login once, capture each route at 1512 + 393. Read-only."""
import os, sys, json, time, argparse
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
from menu_dom_audit import find_chromium, do_login, wait_server, log

DEFAULT_USER = "e2e_spot_1120"
DEFAULT_PASSWORD = "SpotVerify2026"

ROUTES = [
 "/workflow", "/discovery", "/evolution", "/limb", "/mcp",
 "/chat", "/dashboard", "/tasks", "/search", "/settings",
 "/docs", "/knowledge", "/learn", "/monitoring", "/plugins",
 "/cron", "/pipeline", "/tags", "/capture", "/marketplace",
 "/registry", "/changelog", "/timeline", "/spending", "/topology",
 "/permission", "/admin", "/intelligence", "/ai-engine", "/healer",
 "/will", "/system", "/download", "/cortex", "/gene", "/gland",
 "/hippo", "/heredity", "/immune", "/marrow", "/nerve", "/pulse",
 "/reflex", "/sense", "/vital", "/voice", "/mind", "/soul",
 "/body-map", "/graph", "/vein", "/nest", "/link", "/mirror",
 "/echo", "/metrics", "/vision", "/devlog", "/dev-specs", "/skills",
 "/notifications", "/knowledge-requests", "/soma", "/soma-admin",
 "/trajectory", "/workspace", "/ai-groups", "/bidding",
]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://localhost:3000")
    ap.add_argument("--shots", required=True)
    ap.add_argument("--routes", default="")  # comma subset
    ap.add_argument("--user", default=DEFAULT_USER)
    ap.add_argument("--password", default=DEFAULT_PASSWORD)
    ap.add_argument("--viewports", default="1512,393")
    args = ap.parse_args()
    os.makedirs(args.shots, exist_ok=True)
    routes = [r.strip() for r in args.routes.split(",") if r.strip()] or ROUTES
    vps = [tuple(int(x) for x in v.split("x")) for v in args.viewports.split(",")]

    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        exe = find_chromium()
        kw = {"headless": True}
        if exe:
            kw["executable_path"] = exe
        browser = pw.chromium.launch(**kw)
        ctx = browser.new_context(viewport={"width": 1512, "height": 860})
        pg = ctx.new_page()
        role = do_login(pg, args.base_url, args.user, args.password)
        log(f"login ok role={role}")
        for route in routes:
            tag = route.strip("/").replace("/", "-") or "root"
            for w, h in [(1512, 860), (393, 780)]:
                if str(w) not in args.viewports:
                    continue
                pg.set_viewport_size({"width": w, "height": h})
                try:
                    pg.goto(args.base_url + route, wait_until="domcontentloaded")
                    pg.wait_for_timeout(2600)
                    path = os.path.join(args.shots, f"{tag}-{w}.png")
                    pg.screenshot(path=path)
                    log(f"shot {route} {w} -> {path}")
                except Exception as e:
                    log(f"FAIL {route} {w}: {e}")
        browser.close()

if __name__ == "__main__":
    main()
