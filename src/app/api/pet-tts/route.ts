import { spawn } from 'child_process';
import path from 'path';
import { NextResponse } from 'next/server';
import { TTSD_BASE, ensureTtsd } from './ttsd-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ── 常驻 TTS 服务（2026-12-27 架构清单「独立 TTS Worker」）──
// 模型加载一次常驻内存（此前每句冷启动 325MB 模型=大延迟根因）。
// 首访自动拉起 ttsd.py；不在时落回一次性合成，链路永不因它挂掉。
// 查活再生/拉起收敛 ttsd-client.ts 单点（2027-01-02 音色库：voices/voice/preview 同用）。
const TTSD = TTSD_BASE + '/synthesize';
// 情绪/韵律参数透传（2027-01-02 情绪进语音链）：mood=情绪元数据、prosody=合并语音参数
// （与上一路 prosody 字段合并，pet-mood.mergeVoiceParams 口径）——ttsd 收到即记日志并
// 按强度阈值裁好的参数应用（<0.3 rate/pitch=1 不动，只留 tail/停顿事件）。
function moodParams(body: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (body && body.mood) out.mood = body.mood;
  if (body && body.prosody) out.prosody = body.prosody;
  return out;
}
async function viaDaemon(text: string, voice: string, root: string, extra: Record<string, unknown> = {}) {
  await ensureTtsd(root);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(TTSD, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, voice, ...extra }),
        // 长句不掐断（P1-14/P1-15 配套）：30s 会杀掉整段长句合成（melo ~1s/字），放宽到 90s
        signal: AbortSignal.timeout(90000),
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
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退 */ } resolve(null); }, 90000); // 长句不掐断（P1-15 配套）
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
    // 情绪元数据（2027-01-02）：桌宠 say 队列信封 mood/prosody 随合成下行 ttsd
    const extra: Record<string, unknown> = {};
    try {
      const m = u.searchParams.get('mood');
      const p = u.searchParams.get('prosody');
      if (m && m !== 'null') extra.mood = JSON.parse(m);
      if (p && p !== 'null') extra.prosody = JSON.parse(p);
    } catch { /* 参数坏=照常合成（零破坏） */ }
    if (!text) return new Response('空文本', { status: 400 });
    const root = process.cwd();
    // 流式直通（2026-12-29 首声提速主刀）：ttsd /synthesize/stream 首帧实测 68-118ms
    // 边合成边推，前端 WebAudio 逐块即播——「分段合成排队+播放器攒流」两层延迟全免。
    await ensureTtsd(root);
    try {
      // 超时只约束首字节（2027-01-01 审查 P1-14 根修）：原 AbortSignal.timeout(30s) 连
      // body 一起掐——长句合成超 30s 整段断流。改：首字节限时（15s 覆盖冷启/排队），
      // body 转发逐块空闲超时（30s 无新块才判死）——合成多久就传多久，长句不再被掐。
      const headAbort = new AbortController();
      const headTimer = setTimeout(() => headAbort.abort(), 15000);
      let upstream: Response | null = null;
      try {
        upstream = await fetch('http://127.0.0.1:61850/synthesize/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice: voice || 'pocket', ...extra }),
          signal: headAbort.signal,
        });
      } finally {
        clearTimeout(headTimer);
      }
      if (upstream && upstream.ok && upstream.body) {
        const src = upstream.body;
        const IDLE_MS = 30000; // body 逐块空闲超时（无新块=上游卡死才断）
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const reader = src.getReader();
            try {
              for (;;) {
                let timer: ReturnType<typeof setTimeout> | null = null;
                const idleKill = new Promise<never>((_res, rej) => {
                  timer = setTimeout(() => rej(new Error('tts body idle timeout')), IDLE_MS);
                });
                let r;
                try {
                  r = await Promise.race([reader.read(), idleKill]);
                } finally {
                  if (timer) clearTimeout(timer);
                }
                if (r.done) break;
                controller.enqueue(r.value);
              }
              controller.close();
            } catch (e) {
              try { reader.cancel(); } catch { /* noop */ }
              try { controller.error(e); } catch { /* 已断开 */ }
            }
          },
          cancel(reason) { try { src.cancel(reason); } catch { /* noop */ } },
        });
        return new Response(stream, {
          headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'X-Tts-Stream': '1' },
        });
      }
    } catch { /* 流式端点不可用=走下方分段兜底（禁哑巴） */ }
    // ── 分段兜底（流式失败时的老路）──────────────────────────────────────
    // 2027-01-01 审查 P1-15 三连根修：①原每块 spawn/调 daemon=块块冷启动（一次性路径
    // 每块 325MB 模型加载）——改整段一次合成再切块回灌，只跑一次；②Content-Type 原标
    // audio/mpeg 实为 WAV=播放器按 MP3 解析——改 audio/wav；③jobs 原不随断开取消——
    // 监听 req.signal，断开即丢弃合成结果、不再回灌。
    const v = voice || 'pocket';
    const abort = req.signal;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let dropped = false;
        const onAbort = () => { dropped = true; };
        try { abort.addEventListener('abort', onAbort); } catch { /* 无 signal 支持=不拦 */ }
        try {
          const j = await viaDaemon(text, v, root, extra)
            .catch(() => null)
            .then((x) => (x && x.ok) ? x : oneShotSynth(text, v, root).catch(() => null));
          if (dropped || abort.aborted) { controller.close(); return; } // 断开=丢弃 jobs 结果
          if (j && j.ok && j.dataUrl) {
            const raw = Buffer.from(String(j.dataUrl).split(',')[1] || '', 'base64');
            const full = wavChunk(raw, true); // 首块带头（长度置未知），整段 WAV 切块回灌
            for (let o = 0; o < full.length; o += 32768) {
              if (dropped || abort.aborted) break; // 断开=剩余丢弃
              controller.enqueue(new Uint8Array(full.subarray(o, o + 32768)));
            }
          }
          controller.close();
        } catch (e) {
          try { controller.error(e); } catch { /* 已断开 */ }
        } finally {
          try { abort.removeEventListener('abort', onAbort); } catch { /* noop */ }
        }
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'audio/wav',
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
    const extra = moodParams(body as Record<string, unknown> | null); // mood/prosody 透传 ttsd
    if (!text) return NextResponse.json({ ok: false, error: '空文本' }, { status: 400 });
    const root = process.cwd();
    const daemonOut = await viaDaemon(text, voice, root, extra);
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
        resolve({ ok: false, error: 'TTS 超时（90s）' }); // 长句不掐断（P1-15 配套）
      }, 90000);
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
