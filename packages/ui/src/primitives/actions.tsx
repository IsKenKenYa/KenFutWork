"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "../lib/cn.js";
import { useLiquidGlassRuntime } from "./liquid-glass-bridge.js";

/**
 * 全站唯一 Button 原语：
 * - 禁用 transition-all，仅对颜色与轻按位移做合成层过渡；
 * - 高度与圆角绑定 KenFut DesignSystem 令牌（支持密度与粗指针 44px 适配）。
 */
export const buttonVariants = cva(
  "group/button box-border inline-flex shrink-0 cursor-pointer items-center justify-center border border-transparent bg-clip-padding leading-none font-medium whitespace-nowrap transition-[background-color,border-color,color,transform] duration-[var(--kf-duration-fast)] ease-[var(--kf-ease-out)] select-none active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--kf-primary)] text-[var(--kf-primary-fg)] hover:bg-[var(--kf-primary-hover)]",
        outline:
          "border-[var(--kf-input-border)] bg-[var(--kf-card)] text-[var(--kf-fg)] hover:border-[var(--kf-fg-subtle)] hover:bg-[var(--kf-surface-hover)] aria-expanded:bg-[var(--kf-surface-hover)]",
        secondary:
          "bg-[var(--kf-bg-alt)] text-[var(--kf-fg)] hover:bg-[var(--kf-surface-hover)] aria-expanded:bg-[var(--kf-surface-hover)]",
        ghost:
          "text-[var(--kf-fg)] hover:bg-[var(--kf-surface-hover)] aria-expanded:bg-[var(--kf-surface-hover)]",
        destructive:
          "border-[color-mix(in_oklab,var(--kf-destructive)_35%,transparent)] bg-[var(--kf-destructive-surface)] text-[var(--kf-destructive)] hover:bg-[var(--kf-destructive)] hover:text-[var(--kf-destructive-fg)]",
        warning:
          "bg-[var(--kf-warning)] text-[var(--kf-warning-fg)] hover:opacity-90",
        link: "text-[var(--kf-primary)] underline-offset-4 hover:underline active:scale-100",
      },
      size: {
        xs: "h-[var(--kf-control-h-xs)] gap-1 rounded-[var(--kf-radius-xs)] px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: "h-[var(--kf-control-h-sm)] gap-1.5 rounded-[var(--kf-radius-sm)] px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default:
          "h-[var(--kf-control-h-md)] gap-1.5 rounded-[var(--kf-radius-md)] px-3 text-sm",
        lg: "h-[var(--kf-control-h-lg)] gap-2 rounded-[var(--kf-radius-md)] px-4 text-sm",
        icon: "size-[var(--kf-control-h-md)] min-h-[var(--kf-target-min)] min-w-[var(--kf-target-min)] rounded-[var(--kf-radius-md)]",
        "icon-xs":
          "size-[var(--kf-control-h-xs)] min-h-[var(--kf-target-min)] min-w-[var(--kf-target-min)] rounded-[var(--kf-radius-xs)] [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-[var(--kf-control-h-sm)] min-h-[var(--kf-target-min)] min-w-[var(--kf-target-min)] rounded-[var(--kf-radius-sm)] [&_svg:not([class*='size-'])]:size-3.5",
        "icon-md":
          "size-[var(--kf-control-h-md)] min-h-[var(--kf-target-min)] min-w-[var(--kf-target-min)] rounded-[var(--kf-radius-md)]",
        "icon-lg":
          "size-[var(--kf-control-h-lg)] min-h-[var(--kf-target-min)] min-w-[var(--kf-target-min)] rounded-[var(--kf-radius-md)]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  };

const SEGMENTED_TRACK_OPTICS = { pointerLight: false } as const;

export function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  type,
  children,
  ...props
}: ButtonProps) {
  const liquidGlass = useLiquidGlassRuntime();
  const enableGlass =
    liquidGlass.active && !asChild && variant !== "link" && variant !== "ghost";
  const isTintedGlass =
    variant === "default" || variant === "destructive" || variant === "warning";
  const GlassLayer = enableGlass ? liquidGlass.kit?.GlassLayer : undefined;

  if (asChild) {
    return (
      <Slot.Root
        data-slot="button"
        data-variant={variant}
        data-size={size}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      >
        {children}
      </Slot.Root>
    );
  }

  return (
    <button
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-glass-host={enableGlass ? "" : undefined}
      type={type ?? "button"}
      className={cn(
        buttonVariants({ variant, size }),
        enableGlass && "rounded-full active:scale-100",
        className,
      )}
      {...props}
    >
      {GlassLayer ? (
        <GlassLayer
          material={isTintedGlass ? "tinted" : "clear"}
          surface={isTintedGlass ? "liquid" : "hybrid"}
          swell={!props.disabled}
          pull={!props.disabled}
        />
      ) : null}
      {children}
    </button>
  );
}

