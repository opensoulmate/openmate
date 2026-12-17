'use client';
// 投递渠道勾选（Hermes 借鉴清单第 7 件③，DeliverCheckboxes 借鉴自 hermes desktop
// deliver-checkboxes.tsx）：每个任务勾选投到哪，多选=逗号拼接 deliver 串直透
// hermes 引擎（引擎原生多渠道投递）。
// 渠道清单=后端真源 GET /api/cron/deliver-targets（产品渠道+hermes 枚举），禁前端写死；
// value 里出现清单外的 token（旧任务的自定义目标）如实补行显示，禁静默吞勾选。
import { CheckSquare, Square } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface DeliverChannel {
  id: string;
  label: string;
  kind: string;
  available: boolean;
  note: string;
}

export function deliverStringToSet(value: string): Set<string> {
  return new Set((value || '').split(',').map((s) => s.trim()).filter(Boolean));
}

export function deliverSetToString(ids: Iterable<string>): string {
  return [...ids].filter(Boolean).join(',');
}

export function DeliverCheckboxes({
  channels,
  value,
  onChange,
  disabled,
}: {
  channels: DeliverChannel[];
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const checked = deliverStringToSet(value);
  // 清单 + value 里清单外的既有 token（如实补行）
  const extra = [...checked].filter((id) => !channels.some((c) => c.id === id));
  const rows: DeliverChannel[] = [
    ...channels,
    ...extra.map((id) => ({ id, label: id, kind: 'custom', available: true, note: '自定义投递目标' })),
  ];

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(deliverSetToString(next));
  };

  return (
    <div className="space-y-1" data-deliver-box>
      <div className="text-[10px] text-muted-foreground mb-1">投递渠道（可多选）</div>
      <div className="flex flex-wrap gap-1.5">
        {rows.map((c) => {
          const isChecked = checked.has(c.id);
          return (
            <button
              key={c.id}
              type="button"
              data-deliver-channel={c.id}
              data-checked={isChecked ? '1' : '0'}
              disabled={disabled || !c.available}
              title={c.note || c.label}
              onClick={() => toggle(c.id)}
              className={cn(
                'flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors touch-manipulation',
                isChecked
                  ? 'border-primary/60 bg-primary/10 text-foreground'
                  : 'border-border bg-transparent text-muted-foreground hover:bg-muted',
                (disabled || !c.available) && 'opacity-50 cursor-not-allowed',
              )}
            >
              {isChecked ? (
                <CheckSquare className="w-3 h-3 text-primary shrink-0" />
              ) : (
                <Square className="w-3 h-3 shrink-0" />
              )}
              <span>{c.label}</span>
              {!c.available && <span className="text-[9px] text-destructive">不可用</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
