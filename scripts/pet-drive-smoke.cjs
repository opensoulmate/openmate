#!/usr/bin/env node
// pet-drive-smoke.cjs — 鲸伴差距四件套冒烟（2027-01-01）：
//   ① receipt 回执链：真实 BroadcastChannel 发事件 → 收到 received/completed/failed 回执
//     （带 id 用原 id；没带 id 宠物端生成）
//   ② capabilities 广播：通道上收能力声明，动作范围随模型能力（VRM 有表情/弹簧骨，生成款没有）
//   ③ 了解度公式不可刷分：同日重复操作不涨、日限生效、单日刷不满 100、跨日才涨
// 与浏览器同源：直接 require public/pet-drive.js（UMD 双出口），驱动方/宠物端都用真 BroadcastChannel。
// 跑法：node scripts/pet-drive-smoke.cjs   （退出码 0=全绿，1=有断言失败）
'use strict';

const assert = require('assert');
const PD = require('../public/pet-drive.js');

const CH = 'openmate-pet-sync-v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function ok(label) { passed += 1; console.log('  ✓ ' + label); }

async function testReceiptChain() {
  console.log('① receipt 回执链');
  const driver = new BroadcastChannel(CH);
  const pet = new BroadcastChannel(CH);
  const receipts = [];
  driver.onmessage = (e) => {
    const d = (e && e.data) || {};
    const ev = d.ev || d;
    if (ev && ev.t === 'receipt') receipts.push(ev);
  };
  const drive = PD.createDrive({
    send: (ev) => pet.postMessage({ ev, origin: 'pet' }),
    handlers: {
      act: async () => { await sleep(20); return { detail: { act: 'wave' } }; },
      say: async () => { await sleep(20); return { detail: { ms: 20 } }; },
      config: () => ({ detail: { applied: ['voice'] } }),
      model: () => ({ detail: { changed: true } }),
      boom: () => { throw new Error('exploded'); },
      bad: () => ({ ok: false, detail: { error: 'nope' } }),
    },
  });
  // 宠物端收信封 {ev, origin} 或裸事件（与 pet-lite 同口径）；origin 在信封上防自回环
  pet.onmessage = (e) => {
    const d = (e && e.data) || {};
    const ev = d.ev || d;
    if (d.origin && d.origin !== 'driver') return;
    drive.handle(ev);
  };

  // (a) 带 id：回执沿用原 id，received 先行、completed 收尾
  driver.postMessage({ ev: { t: 'act', act: 'wave', id: 'cmd-1' }, origin: 'driver' });
  await sleep(150);
  const a = receipts.filter((r) => r.id === 'cmd-1');
  assert.strictEqual(a.length, 2, '带 id 应收到 received+completed 两条回执，实收 ' + a.length);
  assert.strictEqual(a[0].state, 'received');
  assert.strictEqual(a[1].state, 'completed');
  assert.strictEqual(a[1].detail && a[1].detail.act, 'wave', 'completed 应带 detail');
  ok('带 id：received → completed（id 原样回）');

  // (b) 没带 id：宠物端生成，回执照样到
  receipts.length = 0;
  driver.postMessage({ ev: { t: 'say', text: '你好' }, origin: 'driver' });
  await sleep(150);
  assert.strictEqual(receipts.length, 2, '没带 id 也应收到两条回执');
  assert.ok(receipts[0].id && String(receipts[0].id).length > 4, '宠物端应生成 id');
  assert.strictEqual(receipts[0].id, receipts[1].id, '同一事件两条回执 id 一致');
  assert.strictEqual(receipts[1].state, 'completed');
  ok('没带 id：宠物端生成 id，received → completed');

  // (c) config/model 也有 completed 回执
  receipts.length = 0;
  driver.postMessage({ ev: { t: 'config', id: 'cfg-1', voice: 'pocket' }, origin: 'driver' });
  driver.postMessage({ ev: { t: 'model', id: 'mdl-1' }, origin: 'driver' });
  await sleep(150);
  assert.ok(receipts.some((r) => r.id === 'cfg-1' && r.state === 'completed'), 'config 生效应回 completed');
  assert.ok(receipts.some((r) => r.id === 'mdl-1' && r.state === 'completed'), 'model 换完应回 completed');
  ok('config/model：completed 回执');

  // (d) 失败路径：handler 抛错/显式 ok:false → failed
  receipts.length = 0;
  driver.postMessage({ ev: { t: 'boom', id: 'b-1' }, origin: 'driver' });
  driver.postMessage({ ev: { t: 'bad', id: 'b-2' }, origin: 'driver' });
  driver.postMessage({ ev: { t: 'no-such-kind', id: 'b-3' }, origin: 'driver' });
  await sleep(150);
  assert.ok(receipts.some((r) => r.id === 'b-1' && r.state === 'failed' && /exploded/.test(r.detail && r.detail.error)), '抛错应 failed 带真因');
  assert.ok(receipts.some((r) => r.id === 'b-2' && r.state === 'failed'), 'ok:false 应 failed');
  assert.ok(receipts.some((r) => r.id === 'b-3' && r.state === 'failed' && r.detail && r.detail.error === 'unknown-event'), '未知事件应 failed(unknown-event)，禁静默吞');
  ok('failed 路径：抛错/ok:false/未知事件');

  driver.close();
  pet.close();
}

