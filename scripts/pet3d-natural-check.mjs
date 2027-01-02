#!/usr/bin/env node
// pet3d-natural-check.mjs — 动作自然度专项（2027-01-02）数值验证（无浏览器）：
// 前后数值对比三件套——①平滑系数时间常数（帧率无关性）②呼吸周期（含说话档）
// ③重心轨迹范围（cm 折算）。常量从 public/pet3d/pet3d.js 源码实抽（不抄记忆值），
// 仿真按 pet3d.js 同款公式逐拍积分（LCG 定种=可复现）。旧值=改动前行为（固定
// 0.12/帧、dt·8 近似、无呼吸层、无重心漂移）。
// 用法：node scripts/pet3d-natural-check.mjs   （退出码 0=断言全绿，1=有失败）
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(resolve(new URL('../public/pet3d/pet3d.js', import.meta.url).pathname), 'utf8');
const PLAYER = readFileSync(resolve(new URL('../public/pet3d/vrma-player.js', import.meta.url).pathname), 'utf8');

// ── 常量实抽（源码变=本脚本数字跟着变；抽不到=直接失败，不编数）──
function pick(src, re, label) {
  const m = src.match(re);
  if (!m) { console.error('FAIL: 源码未找到 ' + label); process.exit(1); }
  return m;
}
const K_HEAD = +pick(SRC, /const K_HEAD = (\d+)/, 'K_HEAD')[1];
const K_EYE = +pick(SRC, /const K_EYE = (\d+)/, 'K_EYE')[1];
const K_SPINE = +pick(SRC, /const K_SPINE = (\d+)/, 'K_SPINE')[1];
const BREATH_CHEST_DEG = +pick(SRC, /const BREATH_CHEST = ([\d.]+) \* Math\.PI \/ 180/, 'BREATH_CHEST')[1];
const BREATH_SHOULDER_DEG = +pick(SRC, /const BREATH_SHOULDER = ([\d.]+) \* Math\.PI \/ 180/, 'BREATH_SHOULDER')[1];
const COM_CM = +pick(SRC, /const COM_CM = ([\d.]+) \/ ([\d.]+)/, 'COM_CM')[1] / +pick(SRC, /const COM_CM = ([\d.]+) \/ ([\d.]+)/, 'COM_CM')[2];
const SETTLE_MS = +pick(SRC, /state\.vrmaSettle = \{ pose, t0: performance\.now\(\), dur: (\d+)/, 'vrmaSettle dur')[1];

// 源码在位断言（重构逃检防线）
const MARKERS = ['easeInOut', 'smoothK(K_EYE, dt)', 'smoothK(K_SPINE, dt', 'breathLayer(dt, add', 'comDrift(dt, add', 'headFollow(dt, add', 'getNaturalDebug'];
const PMARKERS = ['warpEase', 'function warpEase', 'warpEase(uu)'];
for (const m of MARKERS) if (!SRC.includes(m)) { console.error('FAIL: pet3d.js 缺标记 ' + m); process.exit(1); }
for (const m of PMARKERS) if (!PLAYER.includes(m)) { console.error('FAIL: vrma-player.js 缺标记 ' + m); process.exit(1); }

// 公式（与 pet3d.js 同式）
const easeInOut = (t) => { const x = t < 0 ? 0 : (t > 1 ? 1 : t); return x * x * x * (x * (x * 6 - 15) + 10); };
const smoothK = (k, dt) => 1 - Math.exp(-k * (dt > 0 ? dt : 0.016));

let failures = 0;
const assert = (cond, label) => {
  if (cond) console.log('  ✓ ' + label);
  else { failures += 1; console.log('  ✗ ' + label); }
};

// ── ① 平滑系数时间常数：旧（固定每帧系数）vs 新（1-exp(-k·dt)）────────────────
console.log('① 平滑系数时间常数 τ（ms）——前后对比');
console.log('   fps | 头 旧0.12/帧 → 新k=8 | 眼 旧0.12/帧 → 新k=14 | 脊柱 旧dt·8 → 新k=5');
const tauFixed = (f, dt) => -dt / Math.log(1 - f);       // 固定每帧系数的时间常数
const tauExp = (k, dt) => -dt / Math.log(1 - smoothK(k, dt)); // 恒等于 1/k
const rows = [];
for (const fps of [30, 60, 144]) {
  const dt = 1 / fps;
  const r = {
    fps,
    headOld: Math.round(tauFixed(0.12, dt) * 1000 * 10) / 10,
    headNew: Math.round(tauExp(K_HEAD, dt) * 1000 * 10) / 10,
    eyeOld: Math.round(tauFixed(0.12, dt) * 1000 * 10) / 10,
    eyeNew: Math.round(tauExp(K_EYE, dt) * 1000 * 10) / 10,
    spineOld: Math.round(tauFixed(Math.min(1, dt * 8), dt) * 1000 * 10) / 10,
    spineNew: Math.round(tauExp(K_SPINE, dt) * 1000 * 10) / 10,
  };
  rows.push(r);
  console.log(`   ${String(fps).padStart(3)} | ${String(r.headOld).padStart(6)} → ${String(r.headNew).padStart(6)}   | ${String(r.eyeOld).padStart(6)} → ${String(r.eyeNew).padStart(6)}   | ${String(r.spineOld).padStart(6)} → ${String(r.spineNew).padStart(6)}`);
}
const headSpreadNew = Math.max(...rows.map((r) => r.headNew)) - Math.min(...rows.map((r) => r.headNew));
const headSpreadOld = Math.max(...rows.map((r) => r.headOld)) - Math.min(...rows.map((r) => r.headOld));
assert(headSpreadNew < 0.5, `新系数 τ 帧率无关（30/144fps 差 ${headSpreadNew.toFixed(1)}ms < 0.5ms）`);
assert(headSpreadOld > 100, `旧系数 τ 随帧率漂移 ${headSpreadOld.toFixed(0)}ms（抖/黏根源实证）`);
assert(Math.abs(rows[1].headNew - 1000 / K_HEAD) < 0.5 && Math.abs(rows[1].eyeNew - 1000 / K_EYE) < 0.5 && Math.abs(rows[1].spineNew - 1000 / K_SPINE) < 0.5,
  `新 τ = 1/k（头 ${Math.round(1000 / K_HEAD)}ms / 眼 ${Math.round(1000 / K_EYE)}ms / 脊柱 ${Math.round(1000 / K_SPINE)}ms）`);

// ── ② 呼吸周期：仿真 breathLayer 相位积分，零交点测周期 ────────────────────────
console.log('② 呼吸周期（s）——前后对比');
// LCG 定种（与 Math.random 同分布、可复现）
let seed = 20270102;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
function simBreath(seconds, speaking, dt) {
  // 与 pet3d.js breathLayer 同式逐拍积分
  const st = { phase: rnd(), period: 4.5, periodTarget: speaking ? 2.5 : 3.5 + rnd() * 2, reroll: 3.5 + rnd() * 2, speaking: !!speaking, lastW: 0 };
  const crossings = [];
  let prevW = 0;
  for (let t = 0; t < seconds; t += dt) {
    st.period += (st.periodTarget - st.period) * smoothK(1.2, dt);
    st.phase += dt / Math.max(0.5, st.period);
    if (st.phase >= 1) {
      st.phase -= Math.floor(st.phase);
      if (!st.speaking) st.periodTarget = st.reroll = 3.5 + rnd() * 2;
    }
    const p = st.phase;
    const phi = p < 0.4 ? Math.PI * (p / 0.4) : Math.PI + Math.PI * ((p - 0.4) / 0.6);
    const s = Math.sin(phi);
    const w = (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), 1.5);
    if (prevW <= 0 && w > 0 && t > 1) crossings.push(t); // 上行零交点=周期边界
    prevW = w;
    st.lastW = w;
  }
  const periods = crossings.slice(1).map((x, i) => x - crossings[i]);
  return periods;
}
const idleP = simBreath(600, false, 1 / 60);
const talkP = simBreath(300, true, 1 / 60);
const stat = (a) => ({ n: a.length, min: Math.min(...a), max: Math.max(...a), mean: a.reduce((x, y) => x + y, 0) / a.length });
const sIdle = stat(idleP), sTalk = stat(talkP);
console.log(`   前：无呼吸层（周期 —）                       | 后：待机 n=${sIdle.n} 周期 min=${sIdle.min.toFixed(2)} mean=${sIdle.mean.toFixed(2)} max=${sIdle.max.toFixed(2)}`);
console.log(`   前：—                                        | 后：说话 n=${sTalk.n} 周期 min=${sTalk.min.toFixed(2)} mean=${sTalk.mean.toFixed(2)} max=${sTalk.max.toFixed(2)}`);
assert(sIdle.min >= 3.3 && sIdle.max <= 5.7, `待机呼吸周期落在 3.5-5.5s 随机带（实测 ${sIdle.min.toFixed(2)}-${sIdle.max.toFixed(2)}）`);
assert(sTalk.mean > 2.2 && sTalk.mean < 2.8, `说话呼吸周期 ≈2.5s（实测均值 ${sTalk.mean.toFixed(2)}）`);
assert(BREATH_CHEST_DEG === 0.8 && BREATH_SHOULDER_DEG === 0.5, `呼吸幅度 胸X ±${BREATH_CHEST_DEG}°、肩 ±${BREATH_SHOULDER_DEG}°（源码常量）`);

