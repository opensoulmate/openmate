'use client';
/**
 * 主题选择器（设置 › 外观 › 主题）—— 按 Hermes Desktop 参考图明暗双基准重做
 * （J 明亮参考 img_abe440938720 / K 暗色参考 img_fd2202a4e90b，结构 100% 一致，配色随基准）：
 * - 页底：明亮=暖米色 #f7f3e8（非纯白，Solarized-Light/Everforest-Light 调性）；
 *   暗色=中性炭灰 #2d2d2d。标题：明亮 #2d3748 深炭灰 / 暗色 #f0ece4 暖米白 semibold；
 *   描述：明亮 #718096 / 暗色 #a0a0a0 浅灰小号。
 * - 面包屑「设置 › 外观 › 主题」+ 标题「主题」+ 副标题「仅桌面端调色板。所选模式叠加其上。」
 * - 右上三态分段控件（太阳/月亮/显示器 14px 线性；暗色基准选中段 #2a2a2a 白字；
 *   明亮基准选中段白底深字）；搜索栏在网格正上方左侧（圆角、比底色略浅、细边框）。
 * - 3 列网格：列距 24px 行距 32px；卡片圆角 4-6px 细边框；预览区比例 ~2.5:1，整卡 ~3:1。
 * - 缩略图=微型界面 mockup（禁纯色块，明暗同一结构）：左侧竖侧栏条（占宽 16% 满高）+
 *   上短下长两根圆角代码条（主题语法/强调色）+ 右下角胶囊钮（主题 chrome/强调色）——
 *   颜色全取该主题真实变量（previewClass 主题作用域），**每卡预览底色=该主题真实背景色**（J1）。
 * - 选中卡=该主题自身 accent 描边 2.5px（J4/K：Everforest 暖绿类比=var(--color-primary)）；
 *   未选中 1px 细边框（明亮=暖灰 / 暗色=深灰）。
 * 三态逻辑真做（lib/theme.ts）：light/dark/system——system=matchMedia prefers-color-scheme
 * 监听+localStorage 持久化；「所选模式叠加其上」=模式(明暗)与配色主题正交叠加（normalizeTheme）。
 * 自定义 9 色编辑器（theme=custom 展开）沿用真源 settings-client 969-1011 结构。
 */
import { useState, useEffect, type ReactNode } from 'react';
import { Sun, Moon, Monitor, Search, RotateCcw } from 'lucide-react';
import { SettingCard } from './settings/settings-controls';
import {
  useThemeSetting, CUSTOM_COLOR_DEFS,
  type ThemeId, type ThemeMode, type ThemeSetting, type ThemeEntry,
} from '../lib/theme';

// ── 明暗基准 token（J/K 参考图抠值）────────────────────────────────
const BASE = {
  light: {
    page: '#f7f3e8',      // 暖米色底（非纯白）
    title: '#2d3748',     // 深炭灰标题
    desc: '#718096',      // 浅灰描述
    border: '#e0d7bd',    // 卡片细边框（暖灰）
    searchBg: '#fdfaf2',  // 比底色略浅
    searchBorder: '#ddd3b8',
    segBg: '#efe8d2',
    segSelectedBg: '#ffffff',
    segSelectedFg: '#2d3748',
    segText: '#8a8064',
  },
  dark: {
    page: '#2d2d2d',      // 中性炭灰
    title: '#f0ece4',     // 暖米白 semibold
    desc: '#a0a0a0',      // 浅灰小号
    border: '#3f3f3f',    // 细深灰边框
    searchBg: '#383838',  // 比底色略浅
    searchBorder: '#4a4a4a',
    segBg: '#1a1a1a',
    segSelectedBg: '#2a2a2a',
    segSelectedFg: '#ffffff',
    segText: '#999999',
  },
} satisfies Record<'light' | 'dark', {
  page: string; title: string; desc: string; border: string;
  searchBg: string; searchBorder: string;
  segBg: string; segSelectedBg: string; segSelectedFg: string; segText: string;
}>;

type PickerBase = (typeof BASE)['light'];

