#!/usr/bin/env python3
"""Targeted screenshot runner for remaining tags, with hard timeouts + dynamic-ID discovery."""
import os, sys, re, json, argparse
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
from menu_dom_audit import find_chromium, do_login, log

TAG_URL_STATIC = {
 'system':'/system','marrow':'/marrow','nerve':'/nerve','body-map':'/body-map','graph':'/graph','vein':'/vein',
 'nest':'/nest','link':'/link','mirror':'/mirror','echo':'/echo','metrics':'/metrics','vision':'/vision',
 'devlog':'/devlog','dev-specs':'/dev-specs','skills':'/skills','notifications':'/notifications',
 'knowledge-requests':'/knowledge-requests','soma':'/soma','soma-admin':'/soma-admin','trajectory':'/trajectory',
 'workspace':'/workspace','ai-groups':'/ai-groups','bidding':'/bidding','learn-create':'/learn/create',
 'plugins-bookmarks':'/plugins/bookmarks','plugins-daily-digest':'/plugins/daily-digest',
 'plugins-pomodoro':'/plugins/pomodoro','plugins-quick-notes':'/plugins/quick-notes',
 'plugins-smart-calc':'/plugins/smart-calc','plugins-snippets':'/plugins/snippets',
 'plugins-system-doctor':'/plugins/system-doctor','onboarding':'/onboarding',
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://localhost:3210")
    ap.add_argument("--shots", required=True)
    ap.add_argument("--tags", required=True, help="comma list")
    ap.add_argument("--user", default="e2e_spot_1120")
    ap.add_argument("--password", default="SpotVerify2026")
    args = ap.parse_args()
    os.makedirs(args.shots, exist_ok=True)
    tags = [t.strip() for t in args.tags.split(",") if t.strip()]
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        exe = find_chromium()
        kw = {"headless": True}
        if exe:
            kw["executable_path"] = exe
        browser = pw.chromium.launch(**kw)
        ctx = browser.new_context(viewport={"width": 1512, "height": 860})
        ctx.set_default_timeout(15000)
        pg = ctx.new_page()
        do_login(pg, args.base_url, args.user, args.password)

        # dynamic discovery if needed
        dyn = {}
        if any(t for t in tags if t.startswith('cron-[id]') or t.startswith('learn-[id]') or t.startswith('workspace-[id]') or t.startswith('plugins-[plugin]')):
            for list_page, pat in [('/cron', r'^/cron/([^/\[]+)'), ('/learn', r'^/learn/([^/\[]+)'),
                                   ('/workspace', r'^/workspace/([^/\[]+)'), ('/plugins', r'^/plugins/([^/\[]+)')]:
                try:
                    pg.goto(args.base_url + list_page, wait_until="domcontentloaded", timeout=20000)
                    pg.wait_for_timeout(2200)
                    links = pg.evaluate("() => Array.from(document.querySelectorAll('a[href]')).map(a => a.getAttribute('href'))")
                    found = sorted(set(m.group(1) for l in links for m in [re.match(pat, l or '')] if m and m.group(1) != 'create'))
                    dyn[list_page] = found[:3]
                    log(f"discover {list_page}: {dyn[list_page]}")
                except Exception as e:
                    dyn[list_page] = []
                    log(f"discover FAIL {list_page}: {e}")
        cid = (dyn.get('/cron') or ['x'])[0]
        lid = (dyn.get('/learn') or ['x'])[0]
        wid = (dyn.get('/workspace') or ['x'])[0]
        pid = (dyn.get('/plugins') or ['x'])[0]
        TAG_URL = dict(TAG_URL_STATIC)
        TAG_URL.update({
            'cron-[id]': f'/cron/{cid}', 'learn-[id]': f'/learn/{lid}', 'workspace-[id]': f'/workspace/{wid}',
            'plugins-[plugin]': f'/plugins/{pid}', 'plugins-[plugin]-[page]': f'/plugins/{pid}/home',
        })

        for tag in tags:
            url = TAG_URL.get(tag)
            if not url:
                log(f"SKIP {tag}: no url mapping"); continue
            for w, h in [(1512, 860), (393, 780)]:
                out = os.path.join(args.shots, f"{tag}-{w}.png")
                if os.path.exists(out):
                    import time
                    if time.time() - os.path.getmtime(out) < 2700:
                        continue
                pg.set_viewport_size({"width": w, "height": h})
                try:
                    pg.goto(args.base_url + url, wait_until="domcontentloaded", timeout=25000)
                    pg.wait_for_timeout(2300)
                    pg.screenshot(path=out, timeout=15000)
                    log(f"shot {tag}-{w} ({url})")
                except Exception as e:
                    log(f"FAIL {tag}-{w} ({url}): {str(e)[:80]}")
        browser.close()

if __name__ == "__main__":
    main()
