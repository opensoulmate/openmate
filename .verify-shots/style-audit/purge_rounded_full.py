#!/usr/bin/env python3
"""Global rounded-full purge: capsule controls/chips -> rounded-md; avatars/logos keep circle.

Keep-signatures: (relative file path, substring unique to the avatar/logo line).
Any line matching a signature keeps rounded-full; every other rounded-full occurrence
(tsx only) becomes rounded-md.
"""
import os, re, sys

ROOT = '/home/climbing/openmate'

# (file, signature substring) — avatars (person/account/agent identity) + brand logos
KEEP = [
    ('packages/openface/src/components/app-shell.tsx', 'text-[11px] font-semibold text-primary-foreground'),   # user avatar btn
    ('packages/openface/src/components/app-shell.tsx', 'bg-primary text-sm font-medium text-primary-foreground">{initial}'),  # avatar in popup
    ('src/components/bottom-nav.tsx', 'text-[11px] font-semibold text-primary-foreground'),                    # user avatar
    ('src/components/bottom-nav.tsx', 'rounded-full bg-primary text-primary-foreground transition-transform'),  # user avatar (mobile)
    ('src/components/bottom-nav.tsx', 'bg-primary text-sm font-medium text-primary-foreground'),                # avatar popup
    ('src/components/message-views.tsx', 'w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0'),  # message avatars
    ('src/app/(app)/chat/chat-client.tsx', 'w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center"><Bot'),  # agent avatar
    ('src/components/group-manage-panel.tsx', 'getAgentAvatarColor'),                                          # agent avatar
    ('src/components/login-page.tsx', 'w-16 h-16 shrink-0 overflow-hidden rounded-full bg-primary/10'),        # user avatar
    ('src/components/login-account-field.tsx', 'w-8 h-8 shrink-0 rounded-full bg-primary/10 text-primary'),    # account avatar
    ('src/app/(app)/settings/settings-client.tsx', 'h-10 w-10 items-center justify-center rounded-full bg-primary text-xs lg:text-sm font-medium text-primary-foreground'),  # avatar
    ('src/components/account-bindings.tsx', 'rounded-full text-white text-xs font-medium'),                    # wechat/QQ brand logo disc
    ('src/app/(app)/admin/tabs/enterprise-tab.tsx', 'w-8 h-8 rounded-full bg-blue-600/20 flex items-center justify-center text-blue-400'),  # user avatar
    ('src/app/qr-confirm/page.tsx', 'w-10 h-10 shrink-0 rounded-full bg-primary/10 text-primary flex items-center justify-center text-base'),  # user avatar
    ('src/app/(app)/loading.tsx', 'h-6 w-6 rounded-full bg-muted'),                                            # avatar skeleton (sidebar footer)
]

def main():
    changed_files = {}
    total = kept = 0
    for dirpath, dirnames, filenames in os.walk(os.path.join(ROOT, 'src')):
        dirnames[:] = [d for d in dirnames if d not in ('node_modules',)]
        for fn in filenames:
            if not fn.endswith('.tsx') or '.bak.' in fn:
                continue
            p = os.path.join(dirpath, fn)
            rel = os.path.relpath(p, ROOT)
            lines = open(p, encoding='utf-8', errors='strict').read().split('\n')
            dirty = False
            for i, line in enumerate(lines):
                if 'rounded-full' not in line:
                    continue
                if any(rel == f and sig in line for f, sig in KEEP):
                    kept += 1
                    total += 1
                    continue
                n = line.count('rounded-full')
                lines[i] = line.replace('rounded-full', 'rounded-md')
                total += n
                dirty = True
            if dirty:
                open(p, 'w', encoding='utf-8').write('\n'.join(lines))
                changed_files[rel] = True
    # openface package
    pdir = os.path.join(ROOT, 'packages/openface/src')
    for dirpath, dirnames, filenames in os.walk(pdir):
        for fn in filenames:
            if not fn.endswith(('.tsx', '.ts')):
                continue
            p = os.path.join(dirpath, fn)
            rel = os.path.relpath(p, ROOT)
            lines = open(p, encoding='utf-8', errors='strict').read().split('\n')
            dirty = False
            for i, line in enumerate(lines):
                if 'rounded-full' not in line:
                    continue
                if any(rel == f and sig in line for f, sig in KEEP):
                    kept += 1
                    total += 1
                    continue
                n = line.count('rounded-full')
                lines[i] = line.replace('rounded-full', 'rounded-md')
                total += n
                dirty = True
            if dirty:
                open(p, 'w', encoding='utf-8').write('\n'.join(lines))
                changed_files[rel] = True
    print(f"converted={total - kept} kept(avatar/logo)={kept} files={len(changed_files)}")

if __name__ == '__main__':
    main()
