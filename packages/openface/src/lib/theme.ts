/**
 * 主题系统 —— 唯一实现（真源逐字：~/openmate/src/lib/theme.ts，去 i18n 依赖）。
 * 支持 15 个主题（dark / light / purple / 7 套主题暗浅 14 中的 12 + custom），
 * 通过 CSS 类名切换，变量定义在 styles/themes.css（.theme-* / html.light）。
 * 持久化 localStorage（键 openmate-theme，真源同款），applyTheme 只作用于 documentElement。
 */
import { useCallback, useEffect, useState } from 'react';

/** 主题 ID 联合类型 —— 包含所有暗色主题、浅色主题和自定义主题（真源 15 项） */
export type ThemeId =
  | 'dark'
  | 'light'
  | 'purple'
  | 'deep-abyss'
  | 'deep-abyss-light'
  | 'cream-mocha'
  | 'cream-mocha-light'
  | 'nord-night'
  | 'nord-night-light'
  | 'obsidian-cyan'
  | 'obsidian-cyan-light'
  | 'twilight-violet'
  | 'twilight-violet-light'
  | 'dune-sand'
  | 'dune-sand-light'
  | 'custom';

/** localStorage 存储键名（真源同款，全家产品共用一键） */
export const THEME_STORAGE_KEY = 'openmate-theme';

/** 当前主题是否为亮色（light / *-light）——供画布 colorMode 等第三方库跟随 */
export function isLightTheme(theme: ThemeId): boolean {
  return theme === 'light' || theme.endsWith('-light');
}

/** 主题条目（label=中文真源 zh.json labelKey 值，labelEn=英文真源 en.json 值，color=预览色真源；
 *  description=卡片描述文案（合理简述）；previewClass=缩略图 mockup 的主题作用域类（''=默认暗色）） */
export interface ThemeEntry {
  id: ThemeId;
  label: string;
  labelEn: string;
  color: string;
  description: string;
  /** 缩略图 mockup 主题作用域类：.theme-* / .theme-light（html.light 的任意元素别名）/ ''=基础暗色 */
  previewClass: string;
}

/** 所有可用主题列表（真源 lib/theme.ts themes 表 + locales zh/en label 逐字） */
export const themes: ThemeEntry[] = [
  { id: 'dark', label: '深色', labelEn: 'Dark', color: '#6366f1', description: 'Dracula 暗色——开发者社区共识，默认主调', previewClass: 'theme-dark' },
  { id: 'light', label: '浅色', labelEn: 'Light', color: '#818cf8', description: 'Dracula 明度偏移亮色，白天环境', previewClass: 'theme-light' },
  { id: 'purple', label: '紫色', labelEn: 'Purple', color: '#a855f7', description: '深紫夜色，紫调主强调', previewClass: 'theme-purple' },
  { id: 'deep-abyss', label: '深海静谧', labelEn: 'Deep Abyss', color: '#7aa2f7', description: '冷深蓝·工程风暗色', previewClass: 'theme-deep-abyss' },
  { id: 'deep-abyss-light', label: '深海静谧（浅色）', labelEn: 'Deep Abyss Light', color: '#2b5cb8', description: '冷深蓝亮色，纸面蓝灰', previewClass: 'theme-deep-abyss-light' },
  { id: 'cream-mocha', label: '奶油摩卡', labelEn: 'Cream Mocha', color: '#89b4fa', description: '暖棕低饱和，奶油摩卡暗色', previewClass: 'theme-cream-mocha' },
  { id: 'cream-mocha-light', label: '奶油摩卡（浅色）', labelEn: 'Cream Mocha Light', color: '#3e7fb6', description: '暖奶油亮色，柔和米白', previewClass: 'theme-cream-mocha-light' },
  { id: 'nord-night', label: '北欧极夜', labelEn: 'Nord Night', color: '#81a1c1', description: '北欧极夜，冷灰蓝低对比', previewClass: 'theme-nord-night' },
  { id: 'nord-night-light', label: '北欧极夜（浅色）', labelEn: 'Nord Night Light', color: '#5e81ac', description: '北欧亮色，雾蓝灰', previewClass: 'theme-nord-night-light' },
  { id: 'obsidian-cyan', label: '青空黑曜石', labelEn: 'Obsidian Cyan', color: '#5ccfe6', description: '黑曜石底·青色强调', previewClass: 'theme-obsidian-cyan' },
  { id: 'obsidian-cyan-light', label: '青空黑曜石（浅色）', labelEn: 'Obsidian Cyan Light', color: '#0d96b0', description: '青空亮色，冰蓝白', previewClass: 'theme-obsidian-cyan-light' },
  { id: 'twilight-violet', label: '暮光紫罗兰', labelEn: 'Twilight Violet', color: '#c4a7e7', description: '暮光紫罗兰，暗紫渐深', previewClass: 'theme-twilight-violet' },
  { id: 'twilight-violet-light', label: '暮光紫罗兰（浅色）', labelEn: 'Twilight Violet Light', color: '#8c68b8', description: '紫罗兰亮色，浅紫灰', previewClass: 'theme-twilight-violet-light' },
  { id: 'dune-sand', label: '沙丘黄昏', labelEn: 'Dune Sand', color: '#e69875', description: '沙丘黄昏，暖沙暗色', previewClass: 'theme-dune-sand' },
  { id: 'dune-sand-light', label: '沙丘黄昏（浅色）', labelEn: 'Dune Sand Light', color: '#c96c43', description: '沙丘亮色，暖米黄', previewClass: 'theme-dune-sand-light' },
  { id: 'custom', label: '自定义', labelEn: 'Custom', color: '#89b4fa', description: '自定义 9 色，你的专属配色', previewClass: 'theme-custom' },
];

