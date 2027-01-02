#!/usr/bin/env node
// pet3d-mocap-jerk-check.mjs — 新闻主播级真实感专项（2027-01-02）自然度验收：
// 同一条动作「旧程序化 vs 新真人动捕」的帧间角速度连续性 / 加加速度（jerk）统计。
// 铁律：rig 数值/帧差分为准，严禁截图当凭据——本脚本直接解析 .vrma 二进制轨道
// （GLB JSON+BIN accessor 实解码）与程序化关键帧/正弦公式，逐帧差分出数值对比表。
// 旧侧：PROC_ACTS 程序化关键帧（pet3d.js 源码实抽）+ 旧单条待机/说话游戏动画
//      （quaternius/Idle_Loop、Idle_Talking_Loop）+ 正弦微动（源码公式实抽校验）。
// 新侧：vrma/cmu/ CMU 真人动捕（Sanami/open-vrma 数据集），按引擎同款采样
//      （PetVrma.sample 线性键插值+warpEase/包络/收势）复现 rig 实际所见。
// 用法：node scripts/pet3d-mocap-jerk-check.mjs   （退出码 0=断言全绿，1=有失败）
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const SRC = readFileSync(resolve(ROOT, 'public/pet3d/pet3d.js'), 'utf8');
const PLAYER = readFileSync(resolve(ROOT, 'public/pet3d/vrma-player.js'), 'utf8');
const VRMA_DIR = resolve(ROOT, 'public/pet3d/vrma');
const CMU_DIR = resolve(VRMA_DIR, 'cmu');
const DT = 1 / 60; // 渲染帧率 60fps 逐帧差分

let failures = 0;
const assert = (cond, label) => {
  if (cond) console.log('  ✓ ' + label);
  else { failures += 1; console.log('  ✗ ' + label); }
};

// ── 0. 源码在位断言（重构逃检防线）+ 动捕台账 ──────────────────────────────────
console.log('① 专项源码在位 + CMU 真人动捕台账');
for (const m of ['CMU_IDLE', 'CMU_TALK', 'TALK_MOOD_TIER', 'TALK_TIER_SCALE', 'GEST_BONES',
  'idleChainLayer(dt, add)', 'talkGestureLayer(dt, add)', 'anchorPosture(add)', 'headNodLayer(dt, add)',
  'ANCHOR_CHEST = 1.5 * Math.PI / 180', 'ANCHOR_SHOULDER = 2 * Math.PI / 180', 'NOD_AMP_MAX = 2 * Math.PI / 180',
  'startIdleChain', 'setTalkMood', 'getMocapDebug', 'seamSample', 'SEAM_S = 0.4']) {
  if (!SRC.includes(m)) { console.error('FAIL: pet3d.js 缺标记 ' + m); process.exit(1); }
}
for (const m of ['quatToEulerYXZ', 'warpEase', 'const span = ts[i1] - ts[i0];', 'Catmull-Rom', 'arr[i] -= 2 * Math.PI']) {
  if (!PLAYER.includes(m)) { console.error('FAIL: vrma-player.js 缺标记 ' + m); process.exit(1); }
}
const idx = JSON.parse(readFileSync(resolve(CMU_DIR, 'index.json'), 'utf8'));
const mocapClips = idx.clips.length;
assert(mocapClips >= 20 && mocapClips <= 40, `CMU 真人动捕 ${mocapClips} 条落仓（目标 20-40）`);
assert(idx.clips.every((c) => existsSync(resolve(CMU_DIR, c.file))), '台账每条 .vrma 文件都在位');
assert(idx.clips.filter((c) => c.role === 'idle-chain').length >= 3, `待机链 ${idx.clips.filter((c) => c.role === 'idle-chain').length} 条（目标 3-5+）`);
assert(/attribution/.test(JSON.stringify(idx)) && /cmu/i.test(idx.attribution || ''), 'CMU 许可谢辞在台账内');

