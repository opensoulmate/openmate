import { NextResponse } from 'next/server';
import { ttsdFetch, voiceAdmin } from '../ttsd-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/pet-tts/voice — 自定义音色入库（2027-01-02 录音/克隆）：
// multipart wav（field 'file'，5-30s）→服务端校验时长/采样率/有声→存 voices/custom-<id>.wav
// →即编音色状态→{ok:true, voice:'pocket:custom-<id>'}。DELETE ?name= 删自定义（仅 custom-*）。
// 常驻 ttsd /voice 优先（热模型编码状态 ~1s）；不在=voice_admin.py 一次性兜底。
const MAX_BYTES = 8 * 1024 * 1024; // 30s/48k/16bit 单声道 ≈ 2.9MB，8MB 封顶防滥用

export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const file = form && form.get('file');
  if (!file || typeof file === 'string') {
    return NextResponse.json({ ok: false, error: '缺 wav 文件（multipart field: file）' }, { status: 400 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: 'wav 为空或超过 8MB' }, { status: 400 });
  }
  if (buf.subarray(0, 4).toString('latin1') !== 'RIFF') {
    return NextResponse.json({ ok: false, error: '仅支持 WAV（RIFF）' }, { status: 400 });
  }
  const res = await ttsdFetch('/voice', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(buf) }, 60000);
  if (res) {
    const j = await res.json().catch(() => null);
    if (j) return NextResponse.json(j, { status: res.ok ? 200 : 400 });
  }
  const one = await voiceAdmin(['add', '-'], buf, 120000);
  try {
    return NextResponse.json(JSON.parse(one.stdout.toString('utf-8')), { status: one.code === 0 ? 200 : 400 });
  } catch {
    return NextResponse.json({ ok: false, error: (one.stderr || `voice_admin 失败 code=${one.code}`).slice(0, 300) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const u = new URL(req.url);
  const name = String(u.searchParams.get('name') || '').trim();
  if (!name) return NextResponse.json({ ok: false, error: '缺 name' }, { status: 400 });
  const res = await ttsdFetch('/voice?name=' + encodeURIComponent(name), { method: 'DELETE' }, 15000);
  if (res) {
    const j = await res.json().catch(() => null);
    if (j) return NextResponse.json(j, { status: res.ok ? 200 : 400 });
  }
  const one = await voiceAdmin(['del', name], undefined, 30000);
  try {
    return NextResponse.json(JSON.parse(one.stdout.toString('utf-8')), { status: one.code === 0 ? 200 : 400 });
  } catch {
    return NextResponse.json({ ok: false, error: (one.stderr || `voice_admin 失败 code=${one.code}`).slice(0, 300) }, { status: 500 });
  }
}
