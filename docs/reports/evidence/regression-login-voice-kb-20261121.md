# 登录/语音/移动端专项回归（2026-11-21）—— bug 清单 + 验收结论

测试口径：真鼠标 click_at_xy / CDP Input.dispatchMouseEvent（禁 JS .click()）、内容级探针
（转写文本真进输入框、登录后真跳转、消息真进会话）、393+1440、暗亮双主题、
e2e_spot_1120/SpotVerify2026 + 注册新号 e2e_reg_1121a。截图证据：`.verify-shots/regression-1121/`。

## Bug 清单（3 个真 bug，全部当场根修 + 同路径复验 GREEN）

| # | 现象 | 根因 | 修复 | 复验 |
|---|------|------|------|------|
| 1 | QQ 式账号下拉：选完账号后想切另一个，再点输入框弹不出历史列表（只有右侧箭头能弹） | LoginAccountField 只在 onFocus 弹列表；选完账号焦点仍在输入框，再点不再触发 focus | login-account-field.tsx 输入框补 onClick 兜底：hasHistory 且未展开即展开 | 同路径（点输入框→选行→再点输入框）第 3 步 dropdown open=true ✓ fix1-dropdown-reopen.png |
| 2 | 扫码登录把同账号此前「记住的密码」抹掉（hasPassword→false、encPassword 整条丢弃） | saveLoginAccount(user, null) 语义=「用户没勾记住密码→清密码」，QR 登录复用它但本义是「无密码可交」 | login-accounts.ts 增 keepExistingPassword 选项（保留原 encPassword），login-qr-panel.tsx 传之；显式密码登录语义不变 | QR 登录后账号条目 hasPassword:true + encPassword v1.52P…lQud 原样保留 ✓ fix2-qr-accounts-after.png |
| 3 | 退出登录把用户配置的服务器地址 openmate-api-url 一并抹掉（LAN/手机端自定义地址被串回默认服务器） | bottom-nav.tsx handleLogout 把配置当会话清掉（settings-client.tsx / app-shell.tsx 死代码同款） | bottom-nav.tsx 登出只清会话（clearUser+clearAutoLogin），不动 api-url | 自定义地址 + 真点 Sign Out → api-url 原样保留 ✓ fix3-logout-keeps-apiurl.png |

## 语音输入专项（whisper 静音卡「转写中」58s+ 根修）

- 复现：点圆钮→波浪纹（红底快波 0.9s）→录 3s 纯静音→再点→「正在转写语音」卡 ~58-120s
  才出「未检测到语音，请重试」。根因：stt_engine 无 VAD，whisper 对 opus 抖动底噪贪心
  解码幻觉长循环，解满 token 才被幻觉过滤器清空。
- 根修（opensoul src/voice/stt_engine.py）：`vad_filter=True` + `condition_on_previous_text=False`
  （幻觉过滤器保留兜底）。复验：静音 0.0s（直测）/0.2s（端到端）返回空转写→「未检测到语音，
  请重试」提示即时可见、输入框不被污染；语音转写质量不变（speech.wav 3.6s、speech2.wav 3.9s，
  文本逐字正确）。voice-silent-diag-final.png 为提示态证据。
- 393/1440 × 暗/亮 四组合全过：真音频转写文本进输入框（内容级探针）、4 波纹柱 mic-wave
  动画（录音 0.9s/转写 1.5s）、aria 状态链 语音输入→结束录音并转文字→正在转写语音→语音输入。
  截图 voice-{393,1440}_{light,dark}-{idle,recording,transcribing,transcribed}.png。

## 登录全路径验收（全部 GREEN）

1. 密码登录 + 记住密码勾选 → 登录真跳 /chat ✓
2. 重启会话（清 token 保留保险箱）→ 账号+密码自动回填、勾选态保留 ✓（t2-autofill-393-light.png）
3. 自动登录（remember_token 30天，v1. 加密落盘）→ 清 token 后进登录页 ~1s 静默进站 ✓（t3b）
4. 下拉切账号：点行即填（带已存密码=回填+勾选；无=清空+不勾）✓（t4-select-*.png）
5. 注册流：注册→验证码页→取码→验证并登录→真跳 /chat ✓（t5-*.png）
6. 扫码登录：二维码+倒计时→已扫描态→手机确认→桌面 ~1.5s 静默进站；未登录扫入→先登录→
   回跳确认页→确认→「已登录，请在电脑上查看」✓（t6-*/t6b-*）
7. 退出：真点 Sign Out → /login，自动登录键清空、last-account 保留 ✓（t7-*）
8. 会话过期墙：坏 token 打开 /voice → 首个鉴权 401 触发接管 → toast + 跳登录（login-next=/voice
   保留）→ 重新登录真跳回 /voice ✓（t8-*）。注：/voice 自身加载期只打公开接口，墙在首个鉴权
   请求 401 时才立（/chat 类页面即刻触发）——按需触发语义，非缺陷。

## 移动端键盘（393）验收

- viewport meta 含 `interactive-widget=resizes-content` ✓
- 键盘弹出（布局视口 852→520，等价 resizes-content 语义）：输入栏 676→344 上移，
  bottom 448≤520 不被遮挡 ✓（kb-393-keyboard-open.png）；桌面/无键盘不写 --app-height ✓
- 输入→发送（Enter 与 Ctrl+Enter 两种发送键模式均实测）→ 消息真进会话（composer 外命中）
  + 输入框清空 ✓（kb-393-{enter,ctrlenter}-sent.png）；键盘收起→输入栏回位 780 ✓

## 已核不成立/边界说明

- app-shell.tsx handleLogout（不清自动登录+抹 api-url）为死代码，无 UI 引用；与
  settings-client.tsx 同款抹 api-url 代码在禁碰文件内，留待对应工作stream顺手收口。
- 倒计时文案 i18n 缺口（"59 秒后可重新发送" 硬编码）已随本次顺手 t() 化。
- 浏览器测试工具在崩溃后会回收 profile（存储蒸发），期间观测到的「账号条目丢失」经
  干净复跑证伪：saveLoginAccount/listAccounts 持久化无缺陷（重载/重启会话均保留）。
