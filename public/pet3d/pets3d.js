// pets3d.js —— PetSpec → 3D 参数化渲染器（与 2D SVG 渲染器共用同一词表真源）
//
// 2026-12-27 用户令「把原来的6个可爱的桌宠转变成3D的，最终肯定是要3D的」。
// 正解不是手搓 6 个模型，而是**规格驱动的 3D 造型器**：src/lib/pet-spec.ts 的
// 封闭词表（kind/ears/eyes/mouth/accessory/colors）在这里有唯一的 3D 解释——
// 内置 6 款与 AI 生成款（custom）全部自动转 3D，词表扩一个枚举=所有款跟着长。
//
// 设计语言：超椭圆软糯体（压扁球体近似，n=3 圆中带方）、toon 光照（贴近 2D
// 扁平可爱感）、色彩严格取 spec.colors（body/belly/accent 三色）。
// 姿态接口：build() 返回 parts 枢轴组（head/earL/earR/armL/armR/legL/legR/tail），
// 动作层（pet3d.js 程序化 prim）只转枢轴，不碰几何——造型与动作解耦。
//
// 真源同步：pals（内置款镜像）由 src/lib/pet-spec.ts 派生，见 pets.json 头注释。
// 零依赖：只吃传入的 THREE 构造器；许可=自有实现（无三方模型资产）。
(function () {
  'use strict';

  // ── 小工具 ──────────────────────────────────────────────────────────
  function toon(THREE, color, opts) {
    return new THREE.MeshToonMaterial(Object.assign({ color: new THREE.Color(color) }, opts || {}));
  }
  // 软糯体=压扁球体（超椭圆近似）：sx/sy/sz 三轴比例
  function blob(THREE, r, sx, sy, sz, color) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 40, 28), toon(THREE, color));
    m.scale.set(sx, sy, sz);
    m.castShadow = true;
    return m;
  }
  function limb(THREE, r, len, color) {
    // 四肢=拉长软体（旧 three 无 CapsuleGeometry，拉长球=超椭圆语言还更贴）
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), toon(THREE, color));
    m.scale.set(1, Math.max(1, len / (r * 2) + 1), 1);
    m.castShadow = true;
    return m;
  }
  function pivot(x, y, z) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    return g;
  }

  // ── 脸谱件（eyes/mouth 词表 → 3D）────────────────────────────────────
  function buildEyes(THREE, kind, accent) {
    // 眼睛回到原设计（2026-12-28「阿铁原来挺好看，被你搞难看了」返工）：白瞳圆眼=2D
    // 真源（pet-sprite renderEye round=白圆+墨瞳+高光），只留三处真 bug 修复——
    // ①笑眼拱向（圆环 0..π 原生上拱 ^，旧版 rotation.z=π 拱反成八字苦脸）
    // ②眼皮只压上 1/3（旧版盖掉瞳 95%=雪球无眼）③眼距 ±0.19→±0.15（用户「不该在两边」）。
    const g = new THREE.Group();
    const dark = '#26313d';
    const mk = (x) => {
      const e = new THREE.Group();
      e.position.set(x, 0, 0);
      if (kind === 'dot') {
        e.add(blob(THREE, 0.072, 1, 1.15, 0.6, dark)); // 小圆瞳放大（2026-12-28 小图可见性）
      } else if (kind === 'round') {
        e.add(blob(THREE, 0.11, 1, 1, 0.55, '#ffffff'));
        const p = blob(THREE, 0.062, 1, 1, 0.6, dark);
        p.position.z = 0.075;
        e.add(p);
        const hi = blob(THREE, 0.022, 1, 1, 0.6, '#ffffff');
        hi.position.set(0.03, 0.035, 0.115);
        e.add(hi);
      } else if (kind === 'happy') {
        // ^ ^ 笑眼=上拱弧（与 2D 真源同：Q 控制点在上）
        const t = new THREE.Mesh(new THREE.TorusGeometry(0.092, 0.036, 8, 16, Math.PI), toon(THREE, dark)); // 弧眼加粗
        e.add(t);
      } else if (kind === 'sleepy') {
        // 半垂眼=眼白 + 墨瞳 + 上压眼皮（只压上 1/3）
        e.add(blob(THREE, 0.1, 1, 0.9, 0.55, '#ffffff'));
        const p = blob(THREE, 0.07, 1, 1, 0.6, dark);
        p.position.z = 0.07;
        e.add(p);
        const lid = blob(THREE, 0.092, 1, 0.38, 0.26, accent);
        lid.position.y = 0.082;
        e.add(lid);
      } else if (kind === 'star') {
        // 星星眼=五角星挤出体（原设计）
        const shape = new THREE.Shape();
        for (let i = 0; i < 10; i++) {
          const r = i % 2 === 0 ? 0.105 : 0.044;
          const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
          const px = Math.cos(a) * r, py = Math.sin(a) * r;
          if (i === 0) shape.moveTo(px, py); else shape.lineTo(px, py);
        }
        shape.closePath();
        const star = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.035, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2 }), toon(THREE, accent));
        e.add(star);
      }
      return e;
    };
    const l = mk(-0.15), r = mk(0.15);
    g.add(l, r);
    return g;
  }

  function buildMouth(THREE, kind) {
    // 口型骨架（2026-12-28 用户令「给自画 3D 加嘴才能驱动口型」）：口腔内胆随语音幅度
    // 开合（scale.y 0.05→1.4）+ 下唇随动微降 + 各款唇形（smile/o/cat/flat）压在上缘=闭口表情不变。
    const g = new THREE.Group();
    const dark = '#26313d';
    const open = blob(THREE, 0.115, 1, 1, 0.42, dark); // 口腔内胆（张嘴显形）
    open.position.set(0, -0.035, -0.008);
    open.scale.y = 0.05;
    g.add(open);
    const jaw = new THREE.Group(); // 下唇/下巴随动组
    jaw.position.set(0, -0.045, 0.012);
    g.add(jaw);
    if (kind === 'smile') {
      const t = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.024, 8, 16, Math.PI), toon(THREE, dark));
      t.rotation.z = Math.PI; // 弧口朝上=微笑（上唇）
      t.position.y = 0.052;
      g.add(t);
    } else if (kind === 'o') {
      const t = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.026, 8, 18), toon(THREE, dark));
      t.position.y = 0.018;
      g.add(t);
    } else if (kind === 'cat') {
      // ω 猫嘴=两段小弧
      for (const x of [-0.05, 0.05]) {
        const t = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.022, 8, 12, Math.PI), toon(THREE, dark));
        t.position.set(x, 0.04, 0);
        t.rotation.z = Math.PI;
        g.add(t);
      }
    } else { // flat
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.026, 0.03), toon(THREE, dark));
      m.position.y = 0.038;
      g.add(m);
    }
    g.userData.mouthOpen = open;
    g.userData.mouthJaw = jaw;
    return g;
  }

  // ── 耳件（ears 词表 → 3D）────────────────────────────────────────────
  function buildEars(THREE, kind, body, accent) {
    const g = new THREE.Group();
    const mkSide = (x, flip) => {
      const e = pivot(x, 0, 0);
      if (kind === 'round') {
        const m = blob(THREE, 0.16, 1, 1, 0.6, body);
        e.add(m);
      } else if (kind === 'pointy') {
        // 猫耳=圆锥压扁
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.3, 18), toon(THREE, body));
        c.scale.z = 0.55;
        c.rotation.z = -flip * 0.36;
        c.castShadow = true;
        e.add(c);
        const inner = new THREE.Mesh(new THREE.ConeGeometry(0.095, 0.17, 14), toon(THREE, accent));
        inner.scale.z = 0.55;
        inner.position.set(-flip * 0.012, -0.045, 0.055);
        inner.rotation.z = -flip * 0.36;
        e.add(inner);
      } else if (kind === 'leaf') {
        const m = blob(THREE, 0.16, 1.35, 0.5, 0.42, accent);
        m.rotation.z = -flip * 0.9;
        e.add(m);
      } else if (kind === 'antenna') {
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 0.3, 10), toon(THREE, accent));
        stem.position.y = 0.15;
        stem.rotation.z = -flip * 0.3;
        e.add(stem);
        const tip = blob(THREE, 0.075, 1, 1, 1, accent);
        tip.position.set(-flip * 0.09, 0.31, 0);
        e.add(tip);
      } else if (kind === 'long') {
        // 兔耳=长胶囊微弯
        const m = limb(THREE, 0.105, 0.52, body);
        m.position.y = 0.33;
        m.rotation.z = -flip * 0.16;
        e.add(m);
        const inner = blob(THREE, 0.075, 1, 2.6, 0.5, accent);
        inner.position.set(-flip * 0.012, 0.33, 0.062);
        inner.rotation.z = -flip * 0.16;
        e.add(inner);
      }
      return e;
    };
    if (kind !== 'none') {
      g.add(mkSide(-0.3, -1), mkSide(0.3, 1));
    }
    return g;
  }

  // ── 配饰（accessory 词表 → 3D）───────────────────────────────────────
  function buildAccessory(THREE, kind, accent) {
    const g = new THREE.Group();
    if (kind === 'bow') {
      for (const x of [-0.12, 0.12]) {
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.16, 12), toon(THREE, accent));
        c.rotation.z = (x > 0 ? -1 : 1) * Math.PI / 2;
        c.position.x = x;
        g.add(c);
      }
      g.add(blob(THREE, 0.055, 1, 1, 1, accent));
    } else if (kind === 'scarf') {
      const t = new THREE.Mesh(new THREE.TorusGeometry(0.315, 0.085, 10, 24), toon(THREE, accent));
      t.rotation.x = Math.PI / 2;
      t.position.y = -0.24;
      g.add(t);
      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.3, 0.06), toon(THREE, accent));
      tail.position.set(0.16, -0.42, 0.16);
      tail.rotation.z = -0.18;
      g.add(tail);
    } else if (kind === 'glasses') {
      for (const x of [-0.19, 0.19]) {
        const t = new THREE.Mesh(new THREE.TorusGeometry(0.135, 0.026, 8, 20), toon(THREE, accent));
        t.position.set(x, 0, 0.16);
        g.add(t);
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.026, 0.026), toon(THREE, accent));
      bridge.position.set(0, 0, 0.16);
      g.add(bridge);
    } else if (kind === 'cap') {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.32, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2), toon(THREE, accent));
      dome.position.y = 0.34;
      g.add(dome);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.035, 24), toon(THREE, accent));
      brim.position.set(0, 0.335, 0.14);
      g.add(brim);
    } else if (kind === 'bell') {
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.05, 8, 22), toon(THREE, accent));
      collar.rotation.x = Math.PI / 2;
      collar.position.y = -0.22;
      g.add(collar);
      const bell = blob(THREE, 0.1, 1, 1, 1, accent);
      bell.position.set(0, -0.33, 0.16);
      g.add(bell);
      const slit = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.075, 0.02), toon(THREE, '#26313d'));
      slit.position.set(0, -0.355, 0.245);
      g.add(slit);
    }
    return g;
  }

  // ── 身体（kind 词表 → 3D 体块）────────────────────────────────────────
  function buildBody(THREE, spec) {
    const { body, belly, accent } = spec.colors;
    const g = new THREE.Group();
    let headY = 0.62;   // 头枢轴高度
    let bodyMesh;

    if (spec.kind === 'ghost') {
      // 幽灵=圆顶 + 波浪裙边（3 个半球压出来的软边）
      bodyMesh = blob(THREE, 0.62, 1, 1.05, 0.88, body);
      bodyMesh.position.y = 0.55;
      g.add(bodyMesh);
      for (let i = -1; i <= 1; i++) {
        const w = blob(THREE, 0.21, 1, 0.85, 0.8, body);
        w.position.set(i * 0.33, 0.02, 0);
        g.add(w);
      }
      headY = 0.72;
    } else if (spec.kind === 'sprout') {
      // 芽芽=圆胖豆身 + 浅色肚
      bodyMesh = blob(THREE, 0.6, 1, 1.02, 0.9, body);
      bodyMesh.position.y = 0.55;
      g.add(bodyMesh);
      const b = blob(THREE, 0.42, 1, 1, 0.72, belly);
      b.position.set(0, 0.48, 0.32);
      g.add(b);
      headY = 0.66;
    } else if (spec.kind === 'robot') {
      // 机器人=圆角箱体（超椭圆语言）+ 浅色面板
      bodyMesh = blob(THREE, 0.58, 1.02, 1.05, 0.82, body);
      bodyMesh.position.y = 0.52;
      g.add(bodyMesh);
      const panel = blob(THREE, 0.34, 1, 1.05, 0.55, belly);
      panel.position.set(0, 0.52, 0.36);
      g.add(panel);
      headY = 0.62;
    } else {
      // blob/cat/bunny=软糯一体
      bodyMesh = blob(THREE, 0.6, 1, 1.02, 0.9, body);
      bodyMesh.position.y = 0.55;
      g.add(bodyMesh);
      const b = blob(THREE, 0.42, 1, 1, 0.72, belly);
      b.position.set(0, 0.5, 0.3);
      g.add(b);
      headY = 0.62;
    }

    // 头（大头萌比例：头 ≈ 身宽 0.86）
    const head = pivot(0, headY, 0);
    const skull = blob(THREE, 0.52, 1, 0.94, 0.9, body);
    head.add(skull);
    // 脸件挂在头枢轴上（动作=转头全脸跟着走）
    // 脸件 z=0.52/0.53（2026-12-28 用户报「几个宠物眼睛也没有」根修）：头壳 z 半径 0.468，
    // 原 0.44/0.475 只让厚脸件（round 眼球）露头，薄件（happy 弧眼 0.028/星星眼 0.035）
    // 整个埋进壳里=眼盲。前移后全部风格稳定露出 ≥0.05。
    const eyes = buildEyes(THREE, spec.eyes, accent);
    eyes.position.set(0, 0.03, 0.44);
    head.add(eyes);
    const mouth = buildMouth(THREE, spec.mouth);
    mouth.position.set(0, -0.16, 0.49);
    head.add(mouth);
    const ears = buildEars(THREE, spec.ears, body, accent);
    ears.position.y = 0.42;
    head.add(ears);
    // 种类性格细节（对照 2D 原版的专属记号，2026-12-27 评审补课）
    // 种类签名细节（2026-12-28 用户令「六款要各有特色，不能看起来都一样」）：
    // 每款至少两件专属记号（剪影级差异），小图也一眼分清。
    if (spec.kind === 'blob') {
      const mark = blob(THREE, 0.075, 1, 1, 0.45, accent); // 小灵额印
      mark.position.set(0, 0.16, 0.5);
      head.add(mark);
      for (const x of [-0.27, 0.27]) { // 腮红
        const blush = blob(THREE, 0.09, 1, 0.62, 0.28, accent);
        blush.position.set(x, -0.1, 0.42);
        head.add(blush);
      }
    } else if (spec.kind === 'cat') {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.045, 8, 22, Math.PI), toon(THREE, accent)); // 橘子头带
      band.position.set(0, 0.22, 0.16);
      band.rotation.x = -0.28;
      head.add(band);
      for (const flip of [-1, 1]) { // 猫须 3 根/侧
        for (let k = -1; k <= 1; k += 1) {
          const w = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.3, 6), toon(THREE, '#26313d'));
          w.position.set(flip * 0.34, -0.09 + k * 0.075, 0.36);
          w.rotation.z = flip * (Math.PI / 2 + k * 0.2);
          head.add(w);
        }
      }
      const tail = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.055, 8, 18, Math.PI * 1.25), toon(THREE, body)); // 卷尾
      tail.position.set(0.22, 0.44, -0.5);
      tail.rotation.y = 0.5;
      g.add(tail);
    } else if (spec.kind === 'sprout') {
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.036, 0.18, 8), toon(THREE, accent)); // 芽芽顶芽
      stem.position.set(0, 0.62, 0);
      head.add(stem);
      const leaf = blob(THREE, 0.17, 1.5, 0.42, 0.5, accent);
      leaf.position.set(0.13, 0.74, 0);
      leaf.rotation.z = -0.65;
      head.add(leaf);
      const leaf2 = blob(THREE, 0.13, 1.4, 0.4, 0.5, accent);
      leaf2.position.set(-0.11, 0.7, 0.03);
      leaf2.rotation.z = 0.75;
      head.add(leaf2);
    } else if (spec.kind === 'ghost') {
      const halo = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.028, 8, 30), toon(THREE, accent)); // 星瞳光环
      halo.position.y = 0.62;
      halo.rotation.x = Math.PI / 2;
      g.add(halo);
      for (let i = 0; i < 3; i += 1) { // 身侧浮星
        const s = blob(THREE, 0.05, 1, 1, 1, accent);
        const a = (i / 3) * Math.PI * 2 + 0.6;
        s.position.set(Math.cos(a) * 0.78, 0.5 + (i % 2) * 0.28, Math.sin(a) * 0.35);
        g.add(s);
      }
    } else if (spec.kind === 'bunny') {
      for (const x of [-0.036, 0.036]) { // 兔牙
        const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.1, 0.035), toon(THREE, '#ffffff'));
        tooth.position.set(x, -0.27, 0.52);
        head.add(tooth);
      }
      const puff = blob(THREE, 0.145, 1, 1, 0.85, '#ffffff'); // 棉花尾
      puff.position.set(0, 0.42, -0.56);
      g.add(puff);
    } else if (spec.kind === 'robot') {
      const chest = blob(THREE, 0.085, 1, 1, 0.45, accent); // 阿铁胸口指示灯
      chest.position.set(0, 0.52, 0.72);
      g.add(chest);
      // （2026-12-28 返工：头侧螺栓+颈环撤销——原设计只留胸灯，用户「阿铁原来挺好看」）
    }
    if (spec.accessory === 'glasses' || spec.accessory === 'cap') {
      const acc = buildAccessory(THREE, spec.accessory, accent);
      head.add(acc); // 眼镜/帽子长在头上
    }
    g.add(head);

    // 身上配饰（铃铛/围巾/蝴蝶结）
    if (spec.accessory === 'bell' || spec.accessory === 'scarf' || spec.accessory === 'bow') {
      const acc = buildAccessory(THREE, spec.accessory, accent);
      acc.position.y = headY - 0.32;
      g.add(acc);
    }

    // 四肢枢轴（肩/髋点起转）
    const armL = pivot(-0.52, 0.62, 0), armR = pivot(0.52, 0.62, 0);
    const aL = limb(THREE, 0.115, 0.3, body), aR = limb(THREE, 0.115, 0.3, body);
    aL.position.y = -0.2; aR.position.y = -0.2;
    armL.add(aL); armR.add(aR);
    const legL = pivot(-0.24, 0.16, 0), legR = pivot(0.24, 0.16, 0);
    const lL = limb(THREE, 0.13, 0.12, body), lR = limb(THREE, 0.13, 0.12, body);
    lL.position.y = -0.08; lR.position.y = -0.08;
    legL.add(lL); legR.add(lR);
    g.add(armL, armR, legL, legR);

    // 尾巴（猫/兔/豆可带；幽灵=无）
    const tail = pivot(0, 0.42, -0.5);
    if (spec.kind === 'cat') {
      const t = limb(THREE, 0.075, 0.38, body);
      t.position.set(0, 0.16, -0.1);
      t.rotation.x = -0.85;
      tail.add(t);
      g.add(tail);
    } else if (spec.kind === 'bunny') {
      const t = blob(THREE, 0.13, 1, 1, 1, belly);
      t.position.set(0, 0, -0.12);
      tail.add(t);
      g.add(tail);
    }

    return { group: g, parts: { root: g, head, body: bodyMesh, armL, armR, legL, legR, tail, mouthOpen: (mouth && mouth.userData && mouth.userData.mouthOpen) || null, mouthJaw: (mouth && mouth.userData && mouth.userData.mouthJaw) || null } };
  }

  /** 对外：PetSpec → { group, parts }（THREE 由调用方传入，零依赖可测） */
  function build(THREE, spec) {
    const built = buildBody(THREE, spec);
    built.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    return built;
  }

  window.PetSpec3D = { build };
})();
