// Apple HIG 设计样图——预览样板，勿入导航（标准见 apple-design skill）
export default function AppleDesignLab() {
  return (
    <div className="mx-auto max-w-5xl px-8 py-10" style={{ fontFamily: "-apple-system, 'SF Pro Text', 'SF Pro Display', system-ui, sans-serif" }}>
      <h1 className="text-[34px] font-bold leading-tight tracking-tight text-foreground">Apple HIG 设计样图</h1>
      <p className="mt-2 text-[15px] text-foreground/60">
        SF Pro · Dynamic Type 字阶 · Squircle 连续圆角 · 系统材质磨砂 · 44pt 触控
      </p>

      {/* Dynamic Type 字阶 */}
      <h2 className="mt-8 text-[22px] font-semibold text-foreground">Dynamic Type 字阶</h2>
      <div className="mt-3 rounded-[12px] border border-border bg-card p-6">
        {[
          ["Large Title", 34, 700], ["Title 1", 28, 700], ["Title 2", 22, 700], ["Title 3", 20, 600],
          ["Headline", 17, 600], ["Body", 17, 400], ["Callout", 16, 400], ["Subheadline", 15, 400],
          ["Footnote", 13, 400], ["Caption 1", 12, 400], ["Caption 2", 11, 400],
        ].map(([n, s, w]) => (
          <div key={n as string} className="flex items-baseline justify-between border-b border-border/40 py-2 last:border-0">
            <div className="text-foreground" style={{ fontSize: s as number, fontWeight: w as number }}>Aa 中文示例 {n}</div>
            <div className="text-xs text-foreground/50">{s as number}pt</div>
          </div>
        ))}
      </div>

      {/* 材质磨砂 */}
      <h2 className="mt-8 text-[22px] font-semibold text-foreground">系统材质（Materials & Vibrancy）</h2>
      <div className="mt-3 overflow-hidden rounded-[12px] border border-border">
        <div className="p-8" style={{ background: "linear-gradient(120deg, #5ac8fa, #007aff 45%, #af52de 80%, #ff2d55)" }}>
          <div className="grid grid-cols-4 gap-3">
            {[["Ultra Thin", "bg-white/15"], ["Thin", "bg-white/25"], ["Regular", "bg-white/40"], ["Thick", "bg-white/60"]].map(([n, c]) => (
              <div key={n} className={`${c} rounded-[12px] p-4 backdrop-blur-2xl backdrop-saturate-[1.8]`}>
                <div className="text-xs font-semibold text-white/80">{n}</div>
                <div className="mt-1 text-[15px] font-medium text-white">Vibrancy</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* iOS 组件形制 */}
      <h2 className="mt-8 text-[22px] font-semibold text-foreground">组件形制（Inset Grouped / Squircle）</h2>
      <div className="mt-3 grid grid-cols-2 gap-5">
        {/* 分组列表 */}
        <div className="rounded-[12px] border border-border bg-card p-2">
          {[["Wi-Fi", "climbing-5g"], ["Bluetooth", "On"], ["Cellular", "5G"]].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between rounded-[10px] px-4 py-3 transition-colors hover:bg-accent/50">
              <div className="text-[17px] text-foreground">{k}</div>
              <div className="flex items-center gap-2 text-[17px] text-foreground/50">{v}<span className="text-foreground/30">›</span></div>
            </div>
          ))}
        </div>
        {/* 按钮/控件 */}
        <div className="flex flex-col justify-center gap-3 rounded-[12px] border border-border bg-card p-6">
          <button className="rounded-[10px] bg-[#007aff] px-6 py-3 text-[17px] font-semibold text-white transition-transform duration-150 active:scale-[0.97]">Filled</button>
          <button className="rounded-[10px] px-6 py-3 text-[17px] font-semibold text-[#007aff] transition-transform duration-150 active:scale-[0.97]">Plain</button>
          <div className="flex rounded-[9px] bg-muted p-0.5">
            <span className="flex-1 rounded-[8px] bg-card py-1.5 text-center text-[13px] font-medium text-foreground shadow-sm">Day</span>
            <span className="flex-1 py-1.5 text-center text-[13px] font-medium text-foreground/60">Week</span>
            <span className="flex-1 py-1.5 text-center text-[13px] font-medium text-foreground/60">Month</span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-[17px] text-foreground">Airplane Mode</span>
            <span className="relative h-[31px] w-[51px] rounded-full bg-[#34c759]"><span className="absolute right-0.5 top-0.5 h-[27px] w-[27px] rounded-full bg-white shadow" /></span>
          </div>
        </div>
      </div>

      {/* 字色四阶 + 对比 */}
      <h2 className="mt-8 text-[22px] font-semibold text-foreground">语义字色四阶（label 系）</h2>
      <div className="mt-3 rounded-[12px] border border-border bg-card p-6">
        <div className="text-[17px] text-foreground">Primary label — 正文主色</div>
        <div className="mt-1 text-[17px] text-foreground/60">Secondary label — 次要说明</div>
        <div className="mt-1 text-[17px] text-foreground/40">Tertiary label — 三级辅助</div>
        <div className="mt-1 text-[17px] text-foreground/25">Quaternary label — 四级弱化</div>
      </div>
    </div>
  );
}