/** 跟随 html class（applyTheme 同步）判定当前明暗基准（模式+主题正交叠加后的实效） */
function useIsLight(): boolean {
  const [isLight, setIsLight] = useState(false);
  useEffect(() => {
    const f = () => setIsLight(document.documentElement.classList.contains('light'));
    f();
    const mo = new MutationObserver(f);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);
  return isLight;
}

// ── 文案（可覆盖；缺省=参考图真文案）────────────────────────────────
export interface AppearanceLabels {
  /** 面包屑层级（缺省 设置 › 外观 › 主题） */
  crumbSettings: string;
  crumbAppearance: string;
  crumbTheme: string;
  /** 标题/副标题 */
  title: string;
  subtitle: string;
  /** 搜索框 */
  searchPlaceholder: string;
  /** 三态分段控件 */
  modeLight: string;
  modeDark: string;
  modeSystem: string;
  /** 自定义主题 9 色编辑器（theme=custom 时展开） */
  customColors: string;
  customColorsDesc: string;
  resetColors: string;
  colorNames?: Record<string, string>;
}

const DEFAULT_LABELS: AppearanceLabels = {
  crumbSettings: '设置',
  crumbAppearance: '外观',
  crumbTheme: '主题',
  title: '主题',
  subtitle: '仅桌面端调色板。所选模式叠加其上。',
  searchPlaceholder: '搜索本地主题或 VS Code 市场...',
  modeLight: '明亮',
  modeDark: '暗色',
  modeSystem: '跟随系统',
  customColors: '自定义主题配色',
  customColorsDesc: '调整自定义主题的9个核心颜色，修改立即生效。',
  resetColors: '重置为默认',
  colorNames: {
    bg: '背景色', fg: '前景色', card: '卡片背景', accent: '强调色',
    secondary: '次要色', border: '边框色', sidebar: '侧边栏', danger: '危险色', success: '成功色',
  },
};

// ── 缩略图 mockup（明暗同一结构，颜色全取该主题真实变量）────────────────
// J1：预览底色=该主题真实 --color-background（previewClass 作用域）。
function ThemeMockup({ previewClass }: { previewClass: string }) {
  return (
    <div
      className={`relative w-full overflow-hidden rounded-[4px] aspect-[5/2] ${previewClass}`}
      style={{ background: 'var(--color-background, #282a36)' }}
      data-testid="theme-preview"
    >
      {/* 左侧竖侧栏条（占宽 16% 满高，主题 chrome 色） */}
      <div className="absolute inset-y-0 left-0 w-[16%]" style={{ background: 'var(--color-card, #2f3140)' }}>
        <div className="absolute left-[22%] top-[12%] h-[6%] w-[22%] min-h-[3px] rounded-full" style={{ background: 'var(--color-primary, #bd93f9)' }} />
        <div className="absolute left-[22%] top-[28%] h-[6%] w-[52%] min-h-[3px] rounded-full" style={{ background: 'var(--color-muted-foreground, #6272a4)' }} />
        <div className="absolute left-[22%] top-[44%] h-[6%] w-[52%] min-h-[3px] rounded-full" style={{ background: 'var(--color-muted-foreground, #6272a4)' }} />
      </div>
      {/* 主区两根圆角代码条：上短下长（主题语法/强调色），上半区 */}
      <div className="absolute left-[22%] right-[10%] top-[18%]">
        <div className="h-[10px] w-[52%] rounded-[4px]" style={{ background: 'var(--color-primary, #bd93f9)' }} />
        <div className="mt-2 h-[10px] w-[78%] rounded-[4px]" style={{ background: 'var(--color-foreground, #f8f8f2)' }} />
      </div>
      {/* 右下角胶囊钮（主题 chrome/强调色；宽 ~22% 预览宽，高 ~1/10 预览高） */}
      <div
        className="absolute bottom-[10%] right-[6%] h-[14px] w-[22%] max-w-[64px] rounded-full"
        style={{ background: 'var(--color-primary, #bd93f9)' }}
      />
    </div>
  );
}

// ── 主题卡片（预览 ~2.5:1 + 文字区，整卡 ~3:1，圆角 5px）─────────────
function ThemeCard({ entry, selected, onSelect, base }: {
  entry: ThemeEntry; selected: boolean; onSelect: () => void;
  base: PickerBase;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`relative flex w-full flex-col rounded-[5px] p-2 text-left transition-colors ${entry.previewClass}`}
      style={{
        // 卡壳=页底色（透明）；选中卡=该主题自身 accent 描边 2.5px（previewClass 作用域 var）
        background: 'transparent',
        border: selected ? '2.5px solid var(--color-primary, #888)' : `1px solid ${base.border}`,
      }}
      data-testid={`theme-card-${entry.id}`}
      data-selected={selected ? '1' : '0'}
    >
      <ThemeMockup previewClass={entry.previewClass} />
      <div className="px-1 pt-2 pb-1">
        {/* J3/K：名称=深炭灰(明)/暖米白(暗) semibold；描述=浅灰小号 */}
        <div className="text-[13.5px] font-semibold leading-tight" style={{ color: base.title }}>{entry.label}</div>
        <div className="mt-0.5 text-[11.5px] font-normal leading-tight" style={{ color: base.desc }}>{entry.description}</div>
      </div>
    </button>
  );
}

