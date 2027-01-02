// OpenMate Desktop — 桌面宠物窗（Hermes 借鉴清单第 8 件）
//
// 参照 Hermes apps/desktop（electron/pet-overlay.ts + src/components/pet/）语义：
//   · 桌面角常驻透明无框小窗（always-on-top + skipTaskbar），默认屏幕右下角
//   · 拖拽=渲染层 clientX 位移 → setBounds（app-region 拖拽挡内部按钮，弃；HUD 同款）
//   · 开菜单=窗体向上左扩出（宠物视觉位置不动），收起回静息几何
//   · 几何持久化 userData/pet-bounds.json；配置（开关/当前款/生成款）持久化
//     userData/pet-config.json（托盘切换与此同一真源）
//   · 越界钳回工作区（显示器变更后宠物「消失」不可寻回是 Hermes #85092 实案）
//
// 位置在 X11 后端实测生效（GNOME Wayland 会话同 HUD 探针结论）；Wayland 原生面
// 下位置会被合成器忽略——行为如实降级不报错。
const { app, BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

// ── 几何常量 ─────────────────────────────────────────────────────────
const PET_REST_W = 210; // 头顶云朵气泡区横向留白（窗右缘锚定=精灵屏位不动，只向左扩）
const PET_REST_H = 400; // +17px（2026-12-28 用户「数字人窗口太小」：云朵底贴头顶后云朵顶离窗顶 0px=加高全显） // 头顶 thought bubble 气泡区（2026-12-26 用户令：气泡全显+居中+云朵）
const PET_EXPANDED_W = 272;
const PET_EXPANDED_H = 540; // 开菜单扩窗：选择区+生成区一次全见（入口不藏滚动里）
const PET_MIN_SIZE = 80;
const PET_CORNER_MARGIN = 24;

let petWin = null;
let panelOpen = false;
let loadUrls = [];
let enabledCache = true;

function boundsFile() {
  return path.join(app.getPath('userData'), 'pet-bounds.json');
}
function configFile() {
  return path.join(app.getPath('userData'), 'pet-config.json');
}

// ── 配置（开关/当前款/生成款）────────────────────────────────────────
function defaultConfig() {
  return { enabled: true, slug: 'xiaoling', customPets: [] };
}
function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    const cfg = {
      enabled: raw.enabled !== false,
      slug: typeof raw.slug === 'string' && raw.slug ? raw.slug : 'xiaoling',
      customPets: Array.isArray(raw.customPets) ? raw.customPets : [],
      // 形象渲染产物（PetSprite 自发布）：轻量宠物层 pet.html 冷启动展示源
      markup: typeof raw.markup === 'string' ? raw.markup : '',
    };
    enabledCache = cfg.enabled;
    return cfg;
  } catch {
    return defaultConfig();
  }
}
function saveConfig(patch) {
  const next = { ...loadConfig(), ...patch };
  try {
    fs.writeFileSync(configFile(), JSON.stringify(next));
  } catch { /* 持久化失败不阻断 */ }
  enabledCache = next.enabled;
  if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet-config-changed', next);
  return next;
}

// ── 几何 ─────────────────────────────────────────────────────────────
let _workAreaCache = null;
function getWorkArea() {
  // 缓存只活一轮拖动（drag-end 清零）；screen 模块禁在 app ready 前碰，
  // 因此不在模块顶层挂 display-metrics-changed 监听（2026-12-25 起不来根因）。
  if (!_workAreaCache) _workAreaCache = screen.getPrimaryDisplay().workArea;
  return _workAreaCache;
}
function clampToWorkarea(b) {
  const area = getWorkArea();
  const width = Math.max(PET_MIN_SIZE, Math.round(b.width));
  const height = Math.max(PET_MIN_SIZE, Math.round(b.height));
  return {
    width,
    height,
    x: Math.min(Math.max(area.x, Math.round(b.x)), Math.max(area.x, area.x + area.width - width)),
    y: Math.min(Math.max(area.y, Math.round(b.y)), Math.max(area.y, area.y + area.height - height)),
  };
}

function defaultPetBounds(area) {
  return {
    x: area.x + area.width - PET_REST_W - PET_CORNER_MARGIN,
    y: area.y + area.height - PET_REST_H - PET_CORNER_MARGIN,
    width: PET_REST_W,
    height: PET_REST_H,
  };
}

