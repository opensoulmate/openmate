import { spawn } from 'child_process';
import path from 'path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ── 常驻 TTS 服务（2026-12-27 架构清单「独立 TTS Worker」）──
// 模型加载一次常驻内存（此前每句冷启动 325MB 模型=大延迟根因）。
// 首访自动拉起 ttsd.py；不在时落回一次性合成，链路永不因它挂掉。
const TTSD = 'http://127.0.0.1:61850/synthesize';
async function ensureTtsd(root: string) {
  // 查活再生（2026-12-28 根修）：此前每请求无脑 spawn 一个 ttsd.py——幽灵进程各付一次
  // torch import（~1s CPU）再退，合成被抢核=越跑越慢。活着就一个字不干。
  try {
    const probe = await fetch('http://127.0.0.1:61850/health', { signal: AbortSignal.timeout(400) });
    if (probe.ok) return;
  } catch { /* 不在=下面拉起 */ }
  try {
    const py = path.join(root, 'scripts', 'tts', '.venv', 'bin', 'python');
    const daemon = path.join(root, 'scripts', 'tts', 'ttsd.py');
    const child = spawn(py, [daemon], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch { /* 拉不起来=下面的一次性合成兜底 */ }
}
async function viaDaemon(text: string, voice: string, root: string) {
  await ensureTtsd(root);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(TTSD, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, voice }),
        signal: AbortSignal.timeout(30000),
      });
      const j = (await res.json()) as { ok: boolean; dataUrl?: string; error?: string };
      if (j && j.ok && j.dataUrl) return j;
      return null; // daemon 在但合成失败=不再打扰它，走一次性兜底
    } catch {
      // daemon 冷启=加载 melo 模型 6s+（2026-12-27 空响应根因：只试 1 次 1.5s=全放弃）：
      // 递增退避多试（1.5/4/6.5/9s≈21s 覆盖冷启）。
      await new Promise((r) => setTimeout(r, 1500 + attempt * 2500));
    }
  }
  return null;
}

// 桌宠语音合成（2026-12-27 用户令「桌宠=特色：按对话内容生成动作和语音」）：
// 服务端本地开源声线（scripts/tts/synth.py：MeloTTS/theresa 声线档→kokoro→espeak
// 四级），data URL 回渲染层（pet-life 驱动嘴型）。voice=声线档名（melo/shaonv/
// luoli/yujie/zhengtai/qingnian/dashu）。对话朗读与桌宠同走本链=一个声音
// （2026-12-27 用户令「语音要和对话中朗读的是一个」）。合成失败显式报错，
// 客户端兜底 speechSynthesis——不装哑巴也不假唱。
// WAV 分块拼接（2026-12-27 根修）：每块自带 RIFF 头=直拼只有首块能响。
// 首块留头但长度置 0xFFFFFFFF（流式未知长，播放器读到 EOF），后续块剥头裸 PCM。
async function oneShotSynth(text: string, voice: string, root: string): Promise<{ ok: boolean; dataUrl?: string } | null> {
  // 守护挂了=一次性合成兜底（与 POST 同款 spawn，禁哑巴）
  const { spawn } = await import('child_process');
  const pathMod = await import('path');
  const py = pathMod.join(root, 'scripts', 'tts', '.venv', 'bin', 'python');
  const script = pathMod.join(root, 'scripts', 'tts', 'synth.py');
  const args = voice ? [script, '--voice', voice] : [script];
  return new Promise((resolve) => {
    let stdout = ''; let child;
    try { child = spawn(py, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch { resolve(null); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退 */ } resolve(null); }, 30000);
    child.stdout.on('data', (d: Buffer) => { stdout += d; });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const s = stdout.trim();
      if (code === 0 && s.startsWith('data:audio')) resolve({ ok: true, dataUrl: s });
      else resolve(null);
    });
    child.stdin.write(text);
    child.stdin.end();
  });
}

function wavChunk(buf: Buffer, isFirst: boolean): Buffer {
  const idx = buf.indexOf('data', 30);
  if (idx < 0 || idx + 8 > buf.length) return buf;
  const payload = buf.subarray(idx + 8);
  if (!isFirst) return payload;
  const head = Buffer.from(buf.subarray(0, idx + 8));
  head.writeUInt32LE(0xffffffff, 4);
  head.writeUInt32LE(0xffffffff, idx + 4);
  return Buffer.concat([head, payload]);
}

