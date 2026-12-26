import type { Metadata, Viewport } from "next";
import "./globals.css";
import I18nProvider from "@/components/i18n-provider";
import SplashGate from "@/components/splash-gate";
import { PetBootPublisher } from "@/components/pet/pet-boot-publisher";
import VisualViewportSync from "@/components/visual-viewport-sync";
// TitleTips=原生 title 提示整类归一（全站唯一实例）：一切 [title] 悬停提示走 .om-tip
// 标准气泡（与 Tip 组件同款，2026-12-17 样式归一），原生 OS 提示不再出现。
import { TitleTips } from "@opensoulmate/openface";
// 主题真源=openface lib/theme-core（applyTheme/normalizeTheme/resolveMode 同一 15+1 主题机制，
// 与 admin/openface demo 同源）；FOUC 引导脚本由真源 themeBootScript() 生成（类清单/
// 主题家族/自定义 9 色/主题色全序列化自真源，禁在 layout 再手搓一份类名映射）。
// 走 theme-core（纯逻辑零 React）：root layout 是 Server Component，不许引 hook 模块
import { themeBootScript, themes } from "@opensoulmate/openface/lib/theme-core";

// meta/manifest 主题色基准=真源默认主题（深色 Dracula）主色；
// 运行时由 themeBootScript/applyTheme 按「当前主题」覆写 meta[name=theme-color]
const DEFAULT_THEME_COLOR = themes.find((t) => t.id === "dark")?.color ?? "#6366f1";

export const viewport: Viewport = {
  themeColor: DEFAULT_THEME_COLOR,
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // 移动端键盘遮挡根修①：Chrome 108+ 键盘弹出时缩布局视口（而非悬浮遮挡），
  // flow 布局的聊天输入栏自动顶到键盘上方；iOS 不认此 meta，由 VisualViewportSync 兜底
  interactiveWidget: "resizes-content",
};

export const metadata: Metadata = {
  manifest: "/manifest.json",
  title: "开放协同的AI智能伙伴",
  description: "An open AI companion platform with pluggable skill extensions",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "OpenMate",
  },
};

// 防 FOUC：HTML 渲染前按 localStorage 主题+模式套类（真源 themeBootScript 生成，
// 与 useThemeSetting 挂载后实效逐帧一致：normalizeTheme(theme, resolveMode(mode))）
const themeInitScript = themeBootScript();

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh" className="dark" suppressHydrationWarning>
      <head>
        {/* 主题引导=真源 themeBootScript 原样；尾部追加一小段壳联动（2026-12-24 用户修正④）：
            启动首帧把当前明暗推给桌面壳（openmateDesktop.setTheme→nativeTheme.themeSource），
            原生标题栏深/浅随主题（登录页等非 shell 路径也走这里；换主题时 applyTheme 已同步） */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript + "\ntry{window.openmateDesktop&&window.openmateDesktop.setTheme&&window.openmateDesktop.setTheme(document.documentElement.classList.contains('light')?'light':'dark')}catch(e){}" }} />
      </head>
      {/* h-[var(--app-height,...)]：移动端键盘弹出时 VisualViewportSync 把 --app-height 钉到
          可视高度，body 跟着缩，全站 in-flow 输入面（消息输入/表单）统一顶到键盘上方；
          无键盘时 var 缺省=100vh 与原 h-screen 完全一致（桌面零回归） */}
      <body className="h-[var(--app-height,100vh)] overflow-hidden bg-background text-foreground antialiased">
        <I18nProvider><SplashGate /><PetBootPublisher />{children}</I18nProvider>
        <VisualViewportSync />
        <TitleTips />
      <script dangerouslySetInnerHTML={{ __html: "if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'});window.addEventListener('load',()=>navigator.serviceWorker.getRegistration().then(r=>r&&r.update()).catch(()=>{}))}" }} />
      </body>
    </html>
  );
}