/** 获取主题列表（label 可选按语言取：'zh' | 'en'） */
export function getThemes(lang: 'zh' | 'en' = 'zh'): ThemeEntry[] {
  return themes.map((t) => ({ ...t, label: lang === 'en' ? t.labelEn : t.label }));
}

/**
 * 从 localStorage 读取已存储的主题 ID
 * 如果存储值不在合法 ThemeId 列表中，回退到 "dark"（真源同款）
 */
export function getStoredTheme(): ThemeId {
  if (typeof window === 'undefined') return 'dark';
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  const validIds = themes.map((t) => t.id);
  if (stored && validIds.includes(stored as ThemeId)) {
    return stored as ThemeId;
  }
  return 'dark';
}

/** 所有主题类（applyTheme 清理残留用，真源 allThemeClasses 同清单） */
const allThemeClasses = [
  'light', 'dark', 'theme-purple',
  'theme-deep-abyss', 'theme-deep-abyss-light',
  'theme-cream-mocha', 'theme-cream-mocha-light',
  'theme-nord-night', 'theme-nord-night-light',
  'theme-obsidian-cyan', 'theme-obsidian-cyan-light',
  'theme-twilight-violet', 'theme-twilight-violet-light',
  'theme-dune-sand', 'theme-dune-sand-light',
  'theme-custom',
];

/**
 * 应用主题到 document.documentElement（真源 applyTheme 逐字语义）：
 * - 暗色主题：添加 "dark" + "theme-xxx" 类
 * - 浅色新主题：只添加主题类（如 theme-deep-abyss-light）
 * - 系统主题（dark/light/purple）：保持原有逻辑
 */
export function applyTheme(theme: ThemeId) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  // 移除所有已知的主题类（防止残留）
  root.classList.remove(...allThemeClasses);
  root.setAttribute('data-theme', theme);

  if (theme === 'light') {
    root.classList.add('light');
  } else if (theme === 'purple') {
    root.classList.add('dark', 'theme-purple');
  } else if (
    theme === 'deep-abyss' ||
    theme === 'cream-mocha' ||
    theme === 'nord-night' ||
    theme === 'obsidian-cyan' ||
    theme === 'twilight-violet' ||
    theme === 'dune-sand' ||
    theme === 'custom'
  ) {
    root.classList.add('dark', `theme-${theme}`);
  } else if (theme.endsWith('-light')) {
    root.classList.add(`theme-${theme}`);
  } else {
    root.classList.add('dark');
  }

  // 桌面版壳联动：标题栏明暗跟随主题（浏览器无此桥=静默跳过）
  const isLight = isLightTheme(theme);
  (window as any).openmateDesktop?.setTheme?.(isLight ? 'light' : 'dark');
}

/** 持久化主题到 localStorage 并立即应用 */
export function persistTheme(theme: ThemeId) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(THEME_STORAGE_KEY, theme);
  applyTheme(theme);
}

// ── 自定义主题 9 色（真源 settings-client.tsx CUSTOM_COLOR_DEFS 逐字）────────