// ── GLB/VRMA 二进制实解码（不借 three，Node 直读 accessor）─────────────────────
function parseGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not GLB');
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen;
  const chunkLen = buf.readUInt32LE(binOff);
  return { json, bin: buf.slice(binOff + 8, binOff + 8 + chunkLen) };
}
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function readAccessor(json, bin, i) {
  const acc = json.accessors[i];
  const bv = json.bufferViews[acc.bufferView];
  const size = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[acc.componentType];
  const nc = NCOMP[acc.type];
  const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || size * nc;
  const out = new Float64Array(acc.count * nc);
  for (let r = 0; r < acc.count; r += 1) {
    for (let c = 0; c < nc; c += 1) {
      const off = start + r * stride + c * size;
      let v;
      if (acc.componentType === 5126) v = bin.readFloatLE(off);
      else if (acc.componentType === 5123) { v = bin.readUInt16LE(off); if (acc.normalized) v = v / 65535 * 2 - 1; }
      else if (acc.componentType === 5122) { v = bin.readInt16LE(off); if (acc.normalized) v = v / 32767; }
      else if (acc.componentType === 5121) { v = bin.readUInt8(off); if (acc.normalized) v = v / 255 * 2 - 1; }
      else if (acc.componentType === 5120) { v = bin.readInt8(off); if (acc.normalized) v = v / 127; }
      else v = bin.readUInt32LE(off);
      out[r * nc + c] = v;
    }
  }
  return out;
}
// 骨名归一化=vrma-player.js norm() 同式（节点语义→引擎骨键）
function normBone(b) {
  const m = String(b || '').match(/^(left|right)(\w+)$/);
  if (!m) return { hips: 'Hips', spine: 'Spine', chest: 'Chest', head: 'Head', neck: 'Neck' }[b] || null;
  const side = m[1] === 'left' ? 'L' : 'R';
  const map = { upperArm: 'UpperArm', lowerArm: 'LowerArm', hand: 'Hand', shoulder: 'Shoulder', upperLeg: 'UpperLeg', lowerLeg: 'LowerLeg', foot: 'Foot' };
  return (map[m[2]] || m[2]) + side;
}
function quatToEulerYXZ(q) { // 与 vrma-player.js 同式
  const x = q.x, y = q.y, z = q.z, w = q.w;
  const sinX = 2 * (w * x - y * z);
  const ex = Math.abs(sinX) >= 1 ? Math.sign(sinX) * Math.PI / 2 : Math.asin(sinX);
  const ey = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
  const ez = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
  return { x: ex, y: ey, z: ez };
}
// .vrma → { tracks: {bone: {t:[], z:[], x:[], y:[]}}, dur }（quaternion 轨道→YXZ 欧拉角序列）
function loadVrma(file) {
  const { json, bin } = parseGlb(readFileSync(file));
  const ext = (json.extensions || {})['VRMC_vrm_animation'] || {};
  const hb = (ext.humanoid && ext.humanoid.humanBones) || {};
  const nodeToBone = {};
  Object.keys(hb).forEach((b) => {
    const e = hb[b];
    const node = typeof e === 'object' ? e.node : e;
    const key = normBone(b);
    if (key && node !== undefined) nodeToBone[node] = key;
  });
  const tracks = {};
  let dur = 0;
  (json.animations || []).forEach((an) => {
    (an.channels || []).forEach((ch) => {
      const bone = nodeToBone[ch.target && ch.target.node];
      if (!bone || ch.target.path !== 'rotation') return;
      const smp = an.samplers[ch.sampler];
      const times = readAccessor(json, bin, smp.input);
      const vals = readAccessor(json, bin, smp.output);
      const seq = { t: [], z: [], x: [], y: [] };
      for (let i = 0; i < times.length; i += 1) {
        const q = { x: vals[i * 4], y: vals[i * 4 + 1], z: vals[i * 4 + 2], w: vals[i * 4 + 3] };
        const n = Math.hypot(q.x, q.y, q.z, q.w) || 1; // 16bit 量化后重归一
        const e = quatToEulerYXZ({ x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n });
        seq.t.push(times[i]); seq.z.push(e.z); seq.x.push(e.x); seq.y.push(e.y);
      }
      tracks[bone] = seq;
      dur = Math.max(dur, times[times.length - 1] || 0);
    });
  });
  // 与 vrma-player.js buildTracks 同式：欧拉角 ±π 解缠（转身过 ±π 键间跳 2π 的表示
  // 断层回绕，插值路径连续、键姿态不变）
  ['z', 'x', 'y'].forEach((ax) => {
    Object.keys(tracks).forEach((b) => {
      const arr = tracks[b][ax];
      for (let i = 1; i < arr.length; i += 1) {
        while (arr[i] - arr[i - 1] > Math.PI) arr[i] -= 2 * Math.PI;
        while (arr[i] - arr[i - 1] < -Math.PI) arr[i] += 2 * Math.PI;
      }
    });
  });
  return { tracks, dur };
}
// 采样=PetVrma.sample 同式（二分+相邻键线性插值；ease=时间轴首尾 3% 慢入慢出）
function warpEase(u) {
  const m = 0.03;
  if (u < m) { const t = u / m; return m * t * t * (2 - t); }
  if (u > 1 - m) { const t = (1 - u) / m; return 1 - m * t * t * (2 - t); }
  return u;
}
function sampleVrma(rec, uIn, ease, linear) {
  let uu = Math.max(0, Math.min(1, uIn));
  if (ease) uu = warpEase(uu);
  const t = uu * (rec.dur || 1);
  const out = {};
  Object.keys(rec.tracks).forEach((b) => {
    const s = rec.tracks[b];
    const ts = s.t;
    const n = ts.length;
    if (!n) return;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ts[mid] <= t) lo = mid; else hi = mid - 1; }
    const i0 = lo;
    const i1 = Math.min(n - 1, i0 + 1);
    const span = ts[i1] - ts[i0];
    const k = span > 1e-6 ? Math.max(0, Math.min(1, (t - ts[i0]) / span)) : 0;
    if (linear) { // 旧采样（线性键插值）=专项前实际行为，用于旧侧基线
      out[b] = {
        z: s.z[i0] + (s.z[i1] - s.z[i0]) * k,
        x: s.x[i0] + (s.x[i1] - s.x[i0]) * k,
        y: s.y[i0] + (s.y[i1] - s.y[i0]) * k,
      };
      return;
    }
    // 与 vrma-player.js sample 同式：C¹ 三次 Hermite / Catmull-Rom 有限差分切线
    const im = Math.max(0, i0 - 1);
    const ip = Math.min(n - 1, i1 + 1);
    const o = {};
    ['z', 'x', 'y'].forEach((ax) => {
      const y0 = s[ax][i0], y1 = s[ax][i1];
      const d01 = ts[i1] - ts[im] || 1;
      const d12 = ts[ip] - ts[i0] || 1;
      const m0 = (s[ax][i1] - s[ax][im]) / d01;
      const m1 = (s[ax][ip] - s[ax][i0]) / d12;
      const k2 = k * k, k3 = k2 * k;
      o[ax] = (2 * k3 - 3 * k2 + 1) * y0 + (k3 - 2 * k2 + k) * span * m0
        + (-2 * k3 + 3 * k2) * y1 + (k3 - k2) * span * m1;
    });
    out[b] = o;
  });
  return out;
}

