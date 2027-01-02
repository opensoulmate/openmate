#!/usr/bin/env node
// smoke-voice.mjs — Pocket 音色库全链冒烟（2027-01-02）：列音色/试听/上传自定义/删除。
// 打 Next API（/api/pet-tts/voices | preview | voice），BASE_URL 默认 http://127.0.0.1:3111。
// 上传素材=试听 wav 资源拼接（自家 pocket 引擎产物 5-30s），零外部依赖零版权。
// 用法：node scripts/tts/smoke-voice.mjs [BASE_URL]

const BASE = (process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:3111').replace(/\/$/, '');
let failed = 0;
const ok = (cond, label, extra = '') => {
  console.log((cond ? '✓' : '✗') + ' ' + label + (extra ? ' — ' + extra : ''));
  if (!cond) failed += 1;
};

function parseWav(buf) {
  // 极简 PCM16 单声道 wav 解析（冒烟自用）：{sr, pcm:Buffer}
  if (buf.subarray(0, 4).toString('latin1') !== 'RIFF') throw new Error('非 RIFF');
  let off = 12;
  let sr = 0;
  let pcm = null;
  while (off + 8 <= buf.length) {
    const id = buf.subarray(off, off + 4).toString('latin1');
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') sr = buf.readUInt32LE(off + 12);
    if (id === 'data') { pcm = buf.subarray(off + 8, off + 8 + size); break; }
    off += 8 + size + (size % 2);
  }
  if (!sr || !pcm) throw new Error('wav 头缺 fmt/data');
  return { sr, pcm };
}

function buildWav(parts, sr) {
  const pcm = Buffer.concat(parts);
  const out = Buffer.alloc(44 + pcm.length);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + pcm.length, 4);
  out.write('WAVE', 8, 'latin1');
  out.write('fmt ', 12, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sr, 24);
  out.writeUInt32LE(sr * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(pcm.length, 40);
  pcm.copy(out, 44);
  return out;
}

async function main() {
  console.log('BASE =', BASE);

  // ① 列音色：预制 ≥5 档（pocket:*）
  const lv = await (await fetch(BASE + '/api/pet-tts/voices')).json();
  ok(lv.ok && Array.isArray(lv.voices), 'GET /voices 出声', `n=${lv.voices ? lv.voices.length : 0}`);
  const presets = (lv.voices || []).filter((v) => v.id.startsWith('pocket:') && !v.custom);
  ok(presets.length >= 5, '预制 pocket:* 音色 ≥5 档', presets.map((v) => v.id).join(','));
  for (const name of ['warm_female', 'energetic_female', 'young_male', 'uncle', 'broadcaster']) {
    ok(presets.some((v) => v.id === 'pocket:' + name), `预制档 pocket:${name} 在列`);
  }

  // ② 试听：固定试听句合成 wav
  const pv = await fetch(BASE + '/api/pet-tts/preview?voice=' + encodeURIComponent('pocket:warm_female'));
  const pvBuf = Buffer.from(await pv.arrayBuffer());
  ok(pv.ok && pvBuf.subarray(0, 4).toString('latin1') === 'RIFF', 'GET /preview 预制档试听出 wav', `${pvBuf.length}B`);
  const { sr, pcm } = parseWav(pvBuf);
  ok(pcm.length / 2 / sr > 1.0, '试听句时长 >1s', `${(pcm.length / 2 / sr).toFixed(2)}s @${sr}Hz`);
  const pvDefault = await fetch(BASE + '/api/pet-tts/preview?voice=pocket');
  const pvDefBuf = Buffer.from(await pvDefault.arrayBuffer());
  ok(pvDefault.ok && pvDefBuf.subarray(0, 4).toString('latin1') === 'RIFF', '无后缀 pocket=默认音色试听出 wav', `${pvDefBuf.length}B`);

  // ③ 上传自定义：试听 wav×3 拼接（~10-15s 真人语速中文）→ multipart POST /voice
  const upload = buildWav([pcm, pcm, pcm], sr);
  const dur = pcm.length * 3 / 2 / sr;
  ok(dur >= 5 && dur <= 30, '上传素材时长在 5-30s 校验窗内', `${dur.toFixed(2)}s`);
  const fd = new FormData();
  fd.append('file', new Blob([upload], { type: 'audio/wav' }), 'smoke.wav');
  const up = await fetch(BASE + '/api/pet-tts/voice', { method: 'POST', body: fd });
  const upj = await up.json();
  ok(upj.ok && /^pocket:custom-/.test(upj.voice || ''), 'POST /voice 自定义音色入库', upj.voice || upj.error);
  const vid = upj.voice;

  // ④ 自定义入列 + 试听全链（克隆音色合成）
  const lv2 = await (await fetch(BASE + '/api/pet-tts/voices')).json();
  ok((lv2.voices || []).some((v) => v.id === vid && v.custom), 'GET /voices 自定义音色在列');
  const cv = await fetch(BASE + '/api/pet-tts/preview?voice=' + encodeURIComponent(vid));
  const cvBuf = Buffer.from(await cv.arrayBuffer());
  ok(cv.ok && cvBuf.subarray(0, 4).toString('latin1') === 'RIFF', 'GET /preview 自定义音色合成出 wav', `${cvBuf.length}B`);

  // ⑤ 校验拒绝：2s 短音频应 400
  const shortFd = new FormData();
  shortFd.append('file', new Blob([buildWav([pcm.subarray(0, sr * 2 * 2)], sr)], { type: 'audio/wav' }), 'short.wav');
  const bad = await fetch(BASE + '/api/pet-tts/voice', { method: 'POST', body: shortFd });
  const badj = await bad.json().catch(() => ({}));
  ok(!badj.ok && bad.status === 400, '2s 短音频被拒（400）', badj.error || '');

  // ⑥ DELETE 自定义音色 → 下架
  const del = await fetch(BASE + '/api/pet-tts/voice?name=' + encodeURIComponent(vid), { method: 'DELETE' });
  const delj = await del.json();
  ok(delj.ok, 'DELETE /voice 删自定义音色', vid);
  const lv3 = await (await fetch(BASE + '/api/pet-tts/voices')).json();
  ok(!(lv3.voices || []).some((v) => v.id === vid), '删除后音色下架');

  // ⑦ 预制档禁删
  const delP = await fetch(BASE + '/api/pet-tts/voice?name=' + encodeURIComponent('pocket:warm_female'), { method: 'DELETE' });
  const delPj = await delP.json();
  ok(!delPj.ok, '预制档禁删（400）', delPj.error || '');

  console.log(failed === 0 ? 'SMOKE_VOICE_OK' : `SMOKE_VOICE_FAIL(${failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('SMOKE_VOICE_CRASH', e); process.exit(1); });
