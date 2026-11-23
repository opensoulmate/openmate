#!/usr/bin/env python3
"""Capsule detector: list DOM elements whose computed border-radius makes them
pill/capsule (radius >= min(w,h)/2) or circle (w==h), with text + selector path.
Avatars/logos are expected circles; capsules on controls are violations."""
import os, sys, json, argparse
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
from menu_dom_audit import find_chromium, do_login, log

DETECT_JS = """
() => {
  const out = [];
  for (const el of document.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.width > 900) continue;
    const cs = getComputedStyle(el);
    const rad = parseFloat(cs.borderTopLeftRadius) || 0;
    const halfMin = Math.min(r.width, r.height) / 2;
    if (rad >= halfMin - 0.6) {
      const circle = Math.abs(r.width - r.height) < 1.5;
      out.push({
        w: Math.round(r.width), h: Math.round(r.height), rad,
        circle,
        cls: (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').toString().slice(0, 120),
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || '').trim().slice(0, 30),
      });
    }
  }
  return out;
}
"""

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default="http://localhost:3210")
    ap.add_argument("--routes", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--user", default="e2e_spot_1120")
    ap.add_argument("--password", default="SpotVerify2026")
    args = ap.parse_args()
    from playwright.sync_api import sync_playwright
    result = {}
    with sync_playwright() as pw:
        exe = find_chromium()
        kw = {"headless": True}
        if exe:
            kw["executable_path"] = exe
        browser = pw.chromium.launch(**kw)
        ctx = browser.new_context(viewport={"width": 1512, "height": 860})
        pg = ctx.new_page()
        do_login(pg, args.base_url, args.user, args.password)
        for route in [r.strip() for r in args.routes.split(",") if r.strip()]:
            try:
                pg.goto(args.base_url + route, wait_until="domcontentloaded")
                pg.wait_for_timeout(2500)
                items = pg.evaluate(DETECT_JS)
                result[route] = items
                log(f"{route}: {len(items)} round-geometry elements")
            except Exception as e:
                result[route] = {"error": str(e)}
                log(f"FAIL {route}: {e}")
        browser.close()
    with open(args.out, "w") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)

if __name__ == "__main__":
    main()