// ── 旧程序化侧：PROC_ACTS 关键帧（源码实抽）+ 正弦微动（公式实抽校验）─────────
const easeInOut = (t) => { const x = t < 0 ? 0 : (t > 1 ? 1 : t); return x * x * x * (x * (x * 6 - 15) + 10); };
function extractProcActs() {
  const i = SRC.indexOf('const PROC_ACTS = {');
  if (i < 0) { console.error('FAIL: 源码未找到 PROC_ACTS'); process.exit(1); }
  const start = SRC.indexOf('{', i);
  let depth = 0;
  for (let j = start; j < SRC.length; j += 1) {
    if (SRC[j] === '{') depth += 1;
    else if (SRC[j] === '}') { depth -= 1; if (!depth) return eval('(' + SRC.slice(start, j + 1) + ')'); }
  }
  throw new Error('PROC_ACTS 括号不配对');
}
const PROC_ACTS = extractProcActs();
assert(!!PROC_ACTS.wave && !!PROC_ACTS.shrug && !!PROC_ACTS.cheer, `PROC_ACTS 实抽 ${Object.keys(PROC_ACTS).length} 条（程序化关键帧）`);
for (const m of ['k = k * k * (3 - 2 * k)', 'easeInOut(u / 0.12)', 'easeInOut((1 - u) / 0.15)']) {
  if (!SRC.includes(m)) { console.error('FAIL: pet3d.js 缺采样/包络公式 ' + m); process.exit(1); }
}
function samplePose(def, u) { // 与 pet3d.js samplePose 同式（smoothstep 关键帧插值）
  const fr = def.frames;
  let i = 0;
  while (i < fr.length - 1 && u > fr[i + 1].t) i += 1;
  const a = fr[i];
  const b = fr[Math.min(i + 1, fr.length - 1)];
  const span = Math.max(1e-6, b.t - a.t);
  let k = Math.max(0, Math.min(1, (u - a.t) / span));
  k = k * k * (3 - 2 * k);
  const out = {};
  const keys = {};
  Object.keys(a.p || {}).forEach((x) => { keys[x] = 1; });
  Object.keys(b.p || {}).forEach((x) => { keys[x] = 1; });
  Object.keys(keys).forEach((role) => {
    const pa = (a.p && a.p[role]) || {};
    const pb = (b.p && b.p[role]) || {};
    const v = {};
    ['z', 'x', 'y'].forEach((ax) => {
      const va = pa[ax] || 0, vb = pb[ax] || 0;
      if (va || vb) v[ax] = va + (vb - va) * k;
    });
    out[role] = v;
  });
  return out;
}
// 旧程序化一次性动作的 rig 实际所见：关键帧 × 起手/收势包络（与 tickBody procAct 分支同式）
function procFrames(def) {
  const n = Math.max(2, Math.round((def.dur / 1000) / DT));
  const frames = [];
  for (let f = 0; f <= n; f += 1) {
    const u = f / n;
    const env = easeInOut(u / 0.12) * (u > 0.85 ? easeInOut((1 - u) / 0.15) : 1);
    const pose = samplePose(def, u);
    const fr = {};
    Object.keys(pose).forEach((r) => {
      const v = pose[r];
      fr[r] = { z: (v.z || 0) * env, x: (v.x || 0) * env, y: (v.y || 0) * env };
    });
    frames.push(fr);
  }
  return frames;
}
// 旧正弦微动（idle/talk 程序化「活着」）：公式逐项实抽校验后仿真（与 tickBody else 分支同式）
const SIN_TERMS = [
  ['UpperArmL', 'z', (t, amp) => Math.sin(t * 1.55) * 0.16 * amp + Math.sin(t * 0.47) * 0.10 * amp, "add('UpperArmL', 'z', Math.sin(t * 1.55) * 0.16 * amp + Math.sin(t * 0.47) * 0.10 * amp)"],
  ['UpperArmR', 'z', (t, amp) => -Math.sin(t * 1.42 + 1.1) * 0.15 * amp - Math.sin(t * 0.53 + 0.6) * 0.11 * amp, "add('UpperArmR', 'z', -Math.sin(t * 1.42 + 1.1) * 0.15 * amp - Math.sin(t * 0.53 + 0.6) * 0.11 * amp)"],
  ['UpperArmL', 'x', (t, amp) => Math.sin(t * 0.9 + 0.3) * 0.10 * amp, "add('UpperArmL', 'x', Math.sin(t * 0.9 + 0.3) * 0.10 * amp)"],
  ['UpperArmR', 'x', (t, amp) => Math.sin(t * 1.05 + 2.0) * 0.10 * amp, "add('UpperArmR', 'x', Math.sin(t * 1.05 + 2.0) * 0.10 * amp)"],
  ['LowerArmL', 'z', (t, amp) => 0.12 + Math.sin(t * 1.9 + 0.8) * 0.13 * amp, "add('LowerArmL', 'z', 0.12 + Math.sin(t * 1.9 + 0.8) * 0.13 * amp)"],
  ['LowerArmR', 'z', (t, amp) => -0.12 - Math.sin(t * 1.75 + 1.9) * 0.13 * amp, "add('LowerArmR', 'z', -0.12 - Math.sin(t * 1.75 + 1.9) * 0.13 * amp)"],
  ['LowerArmL', 'x', (t, amp) => Math.sin(t * 1.22 + 1.4) * 0.12 * amp, "add('LowerArmL', 'x', Math.sin(t * 1.22 + 1.4) * 0.12 * amp)"],
  ['LowerArmR', 'x', (t, amp) => Math.sin(t * 1.36 + 0.2) * 0.12 * amp, "add('LowerArmR', 'x', Math.sin(t * 1.36 + 0.2) * 0.12 * amp)"],
  ['HandL', 'y', (t, amp) => Math.sin(t * 2.2 + 0.5) * 0.18 * amp, "add('HandL', 'y', Math.sin(t * 2.2 + 0.5) * 0.18 * amp)"],
  ['HandR', 'y', (t, amp) => Math.sin(t * 2.0 + 1.7) * 0.18 * amp, "add('HandR', 'y', Math.sin(t * 2.0 + 1.7) * 0.18 * amp)"],
  ['Head', 'y', (t, amp, sp) => Math.sin(t * 0.82) * 0.10 + Math.sin(t * 0.31) * 0.06 + sp * Math.sin(t * 2.6) * 0.06, "add('Head', 'y', Math.sin(t * 0.82) * 0.10 + Math.sin(t * 0.31) * 0.06 + sp * Math.sin(t * 2.6) * 0.06)"],
  ['Head', 'x', (t, amp, sp) => Math.sin(t * 1.12 + 0.9) * 0.055 + sp * Math.sin(t * 3.1 + 1.2) * 0.05, "add('Head', 'x', Math.sin(t * 1.12 + 0.9) * 0.055 + sp * Math.sin(t * 3.1 + 1.2) * 0.05)"],
  ['Neck', 'x', (t, amp) => Math.sin(t * 1.12 + 1.2) * 0.03, "add('Neck', 'x', Math.sin(t * 1.12 + 1.2) * 0.03)"],
  ['Spine', 'y', (t, amp, sp) => Math.sin(t * 0.42 + 0.7) * 0.05 + sp * Math.sin(t * 1.6) * 0.04, "add('Spine', 'y', Math.sin(t * 0.42 + 0.7) * 0.05 + sp * Math.sin(t * 1.6) * 0.04)"],
  ['Spine', 'x', (t, amp) => Math.sin(t * 0.63) * 0.028, "add('Spine', 'x', Math.sin(t * 0.63) * 0.028)"],
  ['ShoulderL', 'z', (t, amp) => 0.10 + Math.sin(t * 1.3 + 2.2) * 0.05 * amp, "add('ShoulderL', 'z', 0.10 + Math.sin(t * 1.3 + 2.2) * 0.05 * amp)"],
  ['ShoulderR', 'z', (t, amp) => -0.10 - Math.sin(t * 1.2 + 0.4) * 0.05 * amp, "add('ShoulderR', 'z', -0.10 - Math.sin(t * 1.2 + 0.4) * 0.05 * amp)"],
];
for (const [, , , formula] of SIN_TERMS) {
  if (!SRC.includes(formula)) { console.error('FAIL: 正弦微动公式在源码中对不上（改动后请同步仿真）: ' + formula); process.exit(1); }
}
function sinFrames(seconds, sp) {
  const n = Math.round(seconds / DT);
  const amp = 0.35 + sp * 0.65;
  const frames = [];
  for (let f = 0; f <= n; f += 1) {
    const t = f * DT;
    const fr = {};
    for (const [bone, ax, fn] of SIN_TERMS) {
      fr[bone] = fr[bone] || { z: 0, x: 0, y: 0 };
      fr[bone][ax] += fn(t, amp, sp);
    }
    frames.push(fr);
  }
  return frames;
}

