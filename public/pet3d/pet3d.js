/* 桌宠 3D 引擎（pet3d）——RobotExpressive 骨架 + 动作组合语法 + 自学习动作库
 *
 * 架构（2026-12-27 用户令：「桌宠基于大模型驱动，动作随对话积累自我学习，不是固定几个动作」）：
 *   ① 动作原语 PRIMS   —— 机器人 14 个现成动画 clip = 积木块
 *   ② 组合语法 act()   —— 'jump+spin360+nod*2' 拼积木（LLM 可自由生成，不受死表限制）
 *   ③ 动作日记 journal —— 每次「聊了什么→做了什么」记账落 localStorage（环形 500 条），
 *                          另广播 pet-action-journal 事件供后端沉淀（学习闭环的原料）
 *   ④ 自学习动作库 LIB —— pet3d/actionlib.json（后端可热写，无需发版）：
 *                          { "greet_morning": { "seq": "wave+jump", "speed": 1.1, "note": "…" } }
 *                          act('greet_morning') 直接命中 = 招式越用越多
 *
 * 渲染：three.js r128（静态 vendored，零外部服务）+ robot.glb（CC0，Quaternius）。
 * 与 2D 层的分工：气泡/语音/台词仍走 pet-life.speak（唯一真源），本引擎只管
 * 动作/入场/待机——pet-life.js 的 act/enter/sleep/wake 在 3D 模式下委托到这里。
 */