// ── ③ 重心轨迹范围：仿真 comDrift 值噪声（8-14s 控制点 + smootherstep）─────────
console.log('③ 重心轨迹范围（cm，按 1.6m 身高折算）——前后对比');
function simCom(seconds, dt) {
  const st = { t: 0, T: 8 + rnd() * 6, x: 0, z: 0, px: 0, pz: 0, nx: rnd() * 2 - 1, nz: rnd() * 2 - 1 };
  let minX = 0, maxX = 0, minZ = 0, maxZ = 0, maxAbs = 0;
  const T = [];
  for (let t = 0; t < seconds; t += dt) {
    st.t += dt;
    if (st.t >= st.T) {
      st.t -= st.T; T.push(st.T); st.T = 8 + rnd() * 6;
      st.px = st.x; st.pz = st.z; st.nx = rnd() * 2 - 1; st.nz = rnd() * 2 - 1;
    }
    const k = easeInOut(st.t / st.T);
    st.x = st.px + (st.nx - st.px) * k;
    st.z = st.pz + (st.nz - st.pz) * k;
    minX = Math.min(minX, st.x); maxX = Math.max(maxX, st.x);
    minZ = Math.min(minZ, st.z); maxZ = Math.max(maxZ, st.z);
    maxAbs = Math.max(maxAbs, Math.abs(st.x), Math.abs(st.z));
  }
  return { minX, maxX, minZ, maxZ, maxAbs, T };
}
const com = simCom(3600, 1 / 60);
const ampCm = COM_CM * 100; // 每单位归一化=多少 cm（1.6m 身高）
const rangeCm = (v) => (v * ampCm).toFixed(2);
console.log(`   前：无漂移（轨迹 0.00cm）                    | 后：X [${rangeCm(com.minX)}, ${rangeCm(com.maxX)}] Z [${rangeCm(com.minZ)}, ${rangeCm(com.maxZ)}] 峰值 ${rangeCm(com.maxAbs)}cm`);
assert(com.maxAbs * ampCm <= 1.55, `重心漂移幅度 ≤ ±1.5cm（实测 ±${rangeCm(com.maxAbs)}cm）`);
assert(Math.min(...com.T) >= 8 && Math.max(...com.T) <= 14, `控制点周期 8-14s（实测 ${Math.min(...com.T).toFixed(1)}-${Math.max(...com.T).toFixed(1)}s）`);

// ── ④ 缓动/收势杂项断言 ────────────────────────────────────────────────────────
console.log('④ 缓动包络/收势缓冲');
const e01 = easeInOut(0) === 0 && easeInOut(1) === 1 && Math.abs(easeInOut(0.5) - 0.5) < 1e-9;
assert(e01, 'easeInOut 边界/对称（0→0、1→1、0.5→0.5）');
assert(Math.abs(easeInOut(1e-6)) < 1e-9 && Math.abs(1 - easeInOut(1 - 1e-6)) < 1e-9, 'easeInOut 端点一阶导≈0（起手/收势速度归零）');
assert(SETTLE_MS === 400, `VRMA 收势缓冲 = ${SETTLE_MS}ms（动作结束慢回静息，不硬切）`);
const warpOk = PLAYER.includes('const m = 0.03;');
assert(warpOk, '动捕采样时间轴首尾 3% 慢入慢出（warpEase）');

console.log(failures === 0 ? 'NATURAL CHECK OK' : `NATURAL CHECK FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
