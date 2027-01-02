import { NextResponse } from 'next/server';
import { ttsdFetch, voiceAdmin } from '../ttsd-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/pet-tts/voices — 音色库清单（2027-01-02 Pocket 音色体系）：
// 预制 pocket:* 档 + 自定义 pocket:custom-* 档，[{id,label,custom}]。
// 常驻 ttsd /voices 优先（与合成同一进程=同一音色库视图）；不在=voice_admin.py 一次性兜底。
export async function GET() {
  const res = await ttsdFetch('/voices', undefined, 8000);
  if (res && res.ok) {
    try { return NextResponse.json(await res.json()); } catch { /* 落兜底 */ }
  }
  const one = await voiceAdmin(['list'], undefined, 30000);
  try {
    const j = JSON.parse(one.stdout.toString('utf-8'));
    return NextResponse.json(j);
  } catch {
    return NextResponse.json({ ok: false, error: (one.stderr || `voice_admin 失败 code=${one.code}`).slice(0, 300) }, { status: 500 });
  }
}