// ── 流式合成（2026-12-27 用户令「说话延迟要彻底解决」）──
// 根因：整句全部合成完才回 dataUrl=用户干等整段。根修=分句流水：第一句合成完
// 立即灌流（<audio> 渐进播放），后续句子边播边合成——首音延迟从「整段」降到「一句」。
export async function GET(req: Request) {
  try {
    const u = new URL(req.url);
    const text = String(u.searchParams.get('text') || '').trim();
    const voice = String(u.searchParams.get('voice') || '').trim();
    if (!text) return new Response('空文本', { status: 400 });
    const root = process.cwd();
    // 流式直通（2026-12-29 首声提速主刀）：ttsd /synthesize/stream 首帧实测 68-118ms
    // 边合成边推，前端 WebAudio 逐块即播——「分段合成排队+播放器攒流」两层延迟全免。
    await ensureTtsd(root);
    try {
      const upstream = await fetch('http://127.0.0.1:61850/synthesize/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: voice || 'pocket' }),
        signal: AbortSignal.timeout(30000),
      });
      if (upstream.ok && upstream.body) {
        return new Response(upstream.body, {
          headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Tts-Stream': '1' },
        });
      }
    } catch { /* 流式端点不可用=走下方分段兜底（禁哑巴） */ }
    // ── 分段兜底（流式失败时的老路）──────────────────────────────────────
    // 方案二「分句流式改造」（2026-12-27 用户拍板）：句→短语级切分（标点+16 字双界），
    // 首块越短首音越快（melo ~1s/字）；全块并发开火按序回灌=无空档。
    const sentences = text.split(/(?<=[。！？!?；;\n])/).map((s) => s.trim()).filter(Boolean);
    const parts: string[] = [];
    for (const s of (sentences.length ? sentences : [text])) {
      const pieces = s.split(/(?<=[，,、：:…—])/).map((x) => x.trim()).filter(Boolean);
      let buf = '';
      for (const piece of pieces) {
        // 粒度 16→8 字（2026-12-28 实测「没感觉快」根修）：16 字会把两个自然短语
        // 并成一块=首字节等整句合成 2.3s；8 字=首块合成 ~1.1s 首字节直接减半。
        if (buf && (buf + piece).length > 8) { parts.push(buf); buf = piece; }
        else buf += piece;
      }
      if (buf) parts.push(buf);
    }
    while (parts.length > 1 && parts[0].length < 3) { parts[1] = parts[0] + parts[1]; parts.shift(); }
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // 全块统一 pocket（2026-12-28 切主）：方案1「首块 kokoro 快档先行」残留作废——
        // kokoro 每调用重载模型 ~5s=首字节反被拖到 6s；pocket 热态 1.2-2s/句+状态常驻缓存。
        // 首块 80ms 抢跑（2026-12-28 实测并发块在 daemon 合成锁上乱序=首块排队垫底=首字节
        // 3.6s）——抢跑保证首块先拿锁=首字节即首块合成时长；其余块按 80ms 级联开火按序回灌。
        type SynthResult = { ok: boolean; dataUrl?: string } | null;
        const jobs: Promise<SynthResult>[] = parts.map((s, i) => {
          const v = voice || 'pocket';
          const run = (): Promise<SynthResult> => viaDaemon(s, v, root).catch(() => null).then((j) => (j && j.ok) ? j : oneShotSynth(s, v, root).catch(() => null));
          return i === 0 ? run() : new Promise<SynthResult>((res) => setTimeout(() => run().then(res), 80 * i));
        });
        for (let i = 0; i < parts.length; i += 1) {
          try {
            const j = await jobs[i];
            if (j && j.ok && j.dataUrl) {
              const b64 = String(j.dataUrl).split(',')[1] || '';
              controller.enqueue(wavChunk(Buffer.from(b64, 'base64'), i === 0));
            } else {
              // 单句失败=跳过继续（禁整段哑巴）
            }
          } catch { /* 单句异常=继续后句 */ }
        }
        controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (e) {
    return new Response(String(e), { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const text = String((body && body.text) || '').trim();
    const voice = String((body && body.voice) || '').trim();
    if (!text) return NextResponse.json({ ok: false, error: '空文本' }, { status: 400 });
    const root = process.cwd();
    const daemonOut = await viaDaemon(text, voice, root);
    if (daemonOut) return NextResponse.json(daemonOut);
    const py = path.join(root, 'scripts', 'tts', '.venv', 'bin', 'python');
    const script = path.join(root, 'scripts', 'tts', 'synth.py');
    const args = voice ? [script, '--voice', voice] : [script];
    const out = await new Promise<{ ok: boolean; dataUrl?: string; error?: string }>((resolve) => {
      let stdout = '';
      let stderr = '';
      let child;
      try {
        child = spawn(py, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
        return;
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* 已退 */ }
        resolve({ ok: false, error: 'TTS 超时（30s）' });
      }, 30000);
      child.stdout.on('data', (d: Buffer) => { stdout += d; });
      child.stderr.on('data', (d: Buffer) => { stderr += d; });
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ ok: false, error: String(e) });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const s = stdout.trim();
        if (code === 0 && s.startsWith('data:audio')) resolve({ ok: true, dataUrl: s });
        else resolve({ ok: false, error: (stderr || `TTS 失败 code=${code}`).slice(0, 300) });
      });
      child.stdin.write(text);
      child.stdin.end();
    });
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
