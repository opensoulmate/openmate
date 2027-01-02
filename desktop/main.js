// OpenMate Desktop — Electron 薄壳（对标 Hermes Desktop 架构：壳+同一后端，同步架构自带）
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, nativeTheme, ipcMain, dialog, webContents, session, desktopCapturer, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
// ── petlocal:// 宠物资产本地协议（2027-01-02 用户怒「不是说了宠物模型放客户端吗」根修）──
// 宠物窗整页+模型+three 库+动捕全走安装包本地文件（resources/public/），只有数据走
// API——彻底告别 21MB 模型跨网重复下载（遥测实证冷缓存 2.5 分钟）。须在 app ready 前注册。
protocol.registerSchemesAsPrivileged([
  { scheme: 'petlocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);
// 全透明窗口图标（1x1 RGBA 全透明 PNG）：标题栏小 logo 去掉的可靠途径——1.3.17 实测
// 标题栏无图标/logo；1.3.18 的 setIcon(空图) 在 Windows 回落 exe 图标导致 logo 复活（实证回退）。
// 【已告知副作用】任务栏/Alt-Tab 图标同步空白；mac dock 走应用包不受影响。
const TRANSPARENT_ICON = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
);
const path = require('path');

// ── 工作台浏览器（<webview>）真浏览器级支撑（2026-12-25 用户令「浏览器=agent 的浏览工具」）──
// ② UA=Chrome 常规 UA（站点不降级手机版/兼容页）：按平台拼真实 Chrome UA，版本=本壳
// Chromium 真版本（process.versions.chrome），引擎能力与自称版本一致（禁写死假版本）。
const CHROME_UA = (() => {
  const chrome = process.versions.chrome;
  const platformPart =
    process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platformPart}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
})();
// ⑩ 媒体页基础：autoplay 与 Chrome 手动点播语义不同会把视频页卡成黑帧——放开手势门槛
// （agent 直驱场景无手势可发；人看视频页自动起播同真浏览器「带声需手势」由页面自管）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// ⑪ 3D 桌宠 WebGL（2026-12-27 开发机 GTX 870M 实证「creating WebGL context failed」根因）：
// 老 Kepler 驱动进 Chromium GPU 黑名单→WebGL 回退软件渲染，而新版 Chromium 默认锁软件
// WebGL。放行 SwiftShader=无新卡/驱动黑名单环境也能起 3D 桌宠（有真 GPU 时照常走硬件）。
app.commandLine.appendSwitch('enable-unsafe-swiftshader'); // 只放行软件兜底；有真 GPU 照常走硬件

// ── 下载引擎子进程（Python 引擎薄壳集成）────────────────────────────
// 铁律：下载逻辑全部在 Python 引擎侧（python -m download_engine / PyInstaller 冻结单文件），
// 本文件只做三件事：spawn 引擎子进程、读首行 JSON 握手（port/token）、IPC 转发给 renderer。
// 禁在 JS 写任何下载逻辑（分段/续传/协议一律 Python）。
const { spawn } = require('child_process');
const fs = require('fs');
let engineProc = null;
let engineInfo = null; // {event, port, token, pid, dataDir, origin, version} —— 握手行原样
let engineInfoWaiters = []; // 等握手的 getInfo 调用方（页面加载可能快于 PyInstaller 解包+握手）

function resolveEngineCmd() {
  // 冻结单文件（PyInstaller）优先：env 指定 > 打包资源 > exe 旁 > 开发模式 core/dist。
  // Windows 产物名带 .exe（PyInstaller win 行为）——每个目录两种名字都试，
  // 这是「桌面图标/已安装版」启动时引擎解析的关键路径：漏 .exe 会静默掉进 python 回退。
  const names = process.platform === 'win32'
    ? ['download-engine.exe', 'download-engine']
    : ['download-engine', 'download-engine.exe'];
  const dirs = [
    process.resourcesPath || null,              // 打包版：extraResources 落点 resources/
    path.dirname(process.execPath),             // 绿色包/安装版：exe 旁
    path.join(__dirname, '..', 'core', 'dist'), // 开发模式
  ].filter(Boolean);
  const frozenCandidates = [
    process.env.OPENMATE_ENGINE_BIN || null,
    ...dirs.flatMap((dir) => names.map((n) => path.join(dir, n))),
  ].filter(Boolean);
  for (const bin of frozenCandidates) {
    try { if (fs.existsSync(bin)) return { cmd: bin, args: [], env: {} }; } catch (e) { /* 试下一个 */ }
  }
  // 开发模式回退：python -m download_engine（PYTHONPATH 指向 openmate/core）
  const python = process.env.OPENMATE_ENGINE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  return { cmd: python, args: ['-m', 'download_engine'], env: { PYTHONPATH: path.join(__dirname, '..', 'core') } };
}

function startDownloadEngine() {
  const { cmd, args, env } = resolveEngineCmd();
  const dataDir = path.join(app.getPath('userData'), 'download-engine');
  const fullArgs = [
    ...args,
    '--dir', app.getPath('downloads'), // 本机默认下载目录=系统下载目录（禁手拼 ~/）
    '--data-dir', dataDir,
    '--port', '0',
    '--origin', 'local',
  ];
  try {
    engineProc = spawn(cmd, fullArgs, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    console.error('[download-engine] spawn failed:', e.message);
    return;
  }
  console.log('[download-engine] spawn:', cmd);
  engineProc.on('error', (e) => {
    // 引擎可执行缺失/无执行权限（安装版没带引擎、机器无 python）——如实降级：
    // 不崩壳（unhandled 'error' 会炸整个主进程），getInfo() 如实返回 null。
    console.error('[download-engine] spawn error:', e.message);
    engineProc = null;
    engineInfo = null;
    for (const r of engineInfoWaiters) r(null);
    engineInfoWaiters = [];
  });
  engineProc.stderr.on('data', (d) => console.error('[download-engine]', String(d).trim()));
  let buf = '';
  engineProc.stdout.on('data', (d) => {
    if (engineInfo) return; // 只吃握手行
    buf += String(d);
    const nl = buf.indexOf('\n');
    if (nl < 0) return;
    const line = buf.slice(0, nl).trim();
    try {
      engineInfo = JSON.parse(line); // {event:"listening", port, token, pid, ...}
      console.log('[download-engine] listening on 127.0.0.1:' + engineInfo.port);
    } catch (e) {
      console.error('[download-engine] bad handshake line:', line.slice(0, 200));
    }
    for (const r of engineInfoWaiters) r(engineInfo);
    engineInfoWaiters = [];
  });
  engineProc.on('exit', (code) => {
    console.error('[download-engine] exited with code', code);
    engineProc = null;
    engineInfo = null;
    for (const r of engineInfoWaiters) r(null);
    engineInfoWaiters = [];
  });
}

// renderer 取引擎端点（port/token）的唯一通道——转发握手结果，不含任何下载逻辑。
// 页面加载可能快于引擎解包+握手：未就绪时等到握手行（30s 超时如实 null）。
ipcMain.handle('download-engine-info', () => {
  if (engineInfo) return engineInfo;
  if (!engineProc) return null;
  return new Promise((resolve) => {
    engineInfoWaiters.push(resolve);
    setTimeout(() => resolve(null), 30 * 1000);
  });
});

// 打开文件所在目录（下载完成行的"文件夹"图标）：系统文件管理器定位到该文件。
ipcMain.handle('open-containing-folder', (_e, p) => {
  try {
    shell.showItemInFolder(String(p));
    return true;
  } catch {
    return false;
  }
});

// 地址解析：环境变量 > 同目录 config.json > 本机默认（Windows 免环境变量，改 config.json 即可）
function resolveUrl() {
  if (process.env.OPENMATE_URL) return process.env.OPENMATE_URL;
  // 打包后 __dirname 在安装包内部——必须优先读 exe 旁边的 config.json（用户可编辑的那个）
  const candidates = [
    path.join(path.dirname(process.execPath), 'config.json'), // 绿色包/安装版：exe 同目录
    path.join(__dirname, 'config.json'),                       // 开发模式
  ];
  for (const p of candidates) {
    try {
      const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (cfg && cfg.url) return cfg.url;
    } catch (e) { /* 该位置没有或坏了=试下一个 */ }
  }
  return 'http://127.0.0.1:3000';
}
const OPENMATE_URL = resolveUrl();
// 地址回退链：config/env 指定 > 本机 :3000 > Netbird 托管（Windows 端跑本机无前端时自动落到托管版）
const URL_FALLBACKS = Array.from(new Set([
  OPENMATE_URL,
  'http://127.0.0.1:3000',
  'http://100.76.2.155:3000',
]));
// HUD 与主窗同一地址回退链（同一前端实例=同源互通的前提）
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

// 悬浮 HUD 迷你聊天窗（Hermes 借鉴清单第 4 件）：always-on-top/拖拽/缩放/贴边半隐藏，
// 与主窗同会话互通——窗口管理本体在 hud.js（几何/贴边/持久化），此处只接线
const hud = require('./hud');
hud.setLoadUrls(URL_FALLBACKS.map((u) => `${u.replace(/\/+$/, '')}/hud`));

// 桌面宠物窗（Hermes 借鉴清单第 8 件）：桌面角常驻透明小宠，对 agent 活动作反应，
// 可开关/可换款/可拖位——窗口管理本体在 pet.js，此处只接线（托盘开关+启动接线）
const pet = require('./pet');
pet.setLoadUrls(URL_FALLBACKS.map((u) => `${u.replace(/\/+$/, '')}/pet-overlay`));

// Electron 麦克风修复之二：把应用自有 http 回退源标记为可信安全上下文（Chromium 开关）。
// 无本机前端的 Windows 端最终落到 http://100.76.2.155:3000 托管版时，非安全上下文下
// navigator.mediaDevices 直接不存在（Electron 45 实测：noflag secure:false/gum:false，
// 带 flag secure:true/gum:true，getUserMedia 出真实音频轨）。只标记本应用回退链内的
// http 源（config/env 指定 + 回退链），不做全域放开；localhost 类源本就可信，一并列入无害。
{
  const insecureOrigins = [...new Set(URL_FALLBACKS.map((u) => {
    try { return new URL(u).protocol === 'http:' ? new URL(u).origin : null; } catch (e) { return null; }
  }).filter(Boolean))];
  if (insecureOrigins.length) {
    app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', insecureOrigins.join(','));
  }
}

let win = null;
let tray = null;
let splash = null;

// 加载动画进度驱动（打字机 splash.html 的 window.setSplash(pct, stage)）
function splashProgress(pct, stage) {
  if (!splash || splash.isDestroyed()) return;
  splash.webContents
    .executeJavaScript(`window.setSplash && window.setSplash(${pct}, ${stage})`)
    .catch(() => {});
}

function createSplash() {
  splash = new BrowserWindow({
    width: 560,
    height: 360,
    frame: false,
    resizable: false,
    backgroundColor: '#0b0f14',
    alwaysOnTop: true,
    skipTaskbar: true,
    icon: path.join(__dirname, 'icon.png'),
  });
  splash.loadFile(path.join(__dirname, 'splash.html'));
  createSplash.startedAt = Date.now();
  splash.webContents.once('did-finish-load', () => splashProgress(8, 0));
  splash.on('closed', () => { splash = null; });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    // 标题只留「开放协同的AI智能伙伴」（2026-12-24 用户裁定③：去「OpenMate」名头；
    // document.title/Tauri title/Electron title 三处同一字串，随网页层 i18n 同步）
    title: '开放协同的AI智能伙伴',
    // 去标题栏小 logo：窗口 icon=全透明图（见文件头 TRANSPARENT_ICON 注释）
    icon: TRANSPARENT_ICON,
    // 半透明原生栏（2026-12-24 用户裁定「做不到跟主题颜色保持一致，那就恢复到之前的
    // 半透明版本」）：Windows=Acrylic 系统材质、macOS=under-window vibrancy（=ca1cdde5
    // 原版观感）；原生三钮/拖拽/贴靠全系统行为。Linux 无系统材质保持实底。
    backgroundColor: (process.platform === 'win32' || process.platform === 'darwin') ? '#00000000' : '#0b0f14',
    ...(process.platform === 'win32' ? { backgroundMaterial: 'acrylic' } : {}),
    ...(process.platform === 'darwin' ? { vibrancy: 'under-window', visualEffectState: 'active' } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true, // 内嵌真浏览器面板（<webview>）：人手动+AI直驱同一扇窗
      preload: path.join(__dirname, 'preload.js'),
    },
    show: false, // 就绪前由 splash 顶着
  });
  win.webContents.on('did-start-loading', () => splashProgress(38, 1));
  win.webContents.on('dom-ready', () => splashProgress(72, 2));
  win.once('ready-to-show', () => {
    splashProgress(100, 3);
    const elapsed = Date.now() - (createSplash.startedAt || 0);
    const wait = Math.max(360, 1400 - elapsed); // 动画最短 1.4s，完整演出
    setTimeout(() => {
      if (splash && !splash.isDestroyed()) splash.close();
      if (win && !win.isDestroyed()) win.show();
    }, wait);
  });
  let urlIdx = 0;
  const loadNext = () => {
    if (urlIdx >= URL_FALLBACKS.length) {
      // 回退链全挂 → 明明白白的错误页（黑窗之谜终结者）
      const html = `data:text/html;charset=utf-8,${encodeURIComponent(`
      <body style="background:#0b0f14;color:#e6edf3;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
      <div style="max-width:520px;line-height:1.9">
        <h2 style="color:#f85149">⚠️ 连不上 OpenMate 服务</h2>
        <p>已尝试地址：<b style="color:#79c0ff">${URL_FALLBACKS.join('、')}</b><br>最后错误：${loadNext.lastDesc || '不可达'} (code ${loadNext.lastCode || '?'})</p>
        <p style="color:#8b949e">排查三步：<br>
        ① 用浏览器打开上面的地址——浏览器也打不开=网络不通（同一 WiFi？NetBird 开着？）<br>
        ② 浏览器打得开=改 exe 同目录 config.json 的 url 后重启本程序<br>
        ③ 服务端在 Linux 机器上，确认它开着</p>
      </div></body>`)}`;
      win.loadURL(html);
      return;
    }
    win.loadURL(URL_FALLBACKS[urlIdx++]);
  };
  win.webContents.on('did-fail-load', (e, code, desc, validated, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3=主动跳转噪音
    loadNext.lastCode = code;
    loadNext.lastDesc = desc;
    loadNext(); // 试下一个回退地址；全挂时 loadNext 自己写错误页
  });
  // 回退链落定→把「实际连上的 origin」告诉桌宠（2026-12-26 用户实机根修：桌宠层只试
  // 本机 :3000 会连不上回退目标；且 BroadcastChannel 活动态/身体指令必须与主窗同源）
  win.webContents.on('did-finish-load', () => {
    try {
      const u = win.webContents.getURL();
      if (!/^https?:/i.test(u)) return;
      const origin = new URL(u).origin;
      pet.setLoadUrls([origin + '/pet-overlay',
        ...URL_FALLBACKS.map((b) => `${String(b).replace(/\/+$/, '')}/pet-overlay`)]);
      pet.repointToOrigin(origin);
    } catch { /* URL 解析失败=不动 */ }
  });
  loadNext();

  // 外链/新窗口 → workspace 新标签页（事件桥交渲染层开标签，不再弹独立窗口）
  const toWorkspaceTab = (url) => {
    if (/^https?:/i.test(url)) win.webContents.send('openmate-open-web-tab', url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) toWorkspaceTab(url);
    else if (/^mailto:/i.test(url)) shell.openExternal(url);
    // 其余唤端深链（baiduboxapp/intent/alipays/...）静默拦截（2026-12-25 根修）：
    // 老实现 else shell.openExternal(url)=把深链丢给系统浏览器 → 系统 Chrome 报
    // ERR_UNKNOWN_URL_SCHEME——用户贴的报错正是这条路径；现在保原页不抛错误页。
    return { action: 'deny' };
  });
  // 主窗口防漂移：普通外链不许把应用本身导航走
  // origin 比对必须认「配置地址」和「实际加载地址」两个（地址回退链可能把窗口
  // 落到 127.0.0.1/NetBird/配置域名任意一个）——只认配置 origin 时，站内
  // window.location.href 硬跳（登录/登出/过期接管全是这种）会被误判外链拦下、
  // 转进右侧 workspace 标签 =「点退出后登录界面渲染进右侧 workspace」病灶。
  const APP_ORIGIN = new URL(OPENMATE_URL).origin;
  win.webContents.on('will-navigate', (e, url) => {
    try {
      const target = new URL(url);
      const cur = new URL(win.webContents.getURL() || OPENMATE_URL);
      if (target.origin === APP_ORIGIN || target.origin === cur.origin) return;
    } catch (err) { /* 非法 URL=拦 */ }
    e.preventDefault();
    toWorkspaceTab(url);
  });
  win.on('closed', () => { win = null; });
}

