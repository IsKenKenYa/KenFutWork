"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon, ChevronRightIcon, Loader2Icon } from "lucide-react";
import { Slot } from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import {
  GlassPopupTriggerSlotContext,
  isLiquidGlassDocumentActive,
  type LiquidGlassButtonGroupAdapterProps,
  type LiquidGlassPopupHandle,
  type LiquidGlassRuntimeKit,
  type LiquidGlassTabBarItem,
  loadLiquidGlassExtendedKit,
  useInsideGlassFloatingSurface,
  useLiquidGlassExtendedRuntime,
  useLiquidGlassRuntime,
} from "./liquid-glass-bridge.js";

/** 空上下文兜底，确保所有 Hook 在液态玻璃模块加载前后均无条件执行。 */
const EMPTY_GLASS_POPUP_CONTEXT =
  React.createContext<LiquidGlassPopupHandle | null>(null);

/** 纵向玻璃分组阴影收敛，与上游 GlassButtonGroup(orientation="vertical") 保持一致。 */
const VERTICAL_GLASS_GROUP_OPTICS = Object.freeze({
  shadowOffset: 0.35,
  shadowSoftness: 0.35,
});

/** 当组件位于上游 GlassMenu / GlassDropdownMenu 触发器树内时，改挂 GlassPopupAnchor 由同一体液态玻璃直接生长出菜单。 */
function LiquidGlassGroupLayer({
  kit,
  orientation = "horizontal",
  swell = true,
  pull = true,
}: {
  kit: LiquidGlassRuntimeKit;
  orientation?: "horizontal" | "vertical";
  swell?: boolean;
  pull?: boolean;
}) {
  const popup = React.useContext(
    kit.GlassPopupContext ?? EMPTY_GLASS_POPUP_CONTEXT,
  );
  const GlassPopupAnchor = kit.GlassPopupAnchor;
  if (popup && GlassPopupAnchor) {
    return <GlassPopupAnchor popup={popup} />;
  }
  const GlassLayer = kit.GlassLayer;
  return (
    <GlassLayer
      surface="hybrid"
      swell={swell}
      pull={pull}
      {...(!swell ? { flash: 0.75 } : {})}
      {...(orientation === "vertical"
        ? { restHeight: 40, optics: VERTICAL_GLASS_GROUP_OPTICS }
        : {})}
    />
  );
}

/** 与上游 GlassTabs 轨道保持一致：按压光效留给滑块透镜，轨道本身关闭光标追踪与周围镜像扫描。 */
const GLASS_TRACK_OPTICS = Object.freeze({
  pointerLight: false,
  cursorLight: false,
  mirror: 0,
});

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
  /** 液态玻璃下悬停微胀与相邻融合（COHESION），默认启用。 */
  swell?: boolean;
  /** 液态玻璃下按压拖拽微拉，默认启用；包含内嵌滑块时可关闭避免手势冲突。 */
  pull?: boolean;
}

/**
 * macOS Liquid Glass 工具栏共享玻璃分组容器（对标 SwiftUI GlassEffectContainer）：
 * 将相邻操作按钮收束到同一枚 WebGL2 共享玻璃胶囊中，避免并排按钮各自创建独立 GPU 画布，
 * 同时保持紧凑大屏工具栏的视觉统一与相邻胶囊的液态融合。
 */
