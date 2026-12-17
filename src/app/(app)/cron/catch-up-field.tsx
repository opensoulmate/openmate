'use client';
// 漏跑补发（Hermes 借鉴清单第 7 件②，借鉴自 hermes desktop catch-up-field.tsx +
// run-control.ts 的 tristate）：每任务选择「关机错过 → 开机/下次检查自动补」的行为。
// 与 wechat-daily-publish 的 systemd 开机补发同思路归一：引擎级 catch_up 一处收口，
// 新任务不再各建开机补发脚本。
// 存储真态=hermes 作业行 catch_up tristate（true=补发一次 / false=跳过记 missed /
// null=跟随全局默认 cron.catch_up_missed）。
import { cn } from '@/lib/utils';

export type CatchUpChoice = 'default' | 'run' | 'skip';

export const CATCH_UP_CHOICES: readonly CatchUpChoice[] = ['default', 'run', 'skip'];

export function catchUpChoice(value: boolean | null | undefined): CatchUpChoice {
  return value === true ? 'run' : value === false ? 'skip' : 'default';
}

export function catchUpValue(choice: CatchUpChoice): boolean | null {
  return choice === 'run' ? true : choice === 'skip' ? false : null;
}

const CHOICE_LABEL: Record<CatchUpChoice, string> = {
  default: '跟随默认',
  run: '漏跑补发',
  skip: '跳过',
};

const CHOICE_HINT: Record<CatchUpChoice, string> = {
  default: '跟随全局默认（周期任务错过自动补发一次，一次性任务跳过）',
  run: '关机/停机错过 → 开机或下次检查自动补执行一次（多slot 合并为一次）',
  skip: '错过的执行跳过（在运行历史记 missed），等下一个周期',
};

export function CatchUpField({
  value,
  onChange,
  defaultDisabled,
}: {
  value: CatchUpChoice;
  onChange: (next: CatchUpChoice) => void;
  // 诚实边界：hermes CLI 只有 on/off 两态——已显式设置的作业无法清回「跟随默认」，
  // 编辑面对显式值作业置灰 default 选项并说明，禁假装能清。
  defaultDisabled?: boolean;
}) {
  return (
    <div className="space-y-1" data-catchup-field>
      <div className="text-[10px] text-muted-foreground mb-1">漏跑补发</div>
      <div className="flex items-center gap-1 rounded-lg border border-border bg-muted/30 p-0.5 w-fit">
        {CATCH_UP_CHOICES.map((choice) => {
          const disabled = choice === 'default' && !!defaultDisabled && value !== 'default';
          return (
            <button
              key={choice}
              type="button"
              data-catchup-option={choice}
              data-active={value === choice ? '1' : '0'}
              disabled={disabled}
              title={disabled ? '该任务已设置补发开关，引擎 CLI 不支持清除为默认（仅开/关）' : CHOICE_HINT[choice]}
              onClick={() => onChange(choice)}
              className={cn(
                'px-2.5 py-1 rounded-md text-xs font-medium transition-colors touch-manipulation',
                value === choice
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
                disabled && 'opacity-40 cursor-not-allowed hover:text-muted-foreground',
              )}
            >
              {CHOICE_LABEL[choice]}
            </button>
          );
        })}
      </div>
      <div className="text-[10px] text-muted-foreground/70">{CHOICE_HINT[value]}</div>
    </div>
  );
}
