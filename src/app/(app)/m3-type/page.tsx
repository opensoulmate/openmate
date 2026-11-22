// M3 测试页①：字级收敛（display/headline/title/body/label 五级归位）——预览样板，勿入导航
export default function M3TypeLab() {
  const rows: { role: string; size: string; weight: number; tracking: string; sample: string; now: string }[] = [
    { role: "display-large", size: "57px", weight: 400, tracking: "-0.25px", sample: "认知工作台", now: "现最大 32px" },
    { role: "display-medium", size: "45px", weight: 400, tracking: "0px", sample: "认知工作台", now: "—" },
    { role: "display-small", size: "36px", weight: 400, tracking: "0px", sample: "认知工作台", now: "—" },
    { role: "headline-large", size: "32px", weight: 400, tracking: "0px", sample: "页面主标题", now: "现 24px 前后" },
    { role: "headline-medium", size: "28px", weight: 400, tracking: "0px", sample: "页面主标题", now: "—" },
    { role: "headline-small", size: "24px", weight: 400, tracking: "0px", sample: "区域标题", now: "现 20px" },
    { role: "title-large", size: "22px", weight: 500, tracking: "0px", sample: "卡片标题 / 面板标题", now: "现 16-18px" },
    { role: "title-medium", size: "16px", weight: 500, tracking: "0.15px", sample: "列表标题 / 弹窗标题", now: "现 14-16px" },
    { role: "title-small", size: "14px", weight: 500, tracking: "0.1px", sample: "小节标题 / 表头", now: "现 12-13px" },
    { role: "body-large", size: "16px", weight: 400, tracking: "0.5px", sample: "正文段落——对话消息、描述文本、主要内容区的默认阅读字号。", now: "现 14-15px" },
    { role: "body-medium", size: "14px", weight: 400, tracking: "0.25px", sample: "次级正文——列表项、表格内容、表单辅助文字。", now: "现 13px" },
    { role: "body-small", size: "12px", weight: 400, tracking: "0.4px", sample: "辅助文字——时间戳、元数据、脚注。", now: "现 10-11px" },
    { role: "label-large", size: "14px", weight: 500, tracking: "0.1px", sample: "按钮文字 / 导航项", now: "现 12-13px" },
    { role: "label-medium", size: "12px", weight: 500, tracking: "0.5px", sample: "标签 / 徽章", now: "现 9-10px" },
    { role: "label-small", size: "11px", weight: 500, tracking: "0.5px", sample: "极小标签", now: "现 9px" },
  ];
  return (
    <div className="mx-auto max-w-5xl px-8 py-10">
      <h1 className="text-2xl font-medium text-foreground">M3 测试① · 字级收敛</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Material 3 Type Scale：5 角色 × 3 尺寸 = 15 级。数字列建议 tabular-nums。下面是逐级实样（Dracula 主题下）。
      </p>

      {/* 实样区 */}
      <div className="mt-8 space-y-5 rounded-2xl border border-border bg-card p-6">
        {rows.map((r) => (
          <div key={r.role} className="flex items-baseline gap-6 border-b border-border/50 pb-4 last:border-0 last:pb-0">
            <div className="w-44 shrink-0 text-xs text-muted-foreground">
              <div className="font-mono">{r.role}</div>
              <div>{r.size} · w{r.weight} · {r.tracking}</div>
            </div>
            <div
              className="flex-1 text-foreground"
              style={{ fontSize: r.size, fontWeight: r.weight, letterSpacing: r.tracking, lineHeight: 1.2 }}
            >
              {r.sample}
            </div>
            <div className="w-28 shrink-0 text-right text-xs text-muted-foreground">{r.now}</div>
          </div>
        ))}
      </div>

      {/* 应用效果模拟：一张卡片按新字级排 */}
      <h2 className="mt-10 text-lg font-medium text-foreground">应用后效果模拟（同一张卡片）</h2>
      <div className="mt-4 grid grid-cols-2 gap-6">
        <div className="rounded-xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">现状</div>
          <div className="mt-2 text-base font-medium text-foreground">任务看板</div>
          <div className="mt-1 text-sm text-muted-foreground">本周共 12 个任务，3 个进行中。</div>
          <div className="mt-3 text-xs text-muted-foreground">更新于 10 分钟前</div>
          <button className="mt-4 rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground">查看</button>
        </div>
        <div className="rounded-xl border border-border bg-card p-6">
          <div className="text-xs text-muted-foreground">M3 字级</div>
          <div className="mt-2 text-[22px] font-medium leading-7 text-foreground">任务看板</div>
          <div className="mt-1 text-base leading-6 text-foreground/90">本周共 12 个任务，3 个进行中。</div>
          <div className="mt-3 text-xs leading-4 text-muted-foreground">更新于 10 分钟前</div>
          <button className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">查看</button>
        </div>
      </div>
    </div>
  );
}