export interface ActionIconProps
  extends Omit<ButtonProps, "size" | "aria-label" | "children"> {
  /** 强制可访问名称（WCAG 4.1.2），同时用作 title 提示。 */
  label: string;
  icon: React.ReactNode;
  size?: "xs" | "sm" | "md" | "lg";
  active?: boolean;
}

const ACTION_ICON_SIZE_MAP = {
  xs: "icon-xs",
  sm: "icon-sm",
  md: "icon-md",
  lg: "icon-lg",
} as const;

/** 纯图标操作按钮（借鉴 Lobe UI ActionIcon）：类型层强制要求 label，内置装饰图标 aria-hidden。 */
export function ActionIcon({
  label,
  icon,
  size = "md",
  variant = "ghost",
  active = false,
  className,
  ...props
}: ActionIconProps) {
  return (
    <Button
      aria-label={label}
      aria-pressed={active ? true : undefined}
      title={label}
      variant={variant}
      size={ACTION_ICON_SIZE_MAP[size]}
      data-active={active ? "true" : undefined}
      className={cn(
        active && "bg-[var(--kf-selected)] text-[var(--kf-primary)]",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className="inline-flex items-center justify-center"
      >
        {icon}
      </span>
    </Button>
  );
}

export interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  testId?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  options: Array<SegmentedControlOption<T>>;
  value: T;
  onValueChange: (value: T) => void;
  ariaLabel: string;
  size?: "sm" | "default";
  className?: string;
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onValueChange,
  ariaLabel,
  size = "default",
  className,
}: SegmentedControlProps<T>) {
  const liquidGlass = useLiquidGlassRuntime();
  const useGlassLens = liquidGlass.active;
  const GlassLayer = useGlassLens ? liquidGlass.kit?.GlassLayer : undefined;
  const GlassLens = useGlassLens ? liquidGlass.kit?.GlassLens : undefined;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-slot="segmented-control"
      data-size={size}
      data-glass-host={useGlassLens ? "" : undefined}
      className={cn(
        "inline-flex flex-wrap items-center gap-0.5 rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-0.5",
        useGlassLens &&
          "relative isolate gap-1 rounded-full border-transparent bg-white/55 p-1 backdrop-blur-md dark:bg-white/10",
        className,
      )}
    >
      {GlassLayer ? (
        <GlassLayer
          surface="hybrid"
          swell={false}
          optics={SEGMENTED_TRACK_OPTICS}
        />
      ) : null}
      {GlassLens ? <GlassLens value={value} surface="hybrid" /> : null}
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={option.disabled}
            data-slot="segmented-control-item"
            data-active={active ? "true" : undefined}
            data-testid={option.testId}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--kf-radius-sm)] font-medium whitespace-nowrap transition-[background-color,color] duration-[var(--kf-duration-fast)] select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
              size === "sm"
                ? "min-h-[var(--kf-control-h-xs)] px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3"
                : "min-h-[var(--kf-control-h-sm)] px-3 text-xs [&_svg:not([class*='size-'])]:size-3.5",
              useGlassLens
                ? "rounded-full [[data-glass-moving]_&]:transition-none"
                : "",
              active
                ? useGlassLens
                  ? "text-[var(--kf-fg)]"
                  : "bg-[var(--kf-card)] text-[var(--kf-fg)] shadow-[var(--kf-shadow-xs)]"
                : "text-[var(--kf-fg-muted)] hover:text-[var(--kf-fg)]",
            )}
          >
            {useGlassLens && active ? (
              <span
                aria-hidden="true"
                data-glass-highlight=""
                className="pointer-events-none absolute inset-0 rounded-full bg-white/90 shadow-[var(--kf-shadow-xs)] dark:bg-white/20 [[data-glass-moving]_&]:opacity-0"
              />
            ) : null}
            {option.icon ? (
              <span aria-hidden="true" className="relative z-20 flex">
                {option.icon}
              </span>
            ) : null}
            <span className="relative z-20">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
