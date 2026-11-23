#!/usr/bin/env python3
"""Geometry-aware radius normalization (OpenMate radius tokens: sm=6px, md=10px, lg=16px).

Rules (user iron rule: 输入框/按钮=rounded-md 圆角矩形; chips/标签=小圆角不用胶囊; 头像/logo=圆形):
- chip-like class string (small pad + tiny text, incl. kbd)            -> rounded-sm (6px)
- control tag (button/input/select/textarea) with h>=28px hints        -> rounded-md (10px)
- control/icon square small (h-5/h-6/w-4/w-5..., py<=0.5)             -> rounded-sm (6px)
- icon tile equal-square h>=28 (flex items-center justify-center)      -> rounded-md
- cards/containers/rows                                               -> untouched
- dots/progress (h<=8px hints)                                        -> untouched
- avatar/logo keep-list lines                                         -> untouched
"""
import os, re

ROOT = '/home/climbing/openmate'

KEEP_SIGS = [
    'text-[11px] font-semibold text-primary-foreground',
    'bg-primary text-sm font-medium text-primary-foreground',
    'getAgentAvatarColor',
    'w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center',
    'w-16 h-16 shrink-0 overflow-hidden',
    'w-8 h-8 shrink-0',
    'h-10 w-10 items-center justify-center rounded-full bg-primary text-xs lg:text-sm font-medium text-primary-foreground',
    'rounded-full text-white text-xs font-medium',
    'w-8 h-8 rounded-full bg-blue-600/20',
    'w-10 h-10 shrink-0 rounded-full bg-primary/10 text-primary',
    'h-6 w-6 rounded-full bg-muted',
]

RADIUS_RX = re.compile(r'\brounded(?:-(?:xs|sm|md|lg|xl|2xl|3xl|full))?\b(?!-)')

def class_strings(src):
    """Yield (start, end, text) for string literals that look like class strings (templates may span lines)."""
    for m in re.finditer(r"'([^'\n]{1,400}?)'|\"([^\"\n]{1,400}?)\"|`([^`]{1,400}?)`", src, re.S):
        gi = next(i for i in (1, 2, 3) if m.group(i) is not None)
        s = m.group(gi)
        if s and 'rounded' in s and re.search(r'\b(flex|text-|bg-|border|px-|py-|p-\d|items-|justify-|w-|h-|inline)', s):
            yield m.start(gi), m.end(gi), s

def enclosing_tag(src, pos):
    """Brace-aware: find the JSX open tag containing pos -> tag name or ''."""
    # scan backwards for '<name' where name in control set or other; verify forward brace depth reaches pos before '>'
    i = pos
    candidates = []
    while i > 0:
        i = src.rfind('<', 0, i)
        if i == -1: break
        mm = re.match(r'<([A-Za-z][A-Za-z0-9_.]*)', src[i:i+40])
        if not mm: continue
        name = mm.group(1)
        # forward scan for tag end at depth 0
        depth = 0
        j = i + 1 + len(name)
        end = None
        instr = None
        while j < len(src):
            ch = src[j]
            if instr:
                if ch == instr and src[j-1] != '\\': instr = None
            elif ch in '"\'`':
                instr = ch
            elif ch == '{':
                depth += 1
            elif ch == '}':
                depth -= 1
            elif ch == '>' and depth == 0:
                end = j
                break
            j += 1
        if end is not None and i < pos < end:
            return name
        if end is not None and end < pos:
            break
    return ''

def big_height(cls):
    return bool(re.search(r'\b(h-(7|8|9|10|11|12|14|16|20)\b|py-(1\.5|2|2\.5|3|4|5|6)\b|p-(2\.5|3|4|5|6)\b|min-h-(8|9|10)\b)', cls))

def small_height(cls):
    return bool(re.search(r'\b(h-(4|5|6)\b|py-0\b|py-0\.5\b|py-1\b)', cls))

def is_chip(cls):
    pad_small = bool(re.search(r'\b(px-(1|1\.5|2|2\.5|3|4)\b|p-(1|1\.5)\b)', cls))
    tiny_text = bool(re.search(r'text-\[(8|9|10|11)px\]|text-xs\b|text-\[11px\]', cls))
    not_big = not big_height(cls)
    return pad_small and tiny_text and not_big

def is_square_icon(cls):
    ms = re.findall(r'\bh-(\d+)\b', cls) and re.findall(r'\bw-(\d+)\b', cls)
    hs = [int(x) for x in re.findall(r'\bh-(\d+)\b', cls)]
    ws = [int(x) for x in re.findall(r'\bw-(\d+)\b', cls)]
    return bool(hs and ws and hs[0] == ws[0] and hs[0] <= 6 and 'justify-center' in cls)

stats = {'chip': 0, 'ctrl-big': 0, 'ctrl-small': 0, 'tile': 0}
changed_files = []
for base in ('src', 'packages/openface/src'):
    for dp, dn, fn in os.walk(os.path.join(ROOT, base)):
        dn[:] = [d for d in dn if d != 'node_modules']
        for f in sorted(fn):
            if not f.endswith(('.tsx', '.ts')) or '.bak.' in f: continue
            p = os.path.join(dp, f)
            src = open(p, encoding='utf-8').read()
            rel = os.path.relpath(p, ROOT)
            out = []
            last = 0
            dirty = False
            for st, en, s in class_strings(src):
                if any(sig in s for sig in KEEP_SIGS):
                    continue
                tag = enclosing_tag(src, st)
                new = s
                if is_chip(s) or tag == 'kbd':
                    new = RADIUS_RX.sub('rounded-sm', s)
                    if new != s: stats['chip'] += 1
                elif tag in ('button', 'input', 'select', 'textarea', 'a'):
                    if big_height(s) or (not small_height(s) and not is_square_icon(s)):
                        new = RADIUS_RX.sub('rounded-md', s)
                        if new != s: stats['ctrl-big'] += 1
                    else:
                        new = RADIUS_RX.sub('rounded-sm', s)
                        if new != s: stats['ctrl-small'] += 1
                elif is_square_icon(s):
                    new = RADIUS_RX.sub('rounded-sm', s)
                    if new != s: stats['tile'] += 1
                elif re.search(r'\b(p-(1\.5|2|2\.5|3)\b|px-(2|2\.5|3)\b)', s) and re.search(r'\bbg-', s) and not re.search(r'text-\[?\d|text-xs|text-sm|text-white|text-black', s) and not big_height(s):
                    new = RADIUS_RX.sub('rounded-md', s)
                    if new != s: stats['tile'] += 1
                elif 'justify-center' in s and re.search(r'\b(p-(1\.5|2|2\.5|3)\b|px-(2|2\.5|3)\b)', s) and not re.search(r'text-\[?\d|text-xs|text-sm', s):
                    new = RADIUS_RX.sub('rounded-md', s)
                    if new != s: stats['tile'] += 1
                if new != s:
                    out.append(src[last:st]); out.append(new); last = en
                    dirty = True
            if dirty:
                out.append(src[last:])
                open(p, 'w', encoding='utf-8').write(''.join(out))
                changed_files.append(rel)
print(stats)
print('files changed:', len(changed_files))