// ── 内嵌浏览器（<webview>）支撑 ──
// 语义：workspace 浏览器标签=真 Chromium 面板（真渲染/真输入），AI 走同一扇窗的
// webContents 直驱（executeJavaScript=页面本体 DOM，sendInputEvent=真实键鼠），
// 折叠面板=webview 隐藏但照跑（Electron 语义天然）。
app.on('web-contents-created', (_e, wc) => {
  // 滚动条与对话框同款（globals.css 同一真源）：滚动条样式注入覆盖所有 webContents
  // （主窗 type 'window' + webview 一律注入）——HTTP 缓存粘旧 CSS 时由注入强制回标准
  // 6px/圆角3px/透明轨/hover 显影，主窗与 webview 样式一致，非守卫
  const SCROLLBAR_CSS = `::-webkit-scrollbar{width:6px;height:6px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:transparent;border-radius:3px;transition:background .3s ease}
*:hover::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15)}
::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.3)}`;
  const injectScrollbarCss = () => { wc.insertCSS(SCROLLBAR_CSS).catch(() => {}); };
  wc.on('did-finish-load', injectScrollbarCss);
  injectScrollbarCss();
  if (wc.getType() !== 'webview') return;
  // ② UA=Chrome 常规 UA：所有 webview 一律换（web-contents-created 早于首个请求，导航/子请求/XHR 全走新 UA）
  wc.setUserAgent(CHROME_UA);
  // 非 http(s) 唤端深链静默拦截（2026-12-25 用户报「工作台浏览器开百度 →
  // net::ERR_UNKNOWN_URL_SCHEME（baiduboxapp://utils?... 唤端）」根修）：webview=真
  // Chromium 内核但桌面无 App 承接唤端协议（baiduboxapp/intent/alipays/weixin 等）——
  // 页面跳深链一律 preventDefault 保原页不抛错误页；http(s)/about:blank 照走。
  const guardScheme = (e, url) => {
    if (!/^(https?:|about:blank)/i.test(url)) e.preventDefault();
  };
  wc.on('will-navigate', guardScheme);
  wc.on('will-redirect', guardScheme);
  // webview 里的 target=_blank / window.open → workspace 新标签（与主窗同款语义，不弹独立窗）
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) notifyAppOpenTab(url);
    return { action: 'deny' };
  });
  // ⑦ webview 的 input[type=file] 系统文件选择框：实测 guest 点击不弹框（真鼠标命中输入框
  // 但零选择请求、零像素差）——CDP 文件选择拦截 + 主进程【系统原生选择框】dialog.showOpenDialog
  // 承接，handleFileChooser 回填真路径（真系统框，非自制 UI）。attach 失败=不拦（照常行为）。
  try {
    const dbg = wc.debugger;
    if (!dbg.isAttached()) dbg.attach('1.3');
    dbg.on('message', (_e, method) => {
      if (method !== 'Page.fileChooserOpened') return;
      dialog.showOpenDialog({
        title: '选择文件',
        properties: ['openFile', 'multiSelections'],
      }).then(({ canceled, filePaths }) => {
        try { dbg.sendCommand('Page.handleFileChooser', { files: canceled ? [] : filePaths }); }
        catch (e) { /* webview 已销毁 */ }
      }).catch(() => { /* 对话框失败=保持默认 */ });
    });
    dbg.sendCommand('Page.enable').catch(() => {});
    dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
  } catch (e) { /* debugger 不可用（外部调试器占用等）=不拦，行为不劣于原状 */ }
});

