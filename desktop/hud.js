// OpenMate Desktop — 悬浮 HUD 迷你聊天窗（Hermes 借鉴清单第 4 件）
//
// 参照 Hermes apps/desktop（electron/hud-geometry.ts + src/app/hud/）交互语义：
//   · always-on-top 无边框迷你窗（skipTaskbar），默认 620×420 屏幕底部居中
//   · 拖拽=渲染层 mousemove 位移驱动（app-region 拖拽挡内部按钮，弃；合成事件可测）
//   · 缩放=渲染层边缘/角把手 → setBounds（窗口本体 resizable:false 防系统缩放热区）
//   · 贴边半隐藏=拖放贴近屏幕边（≤SNAP_PX）自动滑入只露半身；悬停露出、移出复位
//   · 几何持久化 userData/hud-bounds.json（越界钳回工作区）
//
// 窗口管理实测（probe-main.js 真机探针，GNOME Wayland 会话下的 X11 后端）：
// setBounds/setPosition 位置与尺寸均生效；Wayland 原生面下位置会被合成器忽略
// （届时拖拽/贴边位置失效但缩放仍可用），行为如实降级不报错。
const { app, BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

// ── 几何常量（对标 Hermes hud-geometry.ts）────────────────────────────
const HUD_DEFAULT_WIDTH = 620;
const HUD_DEFAULT_HEIGHT = 420;
const HUD_BOTTOM_MARGIN = 72;
const HUD_MIN_WIDTH = 320;
const HUD_MIN_HEIGHT = 220;
const SNAP_PX = 28; // 拖放贴边判定阈值

let hudWin = null;
let snappedEdge = null; // null | 'left' | 'right' | 'bottom'
let preSnapBounds = null; // 贴边前几何（悬停露出复位用）
let loadUrls = []; // 与主窗同款地址回退链（config/env 指定 > 本机 :3000 > NetBird 托管）

function boundsFile() {
  return path.join(app.getPath('userData'), 'hud-bounds.json');
}

function defaultHudBounds(area) {
  const width = Math.min(HUD_DEFAULT_WIDTH, area.width);
  const height = Math.min(HUD_DEFAULT_HEIGHT, area.height);
  return {
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(Math.max(area.y, area.y + area.height - height - HUD_BOTTOM_MARGIN)),
  };
}

function restoreBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  try {
    const raw = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
    const width = Math.max(HUD_MIN_WIDTH, Math.round(Number(raw.width) || 0));
    const height = Math.max(HUD_MIN_HEIGHT, Math.round(Number(raw.height) || 0));
    // 越界钳回工作区（显示器变更/分辨率缩放后几何漂移的兜底）
    const x = Math.min(Math.max(area.x, Math.round(Number(raw.x) || area.x)), area.x + area.width - width);
    const y = Math.min(Math.max(area.y, Math.round(Number(raw.y) || area.y)), area.y + area.height - height);
    return { x, y, width: Math.min(width, area.width), height: Math.min(height, area.height) };
  } catch {
    return defaultHudBounds(area);
  }
}

function persistBounds() {
  if (!hudWin || hudWin.isDestroyed()) return;
  try {
    fs.writeFileSync(boundsFile(), JSON.stringify(hudWin.getBounds()));
  } catch { /* 持久化失败不阻断 */ }
}

/** 缩放几何归一（对标 Hermes normalizeHudResizeBounds：min 尺寸 + 整数化） */
function normalizeResizeBounds(v) {
  if (!v || typeof v !== 'object') return null;
  const x = Number(v.x), y = Number(v.y), width = Number(v.width), height = Number(v.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(HUD_MIN_WIDTH, Math.round(width)),
    height: Math.max(HUD_MIN_HEIGHT, Math.round(height)),
  };
}