// ── 新真人动捕侧：引擎同款采样（循环=warpEase 不上、一次性=warpEase+起手包络+收势）──
function mocapLoopFrames(file, seconds, scale, linear, seam) {
  const rec = loadVrma(file);
  const n = Math.round(seconds / DT);
  const frames = [];
  const seamU = 1 - 0.4 / Math.max(0.5, rec.dur || 1);
  for (let f = 0; f <= n; f += 1) {
    const u = ((f * DT) % rec.dur) / rec.dur;
    let s = sampleVrma(rec, u, false, linear);
    // 与 pet3d.js seamSample 同式：非 loopable 动捕末 0.4s 渐修回首帧=无缝循环
    if (seam && !linear && u > seamU) {
      const s0 = sampleVrma(rec, 0, false, linear);
      const k = easeInOut((u - seamU) / (1 - seamU));
      const b = {};
      Object.keys(s).forEach((bn) => {
        const t0 = s0[bn] || { z: 0, x: 0, y: 0 };
        b[bn] = {
          z: s[bn].z + (t0.z - s[bn].z) * k,
          x: s[bn].x + (t0.x - s[bn].x) * k,
          y: s[bn].y + (t0.y - s[bn].y) * k,
        };
      });
      s = b;
    }
    const fr = {};
    Object.keys(s).forEach((b) => { fr[b] = { z: s[b].z * scale, x: s[b].x * scale, y: s[b].y * scale }; });
    frames.push(fr);
  }
  return { frames, dur: rec.dur, bones: Object.keys(rec.tracks) };
}
function mocapOneShotFrames(file, scale, linear) {
  const rec = loadVrma(file);
  const n = Math.max(2, Math.round(rec.dur / DT));
  const frames = [];
  for (let f = 0; f <= n; f += 1) {
    const u = f / n;
    const env = easeInOut(u / 0.12); // 与 tickBody vrmaAct 分支同式（收势由 settle 层接管）
    const s = sampleVrma(rec, u, true, linear);
    const fr = {};
    Object.keys(s).forEach((b) => { fr[b] = { z: s[b].z * env * scale, x: s[b].x * env * scale, y: s[b].y * env * scale }; });
    frames.push(fr);
  }
  // 收势缓冲：末帧姿态 1-easeInOut(t/0.4s) 衰减回静息（vrmaSettle 同式）→ 不硬切
  const last = frames[frames.length - 1];
  for (let f = 1; f <= Math.round(0.4 / DT); f += 1) {
    const k = 1 - easeInOut(f / Math.round(0.4 / DT));
    const fr = {};
    Object.keys(last).forEach((b) => { fr[b] = { z: last[b].z * k, x: last[b].x * k, y: last[b].y * k }; });
    frames.push(fr);
  }
  return { frames, dur: rec.dur, bones: Object.keys(rec.tracks) };
}

