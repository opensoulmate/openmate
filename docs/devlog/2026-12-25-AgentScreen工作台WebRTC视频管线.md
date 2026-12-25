# 2026-12-25 Agent Screen 接入工作台 + 治卡（2fps 拉 PNG → WebRTC 30fps 视频流）

任务（用户定案逐字链）：「你应该把 agent screen 接入工作台。前端还是保持目前工作台浏览器的样式」
「来回传图片当然卡啊」「应该跟浏览器一样啊」「说白了就跟浏览器是一样的啊」。
**架构定案=浏览器同款视频管线（WebRTC），不是传图**：画面源（webviewCapture/capturePage 帧）
→canvas→captureStream(30fps)→RTCPeerConnection 视频轨（H.264/VP8 硬编，码率 10-20Mbps 内网拉满）；
输入（点击/真键鼠/滚轮）走 DataChannel 回传（同连接，禁 HTTP 往返）；观看端=<video> 硬解。
旧 2fps PNG 拉帧只留作兜底快照模式。体感标准：文字锐利肉眼无差、30fps、本地输入→画面 <100ms。

## 做了什么（文件/端点级）

### 执行侧 acp-proxy（信令中继，媒体字节 P2P 不经本进程）
- `agent_screen_rtc.py`（新）：`/ws/agent-screen` 双角色信令中继（app=画源壳 / viewer=观看端），
  SDP offer/answer+ICE 在双方转发；`GET /api/agent-screen/rtc/state` 观测面。
  串流边界与 `browser_bridge.screen_capture` 同判据（隐私模式白名单外先查后发=不出流，fail-closed）。
  **陷阱（实测）**：FastAPI `@app.websocket` 端点参数必须带 `WebSocket` 注解——无注解参数被当
  必填 query 校验，握手即拒（HTTP 403 空体，路由表里有、就是不匹配，排查走了一圈 ASGI 插桩才定位）。
- `app.py`：`_install_agent_screen_rtc(app)` 一行接线（clean 文件，零 WIP 牵连）。

### 共享核心 `packages/openface/src/lib/agent-screen-rtc.ts`（新，纯 TS 零 React/零样式）
- `AgentScreenViewer`：观看端——RTCPeerConnection（iceServers=[]=NetBird/内网 host candidate 直连，
  禁外置 STUN/TURN）+ `addTransceiver('video', {direction:'recvonly'})` + codec 偏好
  （H.264 优先=硬编硬解，VP8 兜底）+ `createDataChannel('input')` 输入回传；
  `<video>` 硬解；`requestVideoFrameCallback` 实测呈现帧率/帧龄；DataChannel ping 测输入 RTT。
- `AgentScreenProducer`：画源端——webviewCapture 帧→`createImageBitmap`→canvas→
  `captureStream(30fps)`→视频轨（`contentHint='detail'`、`maxBitrate=20Mbps`、
  `degradationPreference='maintain-resolution'`=文字锐利不降分辨率）；自适应采集泵向 30fps 收敛；
  DataChannel `in` 事件→webviewInput 真键鼠（u,v 归一→CSS px 映射）；每帧采集时刻戳随通道回传
  （观看端算帧龄=采集→呈现）；单画源多观看端=每 sid 一个 pc 共享同一条 captureStream 轨。
- URL 语义（「说白了就跟浏览器是一样的」）：工作台浏览器地址栏输 `http://<host>:<port>/agent-screen`
  （或短写 `agent-screen:remote`）即进远程模式；`?snapshot=1` 显式进兜底快照模式。

### 工作台浏览器远程模式（`browser-ai-control.tsx`，前端样式一字不动）
- 导航栏/既有 UI 逐字未动；内容区增 Agent Screen 远程模式分支：`<video>` WebRTC 视频流 +
  DataChannel 输入转发（点击/真键鼠/滚轮，滚轮走原生非被动监听）+ 接管/交还（执行侧状态真源
  `/api/agent-screen/takeover|handback`，agent 同会话续用）+ 动作/fps 状态行。
- 兜底快照模式（`?snapshot=1` 或信令不通）=旧 2fps PNG 拉帧（仅兜底）。

### 屏幕窗治卡（`src/components/agent-screen.tsx`，样式一字不动）
- 2fps 拉 PNG（`setTimeout(tick, 500)` + 61KB PNG fetch）→ WebRTC 30fps `<video>` 硬解；
  `<img>` 快照只留兜底（信令 6s 未通才降级）；输入优先 DataChannel（同连接，禁 HTTP 往返），
  兜底才走旧本地 webviewInput / 旧 HTTP relay。滚轮直达补齐。

