import type { NextConfig } from "next";

const soulApiUrl = process.env.SOUL_API_URL || "http://localhost:8090";

const nextConfig: NextConfig = {
  // 并行验证车道隔离：NEXT_DIST_DIR 未设置时保持默认 .next（生产/默认 dev 零影响）
  distDir: process.env.NEXT_DIST_DIR || ".next",
  output: "standalone",
  devIndicators: false,
  allowedDevOrigins: ["192.168.31.82", "100.76.2.155", "172.17.0.1", "172.18.0.1"],
  turbopack: {
    root: '.', // 相对项目根（2026-09-21：去除硬编码绝对路径）
  },
  outputFileTracingExcludes: {
    // TTS 运行时资源（2026-12-27）：venv 里解释器软链指向项目外=TurboB 资产解析
    // 直接炸（Symlink … points out of the filesystem root）；运行时按 process.cwd()
    // 路径访问 scripts/tts，本来就不需要进构建产物。
    '*': ['./scripts/tts/.venv/**', './scripts/tts/models/**'],
  },
  async rewrites() {
    return [
      {
        source: "/api/soul/:path*",
        destination: `${soulApiUrl}/:path*`,
      },
    ];
  },
  // ── 缓存铁律（2026-12-03 用户三怒「UI还是没变化」根修）────────────────
  // HTML/文档一律 no-cache（每次都协商，ETag 304 很便宜）：Next 默认给静态页发
  // s-maxage=31536000，浏览器按启发式缓存一锁就是几天=新构建永远看不见。
  // 带内容哈希的 _next/static 才配 immutable（改了就是新文件名，永不过期安全）。
  async headers() {
    return [
      {
        // 桌宠大资产（2027-01-02 启动慢根修）：21MB 模型+2.5MB three 库被一刀切
        // no-cache 每次开机全量重验/重下=冷缓存 2.5 分钟（用户机遥测 page-boot→
        // 3d-boot 隔 2 分 28 秒实证）。lib/vrma 文件名自带版本号→immutable 一年；
        // 模型文件名不带版本→1 天（换款走 ?v= 查询键另起缓存条目）。
        source: "/pet3d/lib/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/pet3d/vrma/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      // 构建绿根修（2027-01-02）：Next16 route parser 禁捕获组——原 (vrm|glb|vrmx)
      // 内层捕获组改非捕获 (?:…) 即合法；负向前瞻 ((?!_next/).*) 本版 parser 原样通过。
      {
        source: "/pet3d/:file([^/]+\\.(?:vrm|glb|vrmx))",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
      },
      {
        source: "/:path((?!_next/).*)",
        headers: [
          { key: "Cache-Control", value: "no-cache, must-revalidate" },
        ],
      },
      {
        source: "/_next/static/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
    ];
  },
  // 菜单收敛已整体回滚（用户令：恢复收敛前原样菜单与全部入口，宁可乱但全）。
  // 原 5 大 hub 吸收的 30 条 301 已撤——旧路由/旧组件已全部恢复为活页。
  // 仅保留 7 条死链修复（原为实测 404，功能归宿不变：伙伴→对话等）。
  // /will 已补建真页面（flow_engine 观察窗，核心件回归，见 menu-audit 附录 C 改判），
  // /mate 不建页面（Mate=OpenMate 进程本体非器官页），301 保留指向对话主入口。
  async redirects() {
    return [
      // ── 7 条死链 → 正确归宿（原 404，点击可达真实功能页）────────────
      { source: "/mate", destination: "/chat", permanent: true },
      { source: "/groups", destination: "/ai-groups", permanent: true },
      { source: "/team", destination: "/ai-groups", permanent: true },
      { source: "/graph-builder", destination: "/graph", permanent: true },
      { source: "/diagnostics", destination: "/system", permanent: true },
      { source: "/benchmark", destination: "/system", permanent: true },
      { source: "/activity", destination: "/system", permanent: true },
    ];
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**.githubusercontent.com" },
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
    ],
  },
};

export default nextConfig;