/** 静息几何（记忆值钳回工作区；显示器变更后宠物不许「消失」） */
function restoreRestBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  try {
    const raw = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
    const x = Number(raw.x), y = Number(raw.y);
    // 坏值即弃（2026-12-27「闪一下消失」实证复现：NaN 穿过钳制 → 入场飞行坐标全
    // NaN → setPosition 抛错 → 动画自弃 → 窗钉死屏外）。落位文件=外部输入，
    // 非有限几何在此边界作废回默认锚点，绝不带病进飞行。
    if (!Number.isFinite(x) || !Number.isFinite(y)) return defaultPetBounds(area);
    return clampToWorkarea({ x, y, width: PET_REST_W, height: PET_REST_H });
  } catch {
    return defaultPetBounds(area);
  }
}

/** 当前窗几何 → 静息几何（开菜单时=扩窗反推；拖拽/收起持久化用） */
function restBoundsFromCurrent() {
  const b = petWin.getBounds();
  if (!panelOpen) return { x: b.x, y: b.y, width: PET_REST_W, height: PET_REST_H };
  return {
    x: b.x + (PET_EXPANDED_W - PET_REST_W),
    y: b.y + (PET_EXPANDED_H - PET_REST_H),
    width: PET_REST_W,
    height: PET_REST_H,
  };
}

function persistRestBounds() {
  if (!petWin || petWin.isDestroyed()) return;
  try {
    fs.writeFileSync(boundsFile(), JSON.stringify(restBoundsFromCurrent()));
  } catch { /* 持久化失败不阻断 */ }
}

/** 非 resizable 窗口的程序化 setBounds（Windows/Linux 同款需要，HUD 同法） */
function applyBounds(bounds) {
  if (!petWin || petWin.isDestroyed()) return false;
  try {
    const wasResizable = petWin.isResizable();
    if (!wasResizable) petWin.setResizable(true);
    try {
      petWin.setBounds(bounds);
    } finally {
      if (!wasResizable && !petWin.isDestroyed()) petWin.setResizable(false);
    }
    return true;
  } catch (e) {
    console.error('[pet] setBounds failed:', e.message);
    return false;
  }
}

/** 开/关菜单的几何随动：扩窗向上左长（宠物锚右下角视觉不动），收起回静息 */
function applyPanelBounds(open) {
  if (!petWin || petWin.isDestroyed()) return;
  const rest = restBoundsFromCurrent();
  if (!open) {
    applyBounds(clampToWorkarea(rest));
    return;
  }
  applyBounds(clampToWorkarea({
    x: rest.x - (PET_EXPANDED_W - PET_REST_W),
    y: rest.y - (PET_EXPANDED_H - PET_REST_H),
    width: PET_EXPANDED_W,
    height: PET_EXPANDED_H,
  }));
}