// 新标签事件必须送到【应用主窗】：getAllWindows()[0] 不保证是主窗（桌宠/HUD 也可能在列），
// 送错窗=桥事件丢失（实测 window.open 不开标签的根因）——win 优先+全窗补投+去重，
// 宠物/HUD 页面没有监听者天然忽略，WorkspacePanel 的一次性消费去重兜底防双开。
function notifyAppOpenTab(url) {
  const seen = new Set();
  for (const w of [win, ...BrowserWindow.getAllWindows()]) {
    if (!w || w.isDestroyed() || seen.has(w)) continue;
    seen.add(w);
    try { w.webContents.send('openmate-open-web-tab', url); } catch (e) { /* 已销毁 */ }
  }
}

const getWebviewWc = (tabId) => {
  const wc = webContents.fromId(tabId);
  return wc && !wc.isDestroyed() ? wc : null;
};
// 页面本体求值（AI 读页面/改 DOM 的主通道）
ipcMain.handle('webview-exec', async (_e, { tabId, code }) => {
  const wc = getWebviewWc(tabId);
  if (!wc) return { ok: false, error: 'webview 已关闭' };
  try { return { ok: true, result: await wc.executeJavaScript(code, true) }; }
  catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
// 真实键鼠（风控识别不出是机器）
ipcMain.handle('webview-input', (_e, { tabId, event }) => {
  const wc = getWebviewWc(tabId);
  if (!wc) return { ok: false, error: 'webview 已关闭' };
  wc.sendInputEvent(event);
  return { ok: true };
});
// 导航 / 取证截图
ipcMain.handle('webview-nav', (_e, { tabId, url }) => {
  const wc = getWebviewWc(tabId);
  if (!wc) return { ok: false, error: 'webview 已关闭' };
  wc.loadURL(url);
  return { ok: true };
});
ipcMain.handle('webview-capture', async (_e, { tabId }) => {
  const wc = getWebviewWc(tabId);
  if (!wc) return { ok: false, error: 'webview 已关闭' };
  // 窗口最小化/无合成表面时 capturePage 会永久挂起（实测）——8 秒显式报错，不挂死调用方
  const img = await Promise.race([
    wc.capturePage(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('截图超时：窗口最小化或页面不可见时无合成表面可截')), 8000)),
  ]).catch((e) => ({ __err: e.message }));
  if (img && img.__err) return { ok: false, error: img.__err };
  return { ok: true, dataUrl: img.toDataURL() };
});
// 历史导航（agent 直驱面补齐：后退/前进/刷新/停止——webContents 真历史栈，非页内 JS 模拟）
ipcMain.handle('webview-history', (_e, { tabId, action }) => {
  const wc = getWebviewWc(tabId);
  if (!wc) return { ok: false, error: 'webview 已关闭' };
  try {
    const hist = wc.navigationHistory; // Electron ≥35 真源；老 API 回落（goBack 等仍可用）
    if (action === 'back') (hist ? hist.goBack() : wc.goBack());
    else if (action === 'forward') (hist ? hist.goForward() : wc.goForward());
    else if (action === 'reload') wc.reload();
    else if (action === 'stop') wc.stop();
    else return { ok: false, error: `未知 action: ${action}` };
    return { ok: true };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
// 文件上传（agent 直驱面补齐）：读真实文件字节 → 页内构造 File 塞进 input[type=file]
// （DataTransfer 赋值 + input/change 事件——表单/XHR/fetch 上传拿得到真实内容）。
// 人手动点 input[type=file] 走 Electron 原生系统选择框（默认行为，无代码路径）。
ipcMain.handle('webview-upload', async (_e, { tabId, selector, paths, files }) => {
  const wc = getWebviewWc(tabId);
  if (!wc) return { ok: false, error: 'webview 已关闭' };
  try {
    const list = [];
    const src = Array.isArray(files) && files.length ? files : (Array.isArray(paths) ? paths : []).map((p) => ({ path: p }));
    if (!src.length) return { ok: false, error: '缺少 paths/files' };
    for (const f of src) {
      if (f && f.base64 != null) list.push({ name: String(f.name || 'upload.bin'), base64: String(f.base64) });
      else {
        const p = String((f && f.path) || f);
        const buf = fs.readFileSync(p); // 主进程读盘，页面只见 File.name/bytes（路径不进页面）
        list.push({ name: (f && f.name) || path.basename(p), base64: buf.toString('base64') });
      }
    }
    const code = `(() => {
      const el = document.querySelector(${JSON.stringify(String(selector || 'input[type=file]'))});
      if (!el) return { ok: false, error: '未找到文件输入框' };
      const dt = new DataTransfer();
      for (const f of ${JSON.stringify(list)}) {
        const bin = atob(f.base64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        dt.items.add(new File([arr], f.name, { lastModified: Date.now() }));
      }
      el.files = dt.files;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, count: dt.files.length, names: Array.from(dt.files).map((f) => f.name) };
    })()`;
    const r = await wc.executeJavaScript(code, true);
    return r && r.ok ? { ok: true, result: r } : { ok: false, error: (r && r.error) || '注入失败' };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

/** 托盘图标加载：平台基准尺寸（Linux 22 / Windows 16 / macOS 16）+ @2x/@3x 高清表示 */
function loadTrayImage() {
  const trayDir = path.join(__dirname, 'tray');
  // Windows 直接用全尺寸 .ico（16/24/32/48/64/256 内嵌，由 shell 选最优尺寸）
  if (process.platform === 'win32') {
    const ico = nativeImage.createFromPath(path.join(trayDir, 'tray.ico'));
    if (!ico.isEmpty()) return ico;
  }
  const base = process.platform === 'darwin' ? 16 : process.platform === 'win32' ? 16 : 22;
  const png = (px) => path.join(trayDir, `tray-${px}.png`);
  const img = nativeImage.createFromPath(png(base));
  if (img.isEmpty()) {
    // 兜底：旧单图（无多分辨率资产时）——仅作不崩保险，不作为正常路径
    return nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
  }
  // HiDPI：把 2x/3x 尺寸挂为高分表示，托盘按显示器 scaleFactor 自动选清晰版
  for (const sf of [2, 3]) {
    const hi = png(Math.min(256, base * sf));
    if (fs.existsSync(hi)) {
      img.addRepresentation({ scaleFactor: sf, dataURL: 'data:image/png;base64,' + fs.readFileSync(hi).toString('base64') });
    }
  }
  return img;
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => { if (win) { win.show(); win.focus(); } else createWindow(); } },
    { label: hud.isHudOpen() ? '关闭悬浮 HUD' : '打开悬浮 HUD', click: () => { hud.toggleHud(); } },
    { label: pet.isEnabled() ? '隐藏桌面宠物' : '显示桌面宠物', click: () => { pet.togglePet(); updateTrayMenu(); } },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
}

function updateTrayMenu() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  try {
    // 高清托盘：多分辨率图标集（tray/tray-*.png + tray.ico），按平台基准尺寸取图，
    // HiDPI 挂 2x/3x 表示让托盘按 scaleFactor 选清晰版——禁再单尺寸缩放（缩放=模糊根因）
    const img = loadTrayImage();
    if (img.isEmpty()) return; // 无图标则不建托盘，不报错
    tray = new Tray(img);
    tray.setToolTip('OpenMate');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => { if (win) { win.show(); win.focus(); } else createWindow(); });
  } catch (e) {
    console.error('[tray]', e.message);
  }
}

// 在线更新：装一次，之后发版自动更（更新源=climbing.top/openmate-releases）
function initUpdater() {
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (e) {
    console.error('[updater] electron-updater 不可用:', e.message);
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true; // 不点重启也在退出时自动装
  const check = () => autoUpdater.checkForUpdates().catch((e) => console.error('[updater]', e.message));
  setTimeout(check, 10 * 1000); // 启动 10 秒后首查
  setInterval(check, 4 * 60 * 60 * 1000); // 之后每 4 小时
  autoUpdater.on('update-downloaded', (info) => {
    // 无感更新语义：后台下载已完成，安装延迟到退出（autoInstallOnAppQuit）——
    // 绝不打断正在跑的 CDP/Agent 任务（唯一硬限制=运行中不能换主 exe，故安装只在
    // 程序不运行时发生）。弹窗=知会型，默认"知道了"，"立即更新"是可选项。
    const w = BrowserWindow.getAllWindows()[0];
    if (w && !w.isDestroyed()) {
      w.webContents.send('openmate-update-ready', { version: info.version });
    } else {
      dialog.showMessageBox({
        type: 'info', buttons: ['知道了', '立即更新'], defaultId: 0, cancelId: 0,
        title: 'OpenMate 更新就绪',
        message: `新版本 ${info.version} 已在后台下载完成`,
        detail: '不打断正在跑的任务：下次退出应用时自动安装，下次打开即新版本。要现在更新点"立即更新"（会重启应用）。',
      }).then(({ response }) => {
        if (response === 1) autoUpdater.quitAndInstall(true, true); // 用户主动选才立即装+自启
      });
    }
  });
  ipcMain.on('openmate-update-action', (e, action) => {
    if (action === 'install') autoUpdater.quitAndInstall(true, true); // 用户主动选才立即装+自启
  });
  // 测试钩子：OPENMATE_FAKE_UPDATE=1 弹一次更新提示（验收/UI 调试）
  if (process.env.OPENMATE_FAKE_UPDATE === '1') {
    setTimeout(() => {
      const w = BrowserWindow.getAllWindows()[0];
      if (w && !w.isDestroyed()) w.webContents.send('openmate-update-ready', { version: '9.9.9' });
    }, 3000);
  }
}

// 主题联动：OpenMate 切主题 → 原生标题栏/窗口底色跟着切（2026-12-24 用户修正④：原生栏
// 颜色=随主题联动变化，禁钉死深色实底）。原生栏=系统绘制：Windows 按 themeSource 画
// 深/浅并同步标题文字色，GNOME WM 装饰跟随桌面主题——逐主题精确底色原生栏给不了（如实告知）。
ipcMain.on('openmate-theme-change', (e, mode) => {
  // 只联动原生栏深/浅（themeSource）；禁 setBackgroundColor——透明窗（桌宠）会被填实
  // 变成黑底（2026-12-24 桌宠黑底根因），半透明 acrylic 窗被填实会杀玻璃。
  nativeTheme.themeSource = mode;
});

// 客户端真实版本（设置→关于显示用；app.getVersion()=desktop/package.json 版本号）
ipcMain.handle('openmate-app-version', () => app.getVersion());

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
});

app.whenReady().then(async () => {
  // 启动一次性清渲染缓存：HTTP 缓存会粘旧 CSS/HTML（重启 app 不清 session cache），
  // 启动时 clearCache 一次（一次性启动清理，非守卫），保证主窗拿到最新样式
  await session.defaultSession.clearCache().catch(() => {});
  // petlocal:// 资产协议（2027-01-02 本地化根修）：映射安装包 resources/public/（开发=
  // 仓库 public/），路径归一化防穿越。宠物窗整页从这里吃=模型/库/动捕全本地。
  {
    const petAssetsRoot = app.isPackaged
      ? path.join(process.resourcesPath, 'public')
      : path.join(__dirname, '..', 'public');
    protocol.handle('petlocal', (req) => {
      try {
        const u = new URL(req.url);
        const target = path.normalize(path.join(petAssetsRoot, decodeURIComponent(u.pathname)));
        if (!target.startsWith(petAssetsRoot)) return new Response('forbidden', { status: 403 });
        return net.fetch(pathToFileURL(target).href);
      } catch {
        return new Response('not found', { status: 404 });
      }
    });
  }
  // 跨窗事件桥（2027-01-02）：petlocal:// 与 http:// 不同源=BroadcastChannel 不通；
  // IPC 中继扇出（除发送者外全网广播），preload 桥双向转换。宠物与应用页零同源依赖。
  ipcMain.on('openmate-pet-bridge', (e, payload) => {
    for (const wc of webContents.getAllWebContents()) {
      if (wc !== e.sender && !wc.isDestroyed()) wc.send('openmate-pet-bridge', payload);
    }
  });
  // 麦克风/媒体权限显式放行（语音输入）：维持 Electron 原默认（放行全部请求）并显式覆盖
  // media/麦克风。注意：权限放行只解决"权限请求"一层，页面还必须处于安全上下文
  // （localhost/HTTPS）才有 navigator.mediaDevices——config.json 的 url 走
  // http://localhost:3000 回源；经 http://IP:3000 远程加载时浏览器会直接禁用麦克风接口
  // （前端会给出原因+指引，详见 docs/voice-https-entry.md）。
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(true);
  });
  session.defaultSession.setPermissionCheckHandler(() => true);
  // ⑫ 听拍跳舞·系统音频回环（2026-12-27 用户令「播放音乐还能跳舞」+「根据电脑所有
  // 音频内容来进行动作」）：把电脑混音里正在播的一切（QQ音乐/网易云/视频/游戏 BGM）
  // 接进桌宠节拍分析。Windows=WASAPI 回环免驱动，Linux=Pulse/PipeWire。
  // 约束实证：video 形式必填（audio:'loopback' 单发=Invalid capture constraints），
  // 渲染层拿到流即弃视频轨；callback 只可调一次（请求取消后二次回抛=异常）。
  const wireLoopback = (ses) => ses.setDisplayMediaRequestHandler(async (request, callback) => {
    let done = false;
    const reply = (arg) => {
      if (done) return;
      done = true;
      try { callback(arg); } catch (e) { /* 请求已取消 */ }
    };
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length) return reply({});
      reply({ video: sources[0], audio: 'loopback' });
    } catch (e) {
      reply({});
    }
  }, { useSystemPicker: false });
  wireLoopback(session.defaultSession);
  // ── 工作台浏览器会话（①持久会话 + ⑧下载落盘 + ⑩媒体权限）──
  // webview 用独立持久分区 persist:openmate-web（渲染层 <webview partition> 同名）：
  // cookies/localStorage/登录态落盘 userData/Partitions/openmate-web，重启壳仍在。
  const webSession = session.fromPartition('persist:openmate-web');
  webSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(true); // 与主窗同款全放行（媒体/麦克风/剪贴板——⑩媒体页基础）
  });
  webSession.setPermissionCheckHandler(() => true);
  wireLoopback(webSession); // 工作台会话同款回环（webview 里的媒体页也能进节拍）
  // ② 分区会话级 UA 兜底（页内 iframe/worker 的 navigator.userAgent 同口径）
  webSession.setUserAgent(CHROME_UA);
  // ⑧ 下载落盘：页面点下载/导航触发下载 → 直接存系统下载目录（agent 语义=落盘不弹框），
  // 完成/失败带路径回传渲染层（openmate-download-done），主进程日志 '[download]' 留证。
  const wireDownloads = (ses) => ses.on('will-download', (event, item) => {
    const dir = app.getPath('downloads'); // 系统下载目录（禁手拼 ~/）
    const base = item.getFilename() || 'download.bin';
    let savePath = path.join(dir, base);
    for (let i = 1; ; i++) {
      try { if (!fs.existsSync(savePath)) break; } catch (e) { break; }
      const dot = base.lastIndexOf('.');
      savePath = path.join(dir, dot > 0 ? `${base.slice(0, dot)} (${i})${base.slice(dot)}` : `${base} (${i})`);
    }
    item.setSavePath(savePath);
    const notify = (state) => {
      const info = { name: base, path: savePath, state, url: item.getURL() };
      console.log(`[download] ${state}: ${savePath}`);
      if (win && !win.isDestroyed()) win.webContents.send('openmate-download-done', info);
    };
    item.once('updated', (_e, state) => { if (state === 'interrupted') notify('interrupted'); });
    item.once('done', (_e, state) => notify(state === 'completed' ? 'completed' : `failed:${state}`));
  });
  wireDownloads(session.defaultSession);
  wireDownloads(webSession);
  startDownloadEngine(); // 拉起 Python 引擎子进程（首行 JSON 握手 → IPC 可取 port/token）
  createSplash();
  createWindow();
  createTray();
  pet.start(); // 桌面宠物：配置开启则常驻建窗（Hermes 借鉴清单第 8 件）
  initUpdater();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// 退出时优雅停引擎：SIGTERM → 引擎落盘自状态（断点续传数据不丢）
app.on('will-quit', () => {
  // ① 持久会话：退出前显式落盘 cookies（含 session cookie——重启壳后登录态不丢的关键一刷）
  try { session.defaultSession.cookies.flushStore(); } catch (e) { /* 已退出 */ }
  try { session.fromPartition('persist:openmate-web').cookies.flushStore(); } catch (e) { /* 已退出 */ }
  if (engineProc) {
    try { engineProc.kill('SIGTERM'); } catch (e) { /* 已退出 */ }
    engineProc = null;
  }
});

app.on('window-all-closed', () => {
  // 留托盘常驻（聊天应用语义）；明确退出走托盘菜单
  if (process.platform !== 'darwin' && !tray) app.quit();
});