async function testCapabilities() {
  console.log('② capabilities 能力声明');
  const sources = {
    proc: ['wave', 'nod'],
    prims: { jump: 'Jump', spin: null },
    alias: { greet: 'wave' },
    vrma: ['dance'],
    emotions: ['happy'],
    lib: ['greet_morning'],
  };

  // (a) VRM 款：全量动作 + 表情/弹簧骨
  const vrm = PD.buildCapabilities({ modelKind: 'vrm', sources, voice: { rate: 1.1, streams: ['local', 'stream'] } });
  assert.strictEqual(vrm.t, 'capabilities');
  assert.strictEqual(vrm.model, 'vrm');
  assert.ok(vrm.version, '应带 version');
  assert.deepStrictEqual(vrm.voice, { rate: 1.1, streams: ['local', 'stream'] });
  for (const f of ['speech', 'motions', 'expressions', 'spring-bones']) {
    assert.ok(vrm.features.indexOf(f) >= 0, 'VRM 应声明 ' + f);
  }
  for (const a of ['wave', 'nod', 'jump', 'greet', 'dance', 'happy', 'greet_morning']) {
    assert.ok(vrm.acts.indexOf(a) >= 0, 'VRM 动作范围应含 ' + a);
  }
  ok('VRM：acts 全量 + features 含 expressions/spring-bones');

  // (b) 生成款（spec）：只有程序化+学习库——无剪辑/动捕/表情
  const spec = PD.buildCapabilities({ modelKind: 'spec', sources, voice: { rate: 1 } });
  assert.strictEqual(spec.model, 'spec');
  assert.deepStrictEqual(spec.features, ['speech', 'motions'], '生成款不应声明 expressions');
  assert.deepStrictEqual(spec.acts, ['greet_morning', 'nod', 'wave'], '生成款动作范围=程序化+学习库');
  assert.ok(spec.acts.indexOf('jump') < 0 && spec.acts.indexOf('dance') < 0, '生成款不应虚标剪辑/动捕动作');
  ok('spec：动作范围收窄，无 expressions/spring-bones（不虚标）');

  // (c) GLB 款：剪辑+别名可用，无动捕情绪
  const glb = PD.buildCapabilities({ modelKind: 'glb', sources });
  assert.strictEqual(glb.model, 'glb');
  assert.ok(glb.acts.indexOf('jump') >= 0 && glb.acts.indexOf('greet') >= 0, 'GLB 应含剪辑/别名动作');
  assert.ok(glb.acts.indexOf('dance') < 0, 'GLB 不应虚标 VRMA 动捕动作');
  assert.ok(glb.features.indexOf('spring-bones') < 0);
  ok('glb：剪辑+别名，无 VRMA/弹簧骨虚标');

  // (d) 广播链路：宠物端广播 → 驱动方收到
  const driver = new BroadcastChannel(CH);
  const pet = new BroadcastChannel(CH);
  const got = [];
  driver.onmessage = (e) => {
    const d = (e && e.data) || {};
    const ev = d.ev || d;
    if (ev && ev.t === 'capabilities') got.push(ev);
  };
  pet.postMessage({ ev: vrm, origin: 'pet' });
  await sleep(120);
  assert.strictEqual(got.length, 1, '驱动方应收到 capabilities 广播');
  assert.strictEqual(got[0].model, 'vrm');
  assert.ok(Array.isArray(got[0].acts) && got[0].acts.length > 0);
  ok('广播链路：驱动方收到 capabilities');
  driver.close();
  pet.close();
}