### 画源装配（`src/lib/agent-screen-rtc-producer.ts` 新 + `browser-task-runner.ts` 接线）
- `__omAgentScreenCtl` 增 `input`（DataChannel 回传真键鼠同口子）；`start()` 起 WebRTC 画源
  （有 webviewCapture 才起=纯 web 客户端只当观看端）；`open-tab` 识别远程屏地址（无 webview 可等）。

## 验证（真机实测 `desktop/e2e-agent-screen-rtc.py`，真 Electron+真 webview+真 Chromium 远程客户端）
拓扑：画源=Electron 桌面壳真 <webview>（测试页 rtc-e2e.html）；观看端=真 Chromium 打开 OpenMate
web 应用的工作台浏览器远程模式（与 NetBird 跨机同拓扑=双渲染进程 WebRTC 全真编解码链）；
信令走 acp-proxy 中继。产出：`logs/agent-screen-rtc/{results.json,stats.json,transcript.jsonl,shots/}`
（16 条对照全绿）。**前后同链对比实测**：
- **前（兜底快照，旧 2fps PNG 拉帧）**：循环节拍逐拍实测 **1.91 fps**（29 帧/15.2s，拉一帧→歇 500ms
  同旧 tick 口径），均帧 13705B PNG（example.com 类页面 ~61KB）；静态页 UI 可见新帧 0.1fps
  （逐帧同字节=内容不变不产新帧）。
- **后（WebRTC）**：呈现帧率 **25.8 fps**（rVFC 真值，266 帧/10s），codec=**video/H264**（硬编硬解），
  638x668；采集→呈现帧龄 **14.8ms 均值 / 26.8ms P95**；DataChannel RTT **1ms**；码率上限 20Mbps
  （degradationPreference=maintain-resolution），静止页实测极低=H.264 静态画面特性。
- **本地输入→画面端到端**（「<100ms」体感标准）：CDP 真鼠标点击→DataChannel→webviewInput 真键鼠→
  测试页变色→观看端像素采样检出（含编码/传输/解码/上屏全链）——**中位数 73ms**（样本
  [68, 77, 71, 79, 73]）。
- **输入零 HTTP 往返**：全程 `/api/agent-screen/input` 调用 **0 次**（DataChannel 同连接铁律核验）。
- **真键鼠/滚轮**：点击 ×5/键入 3 字（char 逐字）/滚轮 ×1 全落远程页（`CLICKS:5 KEYS:3 WHEELS:1`）；
  画源收输入 19 条（5×3+3+1=19 全送达）；交还后同会话续用（URL+计数器留存，会话不重建）。
- **接管/交还**：POST takeover → `/api/agent-screen/state` mode=human（agent 冻结）→ handback →
  mode=agent。
- **样式一字不动**：`browser-ai-control.tsx` 既有 JSX/className 逐字未改（diff 只有新增块+内容区
  分支）；`agent-screen.tsx` 既有 className 逐字未改。

## 边界/已知
- 帧龄指标曾用 FIFO 配对把整条采集队列算进均值（虚增 747ms）——改帧序消费（取最新采集戳）
  后与输入→画面端到端同数量级；教训：呈现快慢不齐时禁止用队列 shift 配对帧龄。
- 测试页计数口径：char 型真实键入（sendInputEvent char）产 keypress 不产 keydown——观察器两种都计。
- 观测选择器教训：`img[alt="agent screen snapshot"]` 里 `agent screen` 是空格（与 JSX alt 一字不差），
  打成 `agent-screen`（连字符）=永远打空而盒 innerHTML 明明有图=假阴性排查半小时——盒内
  `querySelector('img')` 收窄查找面根治。
- chromium/electron 测试 profile 必须放仓外 TMPDIR：放仓内 logs/ 会让 Tailwind 扫到 socket 文件
  =Next 构建崩（实测）。
- NetBird 跨机流畅未在本机复现（本机=双进程同拓扑同链路）；码率上限 20Mbps 已设，静止页实测
  码率极低（H.264 静态画面特性），动画面采样见 stats.json kbps_motion。
- 画源 webview 必须活着（工作台浏览器标签=activeTab）；观看端与画源同壳时 webview 会随切标签
  卸载——同壳观看走屏幕窗浮层（工作台舱折叠态），跨端观看（远程客户端/跨机）不受此限。
- 屏幕窗浮层的 2026-12-18「工作台舱让位」WIP 块仍留工作树未提交（他车道在途，本次提交已选择性
  分块只进 WebRTC 逻辑单元，git apply/索引手术保证两不相扰）。