/** 非 resizable 窗口的程序化 setBounds：短时翻转 resizable（Windows/Linux 同款需要） */
function applyBounds(win, bounds) {
  try {
    const wasResizable = win.isResizable();
    if (!wasResizable) win.setResizable(true);
    try {
      win.setBounds(bounds);
    } finally {
      if (!wasResizable && !win.isDestroyed()) win.setResizable(false);
    }
    return true;
  } catch (e) {
    console.error('[hud] setBounds failed:', e.message);
    return false;
  }
}

/** 贴边几何：只露半身（宽/高一半在屏内） */
function dockedBoundsFor(edge, bounds, area) {
  if (edge === 'left') {
    return { ...bounds, x: area.x - Math.round(bounds.width / 2) };
  }
  if (edge === 'right') {
    return { ...bounds, x: area.x + area.width - Math.round(bounds.width / 2) };
  }
  if (edge === 'bottom') {
    return { ...bounds, y: area.y + area.height - Math.round(bounds.height / 2) };
  }
  return bounds;
}

/** 合成器拒绝半出屏（GNOME/mutter 全可见约束，实测 x/y 越界即被钳回）时的
 *  半隐藏降级：贴边侧缩到半幅——窗口缩身贴在边上，悬停恢复全幅。
 *  返回最终生效的贴边几何。 */
function shrinkDockBoundsFor(edge, bounds, area) {
  if (edge === 'left') {
    return { ...bounds, x: area.x, width: Math.round(bounds.width / 2) };
  }
  if (edge === 'right') {
    return { ...bounds, x: area.x + area.width - Math.round(bounds.width / 2), width: Math.round(bounds.width / 2) };
  }
  if (edge === 'bottom') {
    return { ...bounds, y: area.y + area.height - Math.round(bounds.height / 2), height: Math.round(bounds.height / 2) };
  }
  return bounds;
}

let dockedMode = 'offscreen'; // 'offscreen'（真半出屏）| 'shrink'（合成器钳位→缩身贴边）

/** 贴边半隐藏：先试真半出屏，被钳位则降级缩身贴边（两态悬停都可恢复全幅）。
 *  钳位判定必须延后一拍：合成器的全可见约束是异步 configure 回落（mutter 实测
 *  setBounds 越界先回读到请求值、下一拍才被拨回），立即读真值=误判未钳位。 */
function applyDock(edge, bounds) {
  const area = screen.getPrimaryDisplay().workArea;
  const desired = dockedBoundsFor(edge, bounds, area);
  applyBounds(hudWin, desired);
  setTimeout(() => {
    if (!hudWin || hudWin.isDestroyed() || !snappedEdge) return;
    const actual = hudWin.getBounds();
    const clamped = Math.abs(actual.x - desired.x) > 2 || Math.abs(actual.y - desired.y) > 2;
    dockedMode = clamped ? 'shrink' : 'offscreen';
    if (clamped) applyBounds(hudWin, shrinkDockBoundsFor(edge, bounds, area));
    sendHudState();
  }, 180);
}

/** 拖放结束贴边判定：哪条边最近且 ≤SNAP_PX（顶边留给系统面板，不贴） */
function nearestSnapEdge(bounds, area) {
  const dists = [
    { edge: 'left', d: Math.abs(bounds.x - area.x) },
    { edge: 'right', d: Math.abs(bounds.x + bounds.width - (area.x + area.width)) },
    { edge: 'bottom', d: Math.abs(bounds.y + bounds.height - (area.y + area.height)) },
  ].sort((a, b) => a.d - b.d);
  return dists[0].d <= SNAP_PX ? dists[0].edge : null;
}

function sendHudState() {
  if (!hudWin || hudWin.isDestroyed()) return;
  hudWin.webContents.send('openmate-hud-state', {
    bounds: hudWin.getBounds(),
    snappedEdge,
    dockedMode,
    alwaysOnTop: hudWin.isAlwaysOnTop(),
  });
}

