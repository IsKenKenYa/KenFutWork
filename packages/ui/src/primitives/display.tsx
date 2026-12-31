"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { Separator as SeparatorPrimitive, Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "../lib/cn.js";
import { useThemeComponents } from "../theme/components.js";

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

export function Surface({
  className,
  variant = "default",
  padding = "none",
  asChild = false,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof surfaceVariants> & {
    asChild?: boolean;
  }) {
  const Card = useThemeComponents().Card?.Surface;
  const optical =
    variant === "glass" &&
    !/\boverflow-(?:hidden|clip)\b/.test(className ?? "");
  const Comp = asChild ? Slot.Root : Card && optical ? Card : "div";
  return (
    <Comp
      data-slot="surface"
      data-variant={variant}
      data-padding={padding}
      className={cn(surfaceVariants({ variant, padding, className }))}
      {...props}
    />
  );
}

export const badgeVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1 rounded-[var(--kf-radius-sm)] border font-medium whitespace-nowrap transition-colors select-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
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
      },
      size: {
        sm: "px-1.5 py-0.5 text-[11px] leading-tight [&_svg:not([class*='size-'])]:size-3",
        default:
          "px-2 py-0.5 text-xs leading-tight [&_svg:not([class*='size-'])]:size-3.5",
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
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  const Comp = useThemeComponents().StatusBadge ?? "span";
  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-size={size}
      className={cn(badgeVariants({ variant, size, className }))}
      {...props}
    />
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
        "inline-flex min-h-5 min-w-5 items-center justify-center rounded-[var(--kf-radius-xs)] border border-[var(--kf-border-strong)] bg-[var(--kf-bg-alt)] px-1.5 font-mono text-[11px] font-medium text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    />
  );
}

export function Progress({
  value,
  max = 100,
  label,
  className,
}: {
  value: number;
  max?: number;
  label: string;
  className?: string;
}) {
  const clamped = Math.min(max, Math.max(0, value));
  const percent = max > 0 ? (clamped / max) * 100 : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={clamped}
      data-slot="progress"
      className={cn(
        "h-1.5 w-full overflow-hidden rounded-full bg-[var(--kf-bg-alt)]",
        className,
      )}
    >
      <div
        className="h-full bg-[var(--kf-primary)] transition-[width] duration-[var(--kf-duration-base)] ease-[var(--kf-ease-out)]"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-[var(--kf-radius-lg)] border border-dashed border-[var(--kf-border-strong)] bg-[var(--kf-bg-alt)]/50 px-6 py-10 text-center",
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
