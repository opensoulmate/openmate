// vrma-player.js — VRMA 动作播放器（2026-12-30）
// 解析 .vrma（glTF + VRMC_vrm_animation）：人形骨→节点映射 + 动画四元数轨道，
// 直接喂 Pet3D 的角度累加器（业务层自研，零 three-vrm 依赖）。
// 轨道值=相对 VRM 1.0 标准 T-pose 的骨旋转，按欧拉角近似喂 z/x/y（够用且与现有
// 动作库同通道，天然可混合）。
(function () {
  'use strict';
  const cache = new Map(); // url -> { tracks: {bone: {z:[],x:[],y:[]}}, dur, fps }

  function quatToEulerYXZ(q) {
    // three 序列：先 y 再 x 后 z（与累加器语义对齐）
    const x = q.x, y = q.y, z = q.z, w = q.w;
    const sinX = 2 * (w * x - y * z);
    const ex = Math.abs(sinX) >= 1 ? Math.sign(sinX) * Math.PI / 2 : Math.asin(sinX);
    const ey = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
    const ez = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
    return { x: ex, y: ey, z: ez };
  }

  // 动捕采样时间轴慢入慢出（2027-01-02 自然度专项① 预备/跟随缓冲）：首尾各 3%
  // 时间轴做 Hermite 翘曲（端点速度归零、中段斜率 1、C¹ 连续）——起手有预备、
  // 收势有跟随，动作不「弹」进弹出。循环通道（待机/舞步）不传 ease：循环接缝
  // 要匀速，慢入慢出会在接缝处顿一下。
  function warpEase(u) {
    const m = 0.03;
    if (u < m) { const t = u / m; return m * t * t * (2 - t); }
    if (u > 1 - m) { const t = (1 - u) / m; return 1 - m * t * t * (2 - t); }
    return u;
  }

  function buildTracks(gltf) {
    const json = gltf.parser ? gltf.parser.json : (gltf.json || null);
    const out = { tracks: {}, dur: 0, fps: 30 };
    if (!json) return out;
    const ext = (json.extensions || {})['VRMC_vrm_animation'] || {};
    const hb = (ext.humanoid && ext.humanoid.humanBones) || {};
    // 节点索引 → 人形骨名（标准化成 UpperArmL 这类键，与引擎键一致）
    const nodeToBone = {};
    const norm = (b) => {
      const m = String(b || '').match(/^(left|right)(\w+)$/);
      if (!m) return { hips: 'Hips', spine: 'Spine', chest: 'Chest', head: 'Head', neck: 'Neck' }[b] || null;
      const side = m[1] === 'left' ? 'L' : 'R';
      const map = { upperArm: 'UpperArm', lowerArm: 'LowerArm', hand: 'Hand', shoulder: 'Shoulder', upperLeg: 'UpperLeg', lowerLeg: 'LowerLeg', foot: 'Foot' };
      return (map[m[2]] || m[2]) + side;
    };
    Object.keys(hb).forEach((b) => {
      const e = hb[b];
      const node = typeof e === 'object' ? e.node : e;
      const key = norm(b);
      if (key && node !== undefined) nodeToBone[node] = key;
    });
    // 动画轨道（四元数）→ 每骨角度序列
    const clips = gltf.animations || [];
    let best = null;
    clips.forEach((c) => {
      const chans = c.channels || [];
      let span = 0;
      chans.forEach((ch) => {
        const targetNode = ch.target && ch.target.node;
        const bone = nodeToBone[targetNode];
        if (!bone) return;
        const samp = c.samplers && c.samplers[ch.target ? ch.target : 0] || c.samplers[ch.sampler];
        const input = gltf.parser ? null : null; // 用下方 accessor 读
        // 通过 three 的动画对象读（gltf.animations 已是 AnimationClip）
      });
    });
    // AnimationClip 形式更省事：clip.tracks=QuaternionKeyframeTrack，名字如 "节点名.quaternion"。
    // 骨映射三级查表（2026-12-30 根修「看着和没用 VRMA 一样」）：轨道名=节点名→节点索引
    // →VRMC_vrm_animation 人形骨语义→引擎骨键。此前只按名字匹配=轨道全丢、动画从没上身。
    const nodeNameToIdx = {};
    (json.nodes || []).forEach((n, i) => { if (n.name) nodeNameToIdx[n.name] = i; });
    (gltf.animations || []).forEach((clip) => {
      const tr = {};
      let dur = 0;
      clip.tracks.forEach((t) => {
        if (!/quaternion$/.test(t.name)) return;
        const nodeName = t.name.replace(/\.quaternion$/, '');
        const nodeIdx = nodeNameToIdx[nodeName];
        const bone = nodeToBone[nodeIdx] || (out.nameToBone && out.nameToBone[nodeName]) || null;
        if (!bone) return;
        const seq = { z: [], x: [], y: [], t: [] };
        for (let i = 0; i < t.values.length; i += 4) {
          const q = { x: t.values[i], y: t.values[i + 1], z: t.values[i + 2], w: t.values[i + 3] };
          const e = quatToEulerYXZ(q);
          seq.z.push(e.z); seq.x.push(e.x); seq.y.push(e.y);
          seq.t.push(t.times[Math.floor(i / 4)] || 0);
        }
        tr[bone] = seq;
        dur = Math.max(dur, t.times[t.times.length - 1] || 0);
      });
      if (Object.keys(tr).length) {
        out.tracks = tr;
        out.dur = dur;
      }
    });
    // 欧拉角 ±π 解缠（2027-01-02 新闻主播级专项⑩）：转身过 ±π 时 YXZ 分解在键间
    // 跳 2π（实测 cmu/18_08 Hips y 键 -3.13→+3.13）——线性插值会在这 33ms 里把整根
    // 身体原地拧一整圈（帧差分实测单帧角速度尖峰 167 rad/s）；逐轴解缠（±2π 跳变
    // 回绕）=插值路径连续、各键姿态四元数不变=不动动作数据本身。
    ['z', 'x', 'y'].forEach((ax) => {
      Object.keys(out.tracks).forEach((b) => {
        const arr = out.tracks[b][ax];
        for (let i = 1; i < arr.length; i += 1) {
          while (arr[i] - arr[i - 1] > Math.PI) arr[i] -= 2 * Math.PI;
          while (arr[i] - arr[i - 1] < -Math.PI) arr[i] += 2 * Math.PI;
        }
      });
    });
    return out;
  }

  window.PetVrma = {
    /** 载入 .vrma；nameToBone=轨道节点名→引擎骨键（由 pet3d 场景骨名提供） */
    load(url, nameToBone) {
      if (cache.has(url)) return Promise.resolve(cache.get(url));
      return new Promise((res, rej) => {
        const loader = new THREE.GLTFLoader();
        loader.load(url, (g) => {
          const rec = buildTracks(g);
          rec.nameToBone = nameToBone;
          cache.set(url, rec);
          res(rec);
        }, undefined, rej);
      });
    },
    /** 在动作时刻 u∈[0,1] 采样一帧 → {bone:{z,x,y}}（帧对象按 rec 复用）
     *  ease=true：采样时间轴首尾 3% 慢入慢出（预备/跟随缓冲，一次性动作用） */
    sample(rec, u, ease) {
      // 2027-01-01 审查 P1-2 根修四连：①原每帧每骨 new 对象=GC 热点→rec 级预分配复用；
      // ②原从 0 线性扫键=O(键数)/帧→二分 O(log n)；③原纯阶跃无插值=动作抖→相邻键线性
      // 插值；④原 u=1 永远取不到末键（while 用 ts[i+1] < t 停在倒数第二键）→端点取满末帧。
      const out = rec.__frame || (rec.__frame = {});
      let uu = Math.max(0, Math.min(1, u));
      if (ease) uu = warpEase(uu); // 预备/跟随缓冲（2027-01-02 专项①）
      const t = uu * (rec.dur || 1);
      Object.keys(rec.tracks).forEach((b) => {
        const s = rec.tracks[b];
        const ts = s.t;
        const n = ts.length;
        if (!n) return;
        let lo = 0, hi = n - 1;
        while (lo < hi) {          // 二分：找最后一个 ts[i] <= t 的键
          const mid = (lo + hi + 1) >> 1;
          if (ts[mid] <= t) lo = mid; else hi = mid - 1;
        }
        const i0 = lo;
        const i1 = Math.min(n - 1, i0 + 1);
        const span = ts[i1] - ts[i0];
        const k = span > 1e-6 ? Math.max(0, Math.min(1, (t - ts[i0]) / span)) : 0;
        let f = out[b];
        if (!f) f = out[b] = { z: 0, x: 0, y: 0 };
        // C¹ 三次 Hermite / Catmull-Rom 有限差分切线（2027-01-02 新闻主播级专项⑨）：
        // 30fps 量化键线性插值=帧间角速度每键一跳（实测 jerk 被 1/dt² 放大 1-2 个数量
        // 级——是插值折角，不是动作毛刺）；切线连续=角速度连续，真人动捕数据如实平滑
        // 呈现（不创造动作、不动原数据）。端点钳位=首尾切线自然收敛。
        const im = Math.max(0, i0 - 1);
        const ip = Math.min(n - 1, i1 + 1);
        ['z', 'x', 'y'].forEach((ax) => {
          const y0 = s[ax][i0], y1 = s[ax][i1];
          const d01 = ts[i1] - ts[im] || 1;
          const d12 = ts[ip] - ts[i0] || 1;
          const m0 = (s[ax][i1] - s[ax][im]) / d01;
          const m1 = (s[ax][ip] - s[ax][i0]) / d12;
          const k2 = k * k, k3 = k2 * k;
          f[ax] = (2 * k3 - 3 * k2 + 1) * y0 + (k3 - 2 * k2 + k) * span * m0
            + (-2 * k3 + 3 * k2) * y1 + (k3 - k2) * span * m1;
        });
      });
      return out;
    },
    has(url) { return cache.has(url); },
    dur(url) { return (cache.get(url) || {}).dur || 0; },
  };
})();
