import type { Config } from "tailwindcss";

/* ⚠️ Tailwind v4 不读本文件 theme.extend（真源=src/app/globals.css @theme）。
   2026-11-22 教训：在此加 fontSize/borderRadius 映射=空炮。令牌只进 @theme。 */

const config: Config = {
  darkMode: "class",
  content: [
    "./src/**/*.{ts,tsx,mdx}",
    "./packages/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        card: {
          DEFAULT: "var(--card)",
          foreground: "var(--card-foreground)",
        },
        popover: {
          DEFAULT: "var(--popover)",
          foreground: "var(--popover-foreground)",
        },
        primary: {
          DEFAULT: "var(--primary)",
          foreground: "var(--primary-foreground)",
        },
        secondary: {
          DEFAULT: "var(--secondary)",
          foreground: "var(--secondary-foreground)",
        },
        muted: {
          DEFAULT: "var(--muted)",
          foreground: "var(--muted-foreground)",
        },
        accent: {
          DEFAULT: "var(--accent)",
          foreground: "var(--accent-foreground)",
        },
        destructive: {
          DEFAULT: "var(--destructive)",
          foreground: "var(--destructive-foreground)",
        },
        border: "var(--border)",
        input: "var(--input)",
        ring: "var(--ring)",
        sidebar: {
          DEFAULT: "var(--sidebar)",
          foreground: "var(--sidebar-foreground)",
          accent: "var(--sidebar-accent)",
        },
        /* surface 五层（批次③ surface 色栈换装） */
        surface: {
          low: "var(--surface-container-low)",
          DEFAULT: "var(--surface-container)",
          high: "var(--surface-container-high)",
          highest: "var(--surface-container-highest)",
        },
      },
      /* 批次④形状迁移（2026-11-22）：类名语义→阶梯值
         rounded-sm=xs4(徽章) / md=sm8(按钮·输入·列表行) / lg=md12(卡片) / xl=lg16(大卡·菜单) / 2xl·3xl=xl28(弹窗·Sheet) */
      borderRadius: {
        sm: "var(--radius-xs, 4px)",
        md: "var(--radius-sm, 8px)",
        lg: "var(--radius-md, 12px)",
        xl: "var(--radius-lg, 16px)",
        "2xl": "var(--radius-xl, 28px)",
        "3xl": "var(--radius-xl, 28px)",
        full: "var(--radius-full, 9999px)",
      },
      /* M3 五级字级 15 样式（design-spec.md §二，批次② 2026-11-22）：
         xs/sm/base = body/label 级不动；lg 以上=标题层拉入 display/headline/title 阶梯 */
      fontSize: {
        xs: ["12px", { lineHeight: "16px" }],      /* body-sm / label-md */
        sm: ["14px", { lineHeight: "20px" }],      /* body-md / title-sm */
        base: ["16px", { lineHeight: "24px" }],    /* body-lg / title-md */
        lg: ["22px", { lineHeight: "28px" }],      /* title-large */
        xl: ["24px", { lineHeight: "32px" }],      /* headline-small */
        "2xl": ["28px", { lineHeight: "36px" }],   /* headline-medium */
        "3xl": ["32px", { lineHeight: "40px" }],   /* headline-large */
        "4xl": ["36px", { lineHeight: "44px" }],   /* display-small */
        "5xl": ["45px", { lineHeight: "52px" }],   /* display-medium */
        "6xl": ["57px", { lineHeight: "64px" }],   /* display-large */
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "monospace"],
      },
    },
  },
  plugins: [],
};

export default config;
