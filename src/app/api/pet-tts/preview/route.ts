import { NextResponse } from 'next/server';
import { ttsdFetch, voiceAdmin } from '../ttsd-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/pet-tts/preview?voice=xxx — 试听（2027-01-02）：固定试听句合成整段 wav 直出，
// 选音色前先听声。常驻 ttsd /preview 优先；不在=voice_admin.py 一次性兜底。
export async function GET(req: Request) {
  const u = new URL(req.url);
  const voice = String(u.searchParams.get('voice') || 'pocket').trim() || 'pocket';
  const res = await ttsdFetch('/preview?voice=' + encodeURIComponent(voice), undefined, 90000);
  if (res && res.ok) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 44 && buf.subarray(0, 4).toString('latin1') === 'RIFF') {
      return new Response(new Uint8Array(buf), {
        headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' },
      });
    }
  }
  const one = await voiceAdmin(['preview', voice], undefined, 120000);
  const out = one.stdout;
  if (one.code === 0 && out.length > 44 && out.subarray(0, 4).toString('latin1') === 'RIFF') {
    return new Response(new Uint8Array(out), {
      headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' },
    });
  }
  return NextResponse.json({ ok: false, error: (one.stderr || '试听合成失败').slice(0, 300) }, { status: 500 });
}