export const CUSTOM_COLOR_DEFS: { key: string; var: string; default: string }[] = [
  { key: 'bg',       var: '--custom-bg',       default: '#1e1e2e' },
  { key: 'fg',       var: '--custom-fg',       default: '#cdd6f4' },
  { key: 'card',     var: '--custom-card',     default: '#26273a' },
  { key: 'accent',   var: '--custom-accent',   default: '#89b4fa' },
  { key: 'secondary', var: '--custom-secondary', default: '#313244' },
  { key: 'border',   var: '--custom-border',   default: '#313244' },
  { key: 'sidebar',  var: '--custom-sidebar',  default: '#181825' },
  { key: 'danger',   var: '--custom-danger',   default: '#f38ba8' },
  { key: 'success',  var: '--custom-success',  default: '#a6e3a1' },
];

export const CUSTOM_COLORS_STORAGE_KEY = 'openmate-custom-colors';

export type CustomColors = Record<string, string>;

/** 读自定义主题色（缺省=真源默认值；真源 loadCustomColors 逐字） */
export function loadCustomColors(): CustomColors {
  if (typeof window === 'undefined') return Object.fromEntries(CUSTOM_COLOR_DEFS.map((d) => [d.key, d.default]));
  try {
    const stored = localStorage.getItem(CUSTOM_COLORS_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      return Object.fromEntries(CUSTOM_COLOR_DEFS.map((d) => [d.key, parsed[d.key] || d.default]));
    }
  } catch {}
  return Object.fromEntries(CUSTOM_COLOR_DEFS.map((d) => [d.key, d.default]));
}

/** 持久化自定义主题色（真源 saveCustomColors 逐字） */
export function saveCustomColors(colors: CustomColors) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(CUSTOM_COLORS_STORAGE_KEY, JSON.stringify(colors));
}

/** 把自定义主题色写进 <html> 的 --custom-* 变量（真源 applyCustomColors 逐字） */
export function applyCustomColors(colors: CustomColors) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  for (const def of CUSTOM_COLOR_DEFS) {
    root.style.setProperty(def.var, colors[def.key] || def.default);
  }
}

// ── 三态模式（明亮/暗色/跟随系统）—— 真源 Hermes Desktop context.tsx 同语义 ─────
// 「所选模式叠加其上」：模式(明暗)与配色主题正交——模式决定取主题家族的明/暗变体
// （paletteFor(seed, mode) 同语义）；单变体主题两槽同值=模式 no-op（install.ts 真源语义）。

export type ThemeMode = 'light' | 'dark' | 'system';

/** 模式持久化键（真源模式偏好持久化同语义；缺省 'system'） */
export const THEME_MODE_STORAGE_KEY = 'openmate-theme-mode';

/** 系统暗色探测（真源 matchesQuery('(prefers-color-scheme: dark)') 同查询） */
export function isSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** 模式解析（真源 context.tsx resolveMode 逐字语义）：system → 跟随系统明暗 */
export function resolveMode(mode: ThemeMode, systemDark: boolean = isSystemDark()): 'light' | 'dark' {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
}

/** 读已存模式（非法值回退 'system'，真源 pref 校验同语义） */
export function getStoredMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  const v = localStorage.getItem(THEME_MODE_STORAGE_KEY);
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
}

/** 持久化模式 */
export function persistMode(mode: ThemeMode) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(THEME_MODE_STORAGE_KEY, mode);
}

/** 主题家族（明暗变体对；单变体两槽同值=模式 no-op，真源 install.ts 单变体语义） */
const FAMILY: Record<ThemeId, { dark: ThemeId; light: ThemeId }> = {
  dark: { dark: 'dark', light: 'light' },
  light: { dark: 'dark', light: 'light' },
  purple: { dark: 'purple', light: 'purple' },
  'deep-abyss': { dark: 'deep-abyss', light: 'deep-abyss-light' },
  'deep-abyss-light': { dark: 'deep-abyss', light: 'deep-abyss-light' },
  'cream-mocha': { dark: 'cream-mocha', light: 'cream-mocha-light' },
  'cream-mocha-light': { dark: 'cream-mocha', light: 'cream-mocha-light' },
  'nord-night': { dark: 'nord-night', light: 'nord-night-light' },
  'nord-night-light': { dark: 'nord-night', light: 'nord-night-light' },
  'obsidian-cyan': { dark: 'obsidian-cyan', light: 'obsidian-cyan-light' },
  'obsidian-cyan-light': { dark: 'obsidian-cyan', light: 'obsidian-cyan-light' },
  'twilight-violet': { dark: 'twilight-violet', light: 'twilight-violet-light' },
  'twilight-violet-light': { dark: 'twilight-violet', light: 'twilight-violet-light' },
  'dune-sand': { dark: 'dune-sand', light: 'dune-sand-light' },
  'dune-sand-light': { dark: 'dune-sand', light: 'dune-sand-light' },
  custom: { dark: 'custom', light: 'custom' },
};

