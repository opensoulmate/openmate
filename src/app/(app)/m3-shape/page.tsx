// M3 测试页②：形状归位（角标阶梯 4/8/12/16/28/full）——预览样板，勿入导航
export default function M3ShapeLab() {
  const ladder = [
    { name: "extra-small", px: 4, use: "菜单项 / chips" },
    { name: "small", px: 8, use: "按钮 / 输入框" },
    { name: "medium", px: 12, use: "卡片 / 列表容器" },
    { name: "large", px: 16, use: "大卡片 / FAB" },
    { name: "extra-large", px: 28, use: "弹窗 / 底部 Sheet" },
    { name: "full", px: 9999, use: "胶囊按钮 / 头像" },
  ];
  return (
    <div className="mx-auto max-w-5xl px-8 py-10">
      <h1 className="text-2xl font-medium text-foreground">M3 测试② · 形状归位</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Material 3 Shape Scale：角标阶梯定组件身份。超椭圆件（头像/logo）按全局设计语言保留。
      </p>

      {/* 阶梯实样 */}
      <div className="mt-8 grid grid-cols-3 gap-5">
        {ladder.map((s) => (
          <div key={s.name} className="rounded-xl border border-border bg-card p-5">
            <div
              className="flex h-24 items-center justify-center bg-primary/15 text-sm text-primary"
              style={{ borderRadius: s.px }}
            >
              {s.px === 9999 ? "9999px" : `${s.px}px`}
            </div>
            <div className="mt-3 text-sm font-medium text-foreground">{s.name}</div>
            <div className="text-xs text-muted-foreground">{s.use}</div>
          </div>
        ))}
      </div>

      {/* 组件应用对比 */}
      <h2 className="mt-10 text-lg font-medium text-foreground">组件应用（现状 → M3）</h2>
      <div className="mt-4 grid grid-cols-2 gap-6">
        <div className="rounded-xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">现状（角标混用 6/8/10/12/16）</div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground">主要按钮</button>
            <button className="rounded-md border border-border px-4 py-2 text-sm text-foreground">次要按钮</button>
            <span className="rounded-lg bg-muted px-3 py-1 text-xs text-foreground">筛选 chip</span>
          </div>
          <div className="mt-4 rounded-lg border border-border bg-background p-4">
            <div className="text-sm text-foreground">卡片（现 radius 10）</div>
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">M3 形状</div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button className="rounded-[12px] bg-primary px-4 py-2 text-sm text-primary-foreground">主要按钮</button>
            <button className="rounded-[12px] border border-border px-4 py-2 text-sm text-foreground">次要按钮</button>
            <span className="rounded-full bg-muted px-3 py-1 text-xs text-foreground">筛选 chip</span>
          </div>
          <div className="mt-4 rounded-[12px] border border-border bg-background p-4">
            <div className="text-sm text-foreground">卡片（M3 medium 12）</div>
          </div>
          {/* 弹窗形制预览 */}
          <div className="mt-4 rounded-[28px] border border-border bg-background p-5 shadow-[var(--elevation-3)]">
            <div className="text-base font-medium text-foreground">弹窗（M3 extra-large 28）</div>
            <div className="mt-1 text-xs text-muted-foreground">对话框/Sheet 统一 28px 大圆角</div>
          </div>
        </div>
      </div>
    </div>
  );
}