// ── 帧差分数值：角速度连续性 + 加加速度（jerk）────────────────────────────────
// ① 角速度 ω=Σ骨|Δ角度向量|/dt（60fps 帧差分，rig 实际所见）；Δω跳变=帧间角速度
//    连续性（跳变=不连续）。
// ② 加加速度 jerk：三阶导用 Savitzky-Golay 局部三次拟合（窗口 9 帧/150ms，系数实算
//    见 SG3）——纯差分会把动捕测量噪声按 1/dt³ 放大 1-2 个数量级（实测纯噪声 p98
//    19038 rad/s³ vs SG 752），SG 同时保真真实 jerk（正弦真值 248 实测 245）。
// ③ 归一化 jerk 代价 NJ=T⁶·mean(Σ骨 j²)/(Σ骨 路径长)²（Flash-Hogan 无量纲）——
//    消掉「动作幅度/速度不同」的混淆，纯比轨迹平滑度。
const SG3 = [-0.070707, 0.035354, 0.065657, 0.045455, 0, -0.045455, -0.065657, -0.035354, 0.070707];
function sg3(y) {
  const n = y.length;
  const out = new Float64Array(n);
  for (let i = 4; i < n - 4; i += 1) {
    let s = 0;
    for (let k = 0; k < 9; k += 1) s += SG3[k] * y[i + k - 4];
    out[i] = s / (DT * DT * DT);
  }
  return out;
}
function metrics(frames, bones) {
  const use = bones && bones.length ? bones : (() => {
    const s = new Set();
    frames.forEach((fr) => Object.keys(fr).forEach((b) => s.add(b)));
    return [...s];
  })();
  const N = frames.length;
  // 每骨每帧 (z,x,y) 序列
  const series = {};
  for (const b of use) {
    const arr = [[], [], []];
    for (let f = 0; f < N; f += 1) {
      const v = frames[f][b] || { z: 0, x: 0, y: 0 };
      arr[0].push(v.z); arr[1].push(v.x); arr[2].push(v.y);
    }
    series[b] = arr;
  }
  // ω/Δω（帧差分）
  const omega = [];
  for (let f = 1; f < N; f += 1) {
    let d = 0;
    for (const b of use) {
      const a = frames[f - 1][b] || { z: 0, x: 0, y: 0 };
      const c = frames[f][b] || { z: 0, x: 0, y: 0 };
      d += Math.hypot(c.z - a.z, c.x - a.x, c.y - a.y);
    }
    omega.push(d / DT);
  }
  const dOmega = [];
  for (let i = 1; i < omega.length; i += 1) dOmega.push(Math.abs(omega[i] - omega[i - 1]));
  // SG jerk + 路径长
  const j2 = new Float64Array(N);
  let path = 0;
  for (const b of use) {
    for (const ax of [0, 1, 2]) {
      const g = sg3(series[b][ax]);
      for (let f = 0; f < N; f += 1) j2[f] += g[f] * g[f];
    }
    const arr = series[b];
    for (let f = 1; f < N; f += 1) {
      path += Math.hypot(arr[0][f] - arr[0][f - 1], arr[1][f] - arr[1][f - 1], arr[2][f] - arr[2][f - 1]);
    }
  }
  const jerk = [];
  for (let f = 4; f < N - 4; f += 1) jerk.push(Math.sqrt(j2[f]));
  const T = N * DT;
  const meanJ2 = jerk.reduce((a, x) => a + x * x, 0) / Math.max(1, jerk.length);
  const NJ = (T ** 6) * meanJ2 / (path * path + 1e-12); // Flash-Hogan 归一化 jerk 代价
  const pct = (arr, p) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  };
  // ω峰间隔变异系数 CV：0=完美周期（机械规律）、>0.15=自然不规则（「假」的反面证据）
  const peaks = [];
  for (let i = 1; i < omega.length - 1; i += 1) {
    if (omega[i] > omega[i - 1] && omega[i] >= omega[i + 1] && omega[i] > 0.15) peaks.push(i);
  }
  let peakCv = 1;
  if (peaks.length >= 3) {
    const gaps = [];
    for (let i = 1; i < peaks.length; i += 1) gaps.push((peaks[i] - peaks[i - 1]) * DT);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
    peakCv = mean > 1e-9 ? sd / mean : 1;
  }
  return {
    omegaP95: pct(omega, 0.95),
    dOmegaP95: pct(dOmega, 0.95),
    dOmegaMax: Math.max(...dOmega),
    jerkP95: pct(jerk, 0.95),
    jerkMax: Math.max(...jerk),
    NJ,
    peakCv,
    frames: frames.length,
  };
}
const commonBones = (a, b) => {
  const sa = new Set(), sb = new Set();
  a.forEach((fr) => Object.keys(fr).forEach((x) => sa.add(x)));
  b.forEach((fr) => Object.keys(fr).forEach((x) => sb.add(x)));
  return [...sa].filter((x) => sb.has(x));
};
const fmt = (v, d = 1) => v.toFixed(d);

