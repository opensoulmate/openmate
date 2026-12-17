'use client';
// 蓝图模板（Hermes 借鉴清单第 7 件①，借鉴自 hermes desktop blueprints.tsx +
// AutomationBlueprints 目录）：常见定时任务开箱即用——点选即预填创建表单
// （名称/调度/提示词/投递渠道/漏跑补发/技能），预填后可继续改。
// 目录=后端真源 GET /api/cron/blueprints（OpenSoulmate 产品模板，与 hermes 自带
// dashboard 蓝图分域）；实例化只走 /api/cron/create 单一创建口，禁平行造。
import { LayoutTemplate, FilePlus2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface CronBlueprintValues {
  name: string;
  schedule: string;
  prompt: string;
  deliver: string;
  catch_up: boolean | null;
  skills: string[];
}

export interface CronBlueprint {
  key: string;
  name: string;
  description: string;
  values: CronBlueprintValues;
}

// 初始表单值=蓝图 values（纯函数，预填语义一处收口；undefined 键不覆盖现状）。
export function initialBlueprintValues(
  blueprint: CronBlueprint,
): Partial<CronBlueprintValues> {
  return { ...blueprint.values };
}

export function BlueprintStrip({
  blueprints,
  onPick,
  onBlank,
  activeKey,
}: {
  blueprints: CronBlueprint[];
  onPick: (blueprint: CronBlueprint) => void;
  onBlank: () => void;
  activeKey?: string | null;
}) {
  return (
    <div className="space-y-1" data-blueprint-strip>
      <div className="text-[10px] text-muted-foreground mb-1 flex items-center gap-1">
        <LayoutTemplate className="w-3 h-3" /> 蓝图模板（点选预填，开箱即用）
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          data-blueprint-key="__blank__"
          data-active={!activeKey ? '1' : '0'}
          title="空白任务：不套模板，从头填写"
          onClick={onBlank}
          className={cn(
            'flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors touch-manipulation',
            !activeKey
              ? 'border-primary/60 bg-primary/10 text-foreground'
              : 'border-border bg-transparent text-muted-foreground hover:bg-muted',
          )}
        >
          <FilePlus2 className="w-3 h-3 shrink-0" />
          <span>空白任务</span>
        </button>
        {blueprints.map((bp) => (
          <button
            key={bp.key}
            type="button"
            data-blueprint-key={bp.key}
            data-active={activeKey === bp.key ? '1' : '0'}
            title={bp.description}
            onClick={() => onPick(bp)}
            className={cn(
              'rounded-lg border px-2 py-1 text-xs transition-colors touch-manipulation',
              activeKey === bp.key
                ? 'border-primary/60 bg-primary/10 text-foreground'
                : 'border-border bg-transparent text-muted-foreground hover:bg-muted',
            )}
          >
            {bp.name}
          </button>
        ))}
      </div>
    </div>
  );
}
