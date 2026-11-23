#!/usr/bin/env python3
"""Final verification walk: discover real IDs for dynamic routes, screenshot every route 1512+393."""
import os, sys, json, argparse
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
from menu_dom_audit import find_chromium, do_login, log

# tag -> candidate URLs (first that renders non-error wins)
DYNAMIC = {
    'cron-[id]': ['/cron/{}'],          # filled from /cron list links
    'learn-[id]': ['/learn/{}'],
    'learn-create': ['/learn/create'],
    'workspace-[id]': ['/workspace/{}'],
    'plugins-[plugin]': ['/plugins/{}'],
    'plugins-[plugin]-[page]': ['/plugins/{}/{}'],
}
STATIC_ROUTES = [
 ("/workflow","workflow"),("/discovery","discovery"),("/evolution","evolution"),("/limb","limb"),("/mcp","mcp"),
 ("/chat","chat"),("/dashboard","dashboard"),("/tasks","tasks"),("/search","search"),("/settings","settings"),
 ("/docs","docs"),("/knowledge","knowledge"),("/learn","learn"),("/monitoring","monitoring"),("/plugins","plugins"),
 ("/cron","cron"),("/pipeline","pipeline"),("/tags","tags"),("/capture","capture"),("/marketplace","marketplace"),
 ("/registry","registry"),("/changelog","changelog"),("/timeline","timeline"),("/spending","spending"),("/topology","topology"),
 ("/permission","permission"),("/admin","admin"),("/intelligence","intelligence"),("/ai-engine","ai-engine"),("/healer","healer"),
 ("/will","will"),("/system","system"),("/download","download"),("/cortex","cortex"),("/gene","gene"),("/gland","gland"),
 ("/hippo","hippo"),("/heredity","heredity"),("/immune","immune"),("/marrow","marrow"),("/nerve","nerve"),("/pulse","pulse"),
 ("/reflex","reflex"),("/sense","sense"),("/vital","vital"),("/voice","voice"),("/mind","mind"),("/soul","soul"),
 ("/body-map","body-map"),("/graph","graph"),("/vein","vein"),("/nest","nest"),("/link","link"),("/mirror","mirror"),
 ("/echo","echo"),("/metrics","metrics"),("/vision","vision"),("/devlog","devlog"),("/dev-specs","dev-specs"),("/skills","skills"),
 ("/notifications","notifications"),("/knowledge-requests","knowledge-requests"),("/soma","soma"),("/soma-admin","soma-admin"),
 ("/trajectory","trajectory"),("/workspace","workspace"),("/ai-groups","ai-groups"),("/bidding","bidding"),
 ("/learn/create","learn-create"),("/onboarding","onboarding"),
]

DISCOVER_JS = """
() => {
  const ids = { links: Array.from(document.querySelectorAll('a[href]')).map(a => a.getAttribute('href')) };
  return ids;
}
"""

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://localhost:3210")
    ap.add_argument("--shots", required=True)
    ap.add_argument("--user", default="e2e_spot_1120")
    ap.add_argument("--password", default="SpotVerify2026")
    args = ap.parse_args()
    os.makedirs(args.shots, exist_ok=True)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        exe = find_chromium()
        kw = {"headless": True}
        if exe:
            kw["executable_path"] = exe
        browser = pw.chromium.launch(**kw)
        ctx = browser.new_context(viewport={"width": 1512, "height": 860})
        pg = ctx.new_page()
        do_login(pg, args.base_url, args.user, args.password)

        # discover real IDs from list pages
        ids = {}
        for list_page, pat in [('/cron', r'^/cron/([^/\[]+)'), ('/learn', r'^/learn/([^/\[]+)'),
                               ('/workspace', r'^/workspace/([^/\[]+)'), ('/plugins', r'^/plugins/([^/\[]+)')]:
            try:
                pg.goto(args.base_url + list_page, wait_until="domcontentloaded")
                pg.wait_for_timeout(2500)
                links = pg.evaluate(DISCOVER_JS)["links"]
                import re
                found = []
                for l in links:
                    m = re.match(pat, l or '')
                    if m and m.group(1) not in ('create',):
                        found.append(m.group(1))
                ids[list_page] = sorted(set(found))[:3]
                log(f"discover {list_page}: {ids[list_page]}")
            except Exception as e:
                log(f"discover FAIL {list_page}: {e}")
                ids[list_page] = []

        # build route table: (url, tag)
        table = list(STATIC_ROUTES)
        cid = (ids.get('/cron') or ['x'])[0]
        lid = (ids.get('/learn') or ['x'])[0]
        wid = (ids.get('/workspace') or ['x'])[0]
        pid = (ids.get('/plugins') or ['x'])[0]
        table.append((f"/cron/{cid}", "cron-[id]"))
        table.append((f"/learn/{lid}", "learn-[id]"))
        table.append((f"/workspace/{wid}", "workspace-[id]"))
        table.append((f"/plugins/{pid}", "plugins-[plugin]"))
        # [page] subroute: second plugin page if any, else same plugin + 'home'
        table.append((f"/plugins/{pid}/home", "plugins-[plugin]-[page]"))

        done = 0
        for route, tag in table:
            for w, h in [(1512, 860), (393, 780)]:
                pg.set_viewport_size({"width": w, "height": h})
                try:
                    pg.goto(args.base_url + route, wait_until="domcontentloaded")
                    pg.wait_for_timeout(2400)
                    path = os.path.join(args.shots, f"{tag}-{w}.png")
                    pg.screenshot(path=path)
                    done += 1
                except Exception as e:
                    log(f"FAIL {tag} {w}: {e}")
            log(f"{tag} done ({route})")
        log(f"TOTAL shots: {done}")
        browser.close()

if __name__ == "__main__":
    main()
