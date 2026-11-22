// 三标准对照页：Google M3 / 小米 HyperOS / Apple HIG 同件同位对比——预览样板，勿入导航
function Col({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="flex-1">
      <div className="mb-1 text-xl font-semibold text-foreground">{title}</div>
      <div className="mb-4 text-xs text-muted-foreground">{sub}</div>
      <div className="space-y-4">{children}</div>
    </div>
  );
}

export default function DesignComparePage() {
  return (
    <div className="mx-auto max-w-7xl px-8 py-10">
      <h1 className="text-3xl font-bold text-foreground">三标准对照 · 同件同位</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Google Material 3 / 小米 HyperOS / Apple HIG——同一组组件、三套设计语言并排比。
      </p>

      <div className="mt-8 flex gap-8">
        {/* ── Google M3 ── */}
        <Col title="Google Material 3" sub="状态层 · emphasized 动效 · 角标 4/8/12/16/28">
          <div className="rounded-[12px] border border-border bg-card p-5">
            <div className="text-[22px] font-medium leading-7 text-foreground">标题 title-large 22</div>
            <div className="mt-1 text-base text-foreground/90">正文 body-large 16</div>
            <div className="mt-1 text-xs text-muted-foreground">辅助 body-small 12</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-[12px] bg-primary px-6 py-2.5 text-sm font-medium text-primary-foreground transition-colors duration-200 hover:bg-primary/90 active:bg-primary/80">Filled</button>
            <button className="rounded-[12px] border border-border px-6 py-2.5 text-sm font-medium text-foreground transition-colors duration-200 hover:bg-accent active:bg-accent/70">Outlined</button>
            <button className="rounded-full bg-primary px-6 py-2.5 text-sm font-medium text-primary-foreground">Extended FAB</button>
          </div>
          <div className="flex gap-2">
            <span className="rounded-[8px] bg-muted px-3 py-1 text-xs">chip xs4</span>
            <span className="rounded-full bg-muted px-3 py-1 text-xs">chip 胶囊</span>
          </div>
          <div className="rounded-[12px] border border-border bg-background p-4">
            {[1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 rounded-[8px] px-2 py-2.5 transition-colors duration-200 hover:bg-accent active:bg-accent/70">
                <span className="h-8 w-8 rounded-full bg-primary/20" />
                <div><div className="text-sm text-foreground">列表项 {i}</div><div className="text-xs text-muted-foreground">hover 8% 状态层</div></div>
              </div>
            ))}
          </div>
          <div className="rounded-[28px] border border-border bg-card p-5 shadow-[var(--elevation-3)]">
            <div className="text-base font-medium text-foreground">弹窗 28px + elevation-3</div>
          </div>
        </Col>

        {/* ── 小米 HyperOS ── */}
        <Col title="小米 HyperOS" sub="MiSans Demibold/Medium40% · 圆角 38 · 磨砂玻璃">
          <div className="rounded-[38px] border border-border bg-card p-5">
            <div className="text-[22px] font-semibold text-foreground">标题 Demibold 22</div>
            <div className="mt-1 text-base font-medium text-foreground/40">次要 Medium·40%</div>
            <div className="mt-1 text-sm text-foreground/70">辅助字色三级</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-full bg-primary px-7 py-3 text-base font-semibold text-primary-foreground">主要（胶囊）</button>
            <button className="rounded-full border border-border px-7 py-3 text-base font-medium text-foreground">次要</button>
          </div>
          <div className="flex gap-2">
            <span className="rounded-full bg-primary/15 px-4 py-1.5 text-sm font-medium text-primary">标签</span>
            <span className="rounded-full bg-muted px-4 py-1.5 text-sm font-medium text-foreground/40">次标签 40%</span>
          </div>
          <div className="rounded-[38px] border border-border bg-background p-4">
            {[1, 2].map((i) => (
              <div key={i} className="flex items-center justify-between rounded-[20px] px-4 py-2.5 transition-colors hover:bg-accent/50">
                <div><div className="text-[15px] font-medium text-foreground">设置项 {i}</div><div className="text-xs font-medium text-foreground/40">描述 40%</div></div>
                <div className="text-foreground/30">›</div>
              </div>
            ))}
          </div>
          <div className="rounded-[28px] border border-white/25 p-5 backdrop-blur-2xl backdrop-saturate-150" style={{ background: "linear-gradient(135deg,#7f7fd5,#e0648c)" }}>
            <div className="text-base font-semibold text-white">磨砂玻璃卡</div>
            <div className="text-xs font-medium text-white/50">blur 24 · 随底色呼吸</div>
          </div>
        </Col>

        {/* ── Apple HIG ── */}
        <Col title="Apple HIG" sub="SF Pro Dynamic Type · Squircle · 材质四级 · 44pt">
          <div className="rounded-[12px] border border-border bg-card p-5" style={{ fontFamily: "-apple-system, 'SF Pro Text', system-ui, sans-serif" }}>
            <div className="text-[22px] font-bold tracking-tight text-foreground">Title 2 · 22pt</div>
            <div className="mt-1 text-[17px] text-foreground">Body · 17pt</div>
            <div className="mt-1 text-[13px] text-foreground/60">Footnote · 13pt secondary</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-[10px] bg-[#007aff] px-6 py-2.5 text-[17px] font-semibold text-white transition-transform duration-150 active:scale-[0.97]">Filled</button>
            <button className="rounded-[10px] px-6 py-2.5 text-[17px] font-semibold text-[#007aff] transition-transform duration-150 active:scale-[0.97]">Plain</button>
          </div>
          <div className="flex gap-2">
            <span className="rounded-full bg-[#007aff]/15 px-3 py-1 text-xs font-medium text-[#007aff]">Tag</span>
            <span className="rounded-[7px] bg-muted px-3 py-1 text-xs font-medium text-foreground/60">seg 7px</span>
          </div>
          <div className="rounded-[12px] border border-border bg-background p-2">
            {[1, 2].map((i) => (
              <div key={i} className="flex items-center justify-between rounded-[10px] px-4 py-2.5 transition-colors hover:bg-accent/50">
                <div className="text-[17px] text-foreground">List Item {i}</div>
                <div className="text-[17px] text-foreground/50">›</div>
              </div>
            ))}
          </div>
          <div className="rounded-[12px] border border-white/20 p-5 backdrop-blur-2xl backdrop-saturate-[1.8]" style={{ background: "linear-gradient(135deg,#5ac8fa,#af52de)" }}>
            <div className="text-[17px] font-semibold text-white">Material Regular</div>
            <div className="text-xs text-white/70">vibrancy · blur 24</div>
          </div>
        </Col>
      </div>
    </div>
  );
}