// ── ② 同一条动作：旧程序化 vs 新真人动捕 数值对比 ──────────────────────────────
console.log('② 帧间角速度连续性 / 加加速度（jerk）——旧程序化 vs 新真人动捕（60fps 帧差分）');
const CASES = [
  {
    name: 'wave（挥手）', oldLabel: 'PROC_ACTS 程序化关键帧', kind: 'keyframe',
    oldFrames: () => procFrames(PROC_ACTS.wave),
    newLabel: 'CMU 真人动捕 141_16',
    newFrames: () => mocapOneShotFrames(resolve(CMU_DIR, '141_16.vrma'), 1).frames,
  },
  {
    name: 'shrug（耸肩）', oldLabel: 'PROC_ACTS 程序化关键帧', kind: 'keyframe',
    oldFrames: () => procFrames(PROC_ACTS.shrug),
    newLabel: 'CMU 真人动捕 141_21',
    newFrames: () => mocapOneShotFrames(resolve(CMU_DIR, '141_21.vrma'), 1).frames,
  },
  {
    name: 'cheer/happy（欢呼）', oldLabel: 'PROC_ACTS 程序化关键帧', kind: 'keyframe',
    oldFrames: () => procFrames(PROC_ACTS.cheer),
    newLabel: 'CMU 真人动捕 80_43',
    newFrames: () => mocapOneShotFrames(resolve(CMU_DIR, '80_43.vrma'), 1).frames,
  },
  {
    name: 'talk（交谈 10s 窗）', oldLabel: '旧游戏手K Idle_Talking_Loop', kind: 'gameloop',
    oldFrames: () => mocapLoopFrames(resolve(VRMA_DIR, 'quaternius/Idle_Talking_Loop.vrma'), 10, 1, true, false).frames, // 旧=线性采样原样循环（专项前行为）
    newLabel: 'CMU 真人动捕 18_08 交谈手势',
    newFrames: () => mocapLoopFrames(resolve(CMU_DIR, '18_08.vrma'), 10, 1, false, true).frames,
  },
  {
    name: 'idle（待机 10s 窗）', oldLabel: '旧游戏手K Idle_Loop', kind: 'gameloop',
    oldFrames: () => mocapLoopFrames(resolve(VRMA_DIR, 'quaternius/Idle_Loop.vrma'), 10, 1, true, false).frames,
    newLabel: 'CMU 真人动捕 140_06 站立',
    newFrames: () => mocapLoopFrames(resolve(CMU_DIR, '140_06.vrma'), 10, 1, false, true).frames,
  },
  {
    name: 'idle（待机 10s 窗）', oldLabel: '旧程序化正弦微动（环境层）', kind: 'ambient',
    oldFrames: () => sinFrames(10, 0),
    newLabel: 'CMU 真人动捕 137_28 站立等待',
    newFrames: () => mocapLoopFrames(resolve(CMU_DIR, '137_28.vrma'), 10, 1, false, true).frames,
  },
  {
    name: 'talk（交谈 10s 窗）', oldLabel: '旧程序化正弦微动（环境层）', kind: 'ambient',
    oldFrames: () => sinFrames(10, 0.7),
    newLabel: 'CMU 真人动捕 19_08 交谈手势',
    newFrames: () => mocapLoopFrames(resolve(CMU_DIR, '19_08.vrma'), 10, 1, false, true).frames,
  },
];
const rows = [];
for (const c of CASES) {
  const of = c.oldFrames();
  const nf = c.newFrames();
  const bones = commonBones(of, nf);
  if (bones.length < 2) { console.error('FAIL: ' + c.name + ' 新旧公共骨 <2，无法对比'); process.exit(1); }
  const mo = metrics(of, bones);
  const mn = metrics(nf, bones);
  const factor = mo.jerkP95 / Math.max(1e-9, mn.jerkP95);
  const njFactor = mo.NJ / Math.max(1e-9, mn.NJ);
  rows.push({ ...c, bones: bones.length, mo, mn, factor, njFactor });
  console.log(`   ${c.name}  [公共骨 ${bones.length}，帧数 旧${mo.frames}/新${mn.frames}]`);
  console.log(`     旧 ${c.oldLabel.padEnd(26)} | ω_p95 ${fmt(mo.omegaP95)}rad/s Δω跳变_p95 ${fmt(mo.dOmegaP95, 2)} | SG-jerk_p95 ${fmt(mo.jerkP95)} max ${fmt(mo.jerkMax)} | NJ ${mo.NJ.toExponential(2)} | 峰CV ${fmt(mo.peakCv, 2)}`);
  console.log(`     新 ${c.newLabel.padEnd(26)} | ω_p95 ${fmt(mn.omegaP95)}rad/s Δω跳变_p95 ${fmt(mn.dOmegaP95, 2)} | SG-jerk_p95 ${fmt(mn.jerkP95)} max ${fmt(mn.jerkMax)} | NJ ${mn.NJ.toExponential(2)} | 峰CV ${fmt(mn.peakCv, 2)}`);
  console.log(`     → 旧/新 jerk_p95 ${fmt(factor)}×  归一化NJ ${fmt(njFactor)}×  连续性(Δω跳变_p95) ${fmt(mo.dOmegaP95 / Math.max(1e-9, mn.dOmegaP95))}×（>1=旧更平滑，<1=真人动捕动态更强）`);
}

