// ttsd-client.ts — 常驻 TTS 服务访问单点（2027-01-02 Pocket 音色库）：
// pet-tts/route.ts 与 voices/voice/preview 三路由共用「查活再生 + daemon 调用 +
// voice_admin.py 一次性兜底」，禁各拷一份（改一处漏一处）。全线本地 127.0.0.1 零外发。
import { spawn } from 'child_process';
import path from 'path';

export const TTSD_BASE = 'http://127.0.0.1:61850';

// in-flight 去重（2027-01-01 审查 P2-3）：并发请求撞上同一次「不在→拉起」时共用同一个
// promise，不再一拥而上各 spawn 一个 ttsd（幽灵进程各付一次 torch import 抢核）。
let ttsdSpawnInFlight: Promise<void> | null = null;
export async function ensureTtsd(root: string) {
  // 查活再生（2026-12-28 根修）：此前每请求无脑 spawn 一个 ttsd.py——幽灵进程各付一次
  // torch import（~1s CPU）再退，合成被抢核=越跑越慢。活着就一个字不干。
  try {
    const probe = await fetch(`${TTSD_BASE}/health`, { signal: AbortSignal.timeout(400) });
    if (probe.ok) return;
  } catch { /* 不在=下面拉起 */ }
  if (!ttsdSpawnInFlight) {
    ttsdSpawnInFlight = (async () => {
      try {
        const py = path.join(root, 'scripts', 'tts', '.venv', 'bin', 'python');
        const daemon = path.join(root, 'scripts', 'tts', 'ttsd.py');
        const child = spawn(py, [daemon], { detached: true, stdio: 'ignore' });
        child.unref();
      } catch { /* 拉不起来=下面的一次性兜底 */ }
    })().finally(() => { ttsdSpawnInFlight = null; }); // 收摊后下一波才允许再拉
  }
  await ttsdSpawnInFlight;
}

/** daemon 调用（查活再生后 fetch）：不可达/异常=返回 null，调用方走一次性兜底。 */
export async function ttsdFetch(pathname: string, init?: RequestInit, timeoutMs = 30000): Promise<Response | null> {
  try {
    await ensureTtsd(process.cwd());
    return await fetch(TTSD_BASE + pathname, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return null;
  }
}

/** voice_admin.py 一次性兜底（daemon 不在时）：stdout=Buffer（preview 直出 wav）。 */
export function voiceAdmin(args: string[], input?: Buffer, timeoutMs = 60000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const root = process.cwd();
    const py = path.join(root, 'scripts', 'tts', '.venv', 'bin', 'python');
    const script = path.join(root, 'scripts', 'tts', 'voice_admin.py');
    const chunks: Buffer[] = [];
    let err = '';
    let child;
    try { child = spawn(py, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退 */ } resolve({ code: -1, stdout: Buffer.concat(chunks), stderr: 'voice_admin 超时' }); }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => { chunks.push(d); });
    child.stderr.on('data', (d: Buffer) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout: Buffer.concat(chunks), stderr: String(e) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout: Buffer.concat(chunks), stderr: err }); });
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}