async function testFamiliarity() {
  console.log('③ 了解度公式（可解释、不可刷分）');
  // 注入时钟/存储：同日重复、跨日推进可确定性验证
  const store = (() => {
    const m = {};
    return {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
      setItem: (k, v) => { m[k] = String(v); },
    };
  })();
  const DAY = 24 * 3600 * 1000;
  let fakeNow = Date.parse('2027-01-01T10:00:00');
  const fam = PD.createFamiliarity(store, { now: () => fakeNow });

  // (a) 单日刷分：同日重复操作不涨——每项只吃日限
  fam.bump('visit');
  for (let i = 0; i < 100; i += 1) {
    fam.bump('visit');
    fam.bump('conversation');
    fam.bump('action', 'wave');
    fam.bump('action', 'wave'); // 同一动作重复=不认新种类
    fam.bump('day');
  }
  const d1 = fam.load();
  assert.strictEqual(d1.visits, 1, '同日重复 visit 不涨（日限 1）');
  assert.strictEqual(d1.conversations, 5, '同日重复 conversation 吃日限 5');
  assert.strictEqual(d1.actionsSeen, 1, '同一动作重复不涨（只认新种类）');
  assert.strictEqual(d1.daysActive, 1, '同日重复不涨活跃天数');
  const l1 = fam.snapshot();
  assert.strictEqual(l1.level, 1 + 5 + 1 + 1, 'level=Σ min(上限,计数)：' + l1.level);
  ok('同日重复操作不涨：visit×100=1、对话×100=5（日限）、同动作×200=1 种');

  // (b) 同日再刷一整轮：level 纹丝不动（不可刷分）
  for (let i = 0; i < 50; i += 1) {
    fam.bump('visit'); fam.bump('conversation'); fam.bump('action', 'wave'); fam.bump('action', 'nod');
    // 'nod' 是新动作种类，但日限 8 内只加 1——之后同日不再涨
  }
  const l2 = fam.snapshot();
  assert.strictEqual(fam.load().actionsSeen, 2, '新动作 nod 记 1 次');
  assert.strictEqual(l2.level, l1.level + 1, '同日只有新动作种类能 +1，其余不涨');
  ok('同日二轮：仅新动作种类 +1，其余零增长');

  // (c) 单日刷满日限也够不着 100（1+5+8+1=15）
  assert.ok(l2.level <= 15, '单日上限 15，刷不满 100（实得 ' + l2.level + '）');
  ok('单日刷分天花板=15，不可直达 100');

  // (d) 跨日才涨：visits/daysActive 随天累积，上限封顶
  for (let day = 1; day <= 40; day += 1) {
    fakeNow += DAY;
    for (let i = 0; i < 20; i += 1) fam.bump('visit');
    for (let i = 0; i < 20; i += 1) fam.bump('conversation');
  }
  const fin = fam.snapshot();
  const d4 = fam.load();
  assert.strictEqual(d4.daysActive, 41, '每天只计 1 天活跃（41 天）');
  assert.strictEqual(d4.visits, 20, '到访吃总量上限 20');
  assert.strictEqual(d4.conversations, 30, '对话吃总量上限 30');
  assert.ok(fin.level >= 0 && fin.level <= 100, 'level 恒在 0-100');
  assert.strictEqual(fin.level, 20 + 30 + 2 + 25, 'level=四项 min(上限,计数) 之和（公式可解释）');
  assert.ok(/了解度 \d+：聊过 \d+ 次、见过 \d+ 种动作/.test(fin.text), '一句话版本格式：' + fin.text);
  ok('跨日累积+上限封顶：' + fin.text);

  // (e) 主存档形状=协议五元组 {visits, conversations, actionsSeen, daysActive, lastDay}
  {
    const raw = JSON.parse(store.getItem('pet-fam-v1'));
    assert.deepStrictEqual(Object.keys(raw).sort(), ['actionsSeen', 'conversations', 'daysActive', 'lastDay', 'visits'].sort());
    ok('localStorage 主存档=五元组形状');
  }
}

(async () => {
  try {
    await testReceiptChain();
    await testCapabilities();
    await testFamiliarity();
    console.log('PET-DRIVE SMOKE PASS (' + passed + ' checks)');
    process.exit(0);
  } catch (err) {
    console.error('PET-DRIVE SMOKE FAIL:', err && err.message);
    process.exit(1);
  }
})();