function createHudWindow() {
  if (hudWin && !hudWin.isDestroyed()) return hudWin;
  const bounds = restoreBounds();
  hudWin = new BrowserWindow({
    ...bounds,
    minWidth: HUD_MIN_WIDTH,
    minHeight: HUD_MIN_HEIGHT,
    frame: false, // 自绘标题条（拖拽把手）
    resizable: false, // 系统缩放热区关掉——缩放走渲染层把手 + setBounds
    alwaysOnTop: true, // 悬浮：压住其他应用窗口
    skipTaskbar: true, // 迷你窗不进任务栏
    title: 'OpenMate HUD',
    backgroundColor: '#0b0f14',
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  hudWin.once('ready-to-show', () => {
    if (hudWin && !hudWin.isDestroyed()) hudWin.show();
  });
  // 地址回退链（与主窗 loadNext 同语义）：逐个试，全挂=错误页
  let urlIdx = 0;
  const loadNext = () => {
    if (!hudWin || hudWin.isDestroyed()) return;
    if (urlIdx >= loadUrls.length) {
      const html = `data:text/html;charset=utf-8,${encodeURIComponent('<body style="background:#0b0f14;color:#e6edf3;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:420px;line-height:1.9;text-align:center"><h2 style="color:#f85149;font-size:14px">⚠️ 连不上 OpenMate 服务</h2><p style="font-size:12px;color:#8b949e">HUD 与主窗同源，请确认主窗可正常对话（服务地址见 exe 同目录 config.json）</p></div></body>')}`;
      hudWin.loadURL(html);
      return;
    }
    hudWin.loadURL(loadUrls[urlIdx++]);
  };
  loadNext();
  hudWin.webContents.on('did-fail-load', (e, code, desc, validated, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3=主动跳转噪音
    loadNext();
  });
  // 防漂移：HUD 只认自己的 /hud 路由，站内导航/新窗一律收口
  hudWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  hudWin.webContents.on('will-navigate', (e, url) => {
    try {
      const target = new URL(url);
      const cur = new URL(hudWin.webContents.getURL() || loadUrls[0] || '');
      if (target.origin === cur.origin && target.pathname.replace(/\/+$/, '') === '/hud') return;
    } catch { /* 非法 URL=拦 */ }
    e.preventDefault();
  });
  hudWin.on('closed', () => {
    hudWin = null;
    snappedEdge = null;
    preSnapBounds = null;
  });
  return hudWin;
}

function openHud() {
  const win = createHudWindow();
  if (!win.isDestroyed()) {
    win.show();
    win.focus();
    sendHudState();
  }
  return win;
}

function closeHud() {
  // 关闭前广播 handoff 由 HUD 渲染层负责（beforeunload）；此处只收窗
  if (hudWin && !hudWin.isDestroyed()) hudWin.close();
  hudWin = null;
  snappedEdge = null;
  preSnapBounds = null;
}

function toggleHud() {
  if (hudWin && !hudWin.isDestroyed()) closeHud();
  else openHud();
  return !!(hudWin && !hudWin.isDestroyed());
}

// ── IPC（渲染层把手 ↔ 窗口几何）───────────────────────────────────────
ipcMain.handle('hud:toggle', () => toggleHud());
ipcMain.handle('hud:open', () => { openHud(); return true; });
ipcMain.handle('hud:close', () => { closeHud(); return true; });
ipcMain.handle('hud:state', () => {
  if (!hudWin || hudWin.isDestroyed()) return null;
  return {
    bounds: hudWin.getBounds(),
    snappedEdge,
    dockedMode,
    alwaysOnTop: hudWin.isAlwaysOnTop(),
    minimized: hudWin.isMinimized(),
  };
});

// 拖拽：渲染层按鼠标位移算出目标屏幕坐标（合成事件可测；Wayland 原生面位置会被
// 合成器忽略=如实无效但不崩），主进程只管 setBounds
let dragFromDock = false; // 从贴边缩身态拖出（重贴边/松手都以全幅几何为基准）

/** 拖拽/缩放目标钳回工作区（保持全窗可见）：合成器对越界 configure 的回落方式是
 *  「压尺寸」（实测拖到底边被挤到 min 高），钳位在请求侧=尺寸永不被挤；
 *  半出屏只走贴边半隐藏（applyDock）一条刻意路径。 */
function clampToWorkarea(b) {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    ...b,
    x: Math.min(Math.max(area.x, b.x), Math.max(area.x, area.x + area.width - b.width)),
    y: Math.min(Math.max(area.y, b.y), Math.max(area.y, area.y + area.height - b.height)),
  };
}

ipcMain.on('hud:drag-move', (_e, v) => {
  if (!hudWin || hudWin.isDestroyed()) return;
  const x = Number(v && v.x), y = Number(v && v.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  // 拖动即脱离贴边态（悬停复位不再抢；全幅基准 preSnapBounds 保留供松手用）
  if (snappedEdge) { snappedEdge = null; dragFromDock = true; dockedMode = 'offscreen'; }
  const b = hudWin.getBounds();
  applyBounds(hudWin, clampToWorkarea({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height }));
});

ipcMain.on('hud:drag-end', () => {
  if (!hudWin || hudWin.isDestroyed()) return;
  const area = screen.getPrimaryDisplay().workArea;
  const bounds = hudWin.getBounds();
  // 贴边/回全幅的尺寸基准=贴边前全幅几何（缩身残片再贴边会越缩越小）
  const base = (dragFromDock && preSnapBounds) ? preSnapBounds : bounds;
  dragFromDock = false;
  const edge = nearestSnapEdge(bounds, area);
  if (edge) {
    preSnapBounds = base;
    snappedEdge = edge;
    applyDock(edge, base);
    sendHudState();
  } else if (preSnapBounds) {
    // 从贴边拖出又没再贴边=松手即回全幅（拖出来的不是残片）
    applyBounds(hudWin, { x: bounds.x, y: bounds.y, width: preSnapBounds.width, height: preSnapBounds.height });
    preSnapBounds = null;
    sendHudState();
  }
  persistBounds();
});

// 缩放：边缘/角把手给出目标几何（含 x/y——左边/上边把手同时挪原点）
ipcMain.on('hud:resize', (_e, v) => {
  if (!hudWin || hudWin.isDestroyed()) return;
  const nb = normalizeResizeBounds(v);
  if (!nb) return;
  if (snappedEdge) { snappedEdge = null; preSnapBounds = null; dockedMode = 'offscreen'; }
  applyBounds(hudWin, clampToWorkarea(nb));
  persistBounds();
});

// 贴边半隐藏的悬停露出/移出复位（snappedEdge=贴边记忆，露出态不清——移出靠它复位）
ipcMain.on('hud:peek', (_e, v) => {
  if (!hudWin || hudWin.isDestroyed()) return;
  if (!snappedEdge) return; // 未贴边无半隐藏态可切换
  const out = !!(v && v.out);
  if (out) {
    // 悬停露出：回到贴边前的全窗几何（snappedEdge 保留作复位依据）
    if (preSnapBounds) applyBounds(hudWin, preSnapBounds);
  } else {
    // 移出复位：以贴边前全幅几何为基准重新贴边半隐藏（禁按当前几何再缩——
    // 缩身态重复 dock 会越缩越小，实测 430→320 踩线 min）
    applyDock(snappedEdge, preSnapBounds || hudWin.getBounds());
  }
  sendHudState();
});

// 回到主窗（会话交接：HUD 关闭 + 主窗接管当前会话）
ipcMain.handle('hud:focus-main', () => {
  const wins = BrowserWindow.getAllWindows().filter((w) => w !== hudWin && !w.isDestroyed());
  const main = wins.find((w) => w.getType && w.getType() === 'window') || wins[0];
  if (main) {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    return true;
  }
  return false;
});

module.exports = {
  openHud,
  closeHud,
  toggleHud,
  setLoadUrls: (urls) => { loadUrls = Array.isArray(urls) ? urls.filter(Boolean) : []; },
  isHudOpen: () => !!(hudWin && !hudWin.isDestroyed()),
};
