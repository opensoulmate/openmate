// OpenMate Desktop — 主题桥：渲染层把明暗同步给壳（标题栏/窗口底色跟随）
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('openmateDesktop', {
  setTheme: (mode) => ipcRenderer.send('openmate-theme-change', mode === 'light' ? 'light' : 'dark'),
  // 更新就绪 → 渲染层主题化弹窗（返回退订句柄）
  onUpdateReady: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('openmate-update-ready', h);
    return () => ipcRenderer.removeListener('openmate-update-ready', h);
  },
  updateAction: (action) => ipcRenderer.send('openmate-update-action', action),
  // 外链/新窗口 → workspace 新标签页（渲染层监听，返回退订句柄）
  onOpenWebTab: (cb) => {
    const h = (_e, url) => cb(url);
    ipcRenderer.on('openmate-open-web-tab', h);
    return () => ipcRenderer.removeListener('openmate-open-web-tab', h);
  },
  // ── 内嵌浏览器 AI 直驱（同一扇窗：executeJavaScript=页面DOM，sendInputEvent=真实键鼠）──
  webviewExec: (tabId, code) => ipcRenderer.invoke('webview-exec', { tabId, code }),
  webviewInput: (tabId, event) => ipcRenderer.invoke('webview-input', { tabId, event }),
  webviewNav: (tabId, url) => ipcRenderer.invoke('webview-nav', { tabId, url }),
  webviewCapture: (tabId) => ipcRenderer.invoke('webview-capture', { tabId }),
  // ── 下载引擎端点桥：转发 main 进程 spawn 的 Python 引擎握手结果（port/token）。
  //    renderer 拿到端点后直连引擎 REST（127.0.0.1:port + token）；下载逻辑全在 Python 侧。──
  downloadEngine: {
    getInfo: () => ipcRenderer.invoke('download-engine-info'),
  },
  // 打开文件所在目录（下载完成的"文件夹"图标）——失败返回 false 由渲染层回退复制路径
  openContainingFolder: (p) => ipcRenderer.invoke('open-containing-folder', p),
  // ── 主窗标题栏拖拽/双击最大化兜底（titleBarStyle:'hidden' 后无原生标题栏）──
  // 主回路=CSS -webkit-app-region:drag（caption 区吞事件，原生移动）；该回路不可用
  // （个别 WM/合成输入）时渲染层把手算屏幕坐标送来 setPosition（hud.js 同款语义）
  winDragMove: (x, y) => ipcRenderer.send('win:drag-move', { x, y }),
  winToggleMaximize: () => ipcRenderer.invoke('win:toggle-maximize'),
  // ── 应急自绘三钮（1.3.16：titleBarOverlay 真不渲染时渲染层兜底按钮走这三口，语义=原生钮）──
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  winMaximize: () => ipcRenderer.invoke('win:toggle-maximize'),
  winClose: () => ipcRenderer.invoke('win:close'),
  // ── 悬浮 HUD 迷你窗（Hermes 借鉴清单第 4 件）：窗口几何桥 ──
  // 拖拽/缩放=渲染层把手算屏幕坐标，主进程 setBounds（详见 desktop/hud.js）
  hud: {
    toggle: () => ipcRenderer.invoke('hud:toggle'),
    open: () => ipcRenderer.invoke('hud:open'),
    close: () => ipcRenderer.invoke('hud:close'),
    state: () => ipcRenderer.invoke('hud:state'),
    dragMove: (x, y) => ipcRenderer.send('hud:drag-move', { x, y }),
    dragEnd: () => ipcRenderer.send('hud:drag-end'),
    resize: (b) => ipcRenderer.send('hud:resize', b),
    peek: (out) => ipcRenderer.send('hud:peek', { out }),
    focusMain: () => ipcRenderer.invoke('hud:focus-main'),
    onState: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('openmate-hud-state', h);
      return () => ipcRenderer.removeListener('openmate-hud-state', h);
    },
  },
  // ── 桌面宠物窗（Hermes 借鉴清单第 8 件）：配置/开关/拖位几何桥 ──
  // 活动状态走 BroadcastChannel（lib/pet-sync.ts，与 hud-sync 同构），此处只管壳
  pet: {
    getConfig: () => ipcRenderer.invoke('pet:config-get'),
    setConfig: (patch) => ipcRenderer.invoke('pet:config-set', patch),
    toggle: () => ipcRenderer.invoke('pet:toggle'),
    hide: () => ipcRenderer.invoke('pet:hide'),
    dragMove: (x, y) => ipcRenderer.send('pet:drag-move', { x, y }),
    dragEnd: () => ipcRenderer.send('pet:drag-end'),
    setPanel: (open) => ipcRenderer.send('pet:set-panel', { open }),
    onConfigChanged: (cb) => {
      const h = (_e, cfg) => cb(cfg);
      ipcRenderer.on('pet-config-changed', h);
      return () => ipcRenderer.removeListener('pet-config-changed', h);
    },
  },
});
