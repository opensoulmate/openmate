#!/usr/bin/env python3
# voice_admin.py — 音色库管理 CLI（2027-01-02 Pocket 音色体系）。
# ttsd 常驻服务不在时的 Next API 一次性兜底 + 冒烟/运维工具，逻辑全走 synth 单点
# （与 ttsd /voices /voice /preview 同一实现，禁双实现）。全线本地离线零外发。
#
#   list                → stdout JSON {"ok": true, "voices": [{id,label,custom}]}
#   add <wav|->         → stdout JSON {"ok": true, "voice": "pocket:custom-<id>"}（-=读 stdin）
#   del <name>          → stdout JSON {"ok": true}（仅 custom-* 可删）
#   preview <voice>     → stdout 直出 wav 字节（固定试听句）
#   encode <name>       → stdout JSON {"ok": true}（预编码音色状态）
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import synth  # noqa: E402


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'list'
    arg = sys.argv[2] if len(sys.argv) > 2 else ''
    try:
        if cmd == 'list':
            print(json.dumps({'ok': True, 'voices': synth.list_voices()}, ensure_ascii=False))
        elif cmd == 'add':
            if arg == '-':
                wav_bytes = sys.stdin.buffer.read()
            else:
                with open(arg, 'rb') as f:
                    wav_bytes = f.read()
            vid = synth.add_custom_voice(wav_bytes)
            print(json.dumps({'ok': True, 'voice': vid}, ensure_ascii=False))
        elif cmd == 'del':
            if synth.delete_custom_voice(arg):
                print(json.dumps({'ok': True}, ensure_ascii=False))
            else:
                print(json.dumps({'ok': False, 'error': '只允许删除 custom-* 自定义音色'}, ensure_ascii=False))
                return 1
        elif cmd == 'preview':
            sys.stdout.buffer.write(synth.preview_wav(arg or 'pocket'))
        elif cmd == 'encode':
            synth.encode_pocket_voice(arg or 'pocket')
            print(json.dumps({'ok': True}, ensure_ascii=False))
        else:
            print(json.dumps({'ok': False, 'error': '用法: voice_admin.py list|add <wav|->|del <name>|preview <voice>|encode <name>'}, ensure_ascii=False))
            return 2
    except Exception as e:  # noqa: BLE001 —— 校验/合成失败=JSON 明示原因
        print(json.dumps({'ok': False, 'error': str(e)[:300]}, ensure_ascii=False))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
