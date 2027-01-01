#!/usr/bin/env node
// VRM 装载路验证脚本（2027-01-01 铁律「rig 数值为准」）：解析 GLB 容器 JSON 层，
// 验 humanoid 骨映射数 / springBone 绑定数 / expression preset 数 → stdout（JSON）。
// 用法：node scripts/pet3d-vrm-check.mjs [path/to/model.vrm]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const path = resolve(process.argv[2] || 'public/pet3d/carnal.vrm');
const buf = readFileSync(path);

// ── GLB 容器：12B 头 + chunk（首个 chunk=JSON）──
if (buf.readUInt32LE(0) !== 0x46546c67) { // 'glTF'
  console.error('not a GLB container:', path);
  process.exit(2);
}
let json = null;
let off = 12;
while (off + 8 <= buf.length) {
  const len = buf.readUInt32LE(off);
  const type = buf.readUInt32LE(off + 4);
  if (type === 0x4e4f534a) { // 'JSON'
    json = JSON.parse(buf.subarray(off + 8, off + 8 + len).toString('utf8'));
    break;
  }
  off += 8 + len;
}
if (!json) { console.error('no JSON chunk in GLB'); process.exit(2); }

const ext = json.extensions || {};
const out = { file: path, generator: json.asset && json.asset.generator, version: null };

if (ext.VRMC_vrm) {
  // ── VRM 1.0 ──
  const v1 = ext.VRMC_vrm;
  out.version = '1.0';
  // humanBones：VRM 1.0 规范=「骨名→{node}」映射（部分导出器出数组，双形都收）
  const hbRaw = (v1.humanoid && v1.humanoid.humanBones) || {};
  const humanBones = Array.isArray(hbRaw) ? hbRaw : Object.keys(hbRaw).map((k) => ({ humanoid: k, ...hbRaw[k] }));
  out.humanoid_bones = humanBones.length;
  out.humanoid_sample = humanBones.slice(0, 5).map((b) => b.humanoid);
  const preset = (v1.expressions && v1.expressions.preset) || {};
  const custom = (v1.expressions && v1.expressions.custom) || {};
  out.expression_preset = Object.keys(preset).length;
  out.expression_preset_names = Object.keys(preset);
  out.expression_custom = Object.keys(custom).length;
  out.lookAt = v1.lookAt ? v1.lookAt.type : null;
  const sb = ext.VRMC_springBone || {};
  const springs = sb.springs || [];
  out.spring_springs = springs.length; // 弹簧链数
  out.spring_bones = springs.reduce((n, s) => n + ((s.joints && s.joints.length) || 0), 0); // 弹簧骨绑定数（关节）
  out.spring_colliders = (sb.colliders || []).length;
  out.spring_collider_groups = (sb.colliderGroups || []).length;
} else if (ext.VRM) {
  // ── VRM 0.x（three-vrm 0.x 兼容层同验）──
  const v0 = ext.VRM;
  out.version = '0.x';
  // VRM 0.x humanBones=数组 [{bone, node}]（个别导出器出映射，双形都收）
  const hb0 = (v0.humanoid && v0.humanoid.humanBones) || [];
  const humanBones = Array.isArray(hb0) ? hb0 : Object.keys(hb0).map((k) => ({ bone: k, ...hb0[k] }));
  out.humanoid_bones = humanBones.length;
  out.humanoid_sample = humanBones.slice(0, 5).map((b) => b.bone);
  const groups = (v0.blendShapeMaster && v0.blendShapeMaster.blendShapeGroups) || [];
  out.expression_preset = groups.filter((g) => g.preset && g.preset !== 'unknown').length;
  out.expression_preset_names = groups.filter((g) => g.preset && g.preset !== 'unknown').map((g) => g.preset);
  out.expression_custom = groups.filter((g) => !g.preset || g.preset === 'unknown').length;
  out.lookAt = (v0.firstPerson && v0.firstPerson.lookAtHorizontalInner) ? 'bone' : null;
  const sa = v0.secondaryAnimation || {};
  const boneGroups = sa.boneGroups || [];
  out.spring_springs = boneGroups.length;
  out.spring_bones = boneGroups.reduce((n, g) => n + ((g.bones && g.bones.length) || 0), 0);
  out.spring_colliders = 0;
  out.spring_collider_groups = (sa.colliderGroups || []).length;
} else {
  console.error('no VRMC_vrm / VRM extension in JSON layer（禁按扩展名推断——此文件非 VRM）');
  process.exit(3);
}

console.log(JSON.stringify(out, null, 2));
if (!out.humanoid_bones || !out.spring_bones || !out.expression_preset) {
  console.error('VERIFY FAIL: zero count in humanoid/spring/expressions');
  process.exit(1);
}
console.error('VERIFY OK: humanoid=' + out.humanoid_bones + ' springBones=' + out.spring_bones + ' exprPreset=' + out.expression_preset);
