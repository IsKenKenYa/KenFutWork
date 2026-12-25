"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import {
  type LiquidGlassPopupHandle,
  type LiquidGlassRuntimeKit,
  useLiquidGlassRuntime,
} from "./liquid-glass-bridge.js";

/** 空上下文兜底，确保所有 Hook 在液态玻璃模块加载前后均无条件执行。 */
const EMPTY_GLASS_POPUP_CONTEXT =
  React.createContext<LiquidGlassPopupHandle | null>(null);

/** 当组件位于上游 GlassMenu 触发器树内时，改挂 GlassPopupAnchor 由同一体液态玻璃直接生长出菜单。 */
function LiquidGlassGroupLayer({ kit }: { kit: LiquidGlassRuntimeKit }) {
  const popup = React.useContext(
    kit.GlassPopupContext ?? EMPTY_GLASS_POPUP_CONTEXT,
  );
  const GlassPopupAnchor = kit.GlassPopupAnchor;
  if (popup && GlassPopupAnchor) {
    return <GlassPopupAnchor popup={popup} />;
  }
  const GlassLayer = kit.GlassLayer;
  return <GlassLayer surface="hybrid" swell={false} pull={false} />;
}

/** 与上游 GlassTabs 轨道保持一致：按压光效留给滑块透镜，轨道本身不抢镜。 */
const GLASS_TRACK_OPTICS = Object.freeze({ pointerLight: false });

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

interface GlassGroupContextValue {
  active: boolean;
  orientation: "horizontal" | "vertical";
}

const GlassGroupContext = React.createContext<GlassGroupContextValue>({
  active: false,
  orientation: "horizontal",
});

/** 供同包浮层原语判断自身是否位于外层 GlassGroup 内部，避免嵌套玻璃与丢失弹窗锚点。 */
export function useInGlassGroup(): boolean {
  return React.useContext(GlassGroupContext).active;
}

function resolveGlassGroupButtonClass(variant: ButtonProps["variant"]): string {
  const base =
    "relative z-10 rounded-full border-transparent bg-transparent shadow-none hover:border-transparent hover:bg-[var(--kf-surface-hover)]";
  if (variant === "default") {
    return cn(
      base,
      "bg-[var(--kf-primary)] text-[var(--kf-primary-fg)] hover:bg-[var(--kf-primary-hover)]",
    );
  }
  if (variant === "destructive") {
    return cn(
      base,
      "text-[var(--kf-destructive)] hover:bg-[var(--kf-destructive)] hover:text-[var(--kf-destructive-fg)]",
    );
  }
  if (variant === "warning") {
    return cn(
      base,
      "text-[var(--kf-warning)] hover:bg-[var(--kf-warning)] hover:text-[var(--kf-warning-fg)]",
    );
  }
  return base;
}

export interface GlassGroupProps extends React.ComponentProps<"div"> {
  /** 排列方向，默认水平工具栏分组。 */
  orientation?: "horizontal" | "vertical";
}

/**
 * macOS Liquid Glass 工具栏共享玻璃分组容器（对标 SwiftUI GlassEffectContainer）：
 * 将相邻操作按钮收束到同一枚 WebGL2 共享玻璃胶囊中，避免并排按钮各自创建独立 GPU 画布，
 * 同时保持紧凑大屏工具栏的视觉统一。
 */
export function GlassGroup({
  className,
  orientation = "horizontal",
  children,
  ...props
}: GlassGroupProps) {
  const liquidGlass = useLiquidGlassRuntime();
  const activeGlassKit = liquidGlass.active ? liquidGlass.kit : null;
  const ctxValue = React.useMemo<GlassGroupContextValue>(
    () => ({ active: liquidGlass.active, orientation }),
    [liquidGlass.active, orientation],
  );

  return (
    <GlassGroupContext.Provider value={ctxValue}>
      <div
        role="group"
        data-slot="glass-group"
        data-orientation={orientation}
        data-glass-host={liquidGlass.active ? "" : undefined}
        className={cn(
          "inline-flex items-center",
          liquidGlass.active ? "gap-1" : "gap-2",
          orientation === "vertical" && "flex-col",
          liquidGlass.active &&
            "relative isolate rounded-full border border-[var(--kf-border)] bg-white/55 p-1 backdrop-blur-md dark:bg-white/10",
          className,
        )}
        {...props}
      >
        {activeGlassKit ? <LiquidGlassGroupLayer kit={activeGlassKit} /> : null}
        {children}
      </div>
    </GlassGroupContext.Provider>
  );
}

