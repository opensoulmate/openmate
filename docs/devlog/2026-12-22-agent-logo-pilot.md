# 2026-12-22 集成 agent logo 美化试点（agent 选择器列表）

任务源：用户令「各个agent的logo还是太难看了」「我说的是我们集成的那些agent」——
范围=集成第三方 agent（qwen/claude/codex/mimo/hermes 等）的 logo 呈现层，
禁碰自家 OpenSoulmate 系 logo（超椭圆定稿方向，另有在途任务）。

## 盘点现状（改造前实测）

- **试点面（侧栏 agent 选择器列表）**：`src/components/conversation-tree.tsx` agent 行
  `SuperAvatar src={agent.logo||agent.icon}` 20px 全出血贴 registry logo 图——
  问题：各家自带底色/形状乱弹（aider 绿方块、codex 白圆盘贴暗界面、openclaw 大红）、
  currentColor 资产在 `<img>` 里渲染纯黑不可见（copilot/mimo/pi/deepseek）、
  open-interpreter.png=100×100 纯白空占位（223B）、deepseek.svg=加号占位圈≠品牌真标、
  hermes.png=48px 头像原图、无统一容器/内缩/饱和度档。
- 其他出现面（未动，待拍板后铺）：message-bubble resolveAgentAvatar 链（气泡/群组）、
  agents-manager（设置→Agent 管理）、spending、chat-client 顶栏、group-manage-panel、
  message-views、hud。`src/components/agent-selector.tsx` 是零引用死件（AGENT_STYLES
  随手渐变色块），未动。
- logo 单一真源=`~/soulmate/soulmate/api/agents.py` AGENT_REGISTRY `logo` 字段
  （detect 目录 `/api/agents/detect`），资产在 `public/agent-logos/`（118 件本地化资产）。

## 工艺定标（本次落地，铺开只准用这套）

1. **容器语言**：超椭圆托底（super-ellipse `genPath` n=3）+ 主题暗底托
   （`bg-muted` 暗面托 + 1px `var(--color-border)` 内描边），不是白底往暗界面贴。
2. **尺寸阶梯**：`AGENT_LOGO_SIZES` 固定四档 20/28/32/36；mark 光学内缩统一 64%。
3. **品牌真值**：每软件一张官方标（registry logo 图经单一真源传入，组件禁私存 logo 映射）；
   缺失/加载失败→同族 monogram 庥品（统一字重 600/墨色 foreground 72%/字号 46%）。
4. **饱和度分层统一**：全套 mark 同一档 `saturate(0.62)`，禁各家品牌色花乱弹。

## 改动（文件级）

- 新增 `src/components/ui/agent-logo.tsx`：`AgentLogoMark` + `AGENT_LOGO_SIZES`（呈现层唯一真源）。
- `src/components/conversation-tree.tsx`：agent 行头像试点换 `AgentLogoMark`；
  `soulmate`/`dm` 行渲染保持原样（自家标禁碰）。
- 资产缺陷修复（`public/agent-logos/`）：
  - `deepseek.svg`：加号占位圈→DeepSeek 官方鲸鱼标（Dify iconify 收藏 `fill=#4D6BFE`
    品牌蓝，去白底）。
  - `codex.svg`：去白圆底（白底贴暗界面），ring+`>_` 标→浅墨 #ECEAE7。
  - `copilot.svg`/`mimo.svg`/`pi-agent.svg`/`pi.svg`：`currentColor`→#ECEAE7
    （img 内 currentColor=纯黑，暗面不可见）。
  - `open-interpreter.png`：纯白空占位→同族 monogram 'O'（同字重/墨色/字号规格，512px 透明底）。

## 实测证据

- `npx tsc --noEmit` → EXIT=0（基线/改后双跑均 0 error）。
- `NEXT_DIST_DIR=.next-logopilot npx next build` → BUILD_EXIT=0（隔离车道 dist，
  未触碰生产 `.next/`；生产构建/重启归父级统一部署）。
- 真登录态截图（真 users 行铸 token，:3000 改前 / :3107 隔离构建改后，13 agent 行全量）：
  `output/agent-logo-pilot-20261222/`——before/after-sidebar.png、compare-sidebar.png、
  compare-logos-closeup.png（逐 agent 放大特写对）、diff-sidebar.png、逐 agent 特写 PNG。
- 逐像素对比：before/after 侧栏 clip 同尺寸（768×1920@3x），差异 bbox=(84,216,144,1860)
  = 仅 20px 头像列（CSS x28–48）与 agent 行纵向跨度，差异像素 1.53%，文字/徽标/计数/
  行位零变化（y 坐标逐行一致 154/202/…/730）；soulmate 行前后 md5 一致
  （5cdd9e762c0151d812a3b6cbc949cbe5）=自家标未动实证。

## 边界待办

- 用户拍板后铺其余出现面（message-bubble/agents-manager/spending/chat-client 顶栏/
  group-manage 等）统一换 `AgentLogoMark`；同步清死件 `agent-selector.tsx`（零引用）。
- monogram/浅墨资产按暗主题拍板，浅色主题下的墨色主题化（colorway token）留铺开轮。
- hermes.png 48px 头像原图清晰度有限，如需高清版换官方源（换图=同一张脸，需 curl 200 实证）。
- 生产 :3000 仍为旧代码，等父级统一构建部署后生效。
