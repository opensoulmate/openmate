import type { Config } from "tailwindcss";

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
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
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