/** macOS 工具栏分组内发丝分隔线（对标 ToolbarSpacer 固定间隔语义，非液态玻璃主题下自动隐藏避免多余竖线）。 */
export function GlassGroupDivider({
  className,
  ...props
}: React.ComponentProps<"span">) {
  const { active, orientation } = React.useContext(GlassGroupContext);
  if (!active) return null;
  return (
    <span
      aria-hidden="true"
      data-slot="glass-group-divider"
      className={cn(
        "shrink-0 bg-[var(--kf-border-strong)]/70",
        orientation === "vertical" ? "my-0.5 h-px w-4" : "mx-0.5 h-4 w-px",
        className,
      )}
      {...props}
    />
  );
}

const CAPSULE_BUTTON_SIZES = new Set([
  "lg",
  "icon",
  "icon-sm",
  "icon-md",
  "icon-lg",
]);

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
  const { active: inGlassGroup } = React.useContext(GlassGroupContext);
  const activeGlassPopup = React.useContext(
    liquidGlass.kit?.GlassPopupContext ?? EMPTY_GLASS_POPUP_CONTEXT,
  );
  const GlassPopupAnchor = liquidGlass.kit?.GlassPopupAnchor;
  const isGlassPopupAnchor = Boolean(
    liquidGlass.active &&
      !asChild &&
      !inGlassGroup &&
      activeGlassPopup &&
      GlassPopupAnchor,
  );
  // 遵循 Apple macOS Liquid Glass 规范：
  // 1. 列表/树/消息行内密集微型按钮（xs/icon-xs）与已位于 GlassGroup 共享胶囊内的按钮不重复挂载独立 WebGL2 画布；
  // 2. 当按钮作为 GlassMenu(grow) 的独立触发锚点时必须挂载 GlassPopupAnchor，确保弹窗弹簧生长具备有效宿主；
  // 3. 大按钮与图标按钮用胶囊形，常规桌面 sm/default 按钮保留连续圆角矩形维持高密度排版秩序。
  const isDenseMicroSize = size === "xs" || size === "icon-xs";
  const enableGlass =
    isGlassPopupAnchor ||
    (liquidGlass.active &&
      !asChild &&
      !inGlassGroup &&
      !isDenseMicroSize &&
      variant !== "link" &&
      variant !== "ghost");
  const isTintedGlass =
    variant === "default" || variant === "destructive" || variant === "warning";
  const useCapsuleShape = size != null && CAPSULE_BUTTON_SIZES.has(size);
  const GlassLayer =
    enableGlass && !isGlassPopupAnchor
      ? liquidGlass.kit?.GlassLayer
      : undefined;
  const groupedButtonClass = inGlassGroup
    ? resolveGlassGroupButtonClass(variant)
    : "";

  if (asChild) {
    return (
      <Slot.Root
        data-slot="button"
        data-variant={variant}
        data-size={size}
        className={cn(
          buttonVariants({ variant, size }),
          groupedButtonClass,
          className,
        )}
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
        groupedButtonClass,
        enableGlass && (useCapsuleShape ? "rounded-full" : ""),
        enableGlass && "active:scale-100",
        liquidGlass.active &&
          isDenseMicroSize &&
          !isGlassPopupAnchor &&
          variant !== "link" &&
          variant !== "ghost" &&
          "backdrop-blur-xs",
        className,
      )}
      {...props}
    >
      {isGlassPopupAnchor && activeGlassPopup && GlassPopupAnchor ? (
        <>
          <GlassPopupAnchor popup={activeGlassPopup} />
          {/* 将图标与文本包裹为单子节点，菜单展开时随上游 GlassPopup 规则整体柔化淡出与回归。 */}
          <span className="inline-flex min-w-0 items-center justify-center gap-[inherit]">
            {children}
          </span>
        </>
      ) : (
        <>
          {GlassLayer ? (
            <GlassLayer
              material={isTintedGlass ? "tinted" : "clear"}
              surface="hybrid"
              swell={!props.disabled}
              pull={!props.disabled}
            />
          ) : null}
          {children}
        </>
      )}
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
  className?: string | undefined;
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
        "inline-flex shrink-0 flex-nowrap items-center gap-0.5 rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-0.5",
        useGlassLens &&
          "relative isolate gap-1 rounded-full border-transparent bg-white/70 p-1 backdrop-blur-md dark:bg-neutral-800/70",
        className,
      )}
    >
      {GlassLayer ? (
        <GlassLayer
          surface="hybrid"
          swell={false}
          optics={GLASS_TRACK_OPTICS}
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
                ? useGlassLens
                  ? "h-7 min-h-[var(--kf-control-h-sm)] px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5"
                  : "min-h-[var(--kf-control-h-xs)] px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3"
                : useGlassLens
                  ? "h-8 min-h-8 px-3 text-xs [&_svg:not([class*='size-'])]:size-3.5"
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
                className="pointer-events-none absolute inset-0 rounded-full bg-black/[0.075] dark:bg-black/[0.34] [[data-glass-moving]_&]:opacity-0"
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