/** 模式叠加：主题家族 × 明暗 → 生效主题（真源 paletteFor(seed, mode) 同语义） */
export function normalizeTheme(id: ThemeId, mode: 'light' | 'dark'): ThemeId {
  return FAMILY[id]?.[mode] ?? id;
}

// ── 自包含 hook（React 绑定，无 Provider 依赖）────────────────────────
// 命名 useThemeSetting：openface 另有旧 ThemeProvider 时代 useTheme（context 版），
// 两者并存不互踩；新产品绑本 hook 即得 class/localStorage 真源同款机制。

export interface ThemeSetting {
  /** 当前选中主题（持久化值） */
  theme: ThemeId;
  /** 当前生效主题（=家族×模式叠加后的实际渲染值；system 模式下随系统明暗实时变） */
  effectiveTheme: ThemeId;
  /** 切换主题（立即生效 + 持久化；custom 时同时套用 --custom-* 9 色） */
  setTheme: (t: ThemeId) => void;
  /** 三态模式（明亮/暗色/跟随系统） */
  mode: ThemeMode;
  /** 切换模式（叠加到当前主题家族：变体归一 + 持久化；system 实时跟随系统明暗） */
  setMode: (m: ThemeMode) => void;
  /** 当前是否亮色（生效主题判定） */
  isLight: boolean;
  /** 主题清单（lang 取 label 语言） */
  themes: ThemeEntry[];
  /** 自定义主题 9 色当前值 */
  customColors: CustomColors;
  /** 改一格自定义色（写 var + 持久化） */
  setCustomColor: (key: string, value: string) => void;
  /** 重置自定义色为真源默认值 */
  resetCustomColors: () => void;
}

/** 主题设置 hook——挂载时恢复 localStorage 主题+模式并应用；setState 即真源 persist 通道。
 *  system 模式：matchMedia('(prefers-color-scheme: dark)') 监听，系统明暗变化实时重渲染。 */
export function useThemeSetting(lang: 'zh' | 'en' = 'zh'): ThemeSetting {
  const [theme, setThemeState] = useState<ThemeId>(() => getStoredTheme());
  const [mode, setModeState] = useState<ThemeMode>(() => getStoredMode());
  const [systemDark, setSystemDark] = useState<boolean>(() => isSystemDark());
  const [customColors, setCustomColors] = useState<CustomColors>(() => loadCustomColors());

  // 系统明暗监听（真源 useMediaQuery('(prefers-color-scheme: dark)') 同语义）
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const h = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.('change', h);
    setSystemDark(mq.matches);
    return () => mq.removeEventListener?.('change', h);
  }, []);

  const resolved = resolveMode(mode, systemDark);
  const effectiveTheme = normalizeTheme(theme, resolved);

  // 挂载恢复 + 模式/系统变化时按叠加语义重应用（真源 deriveTheme(skinName, mode) 逐帧语义）
  useEffect(() => {
    const t = normalizeTheme(getStoredTheme(), resolveMode(getStoredMode(), systemDark));
    applyTheme(t);
    if (t === 'custom') applyCustomColors(loadCustomColors());
  }, [systemDark]);

  const setTheme = useCallback((t: ThemeId) => {
    setThemeState(t);
    persistTheme(t);
    if (t === 'custom') applyCustomColors(loadCustomColors());
  }, []);

  const setMode = useCallback((m: ThemeMode) => {
    setModeState(m);
    persistMode(m);
    setThemeState((prev) => {
      const next = normalizeTheme(prev, resolveMode(m, isSystemDark()));
      persistTheme(next);
      if (next === 'custom') applyCustomColors(loadCustomColors());
      return next;
    });
  }, []);

  const setCustomColor = useCallback((key: string, value: string) => {
    setCustomColors((prev) => {
      const next = { ...prev, [key]: value };
      saveCustomColors(next);
      applyCustomColors(next);
      return next;
    });
  }, []);

  const resetCustomColors = useCallback(() => {
    const defaults = Object.fromEntries(CUSTOM_COLOR_DEFS.map((d) => [d.key, d.default]));
    setCustomColors(defaults);
    saveCustomColors(defaults);
    applyCustomColors(defaults);
  }, []);

  return {
    theme,
    effectiveTheme,
    setTheme,
    mode,
    setMode,
    isLight: isLightTheme(effectiveTheme),
    themes: getThemes(lang),
    customColors,
    setCustomColor,
    resetCustomColors,
  };
}
