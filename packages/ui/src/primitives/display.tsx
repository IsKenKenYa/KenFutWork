"use client";

import { cva, type VariantProps } from "class-variance-authority";
import {
  ScrollArea as ScrollAreaPrimitive,
  Separator as SeparatorPrimitive,
  Slot,
} from "radix-ui";
import type * as React from "react";
import { cn } from "../lib/cn.js";
import { useLiquidGlassRuntime } from "./liquid-glass-bridge.js";

export const surfaceVariants = cva(
  "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)] text-[var(--kf-fg)]",
  {
    variants: {
      variant: {
        default: "bg-[var(--kf-card)]",
        elevated: "bg-[var(--kf-popover)] shadow-[var(--kf-shadow-sm)]",
        muted: "bg-[var(--kf-bg-alt)]",
        inset: "bg-[var(--kf-bg)]",
        glass: "kf-glass-surface shadow-[var(--kf-shadow-xs)]",
      },
      padding: {
        none: "p-0",
        sm: "p-3",
        md: "p-[var(--kf-card-pad)]",
        lg: "p-6",
      },
    },
    defaultVariants: {
      variant: "default",
      padding: "none",
    },
  },
);

const SURFACE_CLIPPING_RE = /\boverflow-(?:hidden|clip)\b/;
const STATIC_SURFACE_GLASS_OPTICS = Object.freeze({
  cursorLight: false,
  pointerLight: false,
  mirror: 0,
});

export function Surface({
  className,
  variant = "default",
  padding = "none",
  glass,
  asChild = false,
  children,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof surfaceVariants> & {
    asChild?: boolean;
    /**
     * 遵循 macOS Liquid Glass 内容层/控制层分离原则：
     * - material（内容卡片默认）：零 WebGL2 画布，使用轻量合成层半透明材质保持内容安静与高帧率；
     * - optical（悬浮玻璃展示表面，variant="glass" 默认开启）：挂载 WebGL2 光学折射层。
     */
    glass?: "material" | "optical";
  }) {
  const liquidGlass = useLiquidGlassRuntime();
  const blocksGlassLayer =
    typeof className === "string" && SURFACE_CLIPPING_RE.test(className);
  const resolvedGlass = glass ?? (variant === "glass" ? "optical" : "material");
  const enableGlass =
    liquidGlass.active &&
    !asChild &&
    !blocksGlassLayer &&
    resolvedGlass === "optical";
  const GlassCard = enableGlass ? liquidGlass.kit?.GlassCard : undefined;
  const GlassLayer = enableGlass ? liquidGlass.kit?.GlassLayer : undefined;

  if (asChild) {
    return (
      <Slot.Root
        data-slot="surface"
        data-variant={variant}
        data-padding={padding}
        className={cn(surfaceVariants({ variant, padding, className }))}
        {...props}
      >
        {children}
      </Slot.Root>
    );
  }

  if (GlassCard) {
    return (
      <GlassCard
        surface="frosted"
        adaptive={false}
        data-slot="surface"
        data-variant={variant}
        data-padding={padding}
        className={cn(surfaceVariants({ variant, padding }), className)}
        {...props}
      >
        {children}
      </GlassCard>
    );
  }

  return (
    <div
      data-slot="surface"
      data-variant={variant}
      data-padding={padding}
      data-glass-host={enableGlass ? "" : undefined}
      className={cn(
        surfaceVariants({ variant, padding }),
        enableGlass && "relative isolate",
        className,
      )}
      {...props}
    >
      {GlassLayer ? (
        <GlassLayer
          surface="frosted"
          floating={variant === "elevated" || variant === "glass"}
          swell={false}
          optics={STATIC_SURFACE_GLASS_OPTICS}
        />
      ) : null}
      {children}
    </div>
  );
}

export const badgeVariants = cva(
  "box-border inline-flex shrink-0 items-center justify-center gap-1 rounded-[var(--kf-radius-sm)] border leading-none font-medium whitespace-nowrap transition-colors select-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-[var(--kf-accent)] text-[var(--kf-accent-fg)]",
        secondary:
          "border-transparent bg-[var(--kf-bg-alt)] text-[var(--kf-fg-muted)]",
        outline:
          "border-[var(--kf-border-strong)] bg-transparent text-[var(--kf-fg)]",
        destructive:
          "border-[color-mix(in_oklab,var(--kf-destructive)_28%,transparent)] bg-[var(--kf-destructive-surface)] text-[var(--kf-destructive)]",
        success:
          "border-[color-mix(in_oklab,var(--kf-success)_28%,transparent)] bg-[var(--kf-success-surface)] text-[var(--kf-success)]",
        warning:
          "border-[color-mix(in_oklab,var(--kf-warning)_28%,transparent)] bg-[var(--kf-warning-surface)] text-[var(--kf-warning)]",
        info: "border-[color-mix(in_oklab,var(--kf-info)_28%,transparent)] bg-[var(--kf-info-surface)] text-[var(--kf-info)]",
        ghost:
          "border-transparent bg-transparent text-[var(--kf-fg-muted)] hover:bg-[var(--kf-surface-hover)] hover:text-[var(--kf-fg)]",
        link: "border-transparent bg-transparent text-[var(--kf-primary)] underline-offset-4 hover:underline",
      },
      size: {
        sm: "h-5 px-1.5 text-[11px] [&_svg:not([class*='size-'])]:size-3",
        default: "h-6 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export function Badge({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  flow = false,
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
    /** 液态玻璃模式下启用上游原版 GlassBadge 流动折射徽章（适合 "New"、"Beta" 等重点标签）。 */
    flow?: boolean;
  }) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassBadge =
    flow &&
    !asChild &&
    liquidGlass.active &&
    typeof children === "string" &&
    children.trim().length > 0
      ? liquidGlass.kit?.GlassBadge
      : undefined;

  if (GlassBadge && typeof children === "string") {
    return (
      <GlassBadge
        className={cn(
          variant === "info" && "bg-sky-500 text-white",
          variant === "success" && "bg-emerald-600 text-white",
          variant === "warning" && "bg-amber-500 text-white",
          variant === "destructive" && "bg-red-600 text-white",
          className,
        )}
      >
        {children}
      </GlassBadge>
    );
  }

  const Comp = asChild ? Slot.Root : "span";
  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-size={size}
      className={cn(
        badgeVariants({ variant, size }),
        liquidGlass.active &&
          variant !== "link" &&
          variant !== "ghost" &&
          "rounded-full backdrop-blur-sm",
        className,
      )}
      {...props}
    >
      {children}
    </Comp>
  );
}

