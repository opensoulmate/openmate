// M3 测试页③：表面分层 × M3 Expressive × 磨砂玻璃（Apple/澎湃OS4 质感）——预览样板，勿入导航
export default function M3SurfaceLab() {
  return (
    <div className="mx-auto max-w-5xl px-8 py-10">
      <h1 className="text-[36px] font-bold leading-tight tracking-tight text-foreground">
        M3 测试③ · 表面分层 <span className="text-primary">Expressive</span> × 磨砂玻璃
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        backdrop-blur + 半透明表面 + 内描边（Apple/澎湃OS4 质感），叠加 M3 Expressive 形状与弹簧动效。
      </p>

      {/* 玻璃舞台：渐变底上放玻璃卡片 */}
      <div className="relative mt-8 overflow-hidden rounded-[28px] p-10"
        style={{ background: "linear-gradient(135deg, #6272a4 0%, #bd93f9 35%, #ff79c6 70%, #8be9fd 100%)" }}>
        <div className="grid grid-cols-3 gap-5">
          {/* 玻璃卡片三级 */}
          <div className="rounded-[24px] border border-white/25 bg-white/10 p-5 shadow-[0_8px_32px_rgba(0,0,0,0.25)] backdrop-blur-xl backdrop-saturate-150">
            <div className="text-xs font-medium text-white/70">glass-low</div>
            <div className="mt-1 text-[22px] font-semibold text-white">轻磨砂</div>
            <div className="mt-1 text-xs text-white/80">blur 16 · 白 10% · 浮层/工具条</div>
          </div>
          <div className="rounded-[24px] border border-white/35 bg-white/20 p-5 shadow-[0_8px_32px_rgba(0,0,0,0.3)] backdrop-blur-2xl backdrop-saturate-150">
            <div className="text-xs font-medium text-white/75">glass-mid</div>
            <div className="mt-1 text-[22px] font-semibold text-white">中磨砂</div>
            <div className="mt-1 text-xs text-white/85">blur 24 · 白 20% · 卡片/侧栏</div>
          </div>
          <div className="rounded-[24px] border border-white/45 bg-white/30 p-5 shadow-[0_8px_32px_rgba(0,0,0,0.35)] backdrop-blur-3xl backdrop-saturate-150">
            <div className="text-xs font-medium text-white/80">glass-high</div>
            <div className="mt-1 text-[22px] font-semibold text-white">重磨砂</div>
            <div className="mt-1 text-xs text-white/90">blur 40 · 白 30% · 弹窗/Sheet</div>
          </div>
        </div>

        {/* Expressive 按钮家族：按压挤压+弹簧 */}
        <div className="mt-8 flex items-center gap-4">
          <button className="rounded-full bg-white px-8 py-4 text-base font-semibold text-[#282a36] shadow-[0_4px_16px_rgba(0,0,0,0.25)] transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:scale-[1.04] active:scale-[0.92] active:rounded-[16px]">
            按压看挤压
          </button>
          <button className="rounded-[20px] border-2 border-white/60 px-7 py-3.5 text-base font-semibold text-white transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:scale-[1.03] active:scale-[0.94] active:rounded-full">
            形状互变
          </button>
          <div className="flex items-center gap-2 rounded-full bg-white/20 p-2 backdrop-blur-xl">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-[#282a36] shadow-md transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:scale-110 active:scale-90">＋</span>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/25 text-white transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:scale-110 active:scale-90">－</span>
          </div>
        </div>
      </div>

      {/* Expressive 形状语言：角标联动 */}
      <h2 className="mt-10 text-[28px] font-bold tracking-tight text-foreground">Expressive 形状语言</h2>
      <div className="mt-4 grid grid-cols-4 gap-5">
        {[
          { r: "16px 16px 16px 4px", n: "角标切变", d: "对话气泡式不对称角" },
          { r: "28px 28px 8px 28px", n: "花瓣形", d: "卡片家族活泼态" },
          { r: "9999px", n: "胶囊拉伸", d: "按钮 hover 伸展" },
          { r: "24px", n: "大圆角", d: "弹窗/Sheet 统一 28" },
        ].map((s) => (
          <div key={s.n} className="border border-border bg-card p-5" style={{ borderRadius: s.r }}>
            <div className="text-sm font-semibold text-foreground">{s.n}</div>
            <div className="mt-1 text-xs text-muted-foreground">{s.d}</div>
          </div>
        ))}
      </div>

      {/* 玻璃应用模拟：侧栏/顶栏 */}
      <h2 className="mt-10 text-[28px] font-bold tracking-tight text-foreground">应用模拟（玻璃面板）</h2>
      <div className="mt-4 overflow-hidden rounded-[28px] border border-border">
        <div className="flex items-center gap-3 border-b border-white/10 bg-white/10 px-5 py-3.5 backdrop-blur-2xl">
          <span className="h-8 w-8 rounded-full bg-primary/80" />
          <div className="text-sm font-semibold text-foreground">磨砂顶栏</div>
          <div className="ml-auto flex gap-2">
            <span className="rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground">主要</span>
            <span className="rounded-full border border-border px-4 py-1.5 text-xs text-foreground">次要</span>
          </div>
        </div>
        <div className="flex">
          <div className="w-52 border-r border-white/10 bg-white/5 p-4 backdrop-blur-xl">
            {["概览", "任务", "知识库", "设置"].map((t) => (
              <div key={t} className="mb-2 rounded-[12px] px-3 py-2 text-sm text-foreground/85 transition-all duration-200 hover:bg-white/10 hover:rounded-full">{t}</div>
            ))}
          </div>
          <div className="flex-1 p-5" style={{ background: "linear-gradient(160deg, rgba(98,114,164,0.25), rgba(189,147,249,0.12))" }}>
            <div className="rounded-[16px] border border-white/15 bg-white/10 p-4 backdrop-blur-md">
              <div className="text-base font-semibold text-foreground">玻璃卡片在深色主题下</div>
              <div className="mt-1 text-xs text-muted-foreground">与 Dracula 底色融合：半透明表面随底色渐变呼吸</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
