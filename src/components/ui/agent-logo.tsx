"use client";

/**
 * 集成 agent logo 呈现层（用户令 2026-12-22：「各个agent的logo还是太难看了」——
 * 范围=集成的第三方 agent，禁碰自家 OpenSoulmate 系 logo）。
 *
 * 工艺定标（全套统一，铺开其他出现面时只准用这套语言）：
 * ① 容器语言=超椭圆托底（genPath n=3，白名单内复用 super-ellipse）+主题暗底托
 *    （bg-muted 暗面托+1px 边线，不是白底往暗界面贴）。
 * ② 尺寸阶梯固定四档（AGENT_LOGO_SIZES），mark 光学内缩统一 64%。
 * ③ 品牌真值：每软件一张官方标（registry logo 图，单一真源传入，本组件禁私存
 *    logo 映射）；缺失/加载失败→同族风格 monogram 庥品（统一字重 600/统一墨色
 *    foreground 72%/统一字号 46%）。
 * ④ 饱和度分层统一：全套 mark 同一档 saturate(0.62)，禁各家品牌色花乱弹。
 */
import { useMemo, useState } from "react";
import { genPath } from "@/components/ui/super-ellipse";

/** 尺寸阶梯（px）：列表 20 / 小图 28 / 气泡 32 / 管理列表 36——只准用这四档 */
export const AGENT_LOGO_SIZES = { xs: 20, sm: 28, md: 32, lg: 36 } as const;

/** 饱和度分层统一值（全套同一档） */
const MARK_SATURATE = 0.62;
/** mark 光学内缩（占容器 64%） */
const MARK_SCALE = 0.64;
/** monogram 统一字号（占容器 46%） */
const MONO_SCALE = 0.46;

const MONO_FONT =
  '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

function monogramLetter(name?: string | null, fallbackId?: string | null): string {
  const src = (name || fallbackId || "?").trim();
  const m = src.match(/[A-Za-z0-9\u4e00-\u9fa5]/);
  return (m ? m[0] : src[0]).toUpperCase();
}

export function AgentLogoMark({
  src,
  name,
  id,
  size = AGENT_LOGO_SIZES.xs,
  className,
}: {
  /** registry logo 图（单一真源链传入）；emoji 不收——缺失即走 monogram 庥品 */
  src?: string | null;
  name?: string | null;
  id?: string | null;
  size?: number;
  className?: string;
}) {
  const [err, setErr] = useState(false);
  const d = useMemo(() => genPath(size / 2), [size]);
  const isImg = !!src && !err && (src.startsWith("http") || src.startsWith("/") || src.startsWith("data:"));

  return (
    <div
      className={`shrink-0 flex items-center justify-center overflow-hidden bg-muted ${className ?? ""}`}
      style={{
        width: size,
        height: size,
        clipPath: `path('${d}')`,
        boxShadow: "inset 0 0 0 1px var(--color-border)",
      }}
    >
      {isImg ? (
        <img
          src={src!}
          alt={name || ""}
          onError={() => setErr(true)}
          className="object-contain"
          style={{ width: size * MARK_SCALE, height: size * MARK_SCALE, filter: `saturate(${MARK_SATURATE})` }}
        />
      ) : (
        <span
          style={{
            fontFamily: MONO_FONT,
            fontSize: size * MONO_SCALE,
            fontWeight: 600,
            lineHeight: 1,
            color: "color-mix(in srgb, var(--color-foreground) 72%, transparent)",
          }}
        >
          {monogramLetter(name, id)}
        </span>
      )}
    </div>
  );
}
