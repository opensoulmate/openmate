// OpenMate Desktop — 主题桥：渲染层把明暗同步给壳（标题栏/窗口底色跟随）
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('openmateDesktop', {
  // 客户端真实版本（设置→关于等处显示，替代写死假号；app.getVersion()=desktop/package.json）
  getVersion: () => ipcRenderer.invoke('openmate-app-version'),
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
  // 直驱面补齐：历史导航（后退/前进/刷新/停止）+ 文件上传（真实文件塞 input[type=file]）
  webviewHistory: (tabId, action) => ipcRenderer.invoke('webview-history', { tabId, action }),
  webviewUpload: (tabId, selector, paths) => ipcRenderer.invoke('webview-upload', { tabId, selector, paths }),
  // ⑧ 下载回执流：主进程 will-download 落盘后逐条回传（滚动缓冲 50 条，agent 读回执取路径）。
  // 必须用 getter 取活值：contextBridge 对数组是快照拷贝，直接暴露数组渲染层永远读到旧空表。
  getDownloadLog: (() => {
    const log = [];
    ipcRenderer.on('openmate-download-done', (_e, info) => {
      log.push({ ...info, at: Date.now() });
      if (log.length > 50) log.shift();
    });
    return () => log.slice();
  })(),
  // ── 下载引擎端点桥：转发 main 进程 spawn 的 Python 引擎握手结果（port/token）。
  //    renderer 拿到端点后直连引擎 REST（127.0.0.1:port + token）；下载逻辑全在 Python 侧。──
  downloadEngine: {
    getInfo: () => ipcRenderer.invoke('download-engine-info'),
  },
  // 打开文件所在目录（下载完成的"文件夹"图标）——失败返回 false 由渲染层回退复制路径
  openContainingFolder: (p) => ipcRenderer.invoke('open-containing-folder', p),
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
    // 透明区鼠标穿透：渲染层按像素命中回报（true=穿透到背后窗口）
    setMouseIgnore: (ignore) => ipcRenderer.send('pet:mouse-ignore', { ignore: !!ignore }),
    // 穿透命中区（首选路径）：窗口形状命中——rects=精灵不透明横条；null=整窗可点
    setHitShape: (rects) => ipcRenderer.send('pet:hit-shape', { rects: rects || null }),
    // 入场（由远及近跑过来）：形象首次到位时通知主进程放送窗口滑行
    notifyEnter: () => ipcRenderer.send('pet:notify-enter'),
    // 说话（数字人）：本地开源 TTS（kokoro）合成 → { ok, dataUrl, error }
    synthesize: (text) => ipcRenderer.invoke('pet:synthesize', text),
    onConfigChanged: (cb) => {
      const h = (_e, cfg) => cb(cfg);
      ipcRenderer.on('pet-config-changed', h);
      return () => ipcRenderer.removeListener('pet-config-changed', h);
    },
  },
});

// ── 跨窗事件桥（2027-01-02 petlocal:// 本地化配套）────────────────────────
// petlocal:// 与 http:// 不同源=BroadcastChannel 跨窗不通。页面侧优先用
// window.__petBridge（post/on 经 IPC 中继扇出），无桥（纯 web）回落原生 BC。
// 载荷 { name, data }：name=通道名（openmate-pet-sync-v1），data=事件体。
contextBridge.exposeInMainWorld('__petBridge', {
  post: (name, data) => ipcRenderer.send('openmate-pet-bridge', { name, data }),
  on: (name, cb) => {
    const h = (_e, msg) => { if (msg && msg.name === name) cb(msg.data); };
    ipcRenderer.on('openmate-pet-bridge', h);
    return () => ipcRenderer.removeListener('openmate-pet-bridge', h);
  },
});
