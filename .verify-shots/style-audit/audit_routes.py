#!/usr/bin/env python3
"""Phase-1 style/framework audit for src/app/(app) routes."""
import os, re, json, glob

ROOT = '/home/climbing/openmate/src/app/(app)'

def route_files(route):
    """All tsx files owned by a route: its dir (non-recursive except components/tabs subdirs)."""
    d = os.path.join(ROOT, route) if route != '/' else ROOT
    files = []
    for fn in sorted(os.listdir(d)):
        p = os.path.join(d, fn)
        if os.path.isfile(p) and fn.endswith(('.tsx', '.ts')) and not fn.endswith('.bak') and '.bak.' not in fn:
            files.append(p)
    for sub in ('components', 'tabs'):
        sd = os.path.join(d, sub)
        if os.path.isdir(sd):
            for fn in sorted(os.listdir(sd)):
                p = os.path.join(sd, fn)
                if os.path.isfile(p) and fn.endswith('.tsx'):
                    files.append(p)
    return files

routes = []
for dirpath, dirnames, filenames in os.walk(ROOT):
    dirnames[:] = [x for x in dirnames if x not in ('components', 'node_modules', 'tabs')]
    if 'page.tsx' in filenames:
        rel = os.path.relpath(dirpath, ROOT)
        routes.append('/' + rel.replace('/', '/') if rel != '.' else '/')
routes = sorted(set(routes), key=lambda r: (r.count('/'), r))

VIOL = {
    'rounded-full': re.compile(r'rounded-full'),
    'gradient': re.compile(r'bg-gradient|bg-\[linear-gradient|bg-\[radial-gradient'),
    'glass': re.compile(r'backdrop-blur|backdrop-saturate'),
}

results = []
for route in routes:
    rdir = os.path.join(ROOT, route.lstrip('/')) if route != '/' else ROOT
    files = route_files(route.lstrip('/'))
    entry = {'route': route, 'files': [os.path.relpath(f, ROOT) for f in files],
             'framework': {}, 'violations': [], 'counts': {}}
    allsrc = {}
    for f in files:
        with open(f, encoding='utf-8', errors='replace') as fh:
            allsrc[f] = fh.readlines()
    joined = ''.join(''.join(v) for v in allsrc.values())
    entry['framework'] = {
        'PageLayout': 'PageLayout' in joined,
        'MainPanel': 'MainPanel' in joined,
        'LeftPanel': 'LeftPanel' in joined,
        'RightPanel': 'RightPanel' in joined,
        'MainHeader': 'MainHeader' in joined,
        'banner_title': bool(re.search(r'\btitle=', joined)),
        'workspace_slot': 'workspace={' in joined or 'workspace={' in joined,
    }
    for name, rx in VIOL.items():
        n = 0
        for f, lines in allsrc.items():
            for i, line in enumerate(lines, 1):
                if rx.search(line):
                    n += 1
                    entry['violations'].append({
                        'file': os.path.relpath(f, ROOT), 'line': i, 'kind': name,
                        'text': line.strip()[:150]
                    })
        entry['counts'][name] = n
    results.append(entry)

with open('/home/climbing/openmate/.verify-shots/style-audit/audit.json', 'w') as fh:
    json.dump(results, fh, ensure_ascii=False, indent=1)

# summary
print(f"routes={len(results)}")
nofw = [r['route'] for r in results if not r['framework']['PageLayout'] and not r['framework']['MainPanel']]
print("routes WITHOUT PageLayout/MainPanel:", nofw)
notitle = [r['route'] for r in results if (r['framework']['PageLayout'] or r['framework']['MainPanel']) and not r['framework']['banner_title']]
print("routes with layout but no title=:", notitle)
tot = sum(sum(r['counts'].values()) for r in results)
print("total violations:", tot)
for r in results:
    if sum(r['counts'].values()):
        print(f"{r['route']:35s} rf={r['counts']['rounded-full']:3d} grad={r['counts']['gradient']:2d} glass={r['counts']['glass']:2d}")