// ── 入场：孙悟空翻筋斗跳入（2026-12-27 用户令「从屏幕右上角很小翻筋斗跳到桌面」）──
// 入场（2026-12-27 用户令 v2「从屏幕外面跑进来/右上方一个跟斗云翻进来/由远及近/
// 落地很有弹性地跳几下」）：窗口=屏幕右上角「屏幕外」起点沿俯冲三跳弧线飞到停驻位
// （逐帧 setPosition=拖动同款轻路径）→ 落地衰减弹跳两下半；由远及近的距离感=页内
// 精灵从小不点放大（pet-life enter() 翻 1080°+落地 squash），两路同一事件起跑。
function playEntrance() {
  if (!petWin || petWin.isDestroyed()) return;
  // 终点=记忆静息位（2026-12-27「进来又消失」根因①：取当前 bounds 会在二次触发时
  // 把飞行中途位当终点→飞出屏外；入场动画必须与当前位置无关才可重入）
  const rest = restoreRestBounds();
  const area = getWorkArea();
  const start = {
    x: area.x + area.width + 24,               // 屏幕右缘外（入场前看不见）
    y: area.y - Math.round(PET_REST_H * 0.45), // 大半个身子在屏幕上缘外
  };
  try { petWin.setPosition(start.x, start.y, false); } catch { return; }
  // 路径点：屏外右上→掠过右上角→三跳落点（lift=该跳弧顶抬升量=先抬后落的跟头感）
  const pts = [
    start,
    { x: area.x + area.width - PET_REST_W - 8, y: area.y + 8, lift: 26 },
    { x: start.x + (rest.x - start.x) * 0.45, y: start.y + (rest.y - start.y) * 0.42, lift: 52 },
    { x: start.x + (rest.x - start.x) * 0.76, y: start.y + (rest.y - start.y) * 0.75, lift: 32 },
    { x: rest.x, y: rest.y, lift: 14 },
  ];
  const t0 = Date.now();
  const dur = 1400;
  console.log('[pet:entrance] start rest=', JSON.stringify(rest));
  const timer = setInterval(() => {
    if (!petWin || petWin.isDestroyed()) { clearInterval(timer); console.log('[pet:entrance] win gone'); return; }
    const k = Math.min(1, (Date.now() - t0) / dur);
    const segF = k * (pts.length - 1);
    const seg = Math.min(pts.length - 2, Math.floor(segF));
    const segK = segF - seg;
    const a = pts[seg], b = pts[seg + 1];
    const e = segK * segK * (3 - 2 * segK); // smoothstep：起跳利落、落地稳
    const x = Math.round(a.x + (b.x - a.x) * e);
    const y = Math.round(a.y + (b.y - a.y) * e - Math.sin(Math.PI * segK) * (b.lift || 0));
    try { petWin.setPosition(x, y, false); } catch (err) {
      clearInterval(timer);
      console.log('[pet:entrance] 飞行失败落位:', String(err && err.message || err));
      applyBounds(rest); // 任何一帧失败=立刻落位锚点，绝不弃尸屏外
      return;
    }
    if (k >= 1) {
      clearInterval(timer);
      playLandBounce(rest); // 落地=很有弹性的跳几下
    }
  }, 16);
}

// 落地弹跳：竖向衰减弹跳两下半（30px→0，约 0.75s），回位后重申精灵命中形状
function playLandBounce(rest) {
  const t0 = Date.now();
  const dur = 760;
  const timer = setInterval(() => {
    if (!petWin || petWin.isDestroyed()) { clearInterval(timer); return; }
    const k = Math.min(1, (Date.now() - t0) / dur);
    const amp = 30 * (1 - k);
    const y = Math.round(rest.y - Math.abs(Math.sin(k * Math.PI * 2.6)) * amp);
    try { petWin.setPosition(rest.x, y, false); } catch {
      clearInterval(timer);
      applyBounds(rest); // 弹跳半途失败同样必须落位
      return;
    }
    if (k >= 1) {
      clearInterval(timer);
      try { petWin.setBounds(rest); } catch { /* 已到位 */ }
      spawnShapeHelper(); // 窗口移动后 Chromium 会重铺默认输入区——重申精灵命中形状
    }
  }, 16);
}

