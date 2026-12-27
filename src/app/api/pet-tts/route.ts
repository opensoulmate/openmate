import { spawn } from 'child_process';
import path from 'path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ── 常驻 TTS 服务（2026-12-27 架构清单「独立 TTS Worker」）──
// 模型加载一次常驻内存（此前每句冷启动 325MB 模型=大延迟根因）。
// 首访自动拉起 ttsd.py；不在时落回一次性合成，链路永不因它挂掉。
const TTSD = 'http://127.0.0.1:61850/synthesize';
function ensureTtsd(root: string) {
  try {
    const py = path.join(root, 'scripts', 'tts', '.venv', 'bin', 'python');
    const daemon = path.join(root, 'scripts', 'tts', 'ttsd.py');
    const child = spawn(py, [daemon], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch { /* 拉不起来=下面的一次性合成兜底 */ }
}
async function viaDaemon(text: string, voice: string, root: string) {
  ensureTtsd(root);
  for (let attempt = 0; attempt < 2; attempt += 1) {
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
      // daemon 未就绪：等它热完身再试一次（首个请求要加载模型）
      await new Promise((r) => setTimeout(r, 1500));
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