// ── 三态分段控件（右上：明亮/暗色/跟随系统）────────────────────────
function ModeSegmented({ mode, onChange, labels, base }: {
  mode: ThemeMode; onChange: (m: ThemeMode) => void; labels: AppearanceLabels;
  base: PickerBase;
}) {
  const segs: { id: ThemeMode; label: string; icon: ReactNode }[] = [
    { id: 'light', label: labels.modeLight, icon: <Sun size={14} /> },
    { id: 'dark', label: labels.modeDark, icon: <Moon size={14} /> },
    { id: 'system', label: labels.modeSystem, icon: <Monitor size={14} /> },
  ];
  return (
    <div
      className="flex h-8 shrink-0 items-stretch overflow-hidden rounded-md"
      style={{ border: `1px solid ${base.searchBorder}`, background: base.segBg }}
    >
      {segs.map((s, i) => (
        <button
          key={s.id}
          type="button"
          onClick={() => onChange(s.id)}
          className={`flex items-center gap-1.5 px-3 text-[12px] transition-colors ${i > 0 ? 'border-l' : ''}`}
          style={{
            borderColor: base.searchBorder,
            background: mode === s.id ? base.segSelectedBg : 'transparent',
            color: mode === s.id ? base.segSelectedFg : base.segText,
          }}
        >
          {s.icon}
          {s.label}
        </button>
      ))}
    </div>
  );
}

// ── 主题选择页（AppearanceSettings）────────────────────────────────
export interface AppearanceSettingsProps {
  /** 外部主题状态（缺省内部自建 useThemeSetting——独立使用零接线） */
  setting?: ThemeSetting;
  /** label 语言 */
  lang?: 'zh' | 'en';
  /** 文案覆盖（产品 i18n 接入点） */
  labels?: Partial<AppearanceLabels>;
  /** 面包屑（缺省=设置 › 外观 › 主题，可点击回退；设置容器传入联动） */
  breadcrumb?: { label: string; onClick?: () => void }[];
  /** 产品扩展项（自定义 9 色编辑器之外的产品外观项） */
  extra?: ReactNode;
}