// ── 窗口 ─────────────────────────────────────────────────────────────
function createPetWindow() {
  if (petWin && !petWin.isDestroyed()) return petWin;
  // 孤儿清场（2026-12-28「2 个数字人」）：漏跟踪的旧桌宠窗一律销毁再建（跨实例的
  // 由 pet-lite.html 单窗王位闸兜底，页面层同源可见一切窗）。
  try {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.getTitle() === 'OpenMate Pet' && w !== petWin) w.destroy();
    }
  } catch (e) { /* 清场失败不阻建窗 */ }
  const bounds = restoreRestBounds();
  if (panelOpen) panelOpen = false;
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true, // 全透明=只显宠物本体
    resizable: false,
    alwaysOnTop: true, // 桌面角落常驻
    skipTaskbar: true,
    hasShadow: false,
    title: 'OpenMate Pet',
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  petWin = win;
  // 视线跟随（2026-12-27 用户方案：眼球跟鼠标视线）：桌宠窗 pointer-events:none
  // 收不到鼠标事件——主进程 12fps 推全局光标给页面（preload:onPetCursor→__petCursor）。
  const cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(cursorTimer); return; }
    const p = screen.getCursorScreenPoint();
    win.webContents.send('pet:cursor', p.x, p.y);
  }, 80);
  // 透明区鼠标穿透（2026-12-26 用户令「透明的部分应该鼠标穿透」）：X11 输入形状
  // （desktop/x11-input-shape.py，官方 setShape/forward 两条路实测皆断——详见
  // x11-input-shape.py 文档头）：命中区=精灵不透明条带，其余点击穿透到背后窗口。
  petWin.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    win.show();
    // 显形=Chromium 重铺默认输入区——重申精灵命中形状（显形前设过的会被冲掉）
    setTimeout(() => spawnShapeHelper(), 60);
    // 入场由页面 notify-enter 放送（形象到位才起跑，见 pet:notify-enter）
  });
  // 轻量宠物层（2026-12-26 用户令「去加载过程/由远及近跑过来」）：本体=/pet-lite.html
  // **与应用同源**（BroadcastChannel 活动态/形象发布直通，file:// 不同源会断）；
  // 服务不可达=回落本地文件静态层（降级但形象仍在）。形象 markup 由 PetSprite
  // 自发布注入（零应用依赖零加载过程）；应用页只在开菜单（?shell=panel）时才加载。
  // 静态兜底层：打包后=resources/public/（extraResources 随安装包分发），开发=仓库 ../public/
  const petFile = app.isPackaged
    ? path.join(process.resourcesPath, 'public', 'pet-lite.html')
    : path.join(__dirname, '..', 'public', 'pet-lite.html');
  // pet-lite 载入走主窗同款地址回退链（2026-12-26 用户实机报障根修）。旧实现两处硬伤：
  // ① 只试 loadUrls[0]=本机 :3000——Windows 端没有本机前端=连接拒绝，而回退目标
  //    （NetBird 托管）永远轮不到 ② 回落的静态层路径在安装包里根本不存在
  //    （resources/public/ 未打包）→ 全链失败=桌宠从不显示；did-fail-load 再拿
  //    模块级 petWin（窗关后=null）补刀=主进程崩溃弹窗（用户截图即此）。
  let _petLiteTriedStatic = false;
  let _petLiteTriedFile = false;
  const loadPetLite = () => {
    if (!win || win.isDestroyed()) return;
    let idx = 0;
    const tryNext = () => {
      if (!win || win.isDestroyed()) return;
      // 本地优先（2027-01-02 用户怒「模型放客户端」根修）：整页+模型+库+动捕先走
      // petlocal://（安装包 resources/public/），服务端只当兜底——21MB 模型不再跨网。
      if (!_petLiteTriedStatic) {
        _petLiteTriedStatic = true;
        try {
          win.__loadingPetLite = true;
          win.loadURL('petlocal://app/pet-lite.html');
          return;
        } catch { /* 协议失败=走服务端链 */ }
      }
      while (idx < loadUrls.length) {
        const base = loadUrls[idx++];
        try {
          win.__loadingPetLite = true;
          win.loadURL(new URL('/pet-lite.html', base).href);
          return;
        } catch { /* URL 构造失败=试下一个 */ }
      }
      if (!_petLiteTriedFile) {
        _petLiteTriedFile = true;
        win.__loadingPetLite = true;
        win.loadFile(petFile); // 全链挂=打包内静态层（形象仍在，零应用依赖）
        return;
      }
      win.__loadingPetLite = false; // 候选用尽（含静态层）=停手，不循环
    };
    win.__petLiteFallback = tryNext;
    tryNext();
  };
  const loadPanelPage = () => {
    if (!petWin || petWin.isDestroyed()) return;
    // 轻量本地菜单（2026-12-31 治「菜单打开卡死」）：本地 pet-panel.html（5KB）替代
    // 整应用页（1.3MB JS+水合+预览）。零网络零水合=秒开。打包/开发两态路径同 pet-lite。
    const panelFile = app.isPackaged
      ? path.join(process.resourcesPath, 'public', 'pet-panel.html')
      : path.join(__dirname, '..', 'public', 'pet-panel.html');
    if (fs.existsSync(panelFile)) { petWin.loadFile(panelFile); return; }
    let idx = 0;
    const next = () => {
      if (!petWin || petWin.isDestroyed()) return;
      if (idx >= loadUrls.length) {
        const html = `data:text/html;charset=utf-8,${encodeURIComponent('<body style="background:#282a36;color:#f8f8f2;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;font-size:12px">连不上 OpenMate 服务</body>')}`;
        petWin.loadURL(html);
        return;
      }
      const base = loadUrls[idx++];
      petWin.loadURL(base + (base.includes('?') ? '&' : '?') + 'shell=panel');
    };
    next();
    const onFail = (e, code, desc, validated, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      next();
    };
    petWin.webContents.once('did-fail-load', onFail);
  };
  loadPetLite();
  win.webContents.on('did-fail-load', (e, code, desc, validated, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    // 只推 pet-lite 自己的回退链（面板页有独立回退，不许互相劫持）
    if (!win.__loadingPetLite) return;
    win.__loadingPetLite = false;
    if (typeof win.__petLiteFallback === 'function') win.__petLiteFallback();
  });
  // 防漂移：只认 自己的 pet-lite / 应用 /pet-overlay 路由
  petWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  petWin.webContents.on('will-navigate', (e, url) => {
    try {
      if (url.endsWith('/pet-lite.html') || url.startsWith('file://')) return;
      const target = new URL(url);
      const cur = new URL(petWin.webContents.getURL() || loadUrls[0] || '');
      if (target.origin === cur.origin && target.pathname.replace(/\/+$/, '') === '/pet-overlay') return;
    } catch { /* 非法 URL=拦 */ }
    e.preventDefault();
  });
  petWin.__loadPanelPage = loadPanelPage; // set-panel 切页用
  petWin.__loadPetLite = loadPetLite;
  win.on('closed', () => {
    if (petWin === win) petWin = null;
    panelOpen = false;
  });
  return petWin;
}

