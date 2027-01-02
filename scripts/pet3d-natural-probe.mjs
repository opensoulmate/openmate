#!/usr/bin/env node
// pet3d-natural-probe.mjs — 动作自然度专项 chromium 取证（2027-01-02）：
// 静态服 public/ + headless chromium(CDP) 实跑 public/pet3d/natural-probe.html——
// window.Pet3D.capture() 前后帧差分（待机基线 / 动作中段 / VRMA→idle 收势窗口）
// + getNaturalDebug() rig 数值轨迹。汇总 JSON → stdout，断言失败退出码 1。
// 用法：node scripts/pet3d-natural-probe.mjs   （依赖：/usr/sbin/chromium）
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve, extname, join, normalize } from 'node:path';

const ROOT = resolve(new URL('../public/', import.meta.url).pathname);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.vrm': 'application/octet-stream',
  '.glb': 'model/gltf-binary', '.vrma': 'application/octet-stream', '.css': 'text/css',
};

// ── 静态服（public/ 为根，harness 的 /pet3d/* 相对引用全部落位）──
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    const path = join(ROOT, rel);
    if (!path.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    const buf = await readFile(path);
    res.writeHead(200, { 'content-type': MIME[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const httpPort = server.address().port;
const probeUrl = `http://127.0.0.1:${httpPort}/pet3d/natural-probe.html`;
console.error('[probe] static server on', httpPort);

// ── headless chromium + CDP（与 scripts/probe_*.py 同款启动参数）──
const cdpPort = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn('/usr/sbin/chromium', [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, '--no-sandbox', '--disable-gpu',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars',
  '--window-size=380,600', 'about:blank',
], { stdio: 'ignore' });
const cleanup = () => { try { chrome.kill(); } catch { /* noop */ } try { server.close(); } catch { /* noop */ } };
process.on('exit', cleanup);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpSession() {
  // 轮询 /json 拿页面目标 WS（chromium 启动有秒级延迟）
  let wsUrl = null;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try {
      const tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const page = tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) wsUrl = page.webSocketDebuggerUrl;
    } catch { /* not ready */ }
    if (!wsUrl) await sleep(200);
  }
  if (!wsUrl) throw new Error('chromium CDP 未就绪');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WS 连接失败')); });
  let rid = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const call = (method, params = {}) => new Promise((res, rej) => {
    const id = ++rid;
    pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result || {})));
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error(method + ' 超时')); } }, 300000);
  });
  return { call, ws };
}

const { call } = await cdpSession();
await call('Page.enable');
await call('Runtime.enable');
await call('Page.navigate', { url: probeUrl });

// 轮询 harness 的 window.__probe（'pending' → JSON 结果）
let result = null;
const t0 = Date.now();
while (Date.now() - t0 < 300000) {
  const r = await call('Runtime.evaluate', {
    expression: 'typeof window.__probe === "string" ? window.__probe : JSON.stringify(window.__probe)',
    returnByValue: true,
  });
  const v = r.result && r.result.value;
  if (v && v !== 'pending') { try { result = JSON.parse(v); } catch { result = { raw: v }; } break; }
  await sleep(1000);
}
if (!result) { console.error('FAIL: 探针超时（window.__probe 未落）'); cleanup(); process.exit(1); }

console.log(JSON.stringify(result, null, 2));
const ok = result.ok === true;
console.error(ok ? 'NATURAL PROBE OK' : 'NATURAL PROBE FAIL');
cleanup();
process.exit(ok ? 0 : 1);