export function AppearanceSettings({ setting, lang = 'zh', labels, breadcrumb, extra }: AppearanceSettingsProps) {
  const internal = useThemeSetting(lang);
  const s = setting ?? internal;
  const t: AppearanceLabels = {
    ...DEFAULT_LABELS, ...labels,
    colorNames: { ...DEFAULT_LABELS.colorNames, ...(labels?.colorNames ?? {}) },
  };
  const [query, setQuery] = useState('');
  const isLight = useIsLight();
  const base = isLight ? BASE.light : BASE.dark;

  const crumbs = breadcrumb ?? [
    { label: t.crumbSettings },
    { label: t.crumbAppearance },
    { label: t.crumbTheme },
  ];
  const q = query.trim().toLowerCase();
  const visible = q
    ? s.themes.filter((th) => th.label.toLowerCase().includes(q) || th.labelEn.toLowerCase().includes(q) || th.description.toLowerCase().includes(q))
    : s.themes;

  // 卡片点击=选中主题 + 模式同步到该变体的明暗（正交叠加的反向同步，保持两控件一致）
  const pickTheme = (id: ThemeId) => {
    s.setTheme(id);
    if (id.endsWith('-light')) s.setMode('light');
    else if (id === 'dark') s.setMode('dark');
  };

  return (
    // W6：无二次容器背景——内容直接落在设置内容区底上（参考图：主题网格直接在页面底）
    <div className="w-full" data-testid="appearance-page">
      {/* 面包屑：设置 › 外观 › 主题 */}
      <div className="flex items-center gap-1.5 text-[12.5px]">
        {crumbs.map((c, i) => (
          <span key={c.label} className="flex items-center gap-1.5">
            {i > 0 && <span style={{ color: base.desc }}>›</span>}
            <button
              type="button"
              onClick={c.onClick}
              className={`transition-colors ${c.onClick ? 'hover:opacity-80' : 'cursor-default'}`}
              style={{ color: i === crumbs.length - 1 ? base.title : base.desc }}
            >
              {c.label}
            </button>
          </span>
        ))}
      </div>

      {/* 标题行：左 标题+副标题 / 右 三态分段控件 */}
      <div className="mt-2 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[21px] font-bold leading-tight" style={{ color: base.title }}>{t.title}</h1>
          <p className="mt-1 text-[12.5px]" style={{ color: base.desc }}>{t.subtitle}</p>
        </div>
        <ModeSegmented mode={s.mode} onChange={s.setMode} labels={t} base={base} />
      </div>

      {/* 搜索栏：网格正上方左侧（圆角、比底色略浅、细边框） */}
      <div className="relative mt-4 w-[320px] max-w-full">
        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: base.desc }} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.searchPlaceholder}
          className="h-[34px] w-full rounded-md pl-8 pr-3 text-[12.5px] outline-none"
          style={{ background: base.searchBg, border: `1px solid ${base.searchBorder}`, color: base.title }}
        />
      </div>

      {/* 3 列卡片网格（列距 24px 行距 32px——K） */}
      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-8">
        {visible.map((th) => (
          <ThemeCard key={th.id} entry={th} selected={th.id === s.effectiveTheme} onSelect={() => pickTheme(th.id)} base={base} />
        ))}
      </div>
      {visible.length === 0 && (
        <div className="mt-6 text-[12px]" style={{ color: base.desc }}>未找到匹配的主题</div>
      )}

      {/* 自定义主题 9 色编辑器（选中 custom 时展开；真源 settings-client 969-1011 结构） */}
      {s.theme === 'custom' && (
        <SettingCard title={t.customColors} description={t.customColorsDesc} className="mt-4">
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-3">
            {CUSTOM_COLOR_DEFS.map((def) => (
              <label key={def.key} className="flex flex-col items-center gap-1.5 cursor-pointer group">
                <div className="relative">
                  <div
                    className="h-10 w-10 rounded-lg border-2 border-border shadow-sm transition-transform group-hover:scale-105 overflow-hidden"
                    style={{ backgroundColor: s.customColors[def.key] || def.default }}
                  >
                    <input
                      type="color"
                      value={s.customColors[def.key] || def.default}
                      onChange={(e) => s.setCustomColor(def.key, e.target.value)}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                  </div>
                </div>
                <span className="text-[10px] text-muted-foreground text-center leading-tight">
                  {t.colorNames?.[def.key] ?? def.key}
                </span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={s.resetCustomColors}
              className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground transition-colors"
            >
              <RotateCcw size={12} />
              {t.resetColors}
            </button>
          </div>
        </SettingCard>
      )}

      {extra}
    </div>
  );
}