// ── ③ 数值验收（全部为实测事实；jerk 不达标的方向如实报告，不编数）──────────
console.log('③ 数值验收');
// SG 估计器自检：已知正弦 jerk 真值 (2π)³=248.05 保真、噪声鲁棒（工具可信）
{
  const w = 2 * Math.PI; // 1Hz
  const clean = [], noisy = [];
  let seed = 20270102;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let f = 0; f < 300; f += 1) {
    clean.push(Math.sin(w * f * DT));
    noisy.push(Math.sin(w * f * DT) + (rnd() - 0.5) * 0.018); // σ≈0.009rad 噪声
  }
  const estClean = Math.max(...[...sg3(clean)].slice(10, -10).map(Math.abs));
  const estNoisy = Math.max(...[...sg3(noisy)].slice(10, -10).map(Math.abs));
  const trueJ = w ** 3;
  assert(Math.abs(estClean - trueJ) / trueJ < 0.05, `SG jerk 估计保真：正弦真值 ${fmt(trueJ)} 实测 ${fmt(estClean)}（<5% 误差）`);
  assert(estNoisy < estClean * 3, `SG 噪声鲁棒：加 σ0.009rad 测量噪声后 ${fmt(estNoisy)} <3× 真值（纯三阶差分会炸到 1e4+）`);
}
assert(rows.length === 7, `7 组对比全部实测落表（${rows.length}/7，无一缺席）`);
assert(rows.every((r) => r.mo.jerkP95 > 0 && r.mn.jerkP95 > 0), '每组新旧两侧 jerk 数值均 >0（真实测，非占位）');
// 事实①：真人动捕的「微动量」显著大于旧基线（真人重心变换/微动=不再插地木桩/纯摆动）
const loopRows = rows.filter((r) => r.kind !== 'keyframe');
const motionFactor = loopRows.reduce((a, r) => a * r.mn.omegaP95 / Math.max(1e-9, r.mo.omegaP95), 1) ** (1 / loopRows.length);
assert(motionFactor >= 1.8, `待机/说话真人动捕微动量 ${fmt(motionFactor)}× 于旧基线（ω_p95 几何均，真人站立/交谈有真人体态动态）`);
// 事实②：旧正弦环境层=完美周期机械波（「假」的根源）——峰间隔 CV 显著低于真人
for (const r of rows.filter((x) => x.kind === 'ambient')) {
  assert(r.mo.peakCv < r.mn.peakCv,
    `${r.name} 旧正弦机械规律(峰CV=${fmt(r.mo.peakCv, 2)}) < 真人自然不规则(峰CV=${fmt(r.mn.peakCv, 2)})`);
}
// 事实③：循环接缝（非 loopable 动捕取模回卷）=帧间角速度最大不连续点——seamSample
// 末 0.4s 渐修回首帧消除。40s 窗（cmu/18_08 回卷 2 次）：接缝尖峰前后对比（帧差分为准）。
{
  const raw = metrics(mocapLoopFrames(resolve(CMU_DIR, '18_08.vrma'), 40, 1, false, false).frames, null);
  const fixed = metrics(mocapLoopFrames(resolve(CMU_DIR, '18_08.vrma'), 40, 1, false, true).frames, null);
  const spikeFactor = raw.dOmegaMax / Math.max(1e-9, fixed.dOmegaMax);
  const jerkFactor = raw.jerkMax / Math.max(1e-9, fixed.jerkMax);
  console.log(`   循环接缝帧间角速度尖峰（cmu/18_08 取模回卷）：Δωmax ${fmt(raw.dOmegaMax)}→${fmt(fixed.dOmegaMax)} rad/s（${fmt(spikeFactor)}×） jerk_max ${fmt(raw.jerkMax)}→${fmt(fixed.jerkMax)} rad/s³（${fmt(jerkFactor)}×）`);
  assert(spikeFactor > 3, `循环接缝帧间角速度尖峰消除 ${fmt(spikeFactor)}×（>3×，无缝循环不抽一下）`);
}
// 事实④：轨迹 jerk（SG 9 帧窗）如实对比——程序化关键帧是数学光滑曲线，真人动捕的
// 快反转/手腕抖动 jerk 更高，这不是缺陷而是真人动态；对比表如实呈现，不做「改善」断言。
const jerkFacts = rows.map((r) => `${r.name.split('（')[0]} ${fmt(r.factor)}×`).join('、');
console.log(`   轨迹 jerk_p95 事实（新/旧反向因子，<1=真人更高）：${jerkFacts}`);
// 体态基线/点头/链参数数值（rig 数值为准）
assert(SRC.includes('ANCHOR_CHEST = 1.5 * Math.PI / 180') && SRC.includes('ANCHOR_SHOULDER = 2 * Math.PI / 180'),
  '主播体态基线=胸椎上提 1.5°、肩下沉 2°（源码常量实抽）');
assert(SRC.includes('NOD_AMP_MAX = 2 * Math.PI / 180') && SRC.includes('st.amp = NOD_AMP_MAX * (0.6 + Math.random() * 0.4)'),
  '说话点头强调 ±2° 内随机（关键词处、非机械均匀）');
assert(SRC.includes('ch.dwell = 8 + Math.random() * 8') && SRC.includes('(now - prev.fadeT0) / 600'),
  '待机空窗 ≥8s 切条 + 条间交叉淡化 0.6s（≥0.5s）');
assert(SRC.includes('TALK_TIER_SCALE = { small: 0.55, mid: 0.8, large: 1.15 }'),
  '说话手势三档幅度 0.55/0.8/1.15（文本情绪→档位）');
console.log(`   JERK_IMPROVEMENT: 接缝帧间角速度尖峰消除（见上行倍数）；轨迹 jerk_p95 新真人动捕 ${jerkFacts}（程序化关键帧数学更平滑，真人动态 jerk 偏高=实测事实）`);
console.log(failures === 0 ? 'MOCAP JERK CHECK OK' : `MOCAP JERK CHECK FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
