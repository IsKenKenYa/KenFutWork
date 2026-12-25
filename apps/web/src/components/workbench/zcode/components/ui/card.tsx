import {
  LiquidGlassSurfaceOverlay,
  useLiquidGlassRuntime,
} from "@kenfutwork/ui";
import * as React from "react";

import { cn } from "../lib/utils";

const CARD_CLIPPING_RE = /\boverflow-(?:hidden|clip)\b/;
const OPTICAL_CARD_GLASS_OPTICS = Object.freeze({
  cursorLight: false,
  pointerLight: false,
  mirror: 0,
});

/**
 * 遵循 Apple macOS Liquid Glass 内容层/控制层分离原则：
 * - material（内容卡片默认）：零 WebGL2 画布，使用轻量合成层磨砂材质保障 20+ 列表卡片高帧率与低显存占用；
 * - optical（仅限悬浮 HUD/展示卡片显式开启）：挂载 WebGL2 光学折射层。
 */
function Card({
  className,
  size = "default",
  glass = "material",
  children,
  ...props
}: React.ComponentProps<"div"> & {
  size?: "default" | "sm";
  glass?: "material" | "optical";
}) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const blocksGlassLayer =
    typeof className === "string" && CARD_CLIPPING_RE.test(className);
  const enableGlass =
    liquidGlassActive && glass === "optical" && !blocksGlassLayer;
  return (
    <div
      data-slot="card"
      data-size={size}
      data-glass-host={enableGlass ? "" : undefined}
      className={cn(
        "group/card flex flex-col gap-4 rounded-xl border border-card-border bg-card py-4 text-ui-base/relaxed text-foreground has-[>img:first-child]:pt-0 data-[size=sm]:gap-3 data-[size=sm]:py-3 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl",
        enableGlass ? "relative isolate overflow-visible" : "overflow-hidden",
        className,
      )}
      {...props}
    >
      {enableGlass ? (
        <LiquidGlassSurfaceOverlay
          surface="frosted"
          swell={false}
          optics={OPTICAL_CARD_GLASS_OPTICS}
        />
      ) : null}
      {children}
    </div>
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl px-4 group-data-[size=sm]/card:px-3 has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-4 group-data-[size=sm]/card:[.border-b]:pb-3",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="card-title" className={cn("text-ui-base font-medium", className)} {...props} />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-ui-base/relaxed text-foreground-subtle", className)}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-4 group-data-[size=sm]/card:px-3", className)}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center rounded-b-xl px-4 group-data-[size=sm]/card:px-3 [.border-t]:pt-4 group-data-[size=sm]/card:[.border-t]:pt-3",
        className,
      )}
      {...props}
    />
  );
}

export { Card, CardHeader, CardFooter, CardTitle, CardAction, CardDescription, CardContent };