function openPet() {
  saveConfig({ enabled: true });
  const win = createPetWindow();
  if (win && !win.isDestroyed()) win.show();
  return win;
}

function closePet(markDisabled) {
  if (markDisabled) saveConfig({ enabled: false });
  if (petWin && !petWin.isDestroyed()) petWin.close();
  petWin = null;
  panelOpen = false;
}

function togglePet() {
  const enabled = !enabledCache;
  if (enabled) openPet();
  else closePet(true);
  return enabled;
}

// ── IPC ──────────────────────────────────────────────────────────────
// 显示器拓扑/工作区变化（锁屏解锁/分辨率切换实测会把 X11 静置窗漂到屏幕中部）→
// 回持久化静息几何（Hermes pet-overlay.ts display-change re-home 同款语义）。
function rehomeOnDisplayChange() {
  if (!petWin || petWin.isDestroyed()) return;
  const rest = restoreRestBounds();
  applyBounds(clampToWorkarea(rest));
  if (panelOpen) {
    applyBounds(clampToWorkarea({
      x: rest.x - (PET_EXPANDED_W - PET_REST_W),
      y: rest.y - (PET_EXPANDED_H - PET_REST_H),
      width: PET_EXPANDED_W,
      height: PET_EXPANDED_H,
    }));
  }
}
// 注意：screen.on 必须在 app ready 之后注册（模块加载期访问 screen=主进程整崩，
// Electron 明令 "can't be used before the app 'ready' event"）——注册在 start() 内。

ipcMain.handle('pet:config-get', () => loadConfig());
ipcMain.handle('pet:config-set', (_e, patch) => saveConfig(patch && typeof patch === 'object' ? patch : {}));
ipcMain.handle('pet:toggle', () => {
  const cfg = { ...loadConfig(), enabled: togglePet() };
  return cfg;
});
ipcMain.handle('pet:hide', () => {
  closePet(true);
  return loadConfig();
});