// rev 2307a
(function () {
  'use strict';
  const DBG = (...a) => { try { console.debug('[pet3d]', ...a); } catch { /* noop */ } };
  // 画布/显示层顶部留白统一常量（2027-01-01 审查 P1-11 根修）：此前三处不一致
  // （host top:88 / 画布高 innerHeight-56 / resize 取 host.clientHeight≈innerHeight-88）
  // =resize 后画布被压扁。单源常量，凡顶边/高度计算一律引用它。
  const PET_VIEW_TOP = 88;

  // ── 自然度基元（2027-01-02 动作自然度专项）：缓动/时间恒定平滑/呼吸/重心/收势
  // ——单源定义，tickBody 各层与验证脚本（scripts/pet3d-natural-check.mjs）同参。
  // smootherstep（Perlin 6t⁵-15t⁴+10t³）：比 smoothstep 端点更平的 ease-in-out，
  // 所有交叉淡化包络统一走它（线性淡入淡出=角点速度突变=「不够自然」主源之一）。
  const easeInOut = (t) => {
    const x = t < 0 ? 0 : (t > 1 ? 1 : t);
    return x * x * x * (x * (x * 6 - 15) + 10);
  };
  // 时间恒定平滑系数（帧率无关）：1-exp(-k·dt)，k=1/τ。固定每帧系数（0.12/0.3）
  // 在 30fps 与 144fps 下时间常数差 ~5 倍=高刷屏抖、低刷屏黏；此式任何帧率同一 τ。
  const smoothK = (k, dt) => 1 - Math.exp(-k * (dt > 0 ? dt : 0.016));
  const K_HEAD = 8;   // 头跟随 τ=125ms（眼快头慢）
  const K_EYE = 14;   // 眼跟随 τ≈71ms
  const K_SPINE = 5;  // 脊柱跟随 τ=200ms
  // 呼吸/重心常量：幅度度→弧度（胸 X ±0.8°、肩 ±0.5°）；重心 ±1.5cm 按 1.6m
  // 身高折算=0.94%·sizeY（任意模型等比）。
  const BREATH_CHEST = 0.8 * Math.PI / 180;
  const BREATH_SHOULDER = 0.5 * Math.PI / 180;
  const COM_CM = 0.015 / 1.6;

  // ── ① 动作原语 → 机器人 clip（词表一处定义，扩表=改这里/动作库，不动代码）──
  const PRIMS = {
    idle: 'Idle', stand: 'Standing', wave: 'Wave', nod: 'Yes', shake: 'No',
    jump: 'Jump', hop: 'WalkJump', dance: 'Dance', walk: 'Walking', run: 'Running',
    sit: 'Sitting', thumbsup: 'ThumbsUp', punch: 'Punch', droop: 'Death',
    // 叠加型原语（无 clip，走根变换/速度参数）：
    spin: null, pause: null,
  };
  // 2D 时代动作名 → 3D 原语（旧信封无缝兼容；猜不中的进「待学习缺口」日记）
  const ALIAS = {
    // v1.0 清单 ID（2026-12-27 用户命名规范）→内部动作
    greet_wave: 'wave', shake_head: 'shake', happy_cheer: 'cheer', thumbs_up: 'thumbsup',
    point_forward: 'point',
    happy: 'jump', giggle: 'hop', stretch: 'thumbsup', think: 'idle',
    greet: 'wave', bye: 'wave', agree: 'nod', refuse: 'shake', angry: 'punch',
    sleep: 'sit', wake: 'jump', land: 'hop', enter: 'hop',
  };
  // 活动态（pet-sync activity）→ 3D 行为
  const STATE_ACTS = { thinking: 'idle', working: 'stand', done: 'thumbsup', error: 'shake', idle: 'idle' };

  const state = {
    active: false, ready: false, busy: false,
    scene: null, camera: null, renderer: null, mixer: null,
    model: null, actions: {}, current: null, currentName: '',
    clipLive: false, clipBones: null, // P1-1：clip 播放态 + clip 轨道驱动骨集
    host: null, raf: 0, clock: null,
    queue: Promise.resolve(), entered: false,
    idleTimer: 0, spinTween: null,
    // 听拍跳舞（2026-12-27 用户令「播放音乐还能跳舞」）：拍点驱动的程序化律动层，
    // 叠在 clip 之上（bob/sway/yaw 三偏移），舞蹈底 clip=Dance，拍点对齐靠相位归零自愈
    dance: { on: false, bpm: 0, phase: 0, energy: 0, bob: 0, sway: 0, fade: 0, baseY: 0, yawBase: 0, beats: 0 },
  };

  // ── ③ 动作日记（学习闭环原料）──
  const JOURNAL_KEY = 'openmate-pet-action-journal-v1';
  function journal(entry) {
    try {
      const list = JSON.parse(localStorage.getItem(JOURNAL_KEY) || '[]');
      list.push(Object.assign({ ts: Date.now() }, entry));
      while (list.length > 500) list.shift();
      localStorage.setItem(JOURNAL_KEY, JSON.stringify(list));
    } catch { /* 私隐模式/配额=静默 */ }
    try {
      const ch = new BroadcastChannel('openmate-pet-sync-v1');
      ch.postMessage({ ev: { t: 'pet-action-journal', entry: Object.assign({ ts: Date.now() }, entry) }, origin: 'pet3d' });
      ch.close();
    } catch { /* noop */ }
  }

  // ── ④ 自学习动作库（后端热写 actionlib.json）──
  let LIB = {};
  async function loadLib(url) {
    try {
      const r = await fetch(url || 'pet3d/actionlib.json?v=1227d', { cache: 'no-store' });
      if (r.ok) { LIB = await r.json() || {}; DBG('actionlib', Object.keys(LIB).length, '招式'); }
    } catch { LIB = {}; }
    return LIB;
  }

  // ── ② 组合语法：'jump+spin360+nod*2' → [{prim, times, deg, speed}] ──
  // 未命中的词进 missed（=学习缺口，④拿去长本事），命中的照拼
  function parseSeq(name) {
    const libHit = LIB[name];
    const raw = libHit ? (libHit.seq || name) : String(name || '');
    const speed = libHit && libHit.speed ? libHit.speed : 1;
    const steps = [];
    const missed = [];
    for (const part of raw.split('+')) {
      const m = part.trim().match(/^([a-z_]+)(\d*)(?:\*(\d+))?$/i);
      if (!m) { if (part.trim()) missed.push(part.trim()); continue; }
      let prim = (m[1] || '').toLowerCase();
      const num = m[2] ? parseInt(m[2], 10) : 0;      // spin360 → 360°
      const times = m[3] ? parseInt(m[3], 10) : 1;     // nod*2 → 两次
      // 语义回退（v1.0 清单）：程序化动作库的名字同样有效（surprised/facepalm…）
      if (!PRIMS[prim] && !PROC_ACTS[prim]) prim = ALIAS[prim] || prim;
      if (PRIMS[prim] === undefined && !PROC_ACTS[prim]) { missed.push(part.trim()); continue; } // 未知词=缺口
      steps.push({ prim, times: Math.max(1, Math.min(8, times)), deg: prim === 'spin' ? (num || 360) : 0, speed });
    }
    return { steps: steps.length ? steps : [{ prim: 'idle', times: 1, deg: 0, speed }], missed };
  }

  // ── VRM 标准件装载（three-vrm 系 vendored ESM，零 CDN）────────────────────
  // 弹簧骨+MToon+表情的资产层真源（2027-01-01「提线木偶感」根治）。动态 import
  // 失败=null=回落现有 r128 裸装载路（永不裸体）。绝对 URL 引入：pet3d.js 是经典
  // 脚本，import() 的相对解析基准不牢靠——按 pet3d.js 自身 URL 锚定一次。
  const SELF_URL = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src)
    || (typeof location !== 'undefined' ? location.href : '');
  let V_MODS = null;
  let V_PROMISE = null;
  function ensureVrmMods() {
    if (window.__petVrmOff) return Promise.resolve(null); // 调试钩子：强制裸装载路（回落验证用）
    if (V_MODS) return Promise.resolve(V_MODS);
    if (!V_PROMISE) {
      const u = (f) => new URL('./lib/' + f, SELF_URL || 'pet3d/pet3d.js').href;
      V_PROMISE = Promise.all([
        import(u('three-0.170.0.module.js')),
        import(u('three-vrm-3.7.0.module.js')),
        import(u('GLTFLoader-0.170.0.module.js')),
      ]).then(([T, V, G]) => {
        const mods = {
          THREE: T.default || T,
          VRM: V.VRM, VRMUtils: V.VRMUtils, VRMLoaderPlugin: V.VRMLoaderPlugin,
          GLTFLoader: G.GLTFLoader,
        };
        if (!mods.THREE || !mods.VRMLoaderPlugin || !mods.GLTFLoader || !mods.GLTFLoader.prototype.register) {
          throw new Error('vrm module shape mismatch');
        }
        V_MODS = mods;
        DBG('vrm modules ready, three r' + mods.THREE.REVISION);
        return V_MODS;
      }).catch((e) => {
        DBG('vrm modules fail → bare path', e);
        V_PROMISE = null; // 允许下次开机重试
        return null;
      });
    }
    return V_PROMISE;
  }
  // VRM 专属装载路：VRMLoaderPlugin 解析 VRMC_vrm（three-vrm 自带 0.x 兼容层）。
  // autoUpdateHumanBones:false=humanoid.update() 不把 normalized 静息姿态覆写进
  // raw 骨——姿态真源留在业务层角度累加器（否则每帧姿势被重置回 T-pose）。
  function loadVrm(mods, url, onOk, onFail) {
    let loader;
    try {
      loader = new mods.GLTFLoader();
      loader.register((parser) => new mods.VRMLoaderPlugin(parser, { autoUpdateHumanBones: false }));
    } catch (e) { onFail(e); return; }
    loader.load(url, (g) => {
      if (!g || !(g.userData && g.userData.vrm)) { onFail(new Error('no VRMC_vrm in file')); return; }
      onOk(g);
    }, undefined, onFail);
  }
  // 表情/口型 → VRM1 preset 映射（three-vrm 0.x 兼容层同名归一：a→aa、joy→happy）
  const VRM_FACE_PRESET = {
    Joy: 'happy', joy: 'happy', Happy: 'happy', happy: 'happy',
    Angry: 'angry', angry: 'angry', Sorrow: 'sad', sad: 'sad', sorrow: 'sad',
    Fun: 'relaxed', fun: 'relaxed', Relaxed: 'relaxed', relaxed: 'relaxed',
    Surprised: 'surprised', surprised: 'surprised', Surprise: 'surprised',
    Blink: 'blink', blink: 'blink', Neutral: 'neutral', neutral: 'neutral',
  };
  const VRM_MOUTH_PRESET = {
    A: 'aa', I: 'ih', U: 'ou', E: 'ee', O: 'oh',
    a: 'aa', i: 'ih', u: 'ou', e: 'ee', o: 'oh',
    aa: 'aa', ih: 'ih', ou: 'ou', ee: 'ee', oh: 'oh',
  };

  // ── three.js 生命周期 ──
  // 重挂画布：root 被重绘清空后（形象二次注入）复用已有场景，不重载模型
  function remount(host) {
    if (!state.renderer) return boot(host);
    state.host = host;
    if (state.view && state.view.parentNode !== document.body) document.body.appendChild(state.view); // 显示层钉视口
    resize();
    return true;
  }

  // 换款=整场重建（2026-12-27「换款不换模型」根修：remount 复用旧场景，模型永远
  // 是第一只——同款重挂才 remount，换款必须拆场重建）。
  function teardown() {
    try {
      if (state.raf) cancelAnimationFrame(state.raf);
      // 资源全清（2027-01-01 审查 P1-6 根修）：原不 dispose 几何/材质/贴图、显示层
      // <img> 也不摘=换款泄漏显存/DOM。traverse 逐件 dispose + 摘显示层 + 回收帧 URL。
      if (state.model) {
        state.model.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
          mats.forEach((m) => {
            Object.keys(m).forEach((k) => {
              const v = m[k];
              if (v && v.isTexture) v.dispose();
            });
            if (m.dispose) m.dispose();
          });
        });
      }
      if (state.view && state.view.parentNode) state.view.parentNode.removeChild(state.view);
      if (state.disposeBlit) { try { state.disposeBlit(); } catch { /* noop */ } state.disposeBlit = null; }
      if (state.renderer) state.renderer.dispose();
    } catch { /* 拆场失败不阻断重建 */ }
    state.renderer = null; state.scene = null; state.model = null;
    state.mixer = null; state.actions = {}; state.current = null;
    state.ready = false; state.entered = false; state.specRig = null; state.eyes = null;
    state.vrm = null; state.vrmBare = false; state.faceBase = null; // VRM 实例/回落标记/朝向基准随拆场清（防跨款残留）
    state.tickFn = null; // 旧帧循环交还（看门狗只推当前世代的 tick）
    state.clipLive = false; state.clipBones = null;
    state.bootGen = (state.bootGen || 0) + 1; // P1-5：拆场=旧世代闭包全部作废
    if (state.dance) { state.dance.on = false; state.dance.fade = 0; }
    state.vrmaDance = null; state.spine = null; // 批次B 态随拆场清（防跨款残留）
    state.vrmaSettle = null; state.com = null; state.breath = null; state.headFollowSt = null; // 自然度层随拆场清
    state.spinTween = null;
  }

  // ── 眼球组件（2026-12-27 用户令：「眼睛能睁开，里面的眼球可以动」）──
  // GLB 款通用眼球：白眼球+黑瞳孔（怠速游移）+眼睑眨眼（开合）。定位=模型头区
  // （头顶下 16%、正面 +z）；参数款自带眼型（瞳孔/眨眼后走 specRig）。
  function attachEyes(THREE, model) {
    // 模型自带眼骨（2026-12-27 Blender 方案2定稿：EyeL/EyeR 随 GLB 固化=贴合不飘）：
    // 直接驱动模型眼骨（转骨=视线、缩骨=眨眼），不再运行时附加几何。
    const own = [];
    // VRM 数字人眼骨优先（J_Adj_L/R_FaceEye，排除 FaceEyeSet）；其余款按 EyeL/EyeR 名
    model.traverse((o) => {
      const n = o.name || '';
      if (/FaceEye$/i.test(n) && !own.includes(o)) own.push(o);
    });
    model.traverse((o) => { if (/^eye[lr]$/i.test(o.name || '') && !own.includes(o)) own.push(o); });
    if (own.length >= 2) {
      own.sort((a, b) => (a.name < b.name ? -1 : 1));
      state.eyes = { items: own.slice(0, 2).map((b) => ({ bone: b, meshes: [] })), r: 0 };
      window.__petEyeSkin = 'model-bones';
      window.__petEyeParent = own[0].parent ? own[0].parent.name : 'root';
      return state.eyes;
    }
    const bbox = new THREE.Box3().setFromObject(model);
    const size = bbox.getSize(new THREE.Vector3());
    const r = Math.max(0.05, size.y * 0.05);
    // 用户规格（三令合一定稿）：「改皮肤」「应该挂在皮肤上」「黑圆眼中增加眼球」——
    // 眼球做成蒙皮（SkinnedMesh+skinIndex/skinWeight 指到眼骨，眼骨挂头骨下）：
    // 与皮肤同一套骨架解算=随头部动画实时变形=真正一体；转眼骨=瞳孔游移、缩眼骨=眨眼。
    // 世界锚点=像素探针同帧对量实证（摆动抵消）：x=脸心+size.y·0.09、y=顶下 23%、
    // 间距 ±size.y·0.142、球径 size.y·0.05。
    const c = bbox.getCenter(new THREE.Vector3());
    model.updateWorldMatrix(true, true); // 必须先刷世界矩阵：否则换算拿恒等阵=错位
    let headBone = null;
    model.traverse((o) => { if (o.isBone && /head/i.test(o.name || '')) headBone = o; });
    const parent = headBone || model;
    const anchorWorld = new THREE.Vector3(c.x + size.y * 0.09, bbox.max.y - size.y * 0.23, c.z + size.z * 0.42);
    const dx = size.y * 0.142;
    const mkEye = (xoff, name, yoff) => {
      // 父级绑定版（2026-12-27 用户令「蒙皮不好使」——撤蒙皮/顶点组/Armature 修改器：
      // 眼球=普通 Mesh 组，attach 到头骨=纯父级链，蒙皮系统零接触）。
      const g = new THREE.Group();
      const parts = [
        [r * 0.8, 0xffffff, new THREE.Vector3()],
        [r * 0.42, 0x22262e, new THREE.Vector3(0, 0, r * 0.62)],
        [r * 0.12, 0xffffff, new THREE.Vector3(r * 0.2, r * 0.2, r * 0.78)],
      ];
      for (const [rad, color, off] of parts) {
        const m = new THREE.Mesh(new THREE.SphereGeometry(rad, 16, 12), new THREE.MeshToonMaterial({ color }));
        m.position.copy(off);
        g.add(m);
      }
      g.position.copy(anchorWorld.clone().add(new THREE.Vector3(xoff, yoff, 0)));
      parent.attach(g); // 父级绑定（保世界位姿挂头骨=随头部动画实时）
      g.userData.restScaleY = g.scale.y; // 骨架缩放补偿值（artifact scale≠1，眨眼须按它归一）
      return { bone: g, meshes: [] };
    };
    // 逐眼像素修正（同帧对量：左(+1.4,-6.5)px、右(-8.6,-1.3)px @55.8px/世界单位）
    const eyeL = mkEye(-dx + size.y * 0.0052, 'EyeL', size.y * 0.0243);
    const eyeR = mkEye(dx - size.y * 0.0321, 'EyeR', size.y * 0.0049);
    window.__petEyeParent = (headBone && headBone.name) || 'root';
    window.__petEyeSkin = eyeL.meshes.length ? 'skinned' : 'parented';
    state.eyes = { items: [eyeL, eyeR], r };
    return state.eyes;
  }

  function boot(host) {
    if (!window.THREE) return false;
    const modelKey = (host.dataset.spec ? 'spec:' + host.dataset.spec : (host.dataset.pet3d || 'robot'))
      + (window.__petModelUrl ? '@' + window.__petModelUrl : ''); // 换 url=换款：dedupe 键带源地址，换源强制重载不走 remount
    if (state.ready && state.renderer) {
      if (modelKey === state.modelKey) return remount(host); // 同款重挂=复用场景
      teardown(); // 换款=拆场重建
    }
    state.modelKey = modelKey;
    state.host = host;
    // boot 世代号（2027-01-01 审查 P1-5 根修）：换款 teardown 后，旧闭包的 onModel/
    // 重试回调仍会执行=把旧模型灌进新场景（竞态窗口 4.5s）。回调一律校验世代号。
    const bootGen = (state.bootGen = (state.bootGen || 0) + 1);
    // ── 装载路决策（2027-01-01 弹簧骨+MToon 根治「提线木偶感」）：three-vrm 标准件
    // （vendored three 0.170 全栈）优先，import 失败/关闸=回落现有 r128 裸装载路。
    // stage 构建延后到决策落定；两路都汇合同一 tick/看门狗渲染循环（分支禁早退）。
    ensureVrmMods().then((mods) => {
      if (bootGen !== state.bootGen) return; // P1-5：换款后旧决策=弃
      try {
        buildStage(host, bootGen, mods);
      } catch (e) {
        DBG('stage build fail', e);
        window.__petErrs = window.__petErrs || [];
        window.__petErrs.push('stage: ' + String(e && e.message));
        if (mods) { try { buildStage(host, bootGen, null); return; } catch (e2) { DBG('bare stage fail', e2); } }
        if (typeof window.__onPet3DLoadFail === 'function') window.__onPet3DLoadFail();
      }
    });
    return true;
  }

  // stage 构建（原 boot 主体）：mods=three-vrm 装载路（vendored 0.170 全栈）/ null=裸装载路（r128）
  function buildStage(host, bootGen, mods) {
    const THREE = mods ? mods.THREE : window.THREE;
    // 画布铺满窗体（2026-12-27 用户报「机器人太大窗口没显示下」根因①：此前画布
    // 挤在 2D 精灵的 120×132 小格子里）；气泡区由页层 CSS 留出，此处只管填满。
    host.style.position = 'absolute';
    host.style.left = '0';
    host.style.right = '0';
    host.style.top = PET_VIEW_TOP + 'px'; // P1-11：与画布高/显示层同源常量
    host.style.bottom = '0';
    const w = window.innerWidth || 210, h = Math.max(1, (window.innerHeight || 345) - PET_VIEW_TOP);
    // 展示层=<img> DOM 图片通道（2026-12-27 用户机终审：气泡(DOM)可见、一切画布
    // (WebGL/2D)都不进透明窗合成层——显示面彻底弃画布，走与气泡同一条光栅管线）。
    // 3D 仍渲离屏 WebGL → toDataURL(WebP 带 alpha) → 双缓冲 img 换帧防闪烁。
    const glCanvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    const view = document.createElement('div');
    // 显示层=视口固定 (0,88)→窗底（2026-12-27 根因链：#stage 底右锚定+流式布局，
    // 气泡一显示吃 341px 把宠物挤出窗底——显示层脱离 DOM 流直接钉视口，谁也挤不走）。
    view.style.cssText = 'position:fixed;left:0;top:' + PET_VIEW_TOP + 'px;overflow:visible;z-index:1';
    const imgs = [new Image(), new Image()];
    imgs.forEach((im) => { im.alt = ''; im.style.cssText = 'position:absolute;left:0;top:0;display:none'; view.appendChild(im); });
    let front = imgs[0];
    let blitUrl = null;   // 当前帧 blob URL（换帧成功即回收上一帧）
    let blitSeq = 0;      // 换帧代际（乱序回帧=过期帧直接丢弃）
    let blitAt = 0;       // 30fps 节流
    const blit = (force) => {
      // 2027-01-01 审查 P1-3 根修：原每帧 glCanvas.toDataURL('image/webp')=主线程同步
      // 编码+大字符串=最大 GC 热点，双 img onload 还可能乱序回帧。改：限 30fps、
      // toBlob 异步编码（离主线程）、blob URL 换帧+createImageBitmap 预解码、
      // 代际防乱序、revokeObjectURL 回收旧帧。
      const now = performance.now();
      if (!force && now - blitAt < 33) return;
      blitAt = now;
      const vw = (window.innerWidth || 210), vh = Math.max(1, (window.innerHeight || 345) - PET_VIEW_TOP);
      const vws = vw + 'px', vhs = vh + 'px';
      if (view.style.width !== vws) view.style.width = vws;
      if (view.style.height !== vhs) view.style.height = vhs;
      const seq = ++blitSeq;
      const swap = (url) => {
        if (seq !== blitSeq) { URL.revokeObjectURL(url); return; } // 已有新帧=本帧作废
        const back = (front === imgs[0]) ? imgs[1] : imgs[0];
        back.onload = () => {
          if (seq !== blitSeq) { URL.revokeObjectURL(url); return; } // 乱序回帧=丢
          back.style.width = vws; back.style.height = vhs;
          back.style.display = 'block';
          front.style.display = 'none';
          front = back;
          if (blitUrl) URL.revokeObjectURL(blitUrl); // 旧帧 URL 回收（GC 根修）
          blitUrl = url;
        };
        back.onerror = () => { URL.revokeObjectURL(url); };
        back.src = url;
      };
      if (glCanvas.toBlob) {
        glCanvas.toBlob((blob) => {
          if (!blob || seq !== blitSeq) return;
          const url = URL.createObjectURL(blob);
          if (typeof createImageBitmap === 'function') {
            createImageBitmap(blob).then((bmp) => { // 预解码（异步离主线程），成功才换帧
              if (bmp && bmp.close) bmp.close();
              swap(url);
            }).catch(() => swap(url));
          } else {
            swap(url);
          }
        }, 'image/webp', 0.92);
      } else {
        // 老内核无 toBlob=退化同步路径（仍保代际防乱序）
        const back = (front === imgs[0]) ? imgs[1] : imgs[0];
        back.onload = () => {
          if (seq !== blitSeq) return;
          back.style.width = vws; back.style.height = vhs;
          back.style.display = 'block';
          front.style.display = 'none';
          front = back;
        };
        back.src = glCanvas.toDataURL('image/webp', 0.92);
      }
    };
    host.innerHTML = ''; // 3D 上场=单一形象，不叠影
    document.body.appendChild(view);
    state.view = view; state.glCanvas = glCanvas; state.blit = blit;
    state.disposeBlit = () => { if (blitUrl) { URL.revokeObjectURL(blitUrl); blitUrl = null; } }; // P1-6：拆场回收帧 URL
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 100);
    // 竖窗构图：全身居中、稍俯视
    camera.position.set(0, 1.35, 3.35);
    camera.lookAt(0, 1.02, 0);
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x8d93a6, 1.15); // toon 款压灯用（见 spec 分支）
    scene.add(hemiLight);
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(3, 6, 4); key.castShadow = true; scene.add(key);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(2.2, 48), new THREE.ShadowMaterial({ opacity: 0.2 }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

    state.scene = scene; state.camera = camera; state.renderer = renderer; state.clock = new THREE.Clock();
    state.THREE = THREE; // 批次B：触摸射线/质量档按装载路取 three（r128 或 vendored 0.170）
    applyQuality(readQuality()); // ⑤ 质量档开机恢复（localStorage 持久化）
    // 取证钩子（2026-12-27 构图评审）：同帧回读画布像素——绕开 headless 抓屏丢 WebGL 合成层
    state.capture = () => {
      try {
        renderer.render(scene, camera);
        blit(true); // 取证=强制换帧（不等 30fps 节流）
        return glCanvas.toDataURL('image/png'); // 读渲染源（展示层=img 无法回读）
      } catch (e) { return ''; }
    };

    let glbTries = 0;
    const onModel = (g) => {
      if (bootGen !== state.bootGen) return; // P1-5：旧世代闭包=弃（防换款竞态污染新场景）
      const model = g.scene;
      // three-vrm 装载路产物（2027-01-01）：VRM 实例=弹簧骨/MToon/表情/lookAt 全套
      // 真源；非 VRM（GLB/生成款）为 null。VRM 0.x 朝向由 faceBase=π 转正（下方）。
      const vrm = (g.userData && g.userData.vrm) || null;
      state.vrm = vrm;
      model.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      scene.add(model);
      state.model = model;
      // 发片盖脸急救——仅裸装载路（robot.glb 兼容，2027-01-01）：裸加载无 MToon 透明
      // 排序，发片 alpha 半透被画在脸上，alphaTest+depthWrite=发片有深度、不糊脸。
      // VRM 路已被 three-vrm MToon 替换（自管透明排序），不再硬切。
      if (!vrm) {
        model.traverse((o) => {
          const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
          mats.forEach((m) => {
            if (!m) return;
            if (m.transparent && m.map && m.alphaTest === 0) { m.alphaTest = 0.5; m.depthWrite = true; }
            if (m.side === undefined) m.side = 2;
          });
        });
      }
      // 自动取景（2026-12-27 用户报「机器人太大窗口没显示下」根修②）：按模型包围盒
      // 自适配镜头距离与注视点——竖窗留 8% 边距、宽度不够时以宽为准，任何模型都不切边。
      // 只量真实网格（2026-12-27 实测：setFromObject 连骨骼辅助节点一起算=sizeX 虚高
      // 6.6 vs 身高 4.8，宽规则把镜头推远一倍=机器人缩成小不点）。
      const bbox = new THREE.Box3();
      model.updateWorldMatrix(true, true); // 先刷世界矩阵（expandByObject 不刷父级=拿到局部坐标）
      model.traverse((o) => { if (o.isMesh && o.geometry) bbox.expandByObject(o); });
      const size = bbox.getSize(new THREE.Vector3());
      const center = bbox.getCenter(new THREE.Vector3());
      const fovRad = (camera.fov * Math.PI) / 180;
      // 取景余量 1.22（2026-12-27「抬胳膊手被切」：1.08 只够静止姿态，动作包络（抬臂/
      // 跳跃）出框）；宽度容差 1.3（T-pose 虚宽已封顶，抬臂侧伸再留 10% 余量）。
      let dist = (size.y * 1.22) / (2 * Math.tan(fovRad / 2));
      const hFov = 2 * Math.atan(Math.tan(fovRad / 2) * camera.aspect);
      const distW = (size.x * 1.1) / (2 * Math.tan(hFov / 2));
      // 立绘构图按身高（2026-12-27 用户机实证：SkinnedMesh 几何=绑定姿态 T-pose，
      // 宽度虚高 6.6 vs 站姿真宽 ~2.5）。宽度规则只对"真宽体"（sizeX≤身高 90% 的
      // 立绘角色不算）参与，且最多 +30%——否则 T-pose 虚宽永远把镜头推远 30%=
      // 画布小（用户实测）。主体永远按身高取景。
      if (size.x < size.y * 0.9) {
        dist = Math.max(dist, Math.min(distW, dist * 1.3));
      }
      state.fit = { sizeX: size.x, sizeY: size.y, dist, distH: (size.y * 1.08) / (2 * Math.tan(fovRad / 2)), distW };
      camera.position.set(center.x + dist * 0.28, center.y + size.y * 0.12, center.z + dist);
      // 注视点抬高（2026-12-28「窗口太小/气泡没地方」根修）：目标抬高=模型在画面下移，
      // 头顶上方留出 ~0.16×view 气泡区（云 84+尾 22=106px 零重叠全显）；原 -0.05 头贴顶。
      camera.lookAt(center.x, center.y + size.y * 0.09, center.z);
      if (!state.specRig) attachEyes(THREE, model); // GLB 款补眼球（用户令）
    // 嘴=口型 morph（数字人：原机器人加嘴+ a/i/u/e/o 五型，装配层写进模型）
    state.mouth = null; state.face = null;
    // 肢体=基线落手 + 动态手势层（用户令：「不能一直水平或一直 69°」=随说话一直动）
    // 轴根修 v3（2026-12-27 真因终局）：前两版失效=取轴时世界矩阵未刷新→getWorldQuaternion
    // 恒等阵→「世界 Z 的像」退化成骨局部 Z=骨长轴=纯扭转=手臂纹丝不动。改为 tick 首帧
    // （模型已入场景、矩阵定型）再取轴+落手，之后手势层叠其上。（skill 铁律：取世界坐标前
    // 必须 updateWorldMatrix(true,true)——这次照做了。）
    state.vrmBones = {};
    state.poseReady = false;
    // 姿势种子按模型来源分（2026-12-30 根修「胳膊放不下去/一只方向不对」）：
    // VRoid VRM 1.0（carnal）静息=T-pose，垂手需更大角度且符号与 Shino 相反；
    // Shino（robot.glb）沿用 2026-12-27 实测值。禁一套种子套所有模型。
    // 判据来自模型本身：VRoid 骨名（J_Bip_）= VRM 人形（carnal）；非 J_Bip = Shino/生成款
    state.modelIsVrm = false;
    if (state.model) state.model.traverse((o) => { if (o.isBone && /^J_Bip_/.test(o.name || '')) state.modelIsVrm = true; });
    const isVrmModel = !!state.modelIsVrm;
    // 朝向基准按模型来源（2026-12-30「数字人背对屏幕」）：VRM(carnal) 静息脸朝 +Z
    // =基准 0；Shino/robot.glb 沿用 π。一套基准套所有模型=该类全体背对。
    // VRM 0.x 静息脸朝 -Z（three-vrm 0.x 兼容层不转模型）=同 robot.glb 走 π。
    if (isVrmModel) state.faceBase = (vrm && vrm.meta && vrm.meta.metaVersion === '0') ? Math.PI : 0;
    const POSE_SEED = isVrmModel
      ? { UpperArmL: -1.57, UpperArmR: 1.57, LowerArmL: 0.12, LowerArmR: -0.12, ShoulderL: 0.08, ShoulderR: -0.08 }
      : { UpperArmL: -1.20, UpperArmR: 1.20, LowerArmL: -0.12, LowerArmR: 0.12, ShoulderL: -0.10, ShoulderR: 0.10 };
    model.traverse((o) => {
      const n = o.name || '';
      if (!o.isBone) return;
      // VRoid 真名是 J_Bip_L_UpperArm（侧别在中段）——归一成 UpperArmL；J_Bip_C_Spine→Spine
      const mm = n.match(/^J_Bip_([LCR])_(\w+)$/);
      const key = mm ? (mm[2] + (mm[1] === 'L' ? 'L' : mm[1] === 'R' ? 'R' : '')) : n.replace(/^J_Bip_C_/, '');
      if (!/^(UpperArmL|UpperArmR|LowerArmL|LowerArmR|HandL|HandR|Head|Neck|Spine|Chest|UpperChest|ShoulderL|ShoulderR|UpperLegL|UpperLegR|LowerLegL|LowerLegR|FootL|FootR)$/.test(key)) return;
      state.vrmBones[key] = { bone: o, seed: POSE_SEED[key] || 0, baseQ: null, axis: null };
    });
    // 面向镜头根修（2026-12-28「不能看屁股」）：不写死 180°——按相机实际方位求朝向角
    // （VRM 正面=局部 -Z，让正面正对相机）：θ=atan2(-dx,-dz)，相机在哪边都正面朝用户。
    // faceBase=按模型来源取朝向基准（2026-12-28 用户报「自己画的 3D 桌宠全背对屏幕」根修）：
    // GLB/VRM 款静息脸朝局部 -Z=需 +π 转正；PetSpec3D 程序生成款脸朝 +Z（脸件挂在
    // z=+0.44/0.475）=再 +π 就背对。生成路显式置 faceBase=0，GLB 路维持 π。
    model.rotation.y = Math.atan2(camera.position.x - model.position.x, camera.position.z - model.position.z) + (state.faceBase != null ? state.faceBase : Math.PI);
    state.faceYaw = model.rotation.y; // 舞步/转圈收势回位的基准
    // VRM 数字人（Shino 实测）：Face.baked 41 morph，口型 A/I/U/E/O=29-33、Blink=12、情绪 0-4
    let face = null;
    model.traverse((o) => { if (o.isMesh && o.morphTargetInfluences && o.morphTargetInfluences.length >= 41) face = o; });
    if (face) {
      const mk = (arr) => { const o = {}; arr.forEach(([k, i]) => { if (i < face.morphTargetInfluences.length) o[k] = { mesh: face, index: i, weight: 1 }; }); return o; };
      state.mouth = { vrm: mk([['A', 29], ['I', 30], ['U', 31], ['E', 32], ['O', 33]]) };
      state.face = mk([['Joy', 2], ['Angry', 0], ['Sorrow', 3], ['Fun', 1], ['Surprised', 4], ['Blink', 12]]);
    } else {
      model.traverse((o) => {
        if (/mouth/i.test(o.name || '') && o.morphTargetDictionary) state.mouth = { mesh: o, dict: o.morphTargetDictionary };
      });
    }
    // VRM 路表情/口型真源=expressionManager preset（happy/angry/sad/relaxed/surprised/blink
    // + aa/ih/ou/ee/oh viseme，2027-01-01 替换 morph 索引方案）；morph 表仅 GLB 路消费。
    // morph 表缺失时补壳（play/setState 靠 state.face 判表情能力）。
    if (vrm) {
      state.mouth = state.mouth || { mgr: true };
      state.face = state.face || { Joy: 1, Angry: 1, Sorrow: 1, Fun: 1, Surprised: 1, Blink: 1 };
    }
      state.fitTopY = bbox.max.y; // 头顶世界高（思考气泡贴头顶用）
      // 头顶偏移=盒顶-头骨（头骨投影+此偏移=头顶；盒顶投影本身 XY 双偏，弃用）
      try {
        model.updateWorldMatrix(true, true);
        const hb = (state.vrmBones && state.vrmBones.Head && state.vrmBones.Head.bone) || null;
        if (hb) state.headTopGap = bbox.max.y - hb.getWorldPosition(new THREE.Vector3()).y;
      } catch (e) { state.headTopGap = 0.2; }
      DBG('autofit size:', size.y.toFixed(2), 'dist:', dist.toFixed(2));
      state.mixer = new THREE.AnimationMixer(model);
      for (const clip of g.animations) {
        const a = state.mixer.clipAction(clip);
        a.clampWhenFinished = true;
        state.actions[clip.name] = a;
      }
      state.ready = true;
      if (state.chibi) chibi(true); // ⑤ Chibi 随换款重套（拆场不带旧缩放）
      DBG('model ready, clips:', g.animations.map((c) => c.name).join(','));
      if (window.__petBeacon) window.__petBeacon('3d-model-ok', { h: size.y.toFixed(2), dist: dist.toFixed(2) });
      // 换款完成钩（2027-01-01 命令回执闭环）：model 换完的 receipt 由它结算 + capabilities 重播
      if (typeof window.__onPet3DModelOk === 'function') { try { window.__onPet3DModelOk(); } catch { /* 钩子失败不扰主路 */ } }
      if (!state.entered) {
        state.entered = true;
        enter(); // 首次登场=跟斗云入场（用户要的仪式感，与 2D 同拍）
      } else {
        playPrim('idle', { speed: 0.92, loop: true });
      }
      scheduleIdleFidget();
    };
    // 参数化 3D 款（2026-12-27 用户令「全改3D」）：host 带规格 → pets3d.js 造型器，
    // 与 GLB 款同走 onModel 管线（同款自动取景/就绪/入场/舞蹈层）。
    // 2026-12-28 根修：此处原 `return true` 早退=跳过 tick()/RAF 看门狗=生成款从不渲染
    // （探针 frames=0 实锤）——改 specDone 落到同一渲染循环。
    let specDone = false;
    const specRaw = host.dataset.spec;
    if (specRaw) {
      try {
        const spec = JSON.parse(decodeURIComponent(specRaw));
        const built = window.PetSpec3D.build(THREE, spec);
        state.specRig = built.parts;
        state.faceBase = 0; // 生成款脸朝 +Z：朝向基准 0（GLB 款才是 π）
        onModel({ scene: built.group, animations: [] });
        // toon 款压灯（2026-12-27 评审实证：1.5/1.15 把 toon 基色冲成白；GLB 款不动）
        hemiLight.intensity = 0.62;
        key.intensity = 0.58;
        DBG('spec model ready, kind:', spec.kind);
        specDone = true; // 不早退：继续走 tick()/看门狗（2026-12-28）
      } catch (e) {
        DBG('spec build fail', e);
        if (window.__petBeacon) window.__petBeacon('3d-model-fail', { err: String((e && (e.message || e)) || 'unknown'), spec: 1 });
        if (typeof window.__onPet3DLoadFail === 'function') window.__onPet3DLoadFail();
        return false;
      }
    }
    // 模型加载=主路自愈（2026-12-27 用户令「禁保底遮丑」）：网络抖动重试 ×3，
    // 每次失败打点带真因；3 次仍败才报上层（探针留尸检线索，不拿 2D 顶替）。
    const loadModel = () => {
      if (bootGen !== state.bootGen) return; // P1-5：换款后旧重试链终止
      // 模型源（2026-12-29 用户投喂 carnal.vrm=VRoid VRM 1.0，作者 soulmate）：首选
      // carnal，连挂 3 次回落 robot.glb（Shino CC0）=永不裸体。缓存键 ?t= 每次唯一
      //（固定 ?v= 会永远吃旧件——模型换装不生效根因）。
      // 2026-12-30 用户投喂 VRM 1.0 数字人 carnal.vrm（54 骨/14 表情/五元音口型/弹簧骨）
      // =主力模型；装载失败回落 robot.glb（Shino CC0）=永不裸体。
      // 模型缓存键=版本制（2026-12-30「数字人不显示」深层根修）：?t=Date.now() 每次
      // 唯一会绕过浏览器缓存=21MB 每开窗重下（慢链=长空白）。改版本键：模型不变走缓存
      // 秒开；换装时改 MODEL_VER 即可失效。开发期 window.__petModelVer 可强制刷新。
      const MODEL_VER = (window.__petModelVer) || 'carnal-2026-12-30';
      const modelUrl = (window.__petModelUrl)
        || (glbTries < 1 ? 'pet3d/carnal.vrm?v=' + MODEL_VER : 'pet3d/robot.glb?v=' + MODEL_VER);
      const onFail = (via) => (e) => {
        if (bootGen !== state.bootGen) return; // P1-5：旧世代失败回调=静默弃
        DBG('model load fail', via, 'try', glbTries, e);
        if (window.__petBeacon) window.__petBeacon('3d-model-fail', { err: String((e && (e.message || e)) || 'unknown'), n: glbTries, via });
        if (via === 'vrm') {
          // three-vrm 路失败→回落现有裸装载路（同 URL 裸 GLTFLoader，永不裸体）
          state.vrmBare = true;
          setTimeout(loadModel, 400);
          return;
        }
        glbTries += 1;
        if (glbTries < 3) { setTimeout(loadModel, 1500); return; }
        journal({ source: 'system', act: '__model_load_fail' });
        state.ready = false;
        if (typeof window.__onPet3DLoadFail === 'function') window.__onPet3DLoadFail();
      };
      // VRM 专属装载路（three-vrm）：弹簧骨+MToon+表情/lookAt 全套接管；
      // 发片 alphaTest 急救不适用（MToon 自管透明排序）。失败走 onFail('vrm') 回落。
      if (mods && !state.vrmBare && /\.vrm(\?|$)/i.test(modelUrl)) {
        loadVrm(mods, modelUrl, onModel, onFail('vrm'));
        return;
      }
      // 裸装载路（robot.glb/生成款/VRM 回落）：GLTFLoader 按 stage 底座取（r128=原样）
      const loader = mods ? new mods.GLTFLoader() : new THREE.GLTFLoader();
      loader.load(modelUrl, onModel, undefined, onFail('bare'));
    };
    if (!specDone) loadModel(); // 生成款已就位=不走 GLB 加载（2026-12-28）

    const tick = () => {
      state.raf = requestAnimationFrame(tick);
      state.tickFrames = (state.tickFrames || 0) + 1;
      state.__lastFrame = performance.now();
      try {
        tickBody();
      } catch (e) {
        window.__petErrs = window.__petErrs || [];
        window.__petErrs.push('tick: ' + String(e && e.message));
      }
    };
    // RAF 看门狗（2026-12-27 实证 frames=1）：隐形窗/老显卡合成器会掐死 requestAnimationFrame
    // （定时器不受影响=心跳照跑、动画全瞎）。250ms 没来帧就手推一帧——动画永续。
    // 模块级只挂一次（2027-01-01 审查 P1-6 根修）：原每次 boot 新建 setInterval 永不
    // clear=定时器与旧闭包持续累积；看门狗只推当前世代的 tick（state.tickFn）。
    state.tickFn = tick;
    if (!state.watchdog) {
      state.watchdog = setInterval(() => {
        if (state.tickFn && performance.now() - (state.__lastFrame || 0) > 250) state.tickFn();
      }, 120);
    }
    const tickBody = () => {
      // dt 钳制（2027-01-02 红身根修）：窗口遮挡/后台节流后 getDelta 可返回几十秒，
      // vrm.update(大 dt)=弹簧骨积分发散→顶点 NaN→显卡渲染成满身红块。上限 100ms
      // （=最低 10fps 的真实时间步），卡顿帧走慢动作不炸物理。
      const dt = Math.min(state.clock.getDelta(), 0.1) || 0.016;
      if (state.mixer) state.mixer.update(dt * (state.timeScale || 1));
      // 生成款口型驱动（2026-12-28）：语音幅度 →口腔开合+下唇随动（与 VRM morph 同源 state.speak）
      if (state.specRig && state.specRig.mouthOpen) {
        const d = Math.max(0, Math.min(1, state.speak || 0));
        state.specRig.__md = (state.specRig.__md || 0) * 0.55 + d * 0.45;
        state.specRig.mouthOpen.scale.y = 0.05 + state.specRig.__md * 1.35;
        if (state.specRig.mouthJaw) state.specRig.mouthJaw.position.y = -0.045 - state.specRig.__md * 0.06;
      }
      if (state.spinTween) {
        const t = Math.min(1, (performance.now() - state.spinTween.t0) / state.spinTween.dur);
        state.model.rotation.y = state.spinTween.from + (state.spinTween.to - state.spinTween.from) * (t * t * (3 - 2 * t));
        if (t >= 1) state.spinTween = null;
      }
      // 舞蹈律动层（拍点驱动；程序化=任意 BPM 连续贴拍，不靠有限 clip 数）
      const d = state.dance;
      if (state.model && (d.on || d.fade > 0)) {
        const s = (state.fit && state.fit.sizeY) || 4.8;
        if (d.on) {
          d.phase += dt * Math.max(0.4, (d.bpm || 120) / 60);
          if (d.phase >= 1) d.phase -= Math.floor(d.phase);
          d.energy *= 0.985; // 无强拍能量衰减=摇摆渐柔，强拍又顶回来（呼吸感）
          const ph = d.phase * Math.PI * 2;
          const bobT = Math.sin(ph * 2) * s * 0.013 * (0.55 + d.energy);
          const swayT = Math.sin(ph) * 0.12 * (0.45 + d.energy);
          const yawT = Math.sin(ph) * 0.07 * (0.45 + d.energy);
          d.bob += (bobT - d.bob) * Math.min(1, dt * 14);
          d.sway += (swayT - d.sway) * Math.min(1, dt * 10);
          state.model.position.y = d.baseY + d.bob;
          state.model.rotation.z = d.sway;
          if (!state.spinTween) state.model.rotation.y = (state.faceYaw != null ? state.faceYaw : d.yawBase) + yawT;
        } else {
          // 舞停：0.6s 把偏移柔回 0（专项①：线性衰减→smootherstep 包络，端点不硬弹）
          d.fadeT = (d.fadeT || 0) + dt;
          d.fade = 1 - easeInOut(d.fadeT / 0.6);
          state.model.position.y = d.baseY + d.bob * d.fade;
          state.model.rotation.z = d.sway * d.fade;
          if (d.fade <= 0) { d.bob = 0; d.sway = 0; state.model.rotation.z = 0; }
        }
      }
      // 肢体三通道（2026-12-27 用户令「常用动作+伴乐跳舞」）：①动作库关键帧 ②正弦微动
      // （说话增强）③舞步踩点（phase 驱动腿/臂/头）。统一合成→骨骼应用=不打架。
      if (state.vrmBones) {
        const t = performance.now() / 1000;
        const sp = state.speak || 0;
        let amp = 0.35 + sp * 0.65;
        const B = state.vrmBones;
        // 世界矩阵定型后取轴（世界 Z/X/Y 在骨局部系的像）+基线落手。
        // 2026-12-29 根修「动作不动/胳膊方向不对」：首帧取轴=模型还在恒等姿态
        // （fit/朝向未落定）→17 根骨算出同一个轴=[0.27,0,-0.96] 实锤退化。
        // 改落定 3 帧后再取（fit+朝向+姿势种子都定了），轴才各归各骨。
        if (!state.poseReady && (state.tickFrames || 0) > 3) {
          state.model.updateWorldMatrix(true, true);
          const WZ = new THREE.Vector3(0, 0, 1);
          const WX = new THREE.Vector3(1, 0, 0);
          const WY = new THREE.Vector3(0, 1, 0);
          Object.keys(B).forEach((k) => {
            const b = B[k];
            const wq = new THREE.Quaternion();
            b.bone.getWorldQuaternion(wq);
            const inv = wq.clone().invert();
            b.axis = WZ.clone().applyQuaternion(inv).normalize();
            b.axisX = WX.clone().applyQuaternion(inv).normalize();
            b.axisY = WY.clone().applyQuaternion(inv).normalize();
            if (b.seed) b.bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(b.axis, b.seed));
            b.baseQ = b.bone.quaternion.clone();
          });
          state.poseReady = true;
        }
        const ang = {};
        // add 定义必须先于使用（2027-01-01 审查 P1-10 根修）：原 const add 定义在
        // STATE_FX loop 调用之后=TDZ ReferenceError，loop 非空（listening/thinking/away）
        // 即每帧炸。定义上移。
        const add = (role, ax, v) => {
          if (!v || !B[role]) return;
          ang[role] = ang[role] || {};
          ang[role][ax] = (ang[role][ax] || 0) + v;
        };
        const fx = STATE_FX[state.uiState] || null;
        const ampState = fx && fx.amp != null ? fx.amp : 1;
        if (fx && fx.loop) {
          Object.keys(fx.loop).forEach((r) => {
            const v = fx.loop[r];
            ['z', 'x', 'y'].forEach((ax) => add(r, ax, v[ax]));
          });
        }
        const pa = state.procAct;
        if (pa) {
          const u = Math.min(1, (performance.now() - pa.t0) / pa.dur);
          const pose = samplePose(pa.def, u);
          // 交叉淡化包络（2027-01-02 自然度专项①）：线性淡入淡出→smootherstep
          // ease-in-out（easeInOut）——起手/收势端点速度归零=预备/跟随缓冲，不硬进硬出。
          const fadeIn = easeInOut(u / 0.12);
          const fadeOut = u > 0.85 ? easeInOut((1 - u) / 0.15) : 1;
          const env = fadeIn * fadeOut;
          const scale = (state.procScale || 1) * env; // 语义强度→幅度
          Object.keys(pose).forEach((r) => {
            const v = pose[r];
            ['z', 'x', 'y'].forEach((ax) => add(r, ax, v[ax] * scale));
          });
          if (u >= 1) state.procAct = null;
        } else if (state.vrmaAct) {
          // VRMA 动作通道（2027-01-02 自然度专项①⑤）：.vrma 动捕轨道采样→同一角度
          // 累加器。起手包络 smootherstep（预备缓冲）+采样时间轴 warpEase 慢入慢出；
          // 收势不再包络渐出——改由 vrmaSettle 收势层接管末帧（0.4s 慢回静息，不硬切）。
          const va = state.vrmaAct;
          const u = Math.min(1, (performance.now() - va.t0) / (va.dur * 1000));
          const env = easeInOut(u / 0.12);
          const frame = window.PetVrma ? window.PetVrma.sample(va.rec, u, true) : {};
          const scale = env * (state.procScale || 1);
          Object.keys(frame).forEach((r) => {
            const v = frame[r];
            ['z', 'x', 'y'].forEach((ax) => { if (v[ax]) add(r, ax, v[ax] * scale); });
          });
          if (u >= 1) {
            // 衔接空窗根修⑤：抓末帧姿态副本进收势缓冲——vrmaSettle 层 0.4s
            // smootherstep 衰减回静息，叠在待机通道上=真交叉淡化，不硬切 idle。
            const pose = {};
            Object.keys(frame).forEach((r) => {
              const v = frame[r];
              pose[r] = { z: (v.z || 0) * scale, x: (v.x || 0) * scale, y: (v.y || 0) * scale };
            });
            state.vrmaSettle = { pose, t0: performance.now(), dur: 400, skip: true };
            state.vrmaAct = null;
          }
        } else if (state.vrmaDance && window.PetVrma) {
          // 音频驱动跳舞（批次B③）：舞蹈 VRMA 循环采样，优先于待机动捕（不抢 procAct/vrmaAct）
          const va = state.vrmaDance;
          const tSec = (performance.now() - va.t0) / 1000;
          const u = (tSec % va.dur) / va.dur;
          const frame = window.PetVrma.sample(va.rec, u);
          Object.keys(frame).forEach((r) => {
            const v = frame[r];
            ['z', 'x', 'y'].forEach((ax) => { if (v[ax]) add(r, ax, v[ax]); });
          });
        } else if ((state.vrmaIdle || state.idleChain) && window.PetVrma && !state.clipLive) {
          // 待机=真人动捕链（2027-01-02 新闻主播级专项②）：CMU 真人动捕加权轮换、
          // 条间交叉淡化 ≥0.5s、待机空窗 ≥8s 自然切下一条；动作结束自愈续播（不再
          // 挂起后永不恢复）。clip 播放期间挂起（2027-01-01 P1-1 不抢 mixer 骨骼）；
          // 旧 setIdleVrma 单条路径仍兼容（无链=单条循环）。
          idleChainLayer(dt, add);
        } else {
          // 正弦微动（无动作时的"活着"）——幅度乘状态系数（away=0.4）
          amp = amp * ampState;
          add('UpperArmL', 'z', Math.sin(t * 1.55) * 0.16 * amp + Math.sin(t * 0.47) * 0.10 * amp);
          add('UpperArmR', 'z', -Math.sin(t * 1.42 + 1.1) * 0.15 * amp - Math.sin(t * 0.53 + 0.6) * 0.11 * amp);
          add('UpperArmL', 'x', Math.sin(t * 0.9 + 0.3) * 0.10 * amp);
          add('UpperArmR', 'x', Math.sin(t * 1.05 + 2.0) * 0.10 * amp);
          add('LowerArmL', 'z', 0.12 + Math.sin(t * 1.9 + 0.8) * 0.13 * amp);
          add('LowerArmR', 'z', -0.12 - Math.sin(t * 1.75 + 1.9) * 0.13 * amp);
          add('LowerArmL', 'x', Math.sin(t * 1.22 + 1.4) * 0.12 * amp);
          add('LowerArmR', 'x', Math.sin(t * 1.36 + 0.2) * 0.12 * amp);
          add('HandL', 'y', Math.sin(t * 2.2 + 0.5) * 0.18 * amp);
          add('HandR', 'y', Math.sin(t * 2.0 + 1.7) * 0.18 * amp);
          add('Head', 'y', Math.sin(t * 0.82) * 0.10 + Math.sin(t * 0.31) * 0.06 + sp * Math.sin(t * 2.6) * 0.06);
          add('Head', 'x', Math.sin(t * 1.12 + 0.9) * 0.055 + sp * Math.sin(t * 3.1 + 1.2) * 0.05);
          add('Neck', 'x', Math.sin(t * 1.12 + 1.2) * 0.03);
          add('Spine', 'y', Math.sin(t * 0.42 + 0.7) * 0.05 + sp * Math.sin(t * 1.6) * 0.04);
          add('Spine', 'x', Math.sin(t * 0.63) * 0.028);
          add('ShoulderL', 'z', 0.10 + Math.sin(t * 1.3 + 2.2) * 0.05 * amp);
          add('ShoulderR', 'z', -0.10 - Math.sin(t * 1.2 + 0.4) * 0.05 * amp);
        }
        // 舞步踩点层：腿交替踩/臂摆/头晃——phase 由拍点（tapBeat）锁定=随乐踩点
        const d = state.dance;
        if (d && (d.on || d.fade > 0)) {
          const ph = d.phase * Math.PI * 2;
          const e = (0.45 + d.energy) * (d.on ? 1 : d.fade);
          add('UpperLegL', 'x', -Math.max(0, Math.sin(ph)) * 0.42 * e);
          add('UpperLegR', 'x', -Math.max(0, Math.sin(ph + Math.PI)) * 0.42 * e);
          add('LowerLegL', 'x', Math.max(0, Math.sin(ph)) * 0.55 * e);
          add('LowerLegR', 'x', Math.max(0, Math.sin(ph + Math.PI)) * 0.55 * e);
          add('UpperArmL', 'z', Math.sin(ph) * 0.55 * e);
          add('UpperArmR', 'z', -Math.sin(ph + Math.PI) * 0.55 * e);
          add('LowerArmL', 'z', 0.3 + Math.sin(ph * 2) * 0.35 * e);
          add('LowerArmR', 'z', -0.3 - Math.sin(ph * 2 + 1) * 0.35 * e);
          add('Head', 'z', Math.sin(ph) * 0.12 * e);
          add('Head', 'x', Math.sin(ph * 2) * 0.07 * e);
          add('Spine', 'y', Math.sin(ph) * 0.08 * e);
        }
        // ── 自然度层（2027-01-02 专项②③④⑤）：收势缓冲⑤→呼吸②→重心微移③（+踝补偿）
        // →脊柱跟随→头部跟随④。全部走 add() 同一累加器，乘法序 YXZ 不变。
        if (state.vrmaSettle) {
          // ⑤ VRMA 收势缓冲：末帧姿态以 1-easeInOut(t/0.4s) 衰减回静息，叠在
          // 待机通道（vrmaIdle/正弦微动）之上=交叉淡化——动作结束不再硬切。
          const st = state.vrmaSettle;
          if (st.skip) st.skip = false; // 创建帧已带满姿态（vrmaAct 分支刚叠过），不重复
          else {
            const p = Math.min(1, (performance.now() - st.t0) / st.dur);
            const k = 1 - easeInOut(p);
            Object.keys(st.pose).forEach((r) => {
              const v = st.pose[r];
              ['z', 'x', 'y'].forEach((ax) => { if (v[ax]) add(r, ax, v[ax] * k); });
            });
            if (p >= 1) state.vrmaSettle = null;
          }
        }
        // ② 呼吸 + ③ 重心微移：待机层（动作/舞步在播=压暗，呼吸相位照走=生理连续）
        const idleLayer = !state.procAct && !state.vrmaAct && !state.vrmaDance && !d.on;
        breathLayer(dt, add, idleLayer ? (state.vrmaIdle || state.idleChain ? 0.55 : 1) : 0);
        comDrift(dt, add, idleLayer ? 1 : 0);
        // ④ 脊柱跟随（批次B）：与头眼跟随同帧叠加，乘法序 YXZ 由累加器统一
        spineFollow(dt, add);
        headFollow(dt, add); // ④ 头部跟随柔化（k=8 时间恒定，眼快头慢）
        // ── 新闻主播级专项（2027-01-02）：⑥ 体态基线 → ⑦ 说话手势 → ⑧ 点头强调 ──
        anchorPosture(add); // ⑥ 站姿挺直+肩放松微沉（胸椎上提 1.5°、肩下沉 2°）
        talkGestureLayer(dt, add); // ⑦ 说话手势语系（句首起手势/强调换手势/句尾收势）
        headNodLayer(dt, add); // ⑧ 说话点头强调（关键词 ±2°，非机械均匀）
        Object.keys(ang).forEach((role) => {
          const b = B[role];
          if (!b || !b.baseQ) return;
          const v = ang[role];
          const q = new THREE.Quaternion();
          // 乘法序=Y,X,Z（2027-01-01 审查 P0 根修）：动捕分解是 YXZ 序，累加器原为
          // ZXY=转序扭曲（回归误差可达 180°，舞蹈/大臂幅动捕走样）。与 quatToEulerYXZ 同序。
          if (v.y) q.multiply(new THREE.Quaternion().setFromAxisAngle(b.axisY, v.y));
          if (v.x) q.multiply(new THREE.Quaternion().setFromAxisAngle(b.axisX, v.x));
          if (v.z) q.multiply(new THREE.Quaternion().setFromAxisAngle(b.axisZ || b.axis, v.z));
          // P1-1（clip 与骨骼覆盖层互斥根修）：clip 在播且本骨被 clip 轨道驱动=mixer
          // 本帧刚写过——覆盖层只在 clip 结果上右乘增量（clip 姿态保留、微动/动捕/舞步
          // 叠加可见）；其余骨照旧整帧覆盖（baseQ·ang 逐帧写全值=不累积漂移）。
          const mixerOwns = !!(state.clipLive && state.clipBones && state.clipBones.has(b.bone.name));
          if (mixerOwns) b.bone.quaternion.multiply(q);
          else b.bone.quaternion.copy(b.baseQ).multiply(q);
        });
      }
      // 视线+眨眼分路（2027-01-01）：VRM 路=lookAt（单位=度）+expression blink，
      // 全套走 three-vrm；GLB/生成款路=眼骨直驱（转骨=视线、缩骨=眨眼）。
      if (state.vrm && state.vrm.expressionManager) {
        const mgr = state.vrm.expressionManager;
        const now = performance.now() / 1000;
        if (state.vrmBlink === undefined) state.vrmBlink = now + 1.2 + Math.random() * 3.5;
        let blink = 1;
        if (now >= state.vrmBlink) {
          const ph = now - state.vrmBlink;
          if (ph > 0.15) state.vrmBlink = now + 1.2 + Math.random() * 4.2;
          else blink = Math.max(0.12, Math.abs(Math.cos(ph * Math.PI / 0.15)));
        }
        // squint（批次B② 摸头开心微动）：自动眨眼与 squint 取更强者
        const sq = performance.now() < (state.squintUntil || 0) ? (state.squintW || 0) : 0;
        try { mgr.setValue('blink', Math.max(0, Math.min(1, Math.max(1 - blink, sq)))); } catch { /* 无 blink preset=跳过 */ }
        const look = state.vrm.lookAt;
        if (look) {
          let yaw = 0, pitch = 0;
          const cur = window.__petCursor;
          if (cur && now - cur.t < 5) {
            const nx = ((cur.x - window.screenX) / Math.max(1, window.innerWidth)) * 2 - 1;
            const ny = ((cur.y - window.screenY) / Math.max(1, window.innerHeight)) * 2 - 1;
            yaw = Math.max(-0.24, Math.min(0.24, nx * 0.3));
            pitch = Math.max(-0.18, Math.min(0.18, -ny * 0.2));
          } else {
            yaw = Math.sin(now * 0.6) * 0.32 + Math.sin(now * 0.21) * 0.18;
            pitch = -Math.sin(now * 1.1) * 0.12;
          }
          // 眼跟随柔化（2027-01-02 专项④）：固定 0.12/帧→时间恒定 1-exp(-14dt)，
          // 帧率无关不抖；VRMLookAt.yaw/pitch 单位=度
          const kEye = smoothK(K_EYE, dt);
          state.lookYaw = (state.lookYaw || 0) + (yaw - (state.lookYaw || 0)) * kEye;
          state.lookPitch = (state.lookPitch || 0) + (pitch - (state.lookPitch || 0)) * kEye;
          look.yaw = state.lookYaw * 180 / Math.PI;
          look.pitch = state.lookPitch * 180 / Math.PI;
        }
      } else if (state.eyes) {
        // 眼球（蒙皮眼骨）：视线跟鼠标+随机眨眼（2026-12-27 用户方案：「跟随鼠标视线
        // +随机眨眼」；桌宠窗 pointer-events:none 收不到鼠标=光标由主进程推送 __petCursor，
        // 无数据/超 5s=退化扫视）。转骨=视线、缩骨=眨眼，与皮肤同拍。
        const now = performance.now() / 1000;
        state.eyes.items.forEach((e) => {
          if (e.nextBlink === undefined) e.nextBlink = now + 1.2 + Math.random() * 3.5;
          let blink = 1;
          if (now >= e.nextBlink) {
            const ph = now - e.nextBlink;
            if (ph > 0.15) e.nextBlink = now + 1.2 + Math.random() * 4.2;
            else blink = Math.max(0.12, Math.abs(Math.cos(ph * Math.PI / 0.15)));
          }
          let yaw = 0, pitch = 0;
          const cur = window.__petCursor;
          if (cur && now - cur.t < 5) {
            const nx = ((cur.x - window.screenX) / Math.max(1, window.innerWidth)) * 2 - 1;
            const ny = ((cur.y - window.screenY) / Math.max(1, window.innerHeight)) * 2 - 1;
            yaw = Math.max(-0.24, Math.min(0.24, nx * 0.3));
            pitch = Math.max(-0.18, Math.min(0.18, -ny * 0.2));
          } else {
            yaw = Math.sin(now * 0.6) * 0.32 + Math.sin(now * 0.21) * 0.18;
            pitch = -Math.sin(now * 1.1) * 0.12;
          }
          // 眼跟随柔化（2027-01-02 专项④）：固定 0.12/帧→时间恒定 1-exp(-14dt)
          const kEye = smoothK(K_EYE, dt);
          e.bone.rotation.y += (yaw - e.bone.rotation.y) * kEye;
          e.bone.rotation.x += (pitch - e.bone.rotation.x) * kEye;
          const restY = e.bone.userData && e.bone.userData.restScaleY ? e.bone.userData.restScaleY : 1;
          // squint（批次B②）：眨眼值取自动眨眼与 squint 的更强者
          const sq = performance.now() < (state.squintUntil || 0) ? (state.squintW || 0) : 0;
          const bl = Math.min(blink, 1 - sq);
          if (state.face && state.face.Blink) {
            const b = state.face.Blink;
            const cur = b.mesh.morphTargetInfluences[b.index];
            b.mesh.morphTargetInfluences[b.index] = cur + ((1 - bl) - cur) * 0.55;
          } else {
            e.bone.scale.y += (bl * restY - e.bone.scale.y) * 0.55;
          }
        });
      }
      // VRM 物理/表情层（2027-01-01 提线木偶根治）：每帧 VRM.update(dt)=springBone
      // （头发裙摆随动作飘）+lookAt+expressions+MToon 材质时钟。排在骨骼合成之后：
      // 弹簧骨吃本帧最终姿态；装载时 autoUpdateHumanBones:false=不会把姿态重置回静息。
      if (state.vrm) {
        try { state.vrm.update(dt); } catch (e) {
          window.__petErrs = window.__petErrs || [];
          window.__petErrs.push('vrm.update: ' + String(e && e.message));
        }
        // 弹簧骨空间钳制（2027-01-02 红身终修）：NaN 巡检零触发=病根是「有限漂移」——
        // 弹簧速度积分随时间缓慢发散（姿态逐帧硬写+物理追逐=能量泵入），发丝尾端飘到
        // 数米外=发片糊满全身看着「满身红」。物理硬约束：尾端离静息位 ≤35cm（头发裙摆
        // 物理上限）、单帧位移 ≤12cm（速度钳）。约束比祈祷稳：无论上游怎么炸，视觉
        // 永远收敛。超限即回静息位并记账（可观测）。
        const sbm = state.vrm.springBoneManager;
        if (sbm && sbm.joints) {
          sbm.joints.forEach((j) => {
            const t = j._currentTail, p = j._prevTail, rest = j._initialLocalChildPosition, bone = j.bone;
            if (!t || !rest || !bone) return;
            const RW = j._rw || (j._rw = new (state.THREE || window.THREE).Vector3());
            RW.copy(rest); bone.localToWorld(RW);
            const d = t.distanceTo(RW);
            if (!Number.isFinite(d) || d > 0.35) {
              t.copy(RW);
              if (p) p.copy(RW);
              state.springClamped = (state.springClamped || 0) + 1;
              if (state.springClamped % 50 === 1) window.__petBeacon && window.__petBeacon('pet-spring-clamp');
              return;
            }
            if (p) {
              const step = t.distanceTo(p);
              if (step > 0.12) { p.sub(t).normalize().multiplyScalar(0.12).add(t); } // 速度钳：p=t+dir*0.12
            }
          });
        }
      }
      // NaN 巡检+自愈（2027-01-02 红身根修②）：每 300 帧查一次骨四元数有限性，
      // 发现 NaN=遥测上报+弹簧骨重置+骨四元数归一（不静默烂成红块——可观测性铁律）。
      if (state.model && (state.nanScan = (state.nanScan || 0) + 1) % 300 === 0) {
        const THREE = state.THREE || window.THREE;
        let bad = false;
        state.model.traverse((o) => {
          const q = o.quaternion;
          if (q && !Number.isFinite(q.x + q.y + q.z + q.w)) { bad = true; q.set(0, 0, 0, 1); }
        });
        // 弹簧骨关节状态巡检（2027-01-02 红身复发根修②）：NaN 藏在 _currentTail/
        // _prevTail（Vector3 位置/速度），只查四元数查不到=发丝把全身糊成红色。
        const sbm = state.vrm && state.vrm.springBoneManager;
        if (sbm && sbm.joints) {
          sbm.joints.forEach((j) => {
            const t = j._currentTail, p = j._prevTail;
            if (t && !Number.isFinite(t.x + t.y + t.z)) { bad = true; if (j._initialLocalChildPosition) t.copy(j._initialLocalChildPosition); }
            if (p && !Number.isFinite(p.x + p.y + p.z)) { bad = true; if (j._initialLocalChildPosition) p.copy(j._initialLocalChildPosition); }
            const r = j._initialLocalRotation;
            if (j.bone && j.bone.quaternion && r && !Number.isFinite(j.bone.quaternion.x + j.bone.quaternion.y + j.bone.quaternion.z + j.bone.quaternion.w)) {
              bad = true; j.bone.quaternion.copy(r);
            }
          });
        }
        if (bad) {
          window.__petBeacon && window.__petBeacon('pet-nan-reset');
          try {
            if (state.vrm && state.vrm.springBoneManager && state.vrm.springBoneManager.reset) state.vrm.springBoneManager.reset();
          } catch (e) { /* noop */ }
        }
      }
      renderer.render(scene, camera);
      blit(); // 3D→2D 展示层（透明窗合成铁稳）——先出帧，几何回传在后（2026-12-28 帧序根修：
      // 回传若异常曾把整帧拖死=窗空白；渲染永远先行，回传只是旁路）
      // 头顶坐标回传（2026-12-27 用户令：思考气泡在头顶显示）——含跳舞/跳起动态位
      if (state.fitTopY !== undefined && window.__petHead && state.model) {
        // 头骨真身投影（2026-12-28 用户三连报「气泡在旁边」终修）：包围盒顶投影 XY 双偏
        // （实测投影(202,131) vs 头顶真实(250,70)）——包围盒顶是模型加载时的盒，不是头。
        // 头骨每帧取世界坐标（点头/跳舞/跳起都跟手），头顶偏移=盒顶-头骨（fit 时量一次）。
        const headBone = state.vrmBones && state.vrmBones.Head && state.vrmBones.Head.bone;
        const hv = new THREE.Vector3();
        if (headBone) {
          headBone.getWorldPosition(hv);
          hv.y += (state.headTopGap != null ? state.headTopGap : 0.2);
        } else {
          hv.set(state.model.position.x, state.fitTopY + (state.model.position.y || 0), state.model.position.z);
        }
        hv.project(camera);
        // 投影到画布实测矩形（2026-12-28「气泡悬空」根修：此前写死 TOP=56 偏移=窗型一变就
        // 整体错位——NDC→屏幕必须落在 renderer 画布的真实位置上）。
        // 画布是离屏的（getBoundingClientRect=全零）——显示真身=<img> 展示层（state.view），
        // 投影必须挂它的矩形（2026-12-28 像素探针实锤）。
        // rect 缓存（2027-01-01 审查 P1-4 根修）：原每帧 getBoundingClientRect×2=每帧强制
        // 布局热点；改仅 resize/尺寸变化时重测缓存，帧内只做无布局的尺寸比对。
        const winW = window.innerWidth || 210, winH = Math.max(1, (window.innerHeight || 345) - PET_VIEW_TOP);
        let R = state.headRect;
        if (!R || R.width !== winW || R.height !== winH) {
          const vw = state.view ? state.view.getBoundingClientRect() : null;
          R = state.headRect = (vw && vw.width)
            ? { left: vw.left, top: vw.top, width: vw.width, height: vw.height }
            : { left: 0, top: PET_VIEW_TOP, width: winW, height: winH };
        }
        const anchorX = R.left + (hv.x * 0.5 + 0.5) * R.width;
        const anchorY = R.top + (-hv.y * 0.5 + 0.5) * R.height;
        state.lastAnchor = [Math.round(anchorX), Math.round(anchorY), hv.x, hv.y, R.left, R.top, R.width, R.height];
        window.__petHead(anchorX, anchorY); // 底边贴头顶
      }
    };
    tick();
    state.ready = state.ready || false;
    return true;
  }

  function resize() {
    if (!state.renderer || !state.host) return;
    // 尺寸单源（2027-01-01 审查 P1-11）：与 boot 同一常量/同一算法——原取
    // host.clientHeight（≈innerHeight-88）而画布按 innerHeight-56 建=resize 后压扁。
    const w = window.innerWidth || 210, h = Math.max(1, (window.innerHeight || 345) - PET_VIEW_TOP);
    state.renderer.setSize(w, h);
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix(); // resize 必同步投影矩阵（否则纵横比失真）
    state.headRect = null; // P1-4：rect 缓存失效，下次回传重测
  }


  // ── 程序化动作库（2026-12-27 用户令「今晚必须实现常用动作+伴乐跳舞」）────────
  // Shino 无动画剪辑=关键帧程序化（open-annie 手 K 剪辑库的原生同款思路）；
  // 帧格式 {t:0..1, p:{骨:{z/x/y:弧度}}}，smoothstep 插值，末帧 {}=自然回位。
  // 符号约定（实测）：UpperArmL z+ =举、UpperArmR z- =举；腿 x+ =抬/ x- =踢。
  const PROC_ACTS = {
    wave: { dur: 1500, frames: [
      { t: 0, p: {} },
      { t: 0.15, p: { UpperArmR: { z: -2.0, x: -0.15 }, LowerArmR: { z: -0.6 }, Head: { z: 0.06, y: 0.12 } } },
      { t: 0.32, p: { UpperArmR: { z: -2.0, x: -0.15 }, LowerArmR: { z: -1.1 }, HandR: { y: 0.5 } } },
      { t: 0.50, p: { UpperArmR: { z: -2.0, x: -0.15 }, LowerArmR: { z: -0.35 }, HandR: { y: -0.5 } } },
      { t: 0.68, p: { UpperArmR: { z: -2.0, x: -0.15 }, LowerArmR: { z: -1.1 }, HandR: { y: 0.5 } } },
      { t: 0.85, p: { UpperArmR: { z: -1.6, x: -0.1 }, LowerArmR: { z: -0.6 } } },
      { t: 1, p: {} },
    ] },
    nod: { dur: 1100, frames: [
      { t: 0, p: {} }, { t: 0.28, p: { Head: { x: 0.34 }, Neck: { x: 0.1 } } },
      { t: 0.52, p: { Head: { x: -0.06 } } }, { t: 0.76, p: { Head: { x: 0.3 } } }, { t: 1, p: {} },
    ] },
    shake: { dur: 1200, frames: [
      { t: 0, p: {} }, { t: 0.25, p: { Head: { y: -0.38 } } }, { t: 0.48, p: { Head: { y: 0.38 } } },
      { t: 0.72, p: { Head: { y: -0.26 } } }, { t: 1, p: {} },
    ] },
    cheer: { dur: 1700, frames: [
      { t: 0, p: {} },
      { t: 0.22, p: { UpperArmL: { z: 2.5 }, UpperArmR: { z: -2.5 }, LowerArmL: { z: 0.5 }, LowerArmR: { z: -0.5 }, Head: { x: -0.12 }, Spine: { x: -0.05 } } },
      { t: 0.5, p: { UpperArmL: { z: 2.15 }, UpperArmR: { z: -2.15 }, LowerArmL: { z: 0.95 }, LowerArmR: { z: -0.95 }, Head: { x: -0.04 } } },
      { t: 0.78, p: { UpperArmL: { z: 2.5 }, UpperArmR: { z: -2.5 }, LowerArmL: { z: 0.5 }, LowerArmR: { z: -0.5 }, Head: { x: -0.12 } } },
      { t: 1, p: {} },
    ] },
    shrug: { dur: 1600, frames: [
      { t: 0, p: {} },
      { t: 0.28, p: { ShoulderL: { z: 0.5 }, ShoulderR: { z: -0.5 }, UpperArmL: { z: 0.35, x: 0.3 }, UpperArmR: { z: -0.35, x: 0.3 }, LowerArmL: { z: 0.7, x: 0.5 }, LowerArmR: { z: -0.7, x: 0.5 }, HandL: { y: 0.45 }, HandR: { y: -0.45 }, Head: { z: 0.08, y: 0.1 } } },
      { t: 0.62, p: { ShoulderL: { z: 0.5 }, ShoulderR: { z: -0.5 }, UpperArmL: { z: 0.35, x: 0.3 }, UpperArmR: { z: -0.35, x: 0.3 }, LowerArmL: { z: 0.7, x: 0.5 }, LowerArmR: { z: -0.7, x: 0.5 }, HandL: { y: 0.45 }, HandR: { y: -0.45 }, Head: { z: 0.08, y: 0.1 } } },
      { t: 1, p: {} },
    ] },
    think: { dur: 2200, frames: [
      { t: 0, p: {} },
      { t: 0.25, p: { UpperArmR: { z: -0.55, x: -0.8 }, LowerArmR: { z: -1.75 }, HandR: { x: 0.35 }, Head: { z: 0.14, y: -0.18, x: 0.08 }, Neck: { x: 0.06 } } },
      { t: 0.65, p: { UpperArmR: { z: -0.55, x: -0.8 }, LowerArmR: { z: -1.7 }, HandR: { x: 0.35 }, Head: { z: 0.1, y: -0.14, x: 0.11 }, Neck: { x: 0.06 } } },
      { t: 1, p: {} },
    ] },
    point: { dur: 1500, frames: [
      { t: 0, p: {} },
      { t: 0.28, p: { UpperArmL: { z: 0.2, x: -1.35 }, LowerArmL: { z: -0.12 }, HandL: { x: -0.2 }, Head: { y: 0.22, x: -0.05 } } },
      { t: 0.68, p: { UpperArmL: { z: 0.2, x: -1.35 }, LowerArmL: { z: -0.12 }, HandL: { x: -0.2 }, Head: { y: 0.18, x: -0.05 } } },
      { t: 1, p: {} },
    ] },
    clap: { dur: 1600, frames: [
      { t: 0, p: {} },
      { t: 0.16, p: { UpperArmL: { z: 0.55, x: -0.65 }, UpperArmR: { z: -0.55, x: -0.65 }, LowerArmL: { z: 0.95 }, LowerArmR: { z: -0.95 }, HandL: { y: 0.35 }, HandR: { y: -0.35 } } },
      { t: 0.33, p: { UpperArmL: { z: 0.55, x: -0.65 }, UpperArmR: { z: -0.55, x: -0.65 }, LowerArmL: { z: 1.18 }, LowerArmR: { z: -1.18 }, HandL: { y: 0.15 }, HandR: { y: -0.15 } } },
      { t: 0.5, p: { UpperArmL: { z: 0.55, x: -0.65 }, UpperArmR: { z: -0.55, x: -0.65 }, LowerArmL: { z: 0.9 }, LowerArmR: { z: -0.9 }, HandL: { y: 0.35 }, HandR: { y: -0.35 } } },
      { t: 0.67, p: { UpperArmL: { z: 0.55, x: -0.65 }, UpperArmR: { z: -0.55, x: -0.65 }, LowerArmL: { z: 1.18 }, LowerArmR: { z: -1.18 }, HandL: { y: 0.15 }, HandR: { y: -0.15 } } },
      { t: 1, p: {} },
    ] },
    jump: { dur: 1300, frames: [
      { t: 0, p: {} },
      { t: 0.25, p: { UpperLegL: { x: 0.55 }, UpperLegR: { x: 0.55 }, LowerLegL: { x: -0.85 }, LowerLegR: { x: -0.85 }, UpperArmL: { z: 1.6 }, UpperArmR: { z: -1.6 }, Spine: { x: 0.12 } } },
      { t: 0.5, p: { UpperLegL: { x: -0.06 }, UpperLegR: { x: -0.06 }, LowerLegL: { x: 0.12 }, LowerLegR: { x: 0.12 }, UpperArmL: { z: 2.6 }, UpperArmR: { z: -2.6 }, Head: { x: -0.1 } } },
      { t: 0.75, p: { UpperLegL: { x: 0.45 }, UpperLegR: { x: 0.45 }, LowerLegL: { x: -0.7 }, LowerLegR: { x: -0.7 }, UpperArmL: { z: 1.8 }, UpperArmR: { z: -1.8 }, Spine: { x: 0.1 } } },
      { t: 1, p: {} },
    ] },
    bow: { dur: 1800, frames: [
      { t: 0, p: {} },
      { t: 0.3, p: { Spine: { x: 0.35 }, Head: { x: 0.3 }, Neck: { x: 0.12 }, UpperArmL: { x: 0.15 }, UpperArmR: { x: 0.15 } } },
      { t: 0.62, p: { Spine: { x: 0.35 }, Head: { x: 0.3 }, Neck: { x: 0.12 }, UpperArmL: { x: 0.15 }, UpperArmR: { x: 0.15 } } },
      { t: 1, p: {} },
    ] },
    stretch: { dur: 2000, frames: [
      { t: 0, p: {} },
      { t: 0.3, p: { UpperArmL: { z: 2.6, x: -0.3 }, UpperArmR: { z: -2.6, x: -0.3 }, Spine: { x: -0.15 }, Head: { x: -0.15 } } },
      { t: 0.62, p: { UpperArmL: { z: 2.6, x: -0.3 }, UpperArmR: { z: -2.6, x: -0.3 }, Spine: { x: -0.12 }, Head: { x: -0.12 } } },
      { t: 1, p: {} },
    ] },
    thumbsup: { dur: 1500, frames: [
      { t: 0, p: {} },
      { t: 0.3, p: { UpperArmR: { z: -1.15, x: -0.35 }, LowerArmR: { z: -1.55 }, HandR: { x: -0.25 }, Head: { z: 0.05, y: 0.1 } } },
      { t: 0.7, p: { UpperArmR: { z: -1.15, x: -0.35 }, LowerArmR: { z: -1.5 }, HandR: { x: -0.25 }, Head: { z: 0.05, y: 0.1 } } },
      { t: 1, p: {} },
    ] },
    happy: { dur: 1500, frames: [
      { t: 0, p: {} },
      { t: 0.3, p: { UpperArmL: { z: 2.1 }, UpperArmR: { z: -2.1 }, LowerArmL: { z: 0.7 }, LowerArmR: { z: -0.7 }, Head: { x: -0.1 }, Spine: { x: -0.05 } } },
      { t: 0.6, p: { UpperArmL: { z: 1.5 }, UpperArmR: { z: -1.5 }, LowerArmL: { z: 0.4 }, LowerArmR: { z: -0.4 }, Head: { x: -0.03 } } },
      { t: 1, p: {} },
    ] },
    laugh: { dur: 1800, frames: [
      { t: 0, p: {} },
      { t: 0.28, p: { Head: { x: -0.22 }, Spine: { x: -0.1, y: 0.08 }, UpperArmL: { z: 0.25 }, UpperArmR: { z: -0.25 }, LowerArmL: { z: 0.45 }, LowerArmR: { z: -0.45 } } },
      { t: 0.55, p: { Head: { x: -0.05 }, Spine: { x: -0.03, y: 0.02 }, UpperArmL: { z: 0.12 }, UpperArmR: { z: -0.12 } } },
      { t: 0.8, p: { Head: { x: -0.18 }, Spine: { x: -0.08, y: 0.06 } } },
      { t: 1, p: {} },
    ] },
    punch: { dur: 1200, frames: [
      { t: 0, p: {} },
      { t: 0.25, p: { UpperArmR: { x: -1.2, z: -0.3 }, LowerArmR: { z: -1.2 }, Spine: { y: -0.18 } } },
      { t: 0.45, p: { UpperArmR: { x: -1.55, z: -0.15 }, LowerArmR: { z: -0.08 }, Spine: { y: 0.22 }, Head: { y: 0.15 } } },
      { t: 0.72, p: { UpperArmR: { x: -1.2, z: -0.3 }, LowerArmR: { z: -1.2 } } },
      { t: 1, p: {} },
    ] },
    walk: { dur: 1800, frames: [
      { t: 0, p: {} },
      { t: 0.25, p: { UpperLegL: { x: -0.45 }, LowerLegL: { x: 0.15 }, UpperLegR: { x: 0.3 }, LowerLegR: { x: -0.55 }, UpperArmL: { x: 0.35 }, UpperArmR: { x: -0.3 } } },
      { t: 0.5, p: {} },
      { t: 0.75, p: { UpperLegR: { x: -0.45 }, LowerLegR: { x: 0.15 }, UpperLegL: { x: 0.3 }, LowerLegL: { x: -0.55 }, UpperArmR: { x: 0.35 }, UpperArmL: { x: -0.3 } } },
      { t: 1, p: {} },
    ] },
    surprised: { dur: 1400, frames: [
      { t: 0, p: {} },
      { t: 0.18, p: { Spine: { x: -0.22 }, Head: { x: -0.18 }, Neck: { x: -0.06 }, UpperArmL: { z: 0.5, x: -0.25 }, UpperArmR: { z: -0.5, x: -0.25 }, LowerArmL: { z: 0.55 }, LowerArmR: { z: -0.55 } } },
      { t: 0.55, p: { Spine: { x: -0.22 }, Head: { x: -0.18 }, Neck: { x: -0.06 }, UpperArmL: { z: 0.5, x: -0.25 }, UpperArmR: { z: -0.5, x: -0.25 }, LowerArmL: { z: 0.55 }, LowerArmR: { z: -0.55 } } },
      { t: 1, p: {} },
    ] },
    confused_tilt: { dur: 1600, frames: [
      { t: 0, p: {} },
      { t: 0.22, p: { Head: { z: 0.32, y: 0.08 }, Neck: { z: 0.08 }, UpperArmR: { z: -0.3, x: 0.15 }, LowerArmR: { z: -0.6 } } },
      { t: 0.68, p: { Head: { z: 0.29, y: 0.05 }, Neck: { z: 0.08 }, UpperArmR: { z: -0.3, x: 0.15 }, LowerArmR: { z: -0.6 } } },
      { t: 1, p: {} },
    ] },
    facepalm: { dur: 1900, frames: [
      { t: 0, p: {} },
      { t: 0.25, p: { UpperArmR: { x: 1.15, z: -0.35 }, LowerArmR: { z: -1.5, x: -0.3 }, HandR: { x: 0.3 }, Head: { x: 0.2, z: 0.08 }, Spine: { x: 0.1 } } },
      { t: 0.62, p: { UpperArmR: { x: 1.15, z: -0.35 }, LowerArmR: { z: -1.5, x: -0.3 }, HandR: { x: 0.3 }, Head: { x: 0.22, z: 0.08 }, Spine: { x: 0.11 } } },
      { t: 1, p: {} },
    ] },
    lean_in: { dur: 1700, frames: [
      { t: 0, p: {} },
      { t: 0.3, p: { Spine: { x: 0.18 }, Neck: { x: 0.06 }, Head: { x: 0.05 }, UpperArmL: { x: 0.12 }, UpperArmR: { x: 0.12 } } },
      { t: 0.68, p: { Spine: { x: 0.18 }, Neck: { x: 0.06 }, Head: { x: 0.05 }, UpperArmL: { x: 0.12 }, UpperArmR: { x: 0.12 } } },
      { t: 1, p: {} },
    ] },
    step_back: { dur: 1500, frames: [
      { t: 0, p: {} },
      { t: 0.25, p: { Spine: { x: -0.14 }, Head: { x: -0.08 }, UpperLegL: { x: -0.18 }, LowerLegL: { x: 0.2 }, UpperArmL: { z: 0.35, x: 0.2 }, UpperArmR: { z: -0.35, x: 0.2 } } },
      { t: 0.55, p: { Spine: { x: -0.1 }, UpperLegR: { x: -0.12 }, LowerLegR: { x: 0.14 } } },
      { t: 1, p: {} },
    ] },
    farewell: { dur: 1700, frames: [
      { t: 0, p: {} },
      { t: 0.2, p: { UpperArmR: { z: -1.8, x: -0.1 }, LowerArmR: { z: -0.75 }, Head: { z: 0.05, y: 0.1 } } },
      { t: 0.45, p: { UpperArmR: { z: -1.8, x: -0.1 }, LowerArmR: { z: -1.15 }, HandR: { y: 0.4 }, Head: { z: 0.05, y: 0.1 } } },
      { t: 0.7, p: { UpperArmR: { z: -1.8, x: -0.1 }, LowerArmR: { z: -0.55 }, HandR: { y: -0.35 }, Head: { z: 0.05, y: 0.1 } } },
      { t: 1, p: {} },
    ] },
    dance: { dur: 8000, frames: [{ t: 0, p: {} }, { t: 1, p: {} }] }, // 舞=根变换舞步层（tick 内 phase 驱动）
  };
  function samplePose(def, u) {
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
        const va = pa[ax] || 0;
        const vb = pb[ax] || 0;
        if (va || vb) v[ax] = va + (vb - va) * k;
      });
      out[role] = v;
    });
    return out;
  }
  // ── 语义动作 API（2026-12-27 用户规格：上层 Agent 只发语义指令）────────────
  // play(wave, emotion=happy, intensity=0.7)：渲染层选动作/叠加情绪/强度缩放/过渡。
  // 组合哲学（用户规格「基础 clip+混合」）：动作=基线姿势+关键帧 delta+微动层+舞步层
  // 四通道合成，不搞一语义一文件。
  const EMOTION_FACE = { happy: 'Joy', joy: 'Joy', angry: 'Angry', sad: 'Sorrow', sorrow: 'Sorrow', fun: 'Fun', surprised: 'Surprised', surprise: 'Surprised', neutral: null };
  const STATE_FX = {
    // v1.0 基础常驻状态表（loop=持续姿态偏置 loopPose；amp=微动幅度系数）
    idle: { face: null, loop: null, amp: 1 },
    listening: { face: null, loop: { Spine: { x: 0.1 }, Head: { x: 0.06 } }, amp: 0.8 },   // 微前倾+注视
    thinking: { act: 'think', face: 'Fun', loop: { Head: { z: 0.08, y: -0.15, x: 0.06 } }, amp: 0.55 }, // 抬头侧头节奏放缓
    speaking: { face: null, loop: null, amp: 1 },    // 口型层接管（setMouth 驱动）
    away: { face: null, loop: { Head: { y: 0.25, x: -0.05 } }, amp: 0.4 },                 // 走神=视线移开幅度小
    happy: { act: 'happy', face: 'Joy', loop: null, amp: 1 },
  };
  // 情绪→VRMA 动捕映射（2026-12-30 CC0 情绪包 36 条落仓）：动捕优先、程序化兜底。
  const VRMA_EMOTION = {
    happy: 'pet3d/vrma/amusement.vrma',
    excited: 'pet3d/vrma/excitement.vrma',
    sad: 'pet3d/vrma/sadness.vrma',
    angry: 'pet3d/vrma/anger.vrma',
    surprised: 'pet3d/vrma/surprise.vrma',
    annoyed: 'pet3d/vrma/annoyance.vrma',
    calm: 'pet3d/vrma/approval.vrma',
    thinking: 'pet3d/vrma/curiosity.vrma',
    love: 'pet3d/vrma/love.vrma',
    fear: 'pet3d/vrma/fear.vrma',
    disgust: 'pet3d/vrma/disgust.vrma',
    confused: 'pet3d/vrma/confusion.vrma',
    embarrassed: 'pet3d/vrma/embarrassment.vrma',
    nervous: 'pet3d/vrma/nervousness.vrma',
    proud: 'pet3d/vrma/pride.vrma',
    grateful: 'pet3d/vrma/gratitude.vrma',
    disappointed: 'pet3d/vrma/disappointment.vrma',
  };
  // 语义动作→VRMA 动捕映射（2026-12-30 用户令「动作库也换动捕」）：动捕优先、
  // 程序化兜底。包内 3 舞先行；手势类（wave/nod/clap…）接 Quaternius/Mixamo 源。
  const VRMA_ACT = {
    dance: 'pet3d/vrma/quaternius/Dance_Loop.vrma',
    walk: 'pet3d/vrma/quaternius/Walk_Loop.vrma',
    run: 'pet3d/vrma/quaternius/Sprint_Loop.vrma',
    jog: 'pet3d/vrma/quaternius/Jog_Fwd_Loop.vrma',
    nod: 'pet3d/vrma/quaternius/Yes.vrma',
    yes: 'pet3d/vrma/quaternius/Yes.vrma',
    sit: 'pet3d/vrma/quaternius/Sitting_Idle_Loop.vrma',
    talk: 'pet3d/vrma/quaternius/Idle_Talking_Loop.vrma',
    think: 'pet3d/vrma/quaternius/Idle_FoldArms_Loop.vrma',
    cheer: 'pet3d/vrma/kaykit/Cheering.vrma',
    punch: 'pet3d/vrma/quaternius/Punch_Jab.vrma',
    angry: 'pet3d/vrma/quaternius/Punch_Cross.vrma',
    jump: 'pet3d/vrma/quaternius/Jump_Start.vrma',
    hit: 'pet3d/vrma/quaternius/Hit_Chest.vrma',
    eat: 'pet3d/vrma/quaternius/Consume.vrma',
    interact: 'pet3d/vrma/quaternius/Interact.vrma',
    wave: 'pet3d/vrma/quaternius/Idle_Rail_Call.vrma',
    // ── CMU 真人动捕优先（2027-01-02 新闻主播级真实感专项①）：talk/gesture 换
    // 真人动捕（Sanami/open-vrma·CMU 真人捕捉 30 条落 vrma/cmu/，见 index.json 台账）。
    // 池=数组带权重，随机加权取一条不连重；旧条目保留在池尾=兜底不删（只新增铁律）。
    talk: [
      { url: 'pet3d/vrma/cmu/18_08.vrma', w: 3 },   // conversation - explain with hand gestures A
      { url: 'pet3d/vrma/cmu/19_08.vrma', w: 3 },   // conversation - explain with hand gestures B
      { url: 'pet3d/vrma/cmu/143_25.vrma', w: 1 },  // Waving（日常小手势）
      { url: 'pet3d/vrma/quaternius/Idle_Talking_Loop.vrma', w: 1 }, // 旧条目=兜底
    ],
    gesture: [
      { url: 'pet3d/vrma/cmu/13_27.vrma', w: 2 },   // direct traffic, wave, point（播音指点手势）
      { url: 'pet3d/vrma/cmu/14_24.vrma', w: 2 },   // direct traffic, wave, point
      { url: 'pet3d/vrma/cmu/80_48.vrma', w: 2 },   // arguing（强调大手势）
      { url: 'pet3d/vrma/cmu/141_16.vrma', w: 1 },  // Wave Hello
      { url: 'pet3d/vrma/cmu/18_01.vrma', w: 1 },   // walk, shake hands
    ],
  };
  // ── CMU 真人动捕池（2027-01-02 专项②③）：待机链 + 说话手势语系。动作数据=自然度
  // 天花板（混合引擎不创造好看动作）——待机/交谈手势一律真人动捕，程序化只兜底。
  // 来源：Sanami/open-vrma（hf-mirror）CMU Graphics Lab 动捕库（真人捕捉 2503 条筛 30
  // 条站立/交谈/手势/播音姿态），元数据+许可台账=vrma/cmu/index.json（谢辞条款见其中）。
  const CMU_DIR = 'pet3d/vrma/cmu/';
  // 待机链（专项②）：自然站立/轻微重心变换/抱臂感/插袋感 6 条加权轮换，条间交叉
  // 淡化 ≥0.5s（0.6s），待机空窗 ≥8s 自然切下一条（dwell 8-16s 随机）。
  const CMU_IDLE = [
    { url: CMU_DIR + '140_06.vrma', w: 3 },  // Idle 全身自然站（29.7s）
    { url: CMU_DIR + '137_28.vrma', w: 3 },  // Normal Wait 站立等待（31.0s）
    { url: CMU_DIR + '113_21.vrma', w: 2 },  // Standing Still 静立微动（11.4s）
    { url: CMU_DIR + '111_28.vrma', w: 2 },  // Standing still 轻微重心变换（15.9s）
    { url: CMU_DIR + '40_10.vrma',  w: 2 },  // wait for bus 插袋感站立（51.8s）
    { url: CMU_DIR + '77_02.vrma',  w: 1 },  // standing 轻微晃（7.8s）
  ];
  // 说话手势语系（专项③）：三档幅度按文本情绪选（setTalkMood/play.emotion 上面选档）、
  // 句子开头/强调重音处起手势、句尾 0.45s 收势；只叠上肢/肩/脊柱（GEST_BONES 白名单）
  // =不抢口型/呼吸/头眼跟随。
  const CMU_TALK = {
    small: [ // 低档=收敛小手势
      { url: CMU_DIR + '141_21.vrma', w: 2 },  // Shrug 2.2s
      { url: CMU_DIR + '111_25.vrma', w: 2 },  // Shrug 2.4s
      { url: CMU_DIR + '113_27.vrma', w: 1 },  // Wave 2.9s
      { url: CMU_DIR + '111_37.vrma', w: 1 },  // Wave 2.7s
    ],
    mid: [ // 中档=日常交谈手势
      { url: CMU_DIR + '18_08.vrma', w: 3 },   // conversation explain A 17.4s
      { url: CMU_DIR + '19_08.vrma', w: 3 },   // conversation explain B 17.4s
      { url: CMU_DIR + '143_25.vrma', w: 1 },  // Waving 5.5s
      { url: CMU_DIR + '80_25.vrma', w: 1 },   // answering a phone 9.2s
    ],
    large: [ // 高档=强调/播音大手势
      { url: CMU_DIR + '13_27.vrma', w: 2 },   // direct traffic, wave, point 34.7s
      { url: CMU_DIR + '14_24.vrma', w: 2 },   // direct traffic, wave, point 30.8s
      { url: CMU_DIR + '80_48.vrma', w: 2 },   // arguing 9.6s
      { url: CMU_DIR + '18_11.vrma', w: 1 },   // quarrel - angry hand gestures 15.9s
    ],
  };
  // 文本情绪→手势幅度档（0.55/0.8/1.15 三级）；未列出的情绪=mid
  const TALK_MOOD_TIER = {
    calm: 'small', neutral: 'small', sad: 'small', serious: 'small', bored: 'small',
    thinking: 'small', confused: 'small', nervous: 'small', embarrassed: 'small',
    happy: 'mid', friendly: 'mid', love: 'mid', grateful: 'mid', relieved: 'mid',
    excited: 'large', angry: 'large', surprised: 'large', emphasis: 'large',
    proud: 'large', confident: 'large', disappointed: 'mid', fear: 'small', disgust: 'mid',
  };
  const TALK_TIER_SCALE = { small: 0.55, mid: 0.8, large: 1.15 };
  // 手势叠加白名单：上肢/肩/脊柱——头/颈/腿/髋不碰（口型、呼吸、点头、头眼跟随各管各）
  const GEST_BONES = { UpperArmL: 1, UpperArmR: 1, LowerArmL: 1, LowerArmR: 1, HandL: 1, HandR: 1, ShoulderL: 1, ShoulderR: 1, Spine: 1, Chest: 1 };
  // 池内加权取一条（不连重：连续两次不取同一条）
  function pickPool(pool, lastUrl) {
    if (!pool || !pool.length) return null;
    const items = pool.filter((it) => it.url !== lastUrl);
    const use = items.length ? items : pool;
    let total = 0;
    use.forEach((it) => { total += it.w || 1; });
    let r = Math.random() * total;
    for (let i = 0; i < use.length; i += 1) {
      r -= use[i].w || 1;
      if (r <= 0) return use[i].url;
    }
    return use[use.length - 1].url;
  }
  function tryVrmaAct(key) {
    let url = VRMA_ACT[String(key || '').toLowerCase()];
    if (Array.isArray(url)) url = pickPool(url, state.lastVrmaActUrl); // 动捕池（2027-01-02）：加权取一条
    if (url && typeof url === 'string') state.lastVrmaActUrl = url;
    if (!url || !window.PetVrma || !state.vrmBones) return false;
    const nameToBone = {};
    Object.keys(state.vrmBones).forEach((k) => {
      const b = state.vrmBones[k];
      if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
    });
    window.PetVrma.load(url, nameToBone).then((rec) => {
      if (state.vrmaIdle) state.vrmaIdle = null; // 动作期间挂起待机动捕
      state.vrmaSettle = null; // 新动作=旧收势缓冲作废（专项⑤）
      state.vrmaAct = { rec, t0: performance.now(), dur: rec.dur || 2 };
    }).catch(() => { /* 缺=程序化兜底 */ });
    return true;
  }
  function tryVrmaEmotion(key) {
    const url = VRMA_EMOTION[String(key || '').toLowerCase()];
    if (!url || !window.PetVrma || !state.vrmBones) return false;
    const nameToBone = {};
    Object.keys(state.vrmBones).forEach((k) => {
      const b = state.vrmBones[k];
      if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
    });
    window.PetVrma.load(url, nameToBone).then((rec) => {
      if (!state.procAct) {
        state.vrmaSettle = null; // 新动作=旧收势缓冲作废（专项⑤）
        state.vrmaAct = { rec, t0: performance.now(), dur: rec.dur || 1.5 };
      }
    }).catch(() => { /* 缺动作=走程序化兜底 */ });
    return true;
  }
  function play(name, opts) {
    opts = opts || {};
    // JSON 调用协议（v1.0）：{action, emotion, intensity, duration, interruptible}
    if (name && typeof name === 'object') {
      const j = name;
      opts = { emotion: j.emotion, intensity: j.intensity, duration: j.duration, interruptible: j.interruptible, speed: j.speed, durMs: j.durMs, say: j.say };
      name = j.action;
    }
    if (opts.interruptible !== false && state.procAct) state.procAct = null; // 可打断=立即切换
    const intensity = Math.max(0, Math.min(1, opts.intensity == null ? 0.7 : opts.intensity));
    if (opts.emotion) {
      tryVrmaEmotion(opts.emotion); // 动捕情绪优先（程序化仍作兜底）
      // 文本情绪→说话手势幅度档（2027-01-02 专项③）：三档按情绪选，句首/强调处起手势
      const tier = TALK_MOOD_TIER[String(opts.emotion).toLowerCase()];
      if (tier) state.talkTier = tier;
    }
    const emo = opts.emotion ? EMOTION_FACE[String(opts.emotion).toLowerCase()] : undefined;
    if (state.face && emo !== undefined) {
      const w = {};
      Object.keys(state.face).forEach((k) => { w[k] = 0; });
      if (emo) w[emo] = 0.25 + intensity * 0.65;
      setFace(w);
    }
    state.procScale = 0.55 + intensity * 0.75; // 强度→关键帧幅度缩放
    // duration=期望时长→速度换算（规格件）
    let speed = opts.speed || 1;
    const defA = PROC_ACTS[name] || PROC_ACTS[ALIAS[name]];
    if (opts.duration && defA) speed = Math.max(0.3, Math.min(3, (defA.dur / 1000) / Math.max(0.2, opts.duration)));
    return act(name, { speed, durMs: opts.durMs, say: opts.say });
  }
  function setState(s) {
    // 单一 setState（2027-01-01 审查 P1-9 根修）：原 IIFE 同作用域两份 setState=后一份
    // （STATE_ACTS）整体覆盖前一份——uiState 从不写入=STATE_FX loop/脸成死代码。合并：
    // 状态特效（STATE_FX 脸/姿态/动作）+ 活动态基座动作（STATE_ACTS）都走，并写 uiState。
    state.uiState = s;
    tryVrmaEmotion(s); // 状态（happy/thinking/…）→动捕情绪
    const fx = STATE_FX[s] || null;
    if (fx) {
      if (state.face) {
        const w = {};
        Object.keys(state.face).forEach((k) => { w[k] = 0; });
        if (fx.face) w[fx.face] = 0.35;
        setFace(w);
      }
      if (fx.act && !state.procAct) play(fx.act, { intensity: 0.5 });
    }
    // 活动态→基座动作（旧 STATE_ACTS 版语义并入）：fx.act 已接管的不抢播、忙碌不打断
    const a = STATE_ACTS[s] || null;
    if (a && !state.busy && !(fx && fx.act)) {
      playPrim(a, { speed: 1, loop: a === 'idle' || a === 'stand' });
    }
    return !!(fx || a);
  }

  function playProc(prim, opts) {
    opts = opts || {};
    if (tryVrmaAct(prim)) return true; // 动捕优先，缺则程序化
    const name = PROC_ACTS[prim] ? prim : (ALIAS[prim] && PROC_ACTS[ALIAS[prim]] ? ALIAS[prim] : null);
    if (prim === 'dance' || name === 'dance') {
      const d = state.dance;
      if (d) { d.on = true; d.energy = 1; }
      return delay(Math.round(opts.durMs || 8000));
    }
    const def = name && PROC_ACTS[name];
    if (!def) return Promise.resolve(false);
    const speed = opts.speed || 1;
    state.vrmaSettle = null; // 新动作=旧收势缓冲作废（专项⑤）
    state.procAct = { def, t0: performance.now(), dur: Math.round(def.dur / speed) };
    return new Promise((resolve) => {
      const check = () => {
        if (state.procAct) { setTimeout(check, 90); return; }
        resolve(true);
      };
      setTimeout(check, Math.round(def.dur / speed) + 50);
    });
  }

  // ── 播放内核：clip + 叠加转体 + 循环/单发 ──
  function playPrim(prim, opts) {
    if (!state.ready) return Promise.resolve(false);
    const THREE = window.THREE;
    opts = opts || {};
    if (prim === 'sit') gesture('sit'); // ① sit=「歇会儿～」（30s 判重）
    const clipName = PRIMS[prim];
    // 叠加型：spin=根转体（可与任意 clip 同拍）
    if (prim === 'spin') {
      const from = state.model ? state.model.rotation.y : 0;
      state.spinTween = { t0: performance.now(), dur: Math.round(900 / (opts.speed || 1)), from, to: from + (opts.deg || 360) * Math.PI / 180 };
      return delay(state.spinTween.dur);
    }
    if (prim === 'pause') return delay(Math.round(420 / (opts.speed || 1)));
    const action = state.actions[clipName];
    if (!action || !state.mixer) return playProc(prim, opts); // VRM 零剪辑=程序化动作库
    const speed = (opts.speed || 1) * (opts.primSpeed || 1);
    const loop = !!opts.loop;
    if (state.current && state.current !== action) {
      // 取消结算（2027-01-01 审查 P1-8 根修）：被打断的 clip 不再触发 finished=其
      // Promise 永挂=runSeq 链停摆、state.busy 卡 true=待机小动作永久冻结。
      // cancel 时 resolve(false)。
      const d = state.current.__petDone;
      if (d) d(false);
      state.current.fadeOut(0.18);
    }
    action.reset();
    action.timeScale = speed;
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    action.fadeIn(0.18).play();
    state.current = action; state.currentName = prim;
    // P1-1：clip 在播=待机动捕挂起、覆盖层对 clip 驱动的骨走右乘增量。clipBones=
    // 本 clip 轨道驱动的骨名集（track 名="骨名.quaternion"）——归属判据，不猜四元数。
    const clipBones = new Set();
    try {
      (action.getClip().tracks || []).forEach((t) => {
        clipBones.add(String(t.name || '').replace(/\.(quaternion|position|scale|rotation)$/, ''));
      });
    } catch { /* 读不到轨道=全部按未驱动处理（退回旧行为） */ }
    state.clipBones = clipBones;
    state.clipLive = true;
    if (loop) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => {
        state.mixer.removeEventListener('finished', finish);
        if (action.__petDone === finish) action.__petDone = null;
        // 播放结束=覆盖层复位/待机动捕恢复；state.current 保留（clamp 收势骨的
        // fadeOut 交接靠它，删了=僵尸 clip 永远压着骨骼）。
        state.clipLive = false;
        resolve(ok);
      };
      const finish = (e) => {
        if (e && e.action && e.action !== action) return; // 别的 clip 收势不替本 clip 结算
        done(true);
      };
      action.__petDone = (ok) => done(!!ok); // P1-8：cancel 时对外结算
      state.mixer.addEventListener('finished', finish);
    });
  }

  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  // 组合序列整段执行（串行排队，防动作打架）
  function runSeq(steps) {
    let chain = Promise.resolve();
    for (const s of steps) {
      for (let i = 0; i < s.times; i++) {
        chain = chain.then(() => playPrim(s.prim, { speed: s.speed, deg: s.deg, loop: s.prim === 'idle' || s.prim === 'stand' }));
      }
    }
    return chain;
  }

  // ── 对外：act（②的入口，接 [[act:名|台词]] 信封）──
  function act(name, opts) {
    opts = opts || {};
    const raw = String(name || '').trim();
    const { steps, missed } = parseSeq(raw);
    const libHit = !!LIB[raw];
    journal({
      source: opts.source || 'agent',
      act: raw,
      seq: steps.map((s) => s.prim + (s.times > 1 ? '*' + s.times : '')).join('+'),
      fromLib: libHit,
      say: opts.say === undefined ? null : String(opts.say).slice(0, 60),
    });
    if (missed.length) {
      // 缺口：词表没接住的招式——记账（学习闭环拿它去长本事）
      journal({ source: opts.source || 'agent', act: '__unknown_gap', seq: raw.slice(0, 80) });
    }
    if (!steps.length) {
      steps.push({ prim: 'nod', times: 1, deg: 0, speed: 1 }, { prim: 'jump', times: 1, deg: 0, speed: 1.1 });
    }
    state.busy = true;
    const p = runSeq(steps).then(() => { state.busy = false; scheduleIdleFidget(); return true; });
    return p;
  }

  // ── 听拍跳舞（pet-beat 每拍回调进这里）──
  function beat(ev) {
    if (!state.ready || !state.model) return false;
    const d = state.dance;
    if (!d.on) {
      d.on = true; d.fade = 1; d.fadeT = 0; d.phase = 0;
      d.baseY = state.model.position.y || 0;
      d.yawBase = state.model.rotation.y || 0;
      d.beats = 0;
      clearTimeout(state.idleTimer); // 舞时静音小动作（不许小动作抢戏）
      journal({ source: 'music', act: 'dance', seq: 'bpm:' + ((ev && ev.bpm) || '?') });
      // 舞蹈底 clip（RobotExpressive 自带 Dance）按 BPM 校速；程序化律动层叠其上贴拍
      playPrim('dance', { speed: Math.min(1.6, Math.max(0.7, ((ev && ev.bpm) || 120) / 120)), loop: true });
    } else {
      d.phase = 0; // 拍点=相位归零（拍面永远对齐，漂移自愈）
    }
    d.bpm = (ev && ev.bpm) || d.bpm || 120;
    d.energy = Math.min(1, Math.max(d.energy, (ev && ev.energy) || 0.5));
    d.beats += 1;
    return true;
  }

  function danceOff() {
    const d = state.dance;
    if (!d.on) return false;
    d.on = false; d.fade = 1; d.fadeT = 0; d.energy = 0;
    gesture('dance_end'); // ① dance 结束=「跳完啦！」
    journal({ source: 'music', act: 'dance_end', seq: 'beats:' + d.beats });
    playPrim('idle', { speed: 0.92, loop: true });
    scheduleIdleFidget();
    return true;
  }

  // ── 待机生命（随机微动，与 2D idleLife 同拍：动效自然不抢戏）──
  function scheduleIdleFidget() {
    clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      if (state.busy || !state.ready || state.dance.on || state.vrmaDance) { scheduleIdleFidget(); return; }
      const r = Math.random();
      const p = r < 0.55
        ? runSeq([{ prim: 'nod', times: 1, deg: 0, speed: 0.8 }, { prim: 'idle', times: 1, deg: 0, speed: 1 }])
        : r < 0.8
          ? runSeq([{ prim: 'spin', times: 1, deg: (Math.random() < 0.5 ? -1 : 1) * (120 + Math.random() * 120), speed: 0.8 }, { prim: 'idle', times: 1, deg: 0, speed: 1 }])
          : runSeq([{ prim: 'wave', times: 1, deg: 0, speed: 1 }, { prim: 'idle', times: 1, deg: 0, speed: 1 }]);
      p.then(scheduleIdleFidget);
    }, 6000 + Math.random() * 12000);
  }

  // ── 入场（跟斗云：翻转体 + 跳进 + 落地再来一下）──
  function enter() {
    if (!state.ready) return Promise.resolve(false);
    state.entered = true;
    return runSeq([
      { prim: 'spin', times: 1, deg: 720, speed: 1.25 },
      { prim: 'jump', times: 1, deg: 0, speed: 1.15 },
      { prim: 'spin', times: 1, deg: -360, speed: 1.2 },
      { prim: 'hop', times: 1, deg: 0, speed: 1.1 },
    ]);
  }

  function sleep() { return runSeq([{ prim: 'sit', times: 1, deg: 0, speed: 0.85 }]); }
  function wake() {
    return runSeq([
      { prim: 'jump', times: 1, deg: 0, speed: 1.2 },
      { prim: 'wave', times: 1, deg: 0, speed: 1 },
      { prim: 'idle', times: 1, deg: 0, speed: 1, loop: true },
    ]);
  }
  // （原第二份 setState 已并入上方唯一定义——2027-01-01 审查 P1-9）

  // ══ 批次B·Mate-Engine 五启发（2027-01-01）══════════════════════════════════
  // ①事件气泡 ②触摸区域 ③音频驱动跳舞 ④脊柱跟随（tickBody 内）⑤渲染质量档/Chibi。
  // 气泡=displayText 只亮云不产声（[[say:]] 只驱动动作铁律：禁走语音合成）。

  // ── ① 事件气泡：gesture→speech 映射表 ──
  // drag=「哎呀~」「别拖我啦」、dance 结束=「跳完啦！」、sit=「歇会儿～」、
  // throw=「哇！」、poke=「怎么啦」；同一句 30 秒内不重复（随机选，全用过取最久未用）。
  const GESTURE_BUBBLES = {
    drag: ['哎呀~', '别拖我啦'],
    dance_end: ['跳完啦！'],
    sit: ['歇会儿～'],
    throw: ['哇！'],
    poke: ['怎么啦'],
    poke_head: ['怎么啦', '嘿嘿～', '好舒服～'],
    poke_face: ['怎么啦', '别戳脸啦！'],
    poke_body: ['怎么啦', '哎哟～'],
    combo_head: ['开心转圈～', '好高兴！'],
    combo_face: ['别戳啦～', '呜哇！'],
    combo_body: ['跳跳！', '再来一次！'],
  };
  const bubbleSeen = {}; // 句子 -> 上次亮出时刻（performance.now()，30s 判重）
  function gestureSay(key) {
    const list = GESTURE_BUBBLES[key];
    if (!list || !list.length) return '';
    const now = performance.now();
    let fresh = list.filter((s) => now - (bubbleSeen[s] || -1e9) > 30000);
    if (!fresh.length) {
      fresh = [list.reduce((a, b) => ((bubbleSeen[a] || 0) <= (bubbleSeen[b] || 0) ? a : b))];
    }
    const text = fresh[Math.floor(Math.random() * fresh.length)];
    bubbleSeen[text] = now;
    try {
      (window.__petBubbleLog = window.__petBubbleLog || []).push({ key, text, t: Date.now() });
      // displayText 通道：silent=只亮头顶云不出声；宿主无 2D 层=丢弃（不产声优先）
      if (window.PetLife && window.PetLife.speak) window.PetLife.speak(text, { silent: true });
      else if (window.__petShowBubble) window.__petShowBubble(text);
    } catch { /* 气泡失败不扰主路 */ }
    return text;
  }
  function gesture(name) {
    return gestureSay(String(name || ''));
  }

  // ── ② 触摸区域：射线命中 + Y 高度分区（头/脸/身体）+ 同区连点 3 次组合反应 ──
  // 分区判据：Y 高度（头骨世界高为界）定头/身体；射线命中法线朝相机=脸、否则=头。
  // 组合：同区 700ms 内第 3 次（摸头 3 次=开心转圈 happy+spin360）。
  const TOUCH = { last: { zone: null, n: 0, t: 0, y: 0, ny: 0 } };
  function touchAt(cx, cy) {
    const THREE = state.THREE || window.THREE;
    if (!state.model || !state.camera || !THREE || !THREE.Raycaster) return null;
    let R = state.headRect;
    if (!R) {
      const vw = state.view ? state.view.getBoundingClientRect() : null;
      R = (vw && vw.width)
        ? { left: vw.left, top: vw.top, width: vw.width, height: vw.height }
        : { left: 0, top: PET_VIEW_TOP, width: window.innerWidth || 210, height: Math.max(1, (window.innerHeight || 345) - PET_VIEW_TOP) };
    }
    const ndc = new THREE.Vector2(
      ((cx - R.left) / Math.max(1, R.width)) * 2 - 1,
      -(((cy - R.top) / Math.max(1, R.height)) * 2 - 1),
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, state.camera);
    let hit = null;
    try {
      const hits = ray.intersectObject(state.model, true);
      hit = hits.find((h) => h.object && h.object.isMesh) || null;
    } catch { return null; }
    if (!hit) return null;
    state.model.updateWorldMatrix(true, true);
    const sizeY = (state.fit && state.fit.sizeY) || 4.8;
    const topY = state.fitTopY != null ? state.fitTopY : hit.point.y + sizeY;
    const hb = state.vrmBones && state.vrmBones.Head && state.vrmBones.Head.bone;
    const headY = hb ? hb.getWorldPosition(new THREE.Vector3()).y : topY - sizeY * 0.12;
    const hy = hit.point.y;
    let ny = 0;
    if (hit.face) {
      // 法线转世界：transformDirection(matrixWorld)（normalMatrix 仅渲染期存在，不保靠）
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
      const camDir = state.camera.position.clone().sub(hit.point).normalize();
      ny = n.dot(camDir);
    }
    // 分区（Y 高度为主、射线为命中判定）：头顶/发区 r≥0.6=head；脸区（头骨上 60% 以下
    // 且面朝相机）=face；头骨下=body。法线只作脸区朝向守卫（背面/侧缘归 head）。
    const headSpan = Math.max(1e-6, topY - headY);
    const r = (hy - headY) / headSpan;
    let zone;
    if (hy < headY - sizeY * 0.02) zone = 'body';
    else if (r < 0.6 && ny > 0.1) zone = 'face';
    else zone = 'head';
    const now = performance.now();
    const L = TOUCH.last;
    L.n = (L.zone === zone && now - L.t < 700) ? L.n + 1 : 1;
    L.zone = zone; L.t = now; L.y = hy; L.ny = ny;
    if (L.n >= 3) {
      L.n = 0;
      gestureSay('combo_' + zone);
      if (zone === 'head') act('happy+spin360');      // 摸头 3 次=开心转圈
      else if (zone === 'face') act('surprised+jump');
      else act('jump*2+cheer');
      journal({ source: 'touch', act: 'combo_' + zone, seq: 'y:' + hy.toFixed(2) + '/ny:' + ny.toFixed(2) });
      return { zone, combo: 3, y: hy, ny };
    }
    gestureSay('poke_' + zone); // poke 气泡（映射表含「怎么啦」）
    if (zone === 'head') {
      squintPulse(0.55, 900);            // squint 开心微动
      facePulse({ Joy: 0.5 }, 900);
      microAct('happy', 0.4);
    } else if (zone === 'face') {
      facePulse({ Surprised: 0.55 }, 900); // surprised 微动
      microAct('surprised', 0.4);
    } else {
      microAct('jump', 0.55);              // stomp 跳一下
    }
    journal({ source: 'touch', act: 'poke_' + zone, seq: 'y:' + hy.toFixed(2) + '/ny:' + ny.toFixed(2) });
    return { zone, combo: L.n, y: hy, ny };
  }
  // 微动：直挂程序化关键帧（跳过动捕优先挑拣），小幅度短动作
  function microAct(name, scale) {
    const def = PROC_ACTS[name];
    if (!def) return false;
    state.procScale = scale == null ? 0.5 : scale;
    state.vrmaSettle = null; // 新动作=旧收势缓冲作废（专项⑤）
    state.procAct = { def, t0: performance.now(), dur: def.dur };
    return true;
  }
  function squintPulse(w, ms) {
    state.squintW = w == null ? 0.55 : w;
    state.squintUntil = performance.now() + (ms || 800);
  }
  function facePulse(w, ms) {
    if (!setFace(w)) return false;
    clearTimeout(state.facePulseTimer);
    state.facePulseTimer = setTimeout(() => {
      const z = {};
      Object.keys(w || {}).forEach((k) => { z[k] = 0; });
      setFace(z);
    }, ms || 900);
    return true;
  }

  // ── ③ 音频驱动跳舞：__petDanceToAudio(on) 接口型 RMS 通道（tapBeat=playStreamUrl
  //    analyser 的原始 RMS）。RMS>0.3 持续 300ms → 按 BPM 估算挑舞蹈 VRMA 循环；
  //    低于阈值 2s → 停舞回 idle；无音频（tapBeat 不来值）=不跳。
  // 三舞=点名清单（sunday-walk/music-box-pen-spinning/spooky-dance）按 BPM 分档；
  // 库内缺件按档回落本地舞库（Dance_Loop/first-step/run-run-run），缺件记 DBG 不假跳。
  const DANCE_VRMA = [
    { key: 'sunday-walk', url: 'pet3d/vrma/sunday-walk.vrma', lo: 0, hi: 112, fb: 'pet3d/vrma/quaternius/Dance_Loop.vrma' },
    { key: 'music-box-pen-spinning', url: 'pet3d/vrma/music-box-pen-spinning.vrma', lo: 112, hi: 136, fb: 'pet3d/vrma/first-step.vrma' },
    { key: 'spooky-dance', url: 'pet3d/vrma/spooky-dance.vrma', lo: 136, hi: 999, fb: 'pet3d/vrma/run-run-run.vrma' },
  ];
  const danceAudio = { on: false, hi: 0, lo: 0, rms: 0, cache: {} };
  function danceBpm() {
    const b = state.beat;
    if (b && b.iv && b.iv.length >= 3) {
      const sorted = b.iv.slice().sort((x, y) => x - y);
      const med = sorted[sorted.length >> 1];
      return Math.max(70, Math.min(180, 60000 / Math.max(200, med)));
    }
    return 120;
  }
  function pickDance(bpm) {
    const b = Math.max(0, Math.min(998, bpm || 120));
    return DANCE_VRMA.find((d) => b >= d.lo && b < d.hi) || DANCE_VRMA[0];
  }
  function loadDanceRec(d, useFb) {
    const url = useFb ? d.fb : d.url;
    const c = danceAudio.cache;
    if (c[url] !== undefined) return Promise.resolve(c[url]);
    if (!window.PetVrma || !state.vrmBones) return Promise.resolve(null);
    const nameToBone = {};
    Object.keys(state.vrmBones).forEach((k) => {
      const b = state.vrmBones[k];
      if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
    });
    return window.PetVrma.load(url, nameToBone).then((rec) => {
      rec.__url = url;
      c[url] = rec;
      DBG('dance vrma ok:', url, 'dur', rec.dur);
      return rec;
    }).catch(() => {
      c[url] = null;
      DBG('dance vrma miss:', url, useFb ? '(fallback 也缺)' : '→ fallback ' + d.fb);
      return useFb ? null : loadDanceRec(d, true);
    });
  }
  function feedAudioRms(rms) {
    const da = danceAudio;
    da.rms = rms;
    if (!da.on || !state.ready || !state.model) return;
    const now = performance.now();
    if (rms > 0.3) { da.hi = da.hi || now; da.lo = 0; } else { da.lo = da.lo || now; da.hi = 0; }
    if (!state.vrmaDance && da.hi && now - da.hi > 300) {
      da.hi = 0;
      const bpm = danceBpm();
      const d = pickDance(bpm);
      loadDanceRec(d, false).then((rec) => {
        if (!rec || !danceAudio.on || !state.model) return;
        state.vrmaDance = { rec, t0: performance.now(), dur: Math.max(0.5, rec.dur || 2), key: d.key };
        journal({ source: 'audio', act: 'dance_to_audio', seq: d.key + '@' + Math.round(bpm) + 'bpm' });
      });
    }
    if (state.vrmaDance && da.lo && now - da.lo > 2000) {
      da.lo = 0;
      state.vrmaDance = null;
      if (!state.busy) playPrim('idle', { speed: 0.92, loop: true });
      scheduleIdleFidget();
      journal({ source: 'audio', act: 'dance_to_audio_end' });
    }
  }
  function danceToAudio(on) {
    danceAudio.on = !!on;
    if (!danceAudio.on) {
      danceAudio.hi = 0; danceAudio.lo = 0;
      if (state.vrmaDance) {
        state.vrmaDance = null;
        if (!state.busy) playPrim('idle', { speed: 0.92, loop: true });
      }
    }
    return { on: danceAudio.on };
  }

  // ── 自然度层函数（2027-01-02 动作自然度专项）────────────────────────────────
  // ② 呼吸层：待机胸椎/肩部呼吸曲线。周期 3.5-5.5s 随机（每周期重摇）、说话时
  //    缩短至 ~2.5s；不对称正弦=吸气快/呼气慢（吸气占 40% 周期，波形 |sinφ|^1.5
  //    尖峰缓谷）。幅度：胸 X ±0.8°、肩 ±0.5°。动作在播压暗但相位照走（生理连续）。
  function breathLayer(dt, add, weight) {
    const st = state.breath || (state.breath = {
      phase: Math.random(), period: 4.5, periodTarget: 4.5, reroll: 3.5 + Math.random() * 2,
    });
    const speaking = (state.speak || 0) > 0.12 || state.uiState === 'speaking';
    if (st.speaking !== speaking) {
      st.speaking = speaking;
      st.periodTarget = speaking ? 2.5 : st.reroll;
    }
    st.period += (st.periodTarget - st.period) * smoothK(1.2, dt); // 换周期不跳变速
    st.phase += dt / Math.max(0.5, st.period);
    if (st.phase >= 1) {
      st.phase -= Math.floor(st.phase);
      if (!st.speaking) st.periodTarget = st.reroll = 3.5 + Math.random() * 2; // 周期随机
    }
    // 不对称正弦：吸气（0-40% 周期）快、呼气（40-100%）慢；再取 |sinφ|^1.5
    const p = st.phase;
    const phi = p < 0.4 ? Math.PI * (p / 0.4) : Math.PI + Math.PI * ((p - 0.4) / 0.6);
    const s = Math.sin(phi);
    const w = (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), 1.5);
    st.lastW = w;
    const a = weight > 0 ? weight : 0;
    if (!a) return;
    add('Chest', 'x', -w * BREATH_CHEST * a);          // 吸气胸廓微仰（x- =后仰）
    add('UpperChest', 'x', -w * BREATH_CHEST * 0.5 * a);
    add('ShoulderL', 'z', w * BREATH_SHOULDER * a);     // 吸气肩微耸（L z+ / R z- 同基线向）
    add('ShoulderR', 'z', -w * BREATH_SHOULDER * a);
  }

  // ③ 重心微移：待机髋部（根平移近似）X/Z 噪声漂移——值噪声控制点每 8-14s 重摇、
  //    smootherstep 插值=纯慢漂无抖；幅度 ±1.5cm（按 1.6m 身高折算=0.94%·sizeY）。
  //    脚踝反向补偿（Foot z/x 反向 1.2°）=重心移而脚不飘，站姿不再像插地木桩。
  function comDrift(dt, add, weight) {
    const model = state.model;
    if (!model) return;
    const st = state.com || (state.com = {
      t: 0, T: 8 + Math.random() * 6, x: 0, z: 0, px: 0, pz: 0,
      nx: Math.random() * 2 - 1, nz: Math.random() * 2 - 1, fade: 0,
    });
    st.t += dt;
    if (st.t >= st.T) { // 控制点重摇（8-14s）
      st.t -= st.T; st.T = 8 + Math.random() * 6;
      st.px = st.x; st.pz = st.z;
      st.nx = Math.random() * 2 - 1; st.nz = Math.random() * 2 - 1;
    }
    const k = easeInOut(st.t / st.T); // 值噪声段间 smootherstep=慢漂无折角
    st.x = st.px + (st.nx - st.px) * k;
    st.z = st.pz + (st.nz - st.pz) * k;
    st.fade += ((weight > 0 ? 1 : 0) - st.fade) * smoothK(2, dt); // 动作期渐隐/渐回
    const amp = ((state.fit && state.fit.sizeY) || 1.6) * COM_CM; // ±1.5cm@1.6m
    const base = model.userData.__petBaseXZ
      || (model.userData.__petBaseXZ = { x: model.position.x || 0, z: model.position.z || 0 });
    model.position.x = base.x + st.x * amp * st.fade;
    model.position.z = base.z + st.z * amp * st.fade;
    st.amp = amp;
    if (st.fade > 0.01) {
      // 脚踝反向补偿：重心向一侧移，踝向反侧微滚（±1.2°）——脚底不「铲」地
      const roll = 1.2 * Math.PI / 180 * st.fade;
      add('FootL', 'z', -st.x * roll);
      add('FootR', 'z', -st.x * roll);
      add('FootL', 'x', st.z * roll);
      add('FootR', 'x', st.z * roll);
    }
  }

  // ④ 头部跟随：视线方向小幅度带动头部（yaw ±6°、pitch ±4°），时间恒定平滑
  //    k=8（1-exp(-8dt)，τ=125ms）——帧率无关不抖、眼快头慢；动捕在播权重减半。
  function headFollow(dt, add) {
    const B = state.vrmBones;
    if (!B || !B.Head) return;
    const cur = window.__petCursor;
    const now = performance.now() / 1000;
    let nx = 0, ny = 0;
    if (cur && now - cur.t < 5) {
      nx = ((cur.x - window.screenX) / Math.max(1, window.innerWidth)) * 2 - 1;
      ny = ((cur.y - window.screenY) / Math.max(1, window.innerHeight)) * 2 - 1;
    } else {
      // 无鼠标=慢扫视（与眼动退化策略同思路，幅度更小）
      nx = Math.sin(now * 0.23) * 0.5;
      ny = -Math.sin(now * 0.17) * 0.35;
    }
    const mocap = !!(state.vrmaAct || state.vrmaDance); // 动捕在播=不抢戏
    const w = mocap ? 0.5 : 1;
    const yawT = Math.max(-1, Math.min(1, nx)) * (6 * Math.PI / 180) * w;
    const pitT = Math.max(-1, Math.min(1, -ny)) * (4 * Math.PI / 180) * w;
    const s = state.headFollowSt || (state.headFollowSt = { yaw: 0, pitch: 0 });
    const k = smoothK(K_HEAD, dt);
    s.yaw += (yawT - s.yaw) * k;
    s.pitch += (pitT - s.pitch) * k;
    s.k = k;
    add('Head', 'y', s.yaw);
    add('Head', 'x', s.pitch);
  }

  // ── ④ 脊柱跟随：视线跟随扩展到胸椎（Chest/UpperChest）——目标值在 tickBody 累加器
  //    里与头眼同帧叠加（乘法序 YXZ 由累加器统一）。鼠标水平偏移→胸椎 Y 轴 ±5°×0.3
  //    权重、垂直→X 轴 ±3°×0.25（权重=幅度系数）；vrma 动捕在播权重减半不抢戏。
  function spineFollow(dt, add) {
    const B = state.vrmBones;
    if (!B || (!B.Chest && !B.UpperChest)) return;
    const cur = window.__petCursor;
    const now = performance.now() / 1000;
    let nx = 0, ny = 0;
    if (cur && now - cur.t < 5) {
      nx = ((cur.x - window.screenX) / Math.max(1, window.innerWidth)) * 2 - 1;
      ny = ((cur.y - window.screenY) / Math.max(1, window.innerHeight)) * 2 - 1;
    }
    const mocap = !!(state.vrmaAct || state.vrmaDance); // 动捕动作在播=权重减半
    const wY = 0.3 * (mocap ? 0.5 : 1);
    const wX = 0.25 * (mocap ? 0.5 : 1);
    const yawT = Math.max(-1, Math.min(1, nx)) * (5 * Math.PI / 180) * wY;
    const pitT = Math.max(-1, Math.min(1, -ny)) * (3 * Math.PI / 180) * wX;
    const s = state.spine || (state.spine = { yaw: 0, pitch: 0 });
    // 专项④：dt·8 近似→时间恒定 1-exp(-5dt)（τ=200ms），帧率无关
    const k = smoothK(K_SPINE, dt || 0.016);
    s.yaw += (yawT - s.yaw) * k;
    s.pitch += (pitT - s.pitch) * k;
    s.wY = wY; s.wX = wX; s.mocap = mocap; s.nx = nx; s.ny = ny;
    if (B.Chest) { add('Chest', 'y', s.yaw); add('Chest', 'x', s.pitch); }
    if (B.UpperChest) { add('UpperChest', 'y', s.yaw); add('UpperChest', 'x', s.pitch); }
  }

  // ── ⑤ 待机真人动捕链（2027-01-02 新闻主播级专项②）：idle 不再单一循环——CMU
  //    真人动捕「自然站立/轻微重心变换/抱臂/插袋」加权轮换（CMU_IDLE 6 条）；条间
  //    交叉淡化 ≥0.5s（0.6s smootherstep，旧条继续推进原时间轴=无缝）；待机空窗
  //    ≥8s 自然切下一条（dwell 8-16s 随机=非机械）。动作挂起后自愈续播。
  function idleChainLayer(dt, add) {
    const ch = state.idleChain; // 可空：空=旧 setIdleVrma 单条路径（原行为兼容）
    const now = performance.now();
    // 自愈续播：动作结束/被 tryVrmaAct 挂起后，回到待机即从链里取下一条
    if (!state.vrmaIdle && ch && ch.items && ch.items.length) {
      const i = pickIdleIdx(ch);
      const it = ch.items[i];
      state.vrmaIdle = { rec: it.rec, t0: now, dur: Math.max(0.5, it.rec.dur || 2) };
      ch.curIdx = i; ch.enterAt = now; ch.dwell = 8 + Math.random() * 8; ch.fade = 0;
    }
    const va = state.vrmaIdle;
    if (!va) return;
    if (ch) ch.fade = Math.min(1, (ch.fade == null ? 1 : ch.fade) + dt / 0.6); // 起播 0.6s 淡入
    const tSec = (now - va.t0) / 1000;
    const u = (tSec % va.dur) / va.dur;
    const frame = seamSample(va.rec, u); // ⑨ 循环接缝平滑（非 loopable 动捕无缝循环）
    const w = 0.85 * (ch && ch.fade != null ? ch.fade : 1);
    Object.keys(frame).forEach((r) => {
      const v = frame[r];
      ['z', 'x', 'y'].forEach((ax) => { if (v[ax]) add(r, ax, v[ax] * w); });
    });
    // 条间交叉淡化：旧条按原时间轴继续推进（不跳帧），0.6s smootherstep 衰减
    const prev = state.vrmaIdlePrev;
    if (prev) {
      const p = Math.min(1, (now - prev.fadeT0) / 600);
      if (p >= 1) state.vrmaIdlePrev = null;
      else {
        const t2 = (now - prev.t0) / 1000;
        const f2 = seamSample(prev.rec, ((t2 % prev.dur) / prev.dur));
        const k = 0.85 * (1 - easeInOut(p));
        Object.keys(f2).forEach((r) => {
          const v = f2[r];
          ['z', 'x', 'y'].forEach((ax) => { if (v[ax]) add(r, ax, v[ax] * k); });
        });
      }
    }
    // 轮换：待机空窗 ≥8s（dwell 8-16s 随机）自然切下一条——只在链模式
    if (ch && ch.items && ch.items.length > 1 && now - (ch.enterAt || 0) > (ch.dwell || 8) * 1000) {
      state.vrmaIdlePrev = { rec: va.rec, t0: va.t0, dur: va.dur, fadeT0: now };
      const i = pickIdleIdx(ch);
      const it = ch.items[i];
      state.vrmaIdle = { rec: it.rec, t0: now, dur: Math.max(0.5, it.rec.dur || 2) };
      ch.curIdx = i; ch.enterAt = now; ch.dwell = 8 + Math.random() * 8;
    }
  }
  // 链内加权取下一条（不连重：连续两条不重复）
  function pickIdleIdx(ch) {
    const n = ch.items.length;
    if (!n) return -1;
    if (n === 1) return 0;
    let idx = ch.curIdx;
    for (let tries = 0; tries < 6 && idx === ch.curIdx; tries += 1) {
      let total = 0;
      ch.items.forEach((it) => { total += it.w || 1; });
      let r = Math.random() * total;
      idx = 0;
      for (let i = 0; i < n; i += 1) {
        r -= ch.items[i].w || 1;
        if (r <= 0) { idx = i; break; }
      }
    }
    return idx;
  }

  // 循环接缝平滑（2027-01-02 新闻主播级专项⑨）：CMU 真人动捕多为非 loopable
  // （首尾姿势不齐），直接取模循环=接缝一跳（40s 循环帧差分实测：单帧角速度尖峰
  // 225 rad/s、jerk_max 2.1e4 rad/s³=「循环回到头抽一下」）；末 0.4s 把接缝差值
  // smootherstep 渐修回首帧=无缝循环（实测尖峰 225→15 rad/s，15×）。只修接缝、
  // 不动动作数据（只新增铁律）。
  const SEAM_S = 0.4;
  function seamSample(rec, u) {
    const frame = window.PetVrma.sample(rec, u);
    const seamU = 1 - SEAM_S / Math.max(0.5, rec.dur || 1);
    if (u <= seamU) return frame;
    // sample 复用 rec 级帧对象：先抄当前帧，再采首帧，最后混出
    const cur = {};
    Object.keys(frame).forEach((b) => { cur[b] = { z: frame[b].z, x: frame[b].x, y: frame[b].y }; });
    const f0 = window.PetVrma.sample(rec, 0);
    const k = easeInOut((u - seamU) / (1 - seamU));
    Object.keys(cur).forEach((b) => {
      const t0 = f0[b] || { z: 0, x: 0, y: 0 };
      const c = cur[b];
      frame[b] = {
        z: c.z + (t0.z - c.z) * k,
        x: c.x + (t0.x - c.x) * k,
        y: c.y + (t0.y - c.y) * k,
      };
    });
    return frame;
  }

  // ── ⑥ 主播式体态基线（2027-01-02 新闻主播级专项④）：站姿挺直+肩部放松微沉。
  //    胸椎上提 1.5°（Chest x- =挺胸，与呼吸层同轴约定）、肩下沉 2°（L z- / R z+，
  //    与 breathLayer 耸肩（L z+/R z-）同轴反向）。常量基线任何通道都叠=站有站相。
  const ANCHOR_CHEST = 1.5 * Math.PI / 180;
  const ANCHOR_SHOULDER = 2 * Math.PI / 180;
  function anchorPosture(add) {
    add('Chest', 'x', -ANCHOR_CHEST);
    add('ShoulderL', 'z', -ANCHOR_SHOULDER);
    add('ShoulderR', 'z', ANCHOR_SHOULDER);
  }

  // ── ⑦ 说话手势语系（2027-01-02 新闻主播级专项③）：语音播放时叠加交谈手势动捕。
  //    句界=语音包络（静音 ≥350ms 后来声=句首起手势；持续静音 ≥500ms=句尾收势
  //    0.45s smootherstep）；句中强调重音（speak 上冲 0.55、间隔 ≥1.2s）换新手势。
  //    幅度三档按文本情绪（setTalkMood/play.emotion→TALK_MOOD_TIER→0.55/0.8/1.15）。
  //    只叠 GEST_BONES 白名单（上肢/肩/脊柱）=与口型/呼吸/头眼同帧叠加不抢戏。
  function talkGestureLayer(dt, add) {
    const st = state.talkGestSt || (state.talkGestSt = {
      inSentence: false, quietMs: 9999, lastVoice: 0, sentAge: 0,
      gest: null, prevGest: null, pendingAt: 0, lastUrl: null, emphAt: 0,
    });
    const now = performance.now();
    const sp = state.speak || 0;
    const speaking = sp > 0.12 || state.uiState === 'speaking';
    if (speaking) {
      if (!st.inSentence && st.quietMs >= 350) {
        // 句首起手势：短延迟（0.15-0.5s）=不与第一个音节抢拍
        st.inSentence = true; st.sentAge = 0;
        st.pendingAt = now + 150 + Math.random() * 350;
      }
      st.quietMs = 0;
      st.lastVoice = now;
      // 强调处换手势（非机械：只在重音上冲时、且距上个手势 ≥1.2s）
      if (st.inSentence && sp > 0.55 && now - st.emphAt > 1200 && st.sentAge > 0.8) {
        st.emphAt = now;
        st.pendingAt = now + 250;
      }
    } else {
      st.quietMs += dt * 1000;
      if (st.inSentence && st.quietMs > 500) {
        st.inSentence = false; // 句尾收势：交给出相位 0.45s 衰减
        if (st.gest) { st.gest.phase = 'out'; st.gest.outT = now; }
      }
    }
    if (st.inSentence) st.sentAge += dt;
    // 待起手势（句首/强调预约）：到点取池（三档、不连重）；旧手势进收势层交叉淡化
    if (st.pendingAt && now >= st.pendingAt) {
      st.pendingAt = 0;
      const tier = state.talkTier || 'mid';
      const pool = CMU_TALK[tier] || CMU_TALK.mid;
      const url = pickPool(pool, st.lastUrl);
      if (url && window.PetVrma) {
        st.lastUrl = url;
        const nameToBone = {};
        Object.keys(state.vrmBones || {}).forEach((k) => {
          const b = state.vrmBones[k];
          if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
        });
        window.PetVrma.load(url, nameToBone).then((rec) => {
          if (rec && rec.dur) {
            if (st.gest) { st.prevGest = st.gest; st.prevGest.phase = 'out'; st.prevGest.outT = performance.now(); }
            st.gest = { rec, t0: performance.now(), phase: 'in', outT: 0, tier };
          }
        }).catch(() => { /* 缺=本句不配手势 */ });
      }
    }
    // 手势采样叠加（只碰白名单骨）：in=0.4s 淡入、hold=满、out=0.45s 收势；换手势时
    // 旧手势并行收势=真交叉淡化，不硬切。
    const sampleGest = (g) => {
      if (!g || !window.PetVrma) return;
      let env = 1;
      if (g.phase === 'in') {
        const age = (now - g.t0) / 400;
        if (age >= 1) g.phase = 'hold';
        else env = easeInOut(Math.max(0, age));
      } else if (g.phase === 'out') {
        const p = (now - (g.outT || now)) / 450;
        if (p >= 1) return;
        env = 1 - easeInOut(Math.max(0, p));
      }
      const scale = (TALK_TIER_SCALE[g.tier] || TALK_TIER_SCALE.mid) * env * 0.85;
      const u = (((now - g.t0) / 1000) % g.rec.dur) / g.rec.dur;
      const frame = seamSample(g.rec, u); // ⑨ 循环接缝平滑
      Object.keys(frame).forEach((r) => {
        if (!GEST_BONES[r]) return; // 头/颈/腿/髋不碰=口型/点头/呼吸各管各
        const v = frame[r];
        ['z', 'x', 'y'].forEach((ax) => { if (v[ax]) add(r, ax, v[ax] * scale); });
      });
    };
    if (st.prevGest) {
      if (st.prevGest.phase === 'out' && now - (st.prevGest.outT || now) >= 450) st.prevGest = null;
      else sampleGest(st.prevGest);
    }
    if (st.gest) {
      if (st.gest.phase === 'out' && now - (st.gest.outT || now) >= 450) st.gest = null;
      else sampleGest(st.gest);
    }
  }

  // ── ⑧ 说话点头强调（2027-01-02 新闻主播级专项④）：关键词处小幅点头 ±2°、非机械
  //    均匀——触发=语音重音（speak 上冲 0.55）或 Poisson 1.6-3.8s 随机间隔；波形
  //    下快上慢（0.16s 打下、0.10-0.25s 保持、0.4s 慢回）+±0.5° 侧倾变体防机械。
  const NOD_AMP_MAX = 2 * Math.PI / 180;
  function headNodLayer(dt, add) {
    const st = state.nodSt || (state.nodSt = { t: -1, amp: 0, tilt: 0, hold: 0.15, next: 1.2, lastSp: 0 });
    const sp = state.speak || 0;
    const speaking = sp > 0.2 || state.uiState === 'speaking';
    if (st.t < 0) {
      // 静默待触发：说话重音上冲 或 随机间隔到点（只在说话时）
      const emph = speaking && sp > 0.55 && st.lastSp <= 0.55;
      st.next -= dt;
      if (speaking && (emph || st.next <= 0)) {
        st.t = 0;
        st.amp = NOD_AMP_MAX * (0.6 + Math.random() * 0.4); // 1.2-2.0° 随机=非机械
        st.tilt = (Math.random() - 0.5) * Math.PI / 180;      // ±0.5° 侧倾变体
        st.hold = 0.10 + Math.random() * 0.15;
        st.next = 1.6 + Math.random() * 2.2;
      }
    } else {
      st.t += dt;
      const down = 0.16, back = 0.4;
      let k;
      if (st.t < down) k = easeInOut(st.t / down);            // 下快（smootherstep 去折角）
      else if (st.t < down + st.hold) k = 1;                  // 保持
      else {
        const p = (st.t - down - st.hold) / back;
        if (p >= 1) { st.t = -1; k = 0; } else k = 1 - easeInOut(p); // 上慢=跟随缓冲
      }
      if (st.t >= 0) {
        add('Head', 'x', st.amp * k);
        add('Neck', 'x', st.amp * 0.4 * k);
        add('Head', 'z', st.tilt * Math.sin(Math.PI * Math.min(1, st.t / (down + st.hold + back))));
      }
    }
    st.lastSp = sp;
  }

  // ── ⑤ 渲染质量档 + Chibi ──
  // __petQuality('low'|'med'|'high')：low=pixelRatio 0.75+关阴影；med=1.0；high=1.25+阴影
  // +Bloom 近似（renderer.toneMapping=ACESFilmic+exposure 1.1）。质量档持久化 localStorage。
  // __petChibi(on)：头部骨骼缩放 1.25× + 整体 0.9×（Q 版比例，换款后自动重套）。
  const QUALITY_KEY = ['openmate', 'pet', 'quality'].join('-'); // openmate-pet-quality
  const QUALITY = {
    low: { pixelRatio: 0.75, shadows: false, aces: 0 },
    med: { pixelRatio: 1, shadows: true, aces: 0 },
    high: { pixelRatio: 1.25, shadows: true, aces: 1 },
  };
  function applyQuality(q) {
    const key = QUALITY[q] ? q : 'med';
    const cfg = QUALITY[key];
    state.quality = key;
    try { localStorage.setItem(QUALITY_KEY, key); } catch { /* 私隐模式=不持久 */ }
    const r = state.renderer;
    const THREE = state.THREE || window.THREE;
    if (r) {
      r.setPixelRatio(cfg.pixelRatio);
      if (r.shadowMap.enabled !== cfg.shadows) {
        r.shadowMap.enabled = cfg.shadows;
        if (state.model) state.model.traverse((o) => {
          const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
          mats.forEach((m) => { if (m) m.needsUpdate = true; });
        });
      }
      if (THREE) {
        r.toneMapping = cfg.aces ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
        r.toneMappingExposure = cfg.aces ? 1.1 : 1;
      }
    }
    return key;
  }
  function readQuality() {
    let q = 'med';
    try { q = localStorage.getItem(QUALITY_KEY) || 'med'; } catch { /* noop */ }
    return QUALITY[q] ? q : 'med';
  }
  function chibi(on) {
    on = !!on;
    state.chibi = on;
    const model = state.model;
    if (model) {
      const bs = model.userData.__petScale0 || (model.userData.__petScale0 = model.scale.x || 1);
      const s = bs * (on ? 0.9 : 1);
      model.scale.set(s, s, s);
    }
    const head = state.vrmBones && state.vrmBones.Head && state.vrmBones.Head.bone;
    if (head) {
      const b0 = head.userData.__petScale0 || (head.userData.__petScale0 = { x: head.scale.x || 1, y: head.scale.y || 1, z: head.scale.z || 1 });
      const k = on ? 1.25 : 1;
      head.scale.set(b0.x * k, b0.y * k, b0.z * k);
    }
    return on;
  }

  const api = {
    boot, remount, resize, act, enter, sleep, wake, setState,
    beat, danceOff,
    // 批次B 交互升级口：事件气泡/触摸区域/音频跳舞/质量档/Chibi
    gesture, touchAt, danceToAudio, quality: applyQuality, chibi, microAct,
    getDance: () => ({ on: state.dance.on, bpm: state.dance.bpm, beats: state.dance.beats, energy: state.dance.energy }),
    // 批次B 真值探针（铁律：体验验收验数值）
    getQuality: () => {
      const hb = state.vrmBones && state.vrmBones.Head && state.vrmBones.Head.bone;
      return {
        quality: state.quality || 'med', chibi: !!state.chibi,
        pixelRatio: state.renderer ? state.renderer.getPixelRatio() : null,
        shadows: state.renderer ? state.renderer.shadowMap.enabled : null,
        toneMapping: state.renderer ? state.renderer.toneMapping : null,
        exposure: state.renderer ? state.renderer.toneMappingExposure : null,
        modelScale: state.model ? Math.round(state.model.scale.x * 1000) / 1000 : null,
        headScaleY: hb ? Math.round(hb.scale.y * 1000) / 1000 : null,
        saved: (function () { try { return localStorage.getItem(QUALITY_KEY); } catch { return null; } })(),
      };
    },
    getDanceAudio: () => ({
      on: danceAudio.on, rms: Math.round(danceAudio.rms * 1000) / 1000,
      active: state.vrmaDance ? { key: state.vrmaDance.key, url: (state.vrmaDance.rec && state.vrmaDance.rec.__url) || '?', dur: Math.round(state.vrmaDance.dur * 100) / 100 } : null,
      bpm: Math.round(danceBpm()),
      hiMs: danceAudio.hi ? Math.round(performance.now() - danceAudio.hi) : 0,
      loMs: danceAudio.lo ? Math.round(performance.now() - danceAudio.lo) : 0,
    }),
    getTouchDebug: () => ({ zone: TOUCH.last.zone, n: TOUCH.last.n, y: Math.round(TOUCH.last.y * 1000) / 1000, ny: Math.round(TOUCH.last.ny * 100) / 100, bubbles: (window.__petBubbleLog || []).slice(-8) }),
    getSpineDebug: () => {
      const s = state.spine;
      return s ? {
        yawDeg: Math.round(s.yaw * 180 / Math.PI * 100) / 100,
        pitchDeg: Math.round(s.pitch * 180 / Math.PI * 100) / 100,
        wY: s.wY, wX: s.wX, mocap: !!s.mocap,
        nx: Math.round((s.nx || 0) * 100) / 100, ny: Math.round((s.ny || 0) * 100) / 100,
        hasChest: !!(state.vrmBones && state.vrmBones.Chest),
        hasUpperChest: !!(state.vrmBones && state.vrmBones.UpperChest),
      } : null;
    },
    // 自然度真值探针（2027-01-02 专项验收铁律：rig 数值为准）：呼吸周期/波形、
    // 重心轨迹（cm 折算）、平滑系数时间常数、收势缓冲进度
    getNaturalDebug: () => {
      const b = state.breath, c = state.com, s = state.spine, h = state.headFollowSt;
      return {
        breath: b ? {
          period: Math.round(b.period * 1000) / 1000,
          target: Math.round(b.periodTarget * 1000) / 1000,
          phase: Math.round(b.phase * 1000) / 1000,
          w: Math.round((b.lastW || 0) * 1000) / 1000,
          speaking: !!b.speaking,
          chestDeg: Math.round((b.lastW || 0) * BREATH_CHEST * 180 / Math.PI * 100) / 100,
        } : null,
        com: c ? {
          x: Math.round(c.x * 1000) / 1000, z: Math.round(c.z * 1000) / 1000,
          xCm: Math.round(c.x * (c.amp || 0) * 100 * 100) / 100,
          zCm: Math.round(c.z * (c.amp || 0) * 100 * 100) / 100,
          ampCm: Math.round((c.amp || 0) * 100 * 100) / 100,
          periodS: Math.round(c.T * 100) / 100,
          fade: Math.round((c.fade || 0) * 100) / 100,
        } : null,
        smooth: {
          kHead: K_HEAD, kEye: K_EYE, kSpine: K_SPINE,
          tauHeadMs: Math.round(1000 / K_HEAD), tauEyeMs: Math.round(1000 / K_EYE), tauSpineMs: Math.round(1000 / K_SPINE),
          kAt60: { head: Math.round(smoothK(K_HEAD, 1 / 60) * 10000) / 10000, eye: Math.round(smoothK(K_EYE, 1 / 60) * 10000) / 10000, spine: Math.round(smoothK(K_SPINE, 1 / 60) * 10000) / 10000 },
        },
        spine: s ? { yawDeg: Math.round(s.yaw * 180 / Math.PI * 100) / 100, pitchDeg: Math.round(s.pitch * 180 / Math.PI * 100) / 100 } : null,
        headFollow: h ? { yawDeg: Math.round(h.yaw * 180 / Math.PI * 100) / 100, pitchDeg: Math.round(h.pitch * 180 / Math.PI * 100) / 100, k: Math.round((h.k || 0) * 10000) / 10000 } : null,
        settle: state.vrmaSettle ? (() => {
          // 收势衰减真值：k=1-easeInOut(age/400)，1→0 单调=慢回静息的连续证据
          const p = Math.min(1, (performance.now() - state.vrmaSettle.t0) / state.vrmaSettle.dur);
          return {
            bones: Object.keys(state.vrmaSettle.pose).length,
            ageMs: Math.round(performance.now() - state.vrmaSettle.t0),
            durMs: state.vrmaSettle.dur,
            k: Math.round((1 - easeInOut(p)) * 1000) / 1000,
          };
        })() : null,
        vrmaAct: state.vrmaAct ? { ageMs: Math.round(performance.now() - state.vrmaAct.t0), durMs: Math.round(state.vrmaAct.dur * 1000) } : null,
      };
    },
    capture: () => (state.capture ? state.capture() : ''),
    get fit() { return state.fit || null; },
    setBusy: (v) => { state.busy = !!v; },
    isBusy: () => state.busy,
    driveMouth: () => {}, // 嘴型后续接表情 morph（弄熟练了再研究样貌）
    journal, loadLib,
    get active() { return state.active; },
    set active(v) { state.active = !!v; },
    get ready() { return state.ready; },
    tapBeat(energy) {
      feedAudioRms(energy); // ③ 音频驱动跳舞：本通道即 playStreamUrl 口型 analyser 的原始 RMS
      const b = state.beat || (state.beat = { ema: 0, last: 0, iv: [] });
      const now = performance.now();
      b.ema = b.ema * 0.92 + energy * 0.08;
      if (energy > b.ema * 1.45 + 0.012 && now - b.last > 240) {
        if (b.last) {
          b.iv.push(now - b.last);
          if (b.iv.length > 8) b.iv.shift();
        }
        b.last = now;
        const d = state.dance;
        if (d && (d.on || d.fade > 0)) {
          d.energy = Math.min(1.2, d.energy + 0.7);
          d.phase = 0; // 拍点锁相=踩点
          if (b.iv.length >= 3) {
            const sorted = b.iv.slice().sort((x, y) => x - y);
            const med = sorted[Math.floor(sorted.length / 2)];
            const bpm = Math.max(70, Math.min(180, 60000 / Math.max(200, med)));
            if (Math.abs(bpm - (d.bpm || 120)) > 6) d.bpm = bpm;
          }
        }
      }
    },
    danceOn(bpm) {
      const d = state.dance;
      if (!d) return false;
      d.on = true;
      d.energy = 1;
      if (bpm) d.bpm = Math.max(70, Math.min(180, bpm));
      return true;
    },
    // （原 stub danceOff 已删——2027-01-01 审查 P1-9：api 字面量重复键后写覆盖前写，
    //  完整版 danceOff（journal+回 idle）被 stub 顶掉；键合并只留完整版。）
    play, procKeys: () => Object.keys(PROC_ACTS),
    PRIMS, ALIAS, setMouth, getMouth, setFace,
    // 能力声明原料（2027-01-01 回执闭环）：动作范围随模型实际能力
    get modelKind() { return state.specRig ? 'spec' : (state.modelIsVrm ? 'vrm' : 'glb'); },
    hasFace: () => !!state.face, // 表情 morph（VRM 41 morph 脸）
    libKeys: () => Object.keys(LIB),
    vrmaActKeys: () => Object.keys(VRMA_ACT),
    emotionKeys: () => Object.keys(VRMA_EMOTION),
    setIdleVrma: (url) => {
      const nameToBone = {};
      Object.keys(state.vrmBones || {}).forEach((k) => {
        const b = state.vrmBones[k];
        if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
      });
      return window.PetVrma.load(url, nameToBone).then((rec) => {
        state.vrmaIdle = { rec, t0: performance.now(), dur: Math.max(0.5, rec.dur || 2) };
        return true;
      }).catch(() => false);
    },
    // 待机真人动捕链（2027-01-02 新闻主播级专项②）：CMU_IDLE 加权轮换、条间交叉
    // 淡化 ≥0.5s、待机空窗 ≥8s 自然切下一条；预载全链（文件小、一次载入零卡顿）。
    startIdleChain: () => {
      if (!window.PetVrma || !state.vrmBones) return Promise.resolve(false);
      const nameToBone = {};
      Object.keys(state.vrmBones).forEach((k) => {
        const b = state.vrmBones[k];
        if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
      });
      const ch = state.idleChain || (state.idleChain = { items: [], curIdx: -1, enterAt: 0, dwell: 8, fade: 1 });
      return Promise.all(CMU_IDLE.map((it) => window.PetVrma.load(it.url, nameToBone).then((rec) => {
        if (rec && !ch.items.some((x) => x.url === it.url)) ch.items.push({ url: it.url, w: it.w, rec });
        return true;
      }).catch(() => false))).then((rs) => {
        if (!ch.items.length) return false; // 全缺=留程序化微动兜底
        ch.enterAt = performance.now();
        ch.dwell = 8 + Math.random() * 8;
        ch.fade = 0; // 起播 0.6s 淡入
        return rs.some(Boolean);
      });
    },
    // 文本情绪→说话手势幅度档（2027-01-02 专项③）：small 0.55 / mid 0.8 / large 1.15
    setTalkMood: (mood) => {
      const t = TALK_MOOD_TIER[String(mood || '').toLowerCase()];
      state.talkTier = t || 'mid';
      return state.talkTier;
    },
    playVrma: (url) => {
      // 载入并播 .vrma（节点名→骨键映射：场景骨遍历建反查表）
      const nameToBone = {};
      Object.keys(state.vrmBones || {}).forEach((k) => {
        const b = state.vrmBones[k];
        if (b && b.bone && b.bone.name) nameToBone[b.bone.name] = k;
      });
      return window.PetVrma.load(url, nameToBone).then((rec) => {
        state.vrmaSettle = null; // 新动作=旧收势缓冲作废（专项⑤）
        state.vrmaAct = { rec, t0: performance.now(), dur: rec.dur || 1.5 };
        return true;
      });
    },
    // VRM 真值探针（2027-01-01 铁律「rig 数值为准」）：弹簧骨/表情/人形骨运行时计数
    getVrmDebug: () => {
      const v = state.vrm;
      if (!v) return { vrm: false, bare: !!state.vrmBare };
      const em = v.expressionManager;
      const sb = v.springBoneManager;
      // springBoneManager.joints 是 Set（three-vrm 绑定态）——Array.from 后计数
      const joints = sb ? Array.from(sb.joints || []) : [];
      const presets = (em && em.presetExpressionMap) || {};
      const all = (em && em.expressionMap) || {};
      const b0 = joints.length ? joints[0].bone : null;
      return {
        vrm: true,
        metaVersion: (v.meta && v.meta.metaVersion) || '?',
        humanoid: Object.keys((v.humanoid && v.humanoid.humanBones) || {}).length,
        springJoints: joints.length,
        springColliders: (sb && sb.colliders) ? sb.colliders.length : 0,
        exprPreset: Object.keys(presets).length,
        exprTotal: Object.keys(all).length,
        sampleQ: b0 && b0.quaternion ? [Math.round(b0.quaternion.x * 1000) / 1000, Math.round(b0.quaternion.y * 1000) / 1000, Math.round(b0.quaternion.z * 1000) / 1000, Math.round(b0.quaternion.w * 1000) / 1000] : null,
      };
    },
    // 真人动捕真值探针（2027-01-02 新闻主播级专项验收铁律：rig 数值为准）：
    // 待机链条目/当前条/轮换计时、说话手势（档位/相位/句态）、体态基线弧度
    getMocapDebug: () => {
      const ch = state.idleChain;
      const g = state.talkGestSt || {};
      const cur = state.vrmaIdle;
      return {
        idleChain: ch ? {
          clips: ch.items.map((it) => it.url.split('/').pop()),
          cur: cur ? cur.rec && cur.rec.dur : null,
          curFile: ch.items[ch.curIdx] ? ch.items[ch.curIdx].url.split('/').pop() : null,
          dwellLeftMs: Math.round(((ch.dwell || 8) * 1000) - (performance.now() - (ch.enterAt || 0))),
          fade: ch.fade, prevBlending: !!state.vrmaIdlePrev,
        } : null,
        talk: {
          tier: state.talkTier || 'mid',
          scale: TALK_TIER_SCALE[state.talkTier || 'mid'],
          inSentence: !!g.inSentence,
          quietMs: Math.round(g.quietMs || 0),
          gestPhase: g.gest ? g.gest.phase : null,
          gestFile: g.gest ? g.gest.rec && g.lastUrl && g.lastUrl.split('/').pop() : null,
          prevGest: !!g.prevGest,
        },
        anchor: {
          chestDeg: Math.round(ANCHOR_CHEST * 180 / Math.PI * 10) / 10,
          shoulderDeg: Math.round(ANCHOR_SHOULDER * 180 / Math.PI * 10) / 10,
          nodAmpMaxDeg: Math.round(NOD_AMP_MAX * 180 / Math.PI * 10) / 10,
          nodActive: (state.nodSt && state.nodSt.t >= 0) || false,
        },
        voice: Math.round((state.speak || 0) * 100) / 100,
      };
    },
    armAngles: () => {
      // 手臂真值探针（2026-12-30 铁律「rig 数值为准」）：肩→手向量与垂直向下
      // 的夹角（度）。0=完全垂手，>60=举起。校准姿势种子只认这个数，不认截图。
      const out = {};
      ['L', 'R'].forEach((side) => {
        const up = state.vrmBones && state.vrmBones['UpperArm' + side];
        const hand = state.vrmBones && state.vrmBones['Hand' + side];
        if (!up || !hand || !up.bone || !hand.bone) { out[side] = null; return; }
        state.model.updateWorldMatrix(true, true);
        const a = up.bone.getWorldPosition(new THREE.Vector3());
        const b = hand.bone.getWorldPosition(new THREE.Vector3());
        const v = b.clone().sub(a);
        const down = new THREE.Vector3(0, -1, 0);
        const ang = Math.acos(Math.max(-1, Math.min(1, v.clone().normalize().dot(down)))) * 180 / Math.PI;
        out[side] = Math.round(ang * 10) / 10;
      });
      return out;
    },
    getPoseDebug: () => ({ poseReady: !!state.poseReady, keys: Object.keys(state.vrmBones || {}), modelSet: !!state.model, hasUpdate: !!(state.model && state.model.updateWorldMatrix), axes: Object.values(state.vrmBones || {}).map((b) => (b.axis ? [Math.round(b.axis.x*100)/100, Math.round(b.axis.y*100)/100, Math.round(b.axis.z*100)/100] : null)), frames: state.tickFrames || 0,
      fitTopY: state.fitTopY, headTopGap: state.headTopGap, lastAnchor: state.lastAnchor, modelY: state.model ? state.model.position.y : null, modelX: state.model ? state.model.position.x : null,
      mouthRig: state.specRig && state.specRig.mouthOpen ? [Math.round((state.specRig.mouthOpen.scale.y || 0) * 100) / 100, Math.round((state.speak || 0) * 100) / 100, !!(state.specRig.mouthOpen)] : null, headBone: state.vrmBones && state.vrmBones.Head && state.vrmBones.Head.bone ? (v => [Math.round(v.x*1000)/1000, Math.round(v.y*1000)/1000, Math.round(v.z*1000)/1000])(state.vrmBones.Head.bone.getWorldPosition(new THREE.Vector3())) : null, ui: state.uiState || null, proc: state.procAct ? Object.keys((state.procAct.def.frames[1] || {}).p || {}) : null, dance: state.dance ? { on: state.dance.on, fade: state.dance.fade } : null, arms: (state.vrmBones && state.vrmBones.UpperArmL && state.vrmBones.UpperArmL.baseQ) ? ['L', state.vrmBones.UpperArmL.seed, Math.round(state.vrmBones.UpperArmL.bone.quaternion.angleTo(state.vrmBones.UpperArmL.baseQ) * 100) / 100, 'R', state.vrmBones.UpperArmR.seed, Math.round(state.vrmBones.UpperArmR.bone.quaternion.angleTo(state.vrmBones.UpperArmR.baseQ) * 100) / 100] : null, vis: (document.visibilityState || '?') + '/' + (document.hidden ? 'hidden' : 'shown') + '/raf' + (window.requestAnimationFrame ? 'Y' : 'N'), errs: (window.__petErrs || []).slice(-5) }),
  };
  // 口型 API（数字人接 TTS：setMouth({A:0.8,I:0.2,...})，0-1 幅度）
  function setFace(w) {
    // VRM 路表情=expressionManager preset（happy/angry/sad/relaxed/surprised/blink，
    // 2027-01-01 替换 morph 索引直写）：权重统一由 expressionManager.update() 每帧上脸
    const mgr = state.vrm && state.vrm.expressionManager;
    if (mgr) {
      let n = 0;
      Object.keys(w || {}).forEach((k) => {
        const kl = String(k).toLowerCase();
        const p = VRM_FACE_PRESET[k] || VRM_FACE_PRESET[kl] || (mgr.getExpression(kl) ? kl : null);
        if (!p) return;
        try { mgr.setValue(p, Math.max(0, Math.min(1, w[k] || 0))); n += 1; } catch { /* preset缺=跳过 */ }
      });
      return n > 0;
    }
    if (!state.face) return false;
    for (const k of Object.keys(state.face)) {
      const b = state.face[k];
      b.mesh.morphTargetInfluences[b.index] = Math.max(0, Math.min(1, (w && (w[k] !== undefined ? w[k] : w[k.toLowerCase()])) || 0)) * b.weight;
    }
    return true;
  }
  function setMouth(weights) {
    // 语音幅度=肢体手势+口型驱动强度（含无 morph 的程序生成款——2026-12-28 前记在
    // state.mouth 早退之后=生成款永远拿不到说话量）
    if (weights) {
      let s = 0;
      ['A', 'I', 'U', 'E', 'O'].forEach((k) => { s += Math.max(0, Math.min(1, (weights[k] ?? weights[k.toLowerCase()] ?? weights[VRM_MOUTH_PRESET[k]]) || 0)); });
      state.speak = Math.min(1, s);
    }
    // VRM 路口型=expressionManager viseme preset（aa/ih/ou/ee/oh，2027-01-01 替换 morph
    // 索引方案）：A/I/U/E/O 与 aa/ih/ou/ee/oh 两种键形都收
    const mgr = state.vrm && state.vrm.expressionManager;
    if (mgr) {
      let n = 0;
      ['A', 'I', 'U', 'E', 'O'].forEach((k) => {
        const v = Math.max(0, Math.min(1, (weights && (weights[k] !== undefined ? weights[k] : (weights[k.toLowerCase()] !== undefined ? weights[k.toLowerCase()] : weights[VRM_MOUTH_PRESET[k]]))) || 0));
        try { mgr.setValue(VRM_MOUTH_PRESET[k], v); n += 1; } catch { /* viseme缺=跳过 */ }
      });
      return n > 0;
    }
    if (!state.mouth) return false;
    const m = state.mouth;
    // 口型按名重绑（2026-12-29：carnal.vrm 的 morph 是 VRoid 命名 Fcl_MTH_A/I/U/E/O
    // 且索引与 Shino 不同；载入后按 morphTargetDictionary 名字重映射，名字缺失=保留
    // 原索引映射当回退，两类模型零分叉）。
    if (m.vrm && m.vrm.A) {
      try {
        // 2027-01-01 审查 P0 根修：原写法 (m.scene||m).traverse——state.mouth 是纯对象
        // 无 traverse，必抛被吞=重绑永不生效（carnal 口型写进 Shino 索引 29-33）。
        // 改走已持有的 mesh.morphTargetDictionary（即建表时选的那张脸）。
        let mesh = m.vrm.A.mesh || null;
        if (!mesh) {
          for (const k of Object.keys(m.vrm)) { const b = m.vrm[k]; if (b && b.mesh && b.mesh.morphTargetDictionary) { mesh = b.mesh; break; } }
        }
        const dict = mesh && mesh.morphTargetDictionary;
        if (dict) {
          const map = [['A', 'Fcl_MTH_A'], ['I', 'Fcl_MTH_I'], ['U', 'Fcl_MTH_U'], ['E', 'Fcl_MTH_E'], ['O', 'Fcl_MTH_O']];
          let rebound = 0;
          for (const [key, morphName] of map) {
            if (typeof dict[morphName] === 'number' && m.vrm[key]) {
              m.vrm[key].index = dict[morphName];
              m.vrm[key].mesh = mesh;
              rebound += 1;
            }
          }
          DBG('mouth remap by name:', rebound, 'mesh=', mesh && mesh.name);
        }
      } catch (e) { DBG('mouth remap fail', e); }
    }
    if (m.vrm) {
      for (const k of Object.keys(m.vrm)) {
        const b = m.vrm[k];
        b.mesh.morphTargetInfluences[b.index] = Math.max(0, Math.min(1, (weights && (weights[k] !== undefined ? weights[k] : weights[k.toLowerCase()])) || 0)) * b.weight;
      }
      return true;
    }
    for (const k of Object.keys(m.dict)) {
      const v = Math.max(0, Math.min(1, (weights && (weights[k] !== undefined ? weights[k] : (weights[k.toUpperCase()] !== undefined ? weights[k.toUpperCase()] : weights[k.toLowerCase()]))) || 0));
      m.mesh.morphTargetInfluences[m.dict[k]] = v;
    }
    return true;
  }
  function getMouth() {
    // VRM 路回读=expressionManager viseme 权重（与 setMouth 同键形 A/I/U/E/O）
    const mgr = state.vrm && state.vrm.expressionManager;
    if (mgr) {
      const out = {};
      ['A', 'I', 'U', 'E', 'O'].forEach((k) => { out[k] = mgr.getValue(VRM_MOUTH_PRESET[k]) || 0; });
      return out;
    }
    if (!state.mouth) return null;
    const m = state.mouth, out = {};
    if (m.vrm) {
      for (const k of Object.keys(m.vrm)) out[k] = m.vrm[k].mesh.morphTargetInfluences[m.vrm[k].index];
      return out;
    }
    for (const k of Object.keys(m.dict)) out[k] = m.mesh.morphTargetInfluences[m.dict[k]];
    return out;
  }
  window.Pet3D = api;
  // 批次B 全局钩（任务点名 API）：__petDanceToAudio(on) / __petQuality('low'|'med'|'high') / __petChibi(on)
  window.__petDanceToAudio = (on) => api.danceToAudio(on);
  window.__petQuality = (q) => api.quality(q);
  window.__petChibi = (on) => api.chibi(on);
})();