export function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
  ...props
}: React.ComponentProps<typeof SeparatorPrimitive.Root>) {
  return (
    <SeparatorPrimitive.Root
      data-slot="separator"
      decorative={decorative}
      orientation={orientation}
      className={cn(
        "shrink-0 bg-[var(--kf-border)]",
        orientation === "horizontal" ? "h-px w-full" : "h-full w-px",
        className,
      )}
      {...props}
    />
  );
}

export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn(
        "animate-pulse rounded-[var(--kf-radius-sm)] bg-[var(--kf-bg-alt)]",
        className,
      )}
      {...props}
    />
  );
}

export function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "box-border inline-flex h-6 min-w-6 items-center justify-center rounded-[var(--kf-radius-sm)] border border-[var(--kf-border-strong)] bg-[var(--kf-bg-alt)] px-1.5 font-mono text-[11px] leading-none font-medium text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    />
  );
}

export function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export interface ProgressSegment {
  className?: string;
  id: string;
  percent: number;
  style?: React.CSSProperties;
}

export interface ProgressProps extends React.ComponentProps<"div"> {
  value?: number | null | undefined;
  max?: number;
  label?: string;
  indicatorClassName?: string;
  segments?: readonly ProgressSegment[];
}

export function Progress({
  value,
  max = 100,
  label,
  indicatorClassName,
  segments,
  className,
  ...props
}: ProgressProps) {
  const clamped = Math.min(max, Math.max(0, value ?? 0));
  const percent = max > 0 ? (clamped / max) * 100 : 0;
  const normalizedSegments =
    segments
      ?.map((segment) => ({
        ...segment,
        percent: Math.min(Math.max(segment.percent, 0), 1),
      }))
      .filter((segment) => segment.percent > 0) ?? [];
  return (
    <div
      role="progressbar"
      {...(label ? { "aria-label": label } : {})}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={clamped}
      data-slot="progress"
      className={cn(
        "relative flex h-1.5 w-full items-center overflow-hidden rounded-full bg-[var(--kf-bg-alt)]",
        className,
      )}
      {...props}
    >
      <div
        data-slot="progress-indicator"
        className={cn(
          "h-full rounded-full transition-[width] duration-[var(--kf-duration-base)] ease-[var(--kf-ease-out)]",
          normalizedSegments.length > 0
            ? "flex overflow-hidden bg-transparent"
            : "bg-[var(--kf-primary)]",
          clamped > 0 && indicatorClassName,
        )}
        style={{ width: `${percent}%` }}
      >
        {normalizedSegments.map((segment) => (
          <span
            aria-hidden="true"
            className={cn("h-full shrink-0", segment.className)}
            key={segment.id}
            style={{ ...segment.style, flexBasis: `${segment.percent * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}

export function ScrollArea({
  className,
  scrollbarClassName,
  children,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root> & {
  scrollbarClassName?: string;
}) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--kf-focus-ring)]/50 focus-visible:outline-1"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar className={scrollbarClassName} />
      <ScrollAreaPrimitive.Corner className="bg-transparent" />
    </ScrollAreaPrimitive.Root>
  );
}

export function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "flex touch-none select-none transition-colors data-[orientation=horizontal]:h-2 data-[orientation=horizontal]:flex-col data-[orientation=horizontal]:p-[2px] data-[orientation=vertical]:h-full data-[orientation=vertical]:w-2 data-[orientation=vertical]:p-[2px]",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="relative min-h-2 min-w-2 flex-1 rounded-full bg-[var(--kf-border-strong)]"
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  plain = false,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  /** 嵌入已有卡片或面板内部时启用 plain，避免容器套容器。 */
  plain?: boolean;
  className?: string;
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-center justify-center gap-2 text-center",
        plain
          ? "px-4 py-7"
          : "rounded-[var(--kf-radius-lg)] border border-dashed border-[var(--kf-border-strong)] bg-[var(--kf-bg-alt)]/50 px-6 py-10",
        className,
      )}
    >
      {icon ? (
        <div
          aria-hidden="true"
          className="mb-1 flex size-10 items-center justify-center rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-card)] text-[var(--kf-fg-muted)]"
        >
          {icon}
        </div>
      ) : null}
      <h3 className="kf-heading text-sm font-semibold text-[var(--kf-fg)]">
        {title}
      </h3>
      {description ? (
        <p className="kf-prose max-w-md text-xs text-[var(--kf-fg-muted)]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
