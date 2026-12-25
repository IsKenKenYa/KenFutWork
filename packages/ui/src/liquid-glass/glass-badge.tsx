"use client";

import type { CSSProperties } from "react";
import { GlassLabStyles } from "./glass-lab-helpers";
import { GlassLayer, GlassStyles } from "./glass-layer";

export type GlassBadgeProps = {
  children: string;
  /** Separator colour (CSS). Default: the text colour. */
  dotColor?: string;
  /** Loops per second at rest. */
  speed?: number;
  /** Opacity of the tint over the backdrop (0–1). */
  tint?: number;
  className?: string;
};

/**
 * 液态玻璃胶囊徽标（单屏 WebGL2 Overlay 渲染）：
 * - 通过统一 GlassLayer 获得连续曲率曲面折射与边缘高光，消除独立 2D 画布与 dom-snapshot 开销；
 * - 完整保留 `speed={0}` 暂停跑马灯与降动效静态居中语义。
 */
export function GlassBadge({
  children,
  dotColor,
  speed = 0.4,
  tint = 0.82,
  className = "",
}: GlassBadgeProps) {
  const durationSec = speed > 0 ? Math.max(1.2, 2 / speed) : 5;

  return (
    <span
      data-glass-host=""
      className={`pointer-events-none inline-flex h-[22px] w-16 items-center overflow-visible rounded-full bg-[#3291FF] text-xs leading-none font-semibold tracking-[-0.01em] [:where(&)]:text-white ${className}`}
      style={
        {
          "--glass-marquee-duration": `${durationSec.toFixed(2)}s`,
        } as CSSProperties
      }
    >
      <GlassStyles />
      <GlassLabStyles />
      <GlassLayer
        material="tinted"
        surface="liquid"
        tint={tint}
        swell={false}
        pull={false}
      />
      <span className="sr-only">{children}</span>
      <span
        aria-hidden
        data-glass-fallback=""
        className={`${speed <= 0 ? "hidden" : "flex"} w-full overflow-hidden rounded-full [mask-image:linear-gradient(to_right,transparent,#000_18%,#000_82%,transparent)] motion-reduce:hidden`}
      >
        <span
          data-glass-marquee=""
          className="flex w-max shrink-0 items-center"
        >
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} className="flex items-center">
              <span className="px-1">{children}</span>
              <span
                className="size-1"
                style={{ background: dotColor ?? "currentColor" }}
              />
            </span>
          ))}
        </span>
      </span>
      <span
        aria-hidden
        data-glass-fallback=""
        className={`${speed <= 0 ? "block" : "hidden motion-reduce:block"} w-full text-center`}
      >
        {children}
      </span>
    </span>
  );
}

export default GlassBadge;
