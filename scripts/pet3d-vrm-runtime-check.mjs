#!/usr/bin/env node
// three-vrm 运行时验证（无浏览器）：真实走 vendored ESM 链（three 0.170 + three-vrm 3.7 +
// GLTFLoader + VRMLoaderPlugin）装载 carnal.vrm，验弹簧骨/表情/humanoid 运行时真值 +
// vrm.update(dt) 弹簧物理生效 + expressionManager 表情/口型驱动 → stdout（JSON）。
// 用法：node scripts/pet3d-vrm-runtime-check.mjs [http://127.0.0.1:PORT/pet3d/carnal.vrm]
const MODEL_URL = process.argv[2] || 'http://127.0.0.1:8934/pet3d/carnal.vrm';

// node 无 DOM/self：给 GLTFLoader 的纹理层铺最小垫片（只影响贴图对象创建，不影响骨骼/表情/弹簧解析）
globalThis.self = globalThis.self || globalThis;
globalThis.document = globalThis.document || {
  createElementNS: () => ({
    addEventListener() {}, removeEventListener() {},
    set onload(f) { if (f) setTimeout(f, 0); }, get onload() { return null; },
    set onerror(f) { this._e = f; }, get onerror() { return this._e; },
    set src(v) { this._src = v; }, get src() { return this._src; },
    decode: () => Promise.resolve(), width: 1, height: 1,
  }),
  createElement: () => globalThis.document.createElementNS(),
};

const base = new URL('../public/pet3d/lib/', import.meta.url).href;
const THREE = await import(base + 'three-0.170.0.module.js');
const { GLTFLoader } = await import(base + 'GLTFLoader-0.170.0.module.js');
const { VRMLoaderPlugin, VRMUtils } = await import(base + 'three-vrm-3.7.0.module.js');

const buf = Buffer.from(await (await fetch(MODEL_URL)).arrayBuffer());
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

const loader = new GLTFLoader();
// 纹理垫片插件：node 无 Image——贴图用空 Texture 顶替（本验只取骨骼/表情/弹簧真值）
loader.register(() => ({ name: 'TextureStub', loadTexture: () => Promise.resolve(new THREE.Texture()) }));
loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: false }));
const gltf = await new Promise((res, rej) => loader.parse(ab, '', res, rej));
const vrm = gltf.userData.vrm;
if (!vrm) { console.error('FAIL: no userData.vrm'); process.exit(1); }

const out = { model: MODEL_URL, metaVersion: (vrm.meta && vrm.meta.metaVersion) || null };
out.humanoid = Object.keys(vrm.humanoid.humanBones || {}).length;
const em = vrm.expressionManager;
out.expr_preset = Object.keys(em.presetExpressionMap || {}).length;
out.expr_total = Object.keys(em.expressionMap || {}).length;
const sb = vrm.springBoneManager;
// springBoneManager.joints 是 Set（three-vrm 绑定态，文件 162 关节收敛为 N 个模拟关节）
const joints = sb ? Array.from(sb.joints || []) : [];
out.spring_joints = joints.length;
out.spring_colliders = (sb && sb.colliders) ? sb.colliders.length : 0;

// 表情/口型驱动回读（aa/ih/ou/ee/oh + happy/angry/sad/relaxed/surprised/blink）
em.setValue('aa', 0.7); em.setValue('ih', 0.3); em.setValue('happy', 0.5); em.setValue('blink', 0.2);
out.drive_readback = { aa: em.getValue('aa'), ih: em.getValue('ih'), happy: em.getValue('happy'), blink: em.getValue('blink') };
out.drive_ok = out.drive_readback.aa === 0.7 && out.drive_readback.ih === 0.3 && out.drive_readback.happy === 0.5;

// 姿态真源验证：写 raw 骨 → vrm.update(dt) → 不被重置（autoUpdateHumanBones:false 生效）
const head = vrm.humanoid.getRawBoneNode('head');
const q0 = head.quaternion.clone();
head.quaternion.set(0, 0, 0.2, Math.sqrt(1 - 0.04)).normalize();
const qMark = head.quaternion.clone();
for (let i = 0; i < 5; i++) vrm.update(0.016);
out.pose_preserved = head.quaternion.angleTo(qMark) < 1e-6;

// 弹簧物理验证：全身大幅晃动后弹簧关节局部四元数相对静止值变化（刚体跟随则不变）
const hips = vrm.humanoid.getRawBoneNode('hips');
const spine = vrm.humanoid.getRawBoneNode('spine');
const neck = vrm.humanoid.getRawBoneNode('neck');
const samples = joints.slice(0, Math.min(20, joints.length));
const q0s = samples.map((x) => x.bone.quaternion.clone());
try { sb.setInitState(); } catch { /* 幂等 */ }
for (let i = 0; i < 40; i++) {
  const t = i * 0.08;
  if (hips) hips.position.y = Math.sin(t * 3) * 0.2;
  if (spine) spine.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.sin(t * 2) * 0.6);
  if (neck) neck.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.sin(t * 2.5) * 0.5);
  vrm.update(0.016);
}
let maxDelta = 0;
samples.forEach((x, i) => { maxDelta = Math.max(maxDelta, x.bone.quaternion.angleTo(q0s[i])); });
out.spring_sample_joint = samples.length ? samples[0].bone.name : null;
out.spring_max_local_delta = Math.round(maxDelta * 1000) / 1000;
out.spring_active = maxDelta > 0.01;

// VRM0 兼容层在位（导出符号可用）
out.rotateVRM0 = typeof VRMUtils.rotateVRM0 === 'function';

console.log(JSON.stringify(out, null, 2));
const ok = out.humanoid > 0 && out.spring_joints > 0 && out.expr_preset > 0 && out.drive_ok && out.pose_preserved && out.spring_active;
console.error(ok ? 'RUNTIME VERIFY OK' : 'RUNTIME VERIFY FAIL');
process.exit(ok ? 0 : 1);