// 说话数字人（2026-12-26 用户令「会说话」）：本地开源 TTS（声线档 melo/御姐/萝莉…，
// 与对话朗读同一声音真源）合成 → data URL 音频回渲染层（包络驱动嘴型在 pet-life.js）。
// 失败显式报错不装哑巴。
ipcMain.handle('pet:synthesize', async (_e, text, voice) => {
  const t = String(text || '').trim();
  if (!t) return { ok: false, error: '空文本' };
  const { spawn } = require('child_process');
  const py = path.join(__dirname, '..', 'scripts', 'tts', '.venv', 'bin', 'python');
  const script = path.join(__dirname, '..', 'scripts', 'tts', 'synth.py');
  const args = voice ? [script, '--voice', String(voice)] : [script];
  return await new Promise((resolve) => {
    let out = '', err = '';
    let child;
    try {
      child = spawn(py, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ ok: false, error: String(e && e.message || e) });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 已退 */ }
      resolve({ ok: false, error: 'TTS 超时（30s）' });
    }, 30000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: String(e && e.message || e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const s = out.trim();
      if (code === 0 && s.startsWith('data:audio')) resolve({ ok: true, dataUrl: s });
      else resolve({ ok: false, error: (err || 'TTS 失败 code=' + code).slice(0, 300) });
    });
    child.stdin.write(t);
    child.stdin.end();
  });
});