export function GlassGroup({
  className,
  orientation = "horizontal",
  swell,
  pull,
  children,
  ...props
}: GlassGroupProps) {
  // 纵向长条（h 远大于 48px）关闭悬停微胀，避免上游按 h * 0.08 计算时横向大幅膨胀。
  const resolvedSwell = swell ?? orientation === "horizontal";
  const resolvedPull = pull ?? orientation === "horizontal";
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
        {activeGlassKit ? (
          <LiquidGlassGroupLayer
            kit={activeGlassKit}
            orientation={orientation}
            swell={resolvedSwell}
            pull={resolvedPull}
          />
        ) : null}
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

/* ── 多主题工具栏按钮组（ButtonGroup，液态玻璃下委托上游原版 GlassButtonGroup） ── */
export type ButtonGroupSize = "sm" | "md" | "lg";
export type ButtonGroupOrientation = "horizontal" | "vertical";

export interface ButtonGroupProps
  extends Omit<React.ComponentProps<"div">, "children"> {
  children?: React.ReactNode;
  orientation?: ButtonGroupOrientation | undefined;
  size?: ButtonGroupSize | undefined;
  material?: "clear" | "tinted" | undefined;
  surface?: "liquid" | "frosted" | "hybrid" | undefined;
  tint?: number | undefined;
  disabled?: boolean | undefined;
  loop?: boolean | undefined;
  tempo?: "default" | "quick" | undefined;
  /** 当外层容器仅用于编排多个子菜单/独立玻璃胶囊（无直接子 ButtonGroup）时声明为聚类容器，避免外层套玻璃。 */
  clustered?: boolean | undefined;
}

interface ButtonGroupContextValue {
  size: ButtonGroupSize;
  orientation: ButtonGroupOrientation;
  liquidGlass: boolean;
}

const ButtonGroupContext = React.createContext<ButtonGroupContextValue>({
  size: "md",
  orientation: "horizontal",
  liquidGlass: false,
});

const ButtonGroupBarContext = React.createContext(false);

const BUTTON_GROUP_ITEM_FALLBACK_SIZE: Record<ButtonGroupSize, string> = {
  sm: "h-7 min-w-7 gap-1.5 px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
  md: "h-8 min-w-8 gap-1.5 px-3 text-sm [&_svg:not([class*='size-'])]:size-4",
  lg: "h-10 min-w-10 gap-2 px-4 text-sm [&_svg:not([class*='size-'])]:size-4",
};

function hasNestedButtonGroupChild(
  children: React.ReactNode,
  GlassButtonGroup?: React.ComponentType<LiquidGlassButtonGroupAdapterProps>,
): boolean {
  return React.Children.toArray(children).some(
    (child) =>
      React.isValidElement(child) &&
      (child.type === ButtonGroup ||
        (GlassButtonGroup !== undefined && child.type === GlassButtonGroup)),
  );
}

function toGlassButtonGroupProps(
  props: ButtonGroupProps,
): Omit<LiquidGlassButtonGroupAdapterProps, "children"> {
  const {
    children: _children,
    clustered: _clustered,
    orientation,
    size,
    material,
    surface,
    tint,
    disabled,
    loop,
    tempo,
    className,
    ...rest
  } = props;
  return {
    ...(orientation !== undefined ? { orientation } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(surface !== undefined ? { surface } : {}),
    ...(tint !== undefined ? { tint } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
    ...(loop !== undefined ? { loop } : {}),
    ...(tempo !== undefined ? { tempo } : {}),
    ...(className !== undefined ? { className } : {}),
    ...rest,
  };
}

/**
 * 将嵌套的 ButtonGroup 子元素物化为直接子 GlassButtonGroup，
 * 使上游 `child.type === GlassButtonGroup` 识别外层为无玻璃间距容器（Together and apart），
 * 并在每个子胶囊内部保留 GlassGroupContext 避免误嵌双层 WebGL2 玻璃。
 */
function renderGlassButtonGroupNode(
  props: ButtonGroupProps,
  GlassButtonGroup: React.ComponentType<LiquidGlassButtonGroupAdapterProps>,
  key?: React.Key | null,
): React.ReactElement {
  const orientation = props.orientation ?? "horizontal";
  const size = props.size ?? "md";
  const nestedDirect = hasNestedButtonGroupChild(
    props.children,
    GlassButtonGroup,
  );
  const groupProps = toGlassButtonGroupProps(props);

  if (nestedDirect) {
    const mappedChildren = React.Children.map(props.children, (child) => {
      if (
        React.isValidElement<ButtonGroupProps>(child) &&
        child.type === ButtonGroup
      ) {
        return renderGlassButtonGroupNode(
          child.props,
          GlassButtonGroup,
          child.key,
        );
      }
      return child;
    });
    return (
      <GlassButtonGroup key={key ?? undefined} {...groupProps}>
        {mappedChildren}
      </GlassButtonGroup>
    );
  }

  if (props.clustered) {
    const {
      orientation: _orientation,
      size: _size,
      material: _material,
      surface: _surface,
      tint: _tint,
      disabled: _disabled,
      loop: _loop,
      tempo,
      className,
      ...divRest
    } = groupProps;
    return (
      <div
        key={key ?? undefined}
        role="toolbar"
        data-slot="button-group"
        data-orientation={orientation}
        data-glass-tempo={tempo}
        className={cn(
          "inline-flex shrink-0 gap-2",
          orientation === "vertical"
            ? "flex-col items-stretch"
            : "items-center",
          className,
        )}
        {...divRest}
      >
        {props.children}
      </div>
    );
  }

  return (
    <GlassButtonGroup key={key ?? undefined} {...groupProps}>
      <GlassGroupContext.Provider value={{ active: true, orientation }}>
        <ButtonGroupContext.Provider
          value={{ size, orientation, liquidGlass: true }}
        >
          {props.children}
        </ButtonGroupContext.Provider>
      </GlassGroupContext.Provider>
    </GlassButtonGroup>
  );
}

/**
 * 全站多主题工具栏按钮组：
 * - 液态玻璃主题下完整委托上游原版 GlassButtonGroup（单透镜共享、悬停微胀、相邻胶囊 COHESION 融合、图标文字 reveal 展开与下拉菜单连体）；
 * - 其他主题渲染统一语义令牌的按钮组容器，支持嵌套聚类与横向/纵向排布。
 */
export function ButtonGroup(props: ButtonGroupProps) {
  const liquidGlass = useLiquidGlassRuntime();
  const inParentToolbar = React.useContext(ButtonGroupBarContext);
  const GlassButtonGroup = liquidGlass.active
    ? liquidGlass.kit?.GlassButtonGroup
    : undefined;

  if (GlassButtonGroup) {
    return renderGlassButtonGroupNode(props, GlassButtonGroup);
  }

  const {
    children,
    orientation = "horizontal",
    size = "md",
    material: _material,
    surface: _surface,
    tint: _tint,
    disabled,
    loop: _loop,
    tempo: _tempo,
    clustered = false,
    className,
    ...rest
  } = props;
  const vertical = orientation === "vertical";
  const isClusterContainer =
    clustered || hasNestedButtonGroupChild(children, undefined);

  if (isClusterContainer) {
    const clusterClasses = cn(
      "inline-flex shrink-0 gap-2",
      vertical ? "flex-col items-stretch" : "items-center",
      className,
    );
    return (
      <ButtonGroupBarContext.Provider value={true}>
        {inParentToolbar ? (
          <div
            role="group"
            data-slot="button-group"
            data-orientation={orientation}
            className={clusterClasses}
            {...rest}
          >
            {children}
          </div>
        ) : (
          <div
            role="toolbar"
            aria-orientation={orientation}
            data-slot="button-group"
            data-orientation={orientation}
            className={clusterClasses}
            {...rest}
          >
            {children}
          </div>
        )}
      </ButtonGroupBarContext.Provider>
    );
  }

  const groupClasses = cn(
    "inline-flex w-fit shrink-0 items-center",
    liquidGlass.active
      ? "relative isolate rounded-full border border-black/10 bg-white/60 p-0.5 text-neutral-900 shadow-sm backdrop-blur-md dark:border-white/15 dark:bg-white/10 dark:text-white"
      : "rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-card)] p-0.5 text-[var(--kf-fg)] shadow-[var(--kf-shadow-xs)]",
    vertical ? "flex-col items-stretch gap-0.5" : "gap-0.5",
    disabled && "pointer-events-none opacity-50",
    className,
  );

  return (
    <GlassGroupContext.Provider
      value={{ active: liquidGlass.active, orientation }}
    >
      <ButtonGroupBarContext.Provider value={true}>
        <ButtonGroupContext.Provider
          value={{ size, orientation, liquidGlass: false }}
        >
          {inParentToolbar ? (
            <div
              role="group"
              data-slot="button-group"
              data-orientation={orientation}
              data-glass-host={liquidGlass.active ? "" : undefined}
              data-disabled={disabled ? "" : undefined}
              className={groupClasses}
              {...rest}
            >
              {children}
            </div>
          ) : (
            <div
              role="toolbar"
              aria-orientation={orientation}
              data-slot="button-group"
              data-orientation={orientation}
              data-glass-host={liquidGlass.active ? "" : undefined}
              data-disabled={disabled ? "" : undefined}
              className={groupClasses}
              {...rest}
            >
              {children}
            </div>
          )}
        </ButtonGroupContext.Provider>
      </ButtonGroupBarContext.Provider>
    </GlassGroupContext.Provider>
  );
}

export interface ButtonGroupItemProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children?: React.ReactNode;
  asChild?: boolean | undefined;
  /** 图标项悬停或键盘聚焦时展开的说明文字（液态玻璃下驱动上游 GlassReveal + followGlass，非玻璃主题用作无障碍名称与提示）。 */
  reveal?: string | undefined;
}

export function ButtonGroupItem({
  children,
  asChild = false,
  reveal,
  className,
  type = "button",
  ...rest
}: ButtonGroupItemProps) {
  const { size, liquidGlass: inGlassButtonGroup } =
    React.useContext(ButtonGroupContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassButtonGroupItem =
    inGlassButtonGroup && liquidGlass.active
      ? liquidGlass.kit?.GlassButtonGroupItem
      : undefined;

  if (GlassButtonGroupItem) {
    return (
      <GlassButtonGroupItem
        asChild={asChild}
        {...(reveal !== undefined ? { reveal } : {})}
        {...(className !== undefined ? { className } : {})}
        type={type}
        {...rest}
      >
        {children}
      </GlassButtonGroupItem>
    );
  }

  const classes = cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-[calc(var(--kf-radius-md)-2px)] font-medium whitespace-nowrap text-[var(--kf-fg)] transition-[background-color,color] duration-[var(--kf-duration-fast)] outline-none select-none hover:bg-[var(--kf-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--kf-focus-ring)] disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-[var(--kf-selected)] aria-pressed:text-[var(--kf-primary)] [&_svg]:pointer-events-none [&_svg]:shrink-0",
    BUTTON_GROUP_ITEM_FALLBACK_SIZE[size],
    className,
  );
  const resolvedAriaLabel = rest["aria-label"] ?? reveal;
  const resolvedTitle = rest.title ?? reveal;

  if (asChild) {
    return (
      <Slot.Root
        data-slot="button-group-item"
        className={classes}
        {...(resolvedAriaLabel !== undefined
          ? { "aria-label": resolvedAriaLabel }
          : {})}
        {...(resolvedTitle !== undefined ? { title: resolvedTitle } : {})}
        {...rest}
      >
        {children}
      </Slot.Root>
    );
  }

  const showRevealText =
    Boolean(reveal) &&
    typeof className === "string" &&
    className.includes("[--glass-open:1]");

  return (
    <button
      type={type}
      data-slot="button-group-item"
      className={classes}
      {...(resolvedAriaLabel !== undefined
        ? { "aria-label": resolvedAriaLabel }
        : {})}
      {...(resolvedTitle !== undefined ? { title: resolvedTitle } : {})}
      {...rest}
    >
      {children}
      {showRevealText ? <span>{reveal}</span> : null}
    </button>
  );
}

export function ButtonGroupSeparator({
  className,
  orientation: orientationProp,
  ...props
}: React.ComponentProps<"span"> & {
  orientation?: ButtonGroupOrientation | undefined;
}) {
  const { orientation, liquidGlass: inGlassButtonGroup } =
    React.useContext(ButtonGroupContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassButtonGroupSeparator =
    inGlassButtonGroup && liquidGlass.active
      ? liquidGlass.kit?.GlassButtonGroupSeparator
      : undefined;

  if (GlassButtonGroupSeparator) {
    return (
      <GlassButtonGroupSeparator
        {...(className !== undefined ? { className } : {})}
      />
    );
  }

  const resolvedOrientation =
    orientationProp ?? (orientation === "vertical" ? "horizontal" : "vertical");

  return (
    <span
      role="separator"
      aria-orientation={resolvedOrientation}
      data-slot="button-group-separator"
      className={cn(
        "shrink-0 bg-[var(--kf-border)]",
        resolvedOrientation === "horizontal"
          ? "mx-1 my-0.5 h-px w-auto self-stretch"
          : "mx-0.5 h-4 w-px",
        className,
      )}
      {...props}
    />
  );
}

export function ButtonGroupText({
  children,
  asChild = false,
  className,
  ...rest
}: React.ComponentProps<"span"> & {
  asChild?: boolean | undefined;
}) {
  const { size, liquidGlass: inGlassButtonGroup } =
    React.useContext(ButtonGroupContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassButtonGroupText =
    inGlassButtonGroup && liquidGlass.active && !asChild
      ? liquidGlass.kit?.GlassButtonGroupText
      : undefined;

  if (GlassButtonGroupText) {
    return (
      <GlassButtonGroupText
        {...(className !== undefined ? { className } : {})}
        {...rest}
      >
        {children}
      </GlassButtonGroupText>
    );
  }

  const classes = cn(
    "inline-flex shrink-0 items-center justify-center font-medium text-[var(--kf-fg-muted)] [&_svg]:pointer-events-none [&_svg]:shrink-0",
    BUTTON_GROUP_ITEM_FALLBACK_SIZE[size],
    className,
  );

  if (asChild) {
    return (
      <Slot.Root data-slot="button-group-text" className={classes} {...rest}>
        {children}
      </Slot.Root>
    );
  }

  return (
    <span data-slot="button-group-text" className={classes} {...rest}>
      {children}
    </span>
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
  const inPopupTriggerSlot = React.useContext(GlassPopupTriggerSlotContext);
  const activeGlassPopup = React.useContext(
    liquidGlass.kit?.GlassPopupContext ?? EMPTY_GLASS_POPUP_CONTEXT,
  );
  const GlassPopupAnchor = liquidGlass.kit?.GlassPopupAnchor;
  const isGlassPopupAnchor = Boolean(
    liquidGlass.active &&
      !asChild &&
      !inGlassGroup &&
      inPopupTriggerSlot &&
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
  const insideGlassSurface = useInsideGlassFloatingSurface();
  const useGlassLens = liquidGlass.active && !insideGlassSurface;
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
        liquidGlass.active &&
          insideGlassSurface &&
          "rounded-full border-current/10 bg-current/8 p-0.5",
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

/* ── 异步动作按钮（ActionButton） ── */
export interface ActionButtonProps {
  children: React.ReactNode;
  onAction: () => unknown;
  onActionError?: ((error: unknown) => void) | undefined;
  pendingLabel?: React.ReactNode | undefined;
  successLabel?: React.ReactNode | undefined;
  errorLabel?: React.ReactNode | undefined;
  resetAfter?: number | undefined;
  resetKey?: unknown;
  variant?: "default" | "outline" | undefined;
  size?: "sm" | "md" | "lg" | undefined;
  sweep?:
    | boolean
    | {
        change?: (() => unknown) | undefined;
        from?: "top" | "bottom" | "left" | "right" | "center" | undefined;
        colors?: readonly string[] | null | undefined;
      }
    | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  "aria-label"?: string | undefined;
  "data-testid"?: string | undefined;
}

/** 异步确认动作按钮：液态玻璃模式下委托上游原版 GlassActionButton 水滴融合动效，其他主题渲染带加载与完成反馈的标准按钮。 */
export function ActionButton({
  children,
  onAction,
  onActionError,
  pendingLabel,
  successLabel,
  errorLabel,
  resetAfter,
  resetKey,
  variant = "default",
  size = "md",
  sweep,
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: ActionButtonProps) {
  const extended = useLiquidGlassExtendedRuntime(true);
  const GlassActionButton = extended.active
    ? extended.kit?.GlassActionButton
    : undefined;
  const [status, setStatus] = React.useState<
    "idle" | "pending" | "success" | "error"
  >("idle");
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const prevResetKeyRef = React.useRef(resetKey);

  React.useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      setStatus("idle");
    }
  }, [resetKey]);

  React.useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    [],
  );

  if (GlassActionButton) {
    const normalizedSweep =
      typeof sweep === "object" && sweep !== null
        ? {
            ...(sweep.change !== undefined ? { change: sweep.change } : {}),
            ...(sweep.from !== undefined ? { from: sweep.from } : {}),
            ...(sweep.colors !== undefined ? { colors: sweep.colors } : {}),
          }
        : sweep;
    return (
      <GlassActionButton
        material={variant === "default" ? "tinted" : "clear"}
        size={size}
        onAction={onAction}
        {...(onActionError !== undefined ? { onActionError } : {})}
        {...(pendingLabel !== undefined ? { pendingLabel } : {})}
        {...(successLabel !== undefined ? { successLabel } : {})}
        {...(errorLabel !== undefined ? { errorLabel } : {})}
        {...(resetAfter !== undefined ? { resetAfter } : {})}
        {...(resetKey !== undefined ? { resetKey } : {})}
        {...(normalizedSweep !== undefined ? { sweep: normalizedSweep } : {})}
        disabled={disabled}
        className={cn(
          variant === "default" &&
            "bg-[var(--kf-primary)] text-[var(--kf-primary-fg)]",
          className,
        )}
        {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
        {...(testId !== undefined ? { "data-testid": testId } : {})}
      >
        {children}
      </GlassActionButton>
    );
  }

  const buttonSize = size === "md" ? "default" : size;
  const handleClick = async () => {
    if (disabled || status === "pending") return;
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    setStatus("pending");
    try {
      await onAction();
      if (typeof sweep === "object" && sweep?.change) {
        await sweep.change();
      }
      setStatus("success");
      if (resetAfter && resetAfter > 0) {
        resetTimerRef.current = setTimeout(() => setStatus("idle"), resetAfter);
      }
    } catch (error) {
      setStatus("error");
      onActionError?.(error);
    }
  };

  return (
    <Button
      type="button"
      variant={variant}
      size={buttonSize}
      disabled={disabled || status === "pending"}
      aria-busy={status === "pending" || undefined}
      {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
      {...(testId !== undefined ? { "data-testid": testId } : {})}
      data-slot="action-button"
      data-action-state={status}
      onClick={() => void handleClick()}
      className={className}
    >
      {status === "pending" ? (
        <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
      ) : status === "success" ? (
        <CheckIcon aria-hidden="true" className="size-3.5" />
      ) : null}
      <span>
        {status === "pending"
          ? (pendingLabel ?? children)
          : status === "success"
            ? (successLabel ?? children)
            : status === "error"
              ? (errorLabel ?? children)
              : children}
      </span>
    </Button>
  );
}

/* ── 滑动确认（SlideToConfirm） ── */
export interface SlideToConfirmProps {
  children: string;
  onConfirm: () => unknown;
  onConfirmError?: ((error: unknown) => void) | undefined;
  pendingLabel?: string | undefined;
  successLabel?: string | undefined;
  errorLabel?: string | undefined;
  resetAfter?: number | undefined;
  size?: "sm" | "md" | "lg" | undefined;
  fillClassName?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  "data-testid"?: string | undefined;
}

/** 重要操作滑动确认轨道：液态玻璃模式下委托上游原版 GlassSlideToConfirm，其他主题提供键盘与指针均可用的轨道滑块确认。 */
export function SlideToConfirm({
  children,
  onConfirm,
  onConfirmError,
  pendingLabel = "处理中…",
  successLabel = "已完成",
  errorLabel,
  resetAfter,
  size = "md",
  fillClassName,
  disabled = false,
  className,
  "data-testid": testId,
}: SlideToConfirmProps) {
  const extended = useLiquidGlassExtendedRuntime(true);
  const GlassSlideToConfirm = extended.active
    ? extended.kit?.GlassSlideToConfirm
    : undefined;
  const [progress, setProgress] = React.useState(0);
  const [status, setStatus] = React.useState<
    "idle" | "pending" | "success" | "error"
  >("idle");
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  React.useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    [],
  );

  if (GlassSlideToConfirm) {
    return (
      <div data-slot="slide-to-confirm" data-testid={testId} className="w-full">
        <GlassSlideToConfirm
          onConfirm={onConfirm}
          {...(onConfirmError !== undefined ? { onConfirmError } : {})}
          pendingLabel={pendingLabel}
          successLabel={successLabel}
          {...(errorLabel !== undefined ? { errorLabel } : {})}
          {...(resetAfter !== undefined ? { resetAfter } : {})}
          size={size}
          {...(fillClassName !== undefined ? { fillClassName } : {})}
          disabled={disabled}
          {...(className !== undefined ? { className } : {})}
        >
          {children}
        </GlassSlideToConfirm>
      </div>
    );
  }

  const triggerConfirm = async () => {
    if (disabled || status === "pending" || status === "success") return;
    setStatus("pending");
    try {
      await onConfirm();
      setStatus("success");
      setProgress(100);
      if (resetAfter && resetAfter > 0) {
        resetTimerRef.current = setTimeout(() => {
          setStatus("idle");
          setProgress(0);
        }, resetAfter);
      }
    } catch (error) {
      setStatus("error");
      setProgress(0);
      onConfirmError?.(error);
    }
  };

  const heightClass = size === "sm" ? "h-9" : size === "lg" ? "h-12" : "h-10";
  const labelText =
    status === "pending"
      ? pendingLabel
      : status === "success"
        ? successLabel
        : status === "error"
          ? (errorLabel ?? children)
          : children;

  return (
    <div
      data-slot="slide-to-confirm"
      data-state={status}
      data-testid={testId}
      className={cn(
        "relative flex w-full items-center overflow-hidden rounded-full border border-[var(--kf-border-strong)] bg-[var(--kf-bg-alt)] select-none",
        heightClass,
        disabled && "opacity-50",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 bg-[var(--kf-primary)]/18 transition-[width] duration-100",
          status === "success" && "bg-[var(--kf-primary)]",
          fillClassName,
        )}
        style={{ width: `${progress}%` }}
      />
      <span
        className={cn(
          "pointer-events-none relative z-10 flex w-full items-center justify-center gap-1.5 px-10 text-xs font-medium",
          status === "success"
            ? "text-[var(--kf-primary-fg)]"
            : "text-[var(--kf-fg)]",
        )}
      >
        {status === "pending" ? (
          <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
        ) : status === "success" ? (
          <CheckIcon aria-hidden="true" className="size-3.5" />
        ) : (
          <ChevronRightIcon
            aria-hidden="true"
            className="size-3.5 opacity-60"
          />
        )}
        <span className="truncate">{labelText}</span>
      </span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={progress}
        aria-label={children}
        disabled={disabled || status === "pending" || status === "success"}
        onChange={(event) => {
          const next = Number(event.target.value);
          setProgress(next);
          if (next >= 90) {
            void triggerConfirm();
          }
        }}
        onPointerUp={() => {
          if (progress < 90 && status !== "success") setProgress(0);
        }}
        onBlur={() => {
          if (progress < 90 && status !== "success") setProgress(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && status !== "success") {
            setProgress(0);
          }
        }}
        className="absolute inset-0 z-20 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
    </div>
  );
}

/* ── 悬浮分区标签栏（TabBar） ── */
export type TabBarItem<T extends string = string> = LiquidGlassTabBarItem<T>;

export interface TabBarProps<T extends string = string> {
  items: readonly TabBarItem<T>[];
  value?: T | undefined;
  defaultValue?: T | undefined;
  onValueChange?: ((value: T) => void) | undefined;
  "aria-label": string;
  lens?: "frosted" | "liquid" | undefined;
  className?: string | undefined;
  children?: React.ReactNode;
}

const TabBarValueContext = React.createContext<{
  value: string | undefined;
  glass: boolean;
}>({ value: undefined, glass: false });

/** 图标与短标签组合分区栏：液态玻璃模式下委托上游原版 GlassTabBar（v4.0.2），其他主题渲染令牌化分段分区栏。 */
export function TabBar<T extends string = string>({
  items,
  value,
  defaultValue,
  onValueChange,
  "aria-label": ariaLabel,
  lens = "frosted",
  className,
  children,
}: TabBarProps<T>) {
  const extended = useLiquidGlassExtendedRuntime(true);
  const [uncontrolled, setUncontrolled] = React.useState<T | undefined>(
    defaultValue ?? items[0]?.value,
  );
  const current = value !== undefined ? value : uncontrolled;
  const handleSelect = React.useCallback(
    (next: string) => {
      if (value === undefined) setUncontrolled(next as T);
      onValueChange?.(next as T);
    },
    [onValueChange, value],
  );

  const GlassTabBar = extended.active ? extended.kit?.GlassTabBar : undefined;

  if (GlassTabBar) {
    return (
      <TabBarValueContext.Provider value={{ value: current, glass: true }}>
        <GlassTabBar
          items={items}
          {...(current !== undefined ? { value: current } : {})}
          onValueChange={handleSelect}
          aria-label={ariaLabel}
          lens={lens}
          {...(className !== undefined ? { className } : {})}
        >
          {children}
        </GlassTabBar>
      </TabBarValueContext.Provider>
    );
  }

  return (
    <TabBarValueContext.Provider value={{ value: current, glass: false }}>
      <div data-slot="tab-bar" className={cn("flex flex-col gap-3", className)}>
        {children}
        <div
          role="tablist"
          aria-label={ariaLabel}
          className="inline-flex w-fit items-center gap-1 rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-1"
        >
          {items.map((item) => {
            const active = item.value === current;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={item.disabled}
                onClick={() => handleSelect(item.value)}
                className={cn(
                  "flex min-w-16 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[var(--kf-radius-md)] px-3 py-1.5 text-[11px] font-medium transition-[background-color,color] duration-[var(--kf-duration-fast)] select-none disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4",
                  active
                    ? "bg-[var(--kf-card)] text-[var(--kf-fg)] shadow-[var(--kf-shadow-xs)]"
                    : "text-[var(--kf-fg-muted)] hover:text-[var(--kf-fg)]",
                )}
              >
                <span aria-hidden="true">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </TabBarValueContext.Provider>
  );
}

export function TabBarPanel({
  value,
  className,
  children,
}: {
  value: string;
  className?: string | undefined;
  children?: React.ReactNode;
}) {
  const ctx = React.useContext(TabBarValueContext);
  const extended = useLiquidGlassExtendedRuntime(ctx.glass);
  const GlassTabBarPanel =
    ctx.glass && extended.active ? extended.kit?.GlassTabBarPanel : undefined;

  if (GlassTabBarPanel) {
    return (
      <GlassTabBarPanel
        value={value}
        {...(className !== undefined ? { className } : {})}
      >
        {children}
      </GlassTabBarPanel>
    );
  }

  if (ctx.value !== value) return null;
  return (
    <div role="tabpanel" data-slot="tab-bar-panel" className={className}>
      {children}
    </div>
  );
}

/* ── 全屏切换光带过渡（triggerPageSweep） ── */
/** 在液态玻璃模式下调用上游原版 sweepPage 播放页面光带切换；非玻璃主题或降动效环境下直接执行变更。 */
export async function triggerPageSweep(options: {
  change: () => unknown;
  work?: (() => unknown) | undefined;
  fromElement?: Element | null | undefined;
  from?: "top" | "bottom" | "left" | "right" | "center" | undefined;
  colors?: readonly string[] | null | undefined;
}): Promise<void> {
  let workPromise: Promise<unknown> | undefined;
  if (isLiquidGlassDocumentActive() && typeof window !== "undefined") {
    const kit = await loadLiquidGlassExtendedKit();
    if (kit?.sweepPage) {
      const side = options.from ?? "top";
      const fallbackAt =
        side === "bottom"
          ? { x: window.innerWidth / 2, y: window.innerHeight }
          : side === "left"
            ? { x: 0, y: window.innerHeight / 2 }
            : side === "right"
              ? { x: window.innerWidth, y: window.innerHeight / 2 }
              : side === "center"
                ? { x: window.innerWidth / 2, y: window.innerHeight / 2 }
                : { x: window.innerWidth / 2, y: 0 };
      const origin =
        options.fromElement && kit.sweepFrom
          ? kit.sweepFrom(options.fromElement, side)
          : { at: fallbackAt, from: side };
      workPromise = Promise.resolve(options.work?.());
      const played = kit.sweepPage({
        ...origin,
        work: workPromise,
        ...(options.colors !== undefined ? { colors: options.colors } : {}),
        change: options.change,
      });
      if (played) return;
    }
  }
  await (workPromise ?? options.work?.());
  await options.change();
}
