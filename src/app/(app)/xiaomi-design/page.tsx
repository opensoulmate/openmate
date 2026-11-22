// 小米/澎湃OS 设计样图——预览样板，勿入导航（标准见 xiaomi-hyperos-design skill）
export default function XiaomiDesignLab() {
  return (
    <div className="mx-auto max-w-5xl px-8 py-10">
      <h1 className="text-[34px] font-semibold tracking-tight text-foreground">小米澎湃OS 设计样图</h1>
      <p className="mt-2 text-sm text-muted-foreground/70">
        MiSans 字体 · 系统圆角 38px(1080p)/50px(2k) · 字重 Demibold/Medium+40% · 磨砂玻璃
      </p>

      {/* 字阶与字重 */}
      <h2 className="mt-8 text-xl font-semibold text-foreground">字阶与字重（MiSans）</h2>
      <div className="mt-4 space-y-3 rounded-[38px] border border-border bg-card p-7">
        <div className="text-[30px] font-semibold text-foreground">一级标题 Demibold</div>
        <div className="text-[22px] font-medium text-foreground">二级标题 Medium</div>
        <div className="text-base font-medium text-foreground/40">次要信息 Medium · 40% 透明度</div>
        <div className="text-[27px] text-foreground/70">描述文字 27px（小部件基准）</div>
        <div className="mt-2 text-sm font-medium text-foreground/40">主色 · 次色 40% · 辅色 —— 字色三级</div>
      </div>

      {/* 磨砂玻璃（澎湃OS4） */}
      <h2 className="mt-8 text-xl font-semibold text-foreground">磨砂玻璃（澎湃OS4 质感）</h2>
      <div className="mt-4 overflow-hidden rounded-[38px] p-8"
        style={{ background: "linear-gradient(135deg, #7f7fd5, #9157a5 40%, #e0648c 75%, #f5a623)" }}>
        <div className="grid grid-cols-2 gap-5">
          <div className="rounded-[28px] border border-white/25 bg-white/15 p-6 backdrop-blur-2xl backdrop-saturate-150">
            <div className="text-xs font-medium text-white/60">小部件卡片</div>
            <div className="mt-1 text-2xl font-semibold text-white">12,486 步</div>
            <div className="mt-1 text-sm font-medium text-white/40">今日运动 · 较昨日 +12%</div>
          </div>
          <div className="rounded-[28px] border border-white/25 bg-white/25 p-6 backdrop-blur-3xl backdrop-saturate-150">
            <div className="text-xs font-medium text-white/60">控制中心</div>
            <div className="mt-3 flex gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/85 text-lg text-[#e0648c]">☼</span>
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/30 text-lg text-white">◐</span>
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/30 text-lg text-white">♪</span>
            </div>
          </div>
        </div>
      </div>

      {/* 组件形制 */}
      <h2 className="mt-8 text-xl font-semibold text-foreground">组件形制（38px 系统圆角）</h2>
      <div className="mt-4 grid grid-cols-2 gap-5">
        <div className="rounded-[38px] border border-border bg-card p-7">
          <div className="text-base font-semibold text-foreground">设置卡片</div>
          <div className="mt-4 space-y-1">
            {[["WLAN", "已连接 · climbing-5g"], ["蓝牙", "已开启"], ["显示", "深色模式"]].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between rounded-[20px] px-4 py-3 transition-colors hover:bg-accent/50">
                <div>
                  <div className="text-[15px] font-medium text-foreground">{k}</div>
                  <div className="text-xs font-medium text-foreground/40">{v}</div>
                </div>
                <div className="text-foreground/30">›</div>
              </div>
            ))}
          </div>
        </div>
        <div className="flex flex-col justify-center gap-4 rounded-[38px] border border-border bg-card p-7">
          <button className="rounded-full bg-primary px-7 py-3.5 text-base font-semibold text-primary-foreground">主要按钮（胶囊）</button>
          <button className="rounded-full border border-border px-7 py-3.5 text-base font-medium text-foreground">次要按钮</button>
          <div className="flex items-center gap-3">
            <span className="rounded-full bg-primary/15 px-4 py-1.5 text-sm font-medium text-primary">标签</span>
            <span className="rounded-full bg-muted px-4 py-1.5 text-sm font-medium text-foreground/40">次标签 40%</span>
          </div>
          {/* 小图标圆角=尺寸 1/4 */}
          <div className="mt-2 flex items-center gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-[12px] bg-primary/20 text-lg">📱</span>
            <span className="text-xs text-muted-foreground">小图标圆角=尺寸 1/4（48px→12px）</span>
          </div>
        </div>
      </div>

      {/* 安全区标注 */}
      <h2 className="mt-8 text-xl font-semibold text-foreground">安全区（内容不入红区）</h2>
      <div className="mt-4 rounded-[38px] border border-border bg-card p-7">
        <div className="rounded-[28px] border-2 border-dashed border-red-400/60 p-8">
          <div className="rounded-[20px] bg-muted p-5 text-center text-sm text-muted-foreground">
            42px@1080p / 55px@2k / 38px 折叠 / 27px Pad —— 主内容区
          </div>
        </div>
      </div>
    </div>
  );
}