// 拖拽：渲染层给目标屏幕坐标（HUD 同款分工）。纯移动走 setPosition(x, y, false)——
// 旧路径 getBounds+setResizable(开)+setBounds+setResizable(关) 每帧三连=拖拽卡顿根因
// （2026-12-24 用户报「桌宠拖动不丝滑」根修②）：setPosition 对非 resizable 窗口原生可用、
// 零样式切换零尺寸变更；clampToWorkarea 照走；拖完 drag-end 持久化。
// 主进程侧合帧（2026-12-25 用户报「拖动移动很慢、最后闪」根修③）：IPC 洪泛只留
// 最新坐标、~8ms 排水一次（latest-wins）——旧行为逐条 getBounds+查屏+setPosition
// 会在消息积压时让窗口追不上鼠标、松手后倒灌旧坐标=收尾闪烁。
let _dragPending = null;
let _dragTimer = null;
ipcMain.on('pet:drag-move', (_e, v) => {
  if (!petWin || petWin.isDestroyed()) return;
  const x = Number(v && v.x), y = Number(v && v.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  setPetIgnore(false); // 拖动中=强制收鼠标（穿透会打断拖拽事件流）
  _dragPending = { x, y };
  if (_dragTimer) return;
  _dragTimer = setTimeout(() => {
    _dragTimer = null;
    if (!petWin || petWin.isDestroyed() || !_dragPending) return;
    const p = _dragPending;
    _dragPending = null;
    const b = petWin.getBounds();
    const cl = clampToWorkarea({ x: Math.round(p.x), y: Math.round(p.y), width: b.width, height: b.height });
    try {
      petWin.setPosition(cl.x, cl.y, false);
    } catch (e) {
      applyBounds(cl); // 兜底走老路径
    }
  }, 8);
});
ipcMain.on('pet:drag-end', () => {
  _workAreaCache = null; // 工作区缓存一轮一清（拖动期才缓存）
  persistRestBounds();
  spawnShapeHelper(); // 拖动=窗口移动=输入区被 Chromium 重铺，重申精灵命中形状
});

// ── 透明区鼠标穿透（2026-12-26 用户令）：渲染层按像素命中回报，true=穿透（点击落到
// 背后窗口）、false=收鼠标（点到精灵/面板）。拖动期强制收住=拖拽事件不断流。
let _petIgnore = true;
function setPetIgnore(ignore) {
  if (!petWin || petWin.isDestroyed()) return;
  if (ignore === _petIgnore) return;
  _petIgnore = ignore;
  try { petWin.setIgnoreMouseEvents(ignore, { forward: true }); } catch { /* 平台差异不拦 */ }
}
ipcMain.on('pet:mouse-ignore', (_e, v) => {
  if (_dragTimer || _dragPending) return; // 拖动中=不许穿透
  setPetIgnore(!!(v && v.ignore));
});

// 穿透命中区（X11 ShapeInput，唯一路径）：rects=精灵不透明横条（窗口客户区坐标）；
// null/空=恢复整窗命中。Electron setShape/@experimental 实测掐死输入、forward 实测
// 不转发 mousemove——两条官方路都断，直打 X11 Shape 扩展（见 x11-input-shape.py）。
let _nativeWinId = 0;
let _lastShapeRaw = 'reset';
function spawnShapeHelper() {
  if (!petWin || petWin.isDestroyed()) return;
  try {
    if (!_nativeWinId) _nativeWinId = petWin.getNativeWindowHandle().readUInt32LE(0);
    const { spawn } = require('child_process');
    const child = spawn('python3', [path.join(__dirname, 'x11-input-shape.py'), String(_nativeWinId), _lastShapeRaw],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let errText = '';
    child.stderr.on('data', (d) => { errText += d; });
    child.on('error', (e) => console.error('[pet:hit-shape] helper spawn error:', e.message));
    child.on('close', (code) => {
      if (code !== 0) console.error('[pet:hit-shape] helper exit', code, 'win', _nativeWinId, 'spec', _lastShapeRaw.slice(0, 120), 'err', errText.slice(0, 200));
    });
  } catch { /* 取不到原生句柄=保持默认整窗 */ }
}
ipcMain.on('pet:hit-shape', (_e, v) => {
  const arr = v && Array.isArray(v.rects) ? v.rects : null;
  if (!arr || !arr.length) {
    _lastShapeRaw = 'reset';
  } else {
    const parts = arr
      .map((r) => [Math.round(Number(r.x) || 0), Math.round(Number(r.y) || 0),
        Math.round(Number(r.width) || 0), Math.round(Number(r.height) || 0)])
      .filter((r) => r[2] > 0 && r[3] > 0)
      .map((r) => r.join(','));
    _lastShapeRaw = parts.length ? parts.join(';') : 'reset';
  }
  spawnShapeHelper();
});

// 入场「由远及近跑过来」（2026-12-26 用户令）：形象首次到位时（页面 notify-enter）
// 窗口从远处滑向停驻位 + 页内精灵放大落地（PetLife.enter 同拍）。此前在 ready-to-show
// 盲放=页面钩子未定义+用户没盯着=「没看见」的根因；且页面就绪可能早于窗口显形——
// 显形后才起跑（否则动画在隐藏窗里演完=照样看不见，2026-12-26 二审实测）。
ipcMain.on('pet:notify-enter', () => {
  if (!petWin || petWin.isDestroyed()) return;
  if (!petWin.isVisible()) {
    petWin.once('show', () => playEntrance());
    return;
  }
  playEntrance();
});

// 开/关菜单=窗体扩/收（宠物锚定不动）
ipcMain.on('pet:set-panel', (_e, v) => {
  panelOpen = !!(v && v.open);
  if (panelOpen) setPetIgnore(false); // 面板要交互=整窗收鼠标；关面板后由渲染层像素命中重新接管
  setPetIgnore(false); // 面板开=整窗收鼠标（穿透只在宠物层静息态）
  applyPanelBounds(panelOpen);
  // 轻量层↔应用面板切页：开=加载应用 ?shell=panel（首开一次 boot），关=回 pet.html 秒开
  if (!petWin || petWin.isDestroyed()) return;
  if (panelOpen) {
    if (typeof petWin.__loadPanelPage === 'function') petWin.__loadPanelPage();
  } else if (typeof petWin.__loadPetLite === 'function') {
    petWin.__loadPetLite();
  }
});

module.exports = {
  openPet,
  closePet,
  togglePet,
  isPetOpen: () => !!(petWin && !petWin.isDestroyed()),
  isEnabled: () => enabledCache,
  setLoadUrls: (urls) => { loadUrls = Array.isArray(urls) ? urls.filter(Boolean) : []; },
  /** 主窗落定后重指桌宠同源（BroadcastChannel 活动态/身体指令直通的前提） */
  repointToOrigin: (origin) => {
    if (!petWin || petWin.isDestroyed() || panelOpen) return;
    try {
      const cur = new URL(petWin.webContents.getURL() || '');
      if (cur.origin === origin) return; // 已同源=不动
    } catch { /* 没加载完=直接重载 */ }
    if (typeof petWin.__loadPetLite === 'function') petWin.__loadPetLite();
  },
  /** 启动接线：配置开启才建窗（桌面壳常驻语义） */
  start: () => {
    // 显示器拓扑变化回置（锁屏解锁漂窗实测）——screen.on 只许 ready 后注册
    screen.on('display-metrics-changed', rehomeOnDisplayChange);
    screen.on('display-added', rehomeOnDisplayChange);
    screen.on('display-removed', rehomeOnDisplayChange);
    const cfg = loadConfig();
    enabledCache = cfg.enabled;
    if (cfg.enabled) openPet();
  },
};
