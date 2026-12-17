# 2026-12-17 Agent Screen 可视远程屏+接管交还（Hermes 借鉴清单第 9 件）

任务：参考 Hermes bot-screen——agent 执行环境的画面实时串流到客户端屏幕窗；遇登录/2FA/CAPTCHA
用户接管（鼠标键盘直达），交还后 agent 续用刚登录的同会话（会话不重建）。
分层落位：执行侧=acp-proxy（状态真源+远程 relay），显示侧=OpenMate 桌面壳/浏览器（屏幕窗）。
铁律落地：画面复用既有 `webviewCapture`（**禁平行造**——不另起 VNC/串流设施）、凭据/密码在接管
转发层零读取零留存、逐步实测。

## 做了什么（文件/端点级）

### 执行侧 acp-proxy（状态真源 + 远程 relay）
- `browser_bridge.py`：
  - `_SCREEN`/`_SCREEN_WAITERS` 状态（mode=agent/human、action、by、updated、frame_ts）。
  - `screen_state / screen_set_mode / screen_report / screen_capture / broadcast_control`。
  - `_on_control` 扩展：`capture-frame`→`frame` 回执唤醒屏幕帧等待者。
  - 新端点：`GET /api/agent-screen/state`、`GET /api/agent-screen/frame`（WS capture-frame→应用
    webviewCapture→frame 回执，按需拉帧有界 timeout）、`POST .../takeover`、`POST .../handback`
    （翻转 mode 并 `set-control` 广播通知应用冻结/恢复 agent 动作）、`POST .../report`（应用侧回报
    不广播防回环）、`POST .../input`（远程屏鼠标键盘 relay→应用 sendInputEvent）。
  - 陷阱修正：takeover/handback 端点内 `broadcast_control` 用 `run_coroutine_threadsafe+wait`，
    直接跑在 async 端点=冻结事件循环（notified:0）——改 `asyncio.to_thread(screen_set_mode,...)`。

### 执行侧 OpenMate runner（`src/lib/browser-task-runner.ts`）
- `takeoverFromUI()`（冻结 agent）+ `resumeFromUI()`（交还同会话）+ `getState()` + `captureFrameLocal()`
  （回带 tabId+viewport 供远程屏坐标映射）。
- WS `set-control`（远程接管/交还广播→paused 同步，处理中抑制回报防回环）/ `capture-frame`（回帧）/
  `remote-input`（转发 webview 真实键鼠，归一 u,v→x,y）。
- `notifyState` 同步回报 acp-proxy `/report`（动作/模式——远程屏同源可见）。
- 导出 `window.__omAgentScreenCtl = {takeover, handback, getState, captureFrame}`。

### 显示侧 OpenMate 屏幕窗（`src/components/agent-screen.tsx`，app-shell 挂 fixed 弹层）
- 悬浮开关 + 屏幕窗面板：实时串流 agent 执行画面（桌面壳本地 `webviewCapture` 低延迟 / web 远程
  走 acp-proxy `/frame` relay）；徽标（实况/已接管/自动执行/本地屏·远程屏）+ 当前动作。
- 接管/交还按钮（单一入口：POST acp-proxy + 本地 ctl 即时生效）；接管中屏幕可点可打字=鼠标键盘
  直达（本地 webviewInput / 远程 acp-proxy input）；`object-fill`+归一 u,v 坐标映射规避 DPR/缩放。
- i18n：`agentScreen.*` 键入 zh/en/ja 三语（全站多语言强制约束）。

## 验证（真机实测，逐步）
- **tsc 0 / build 0**：`npx tsc --noEmit` EXIT=0；`npm run build` EXIT=0 且 `.next/BUILD_ID` 存在
  （不信 exit code，验 BUILD_ID）。
- **真 agent 跑浏览器任务**：`agent.browser_tools.BrowserTools`（agent 真工具）`goto https://example.com`
  →「✅ 已打开 标题: Example Domain」（真链：BrowserTools→browser_bridge→WS→runner→webview）。
- **屏幕窗真见其操作**：`GET /api/agent-screen/frame` 返回真帧（61KB PNG），vision 复核=example.com
  多语言真网页（非空白/占位）；面板截图复核=Agent Screen 浮窗显示该实况帧+「接管」钮+徽标。
- **接管**：`POST /api/agent-screen/takeover`（notified:1 广播达 runner）→ agent 下一动作被冻结
  （`snapshot` 返回「⏸ 用户已接管浏览器」）；`__omAgentScreenCtl.getState()`={paused:true}。
- **交还续用同会话**：`POST /api/agent-screen/handback` → agent 恢复，`eval location.href` 仍
  `https://example.com/`、`document.title` 仍 `Example Domain`（同会话/页面保留，不重建）。
- 一键脚本 `verify_full.py`（reload→goto→takeover→⏸→handback→同会话→真帧）全绿 `ALL PASSED`。

## 边界/已知
- 屏幕帧源=桌面壳内置浏览器 `webviewCapture`；窗口最小化/无合成表面时 capturePage 有界报错
  （既有约束，如实报因不伪造）；webview 标签需在 workspace 打开（auto-open 路径）。
- 远程屏鼠标键盘直达凭据/密码零读取零留存（vault 铁律），转发层只送 webview 真实键鼠。
