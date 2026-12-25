"use client";

import { cva, type VariantProps } from "class-variance-authority";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  Accordion as AccordionPrimitive,
  DropdownMenu as DropdownMenuPrimitive,
  Select as SelectPrimitive,
  Tabs as TabsPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { useInGlassGroup } from "./actions.js";
import {
  GlassFloatingSurfaceContext,
  GlassPopupTriggerSlotContext,
  type LiquidGlassPopupHandle,
  type LiquidGlassSearchItem,
  type LiquidGlassSearchLayer,
  type LiquidGlassSelectOption,
  useInsideGlassFloatingSurface,
  useLiquidGlassExtendedRuntime,
  useLiquidGlassRuntime,
} from "./liquid-glass-bridge.js";

const EMPTY_GLASS_POPUP_CONTEXT =
  React.createContext<LiquidGlassPopupHandle | null>(null);

/** 与上游 GlassTabs 轨道保持一致：按压光效留给滑块透镜，轨道本身不抢镜。 */
const GLASS_TRACK_OPTICS = Object.freeze({
  pointerLight: false,
  cursorLight: false,
  mirror: 0,
});

interface TabsValueContextValue {
  value: string | null;
  orientation: "horizontal" | "vertical";
}

const TabsValueContext = React.createContext<TabsValueContextValue>({
  value: null,
  orientation: "horizontal",
});

const TabsListGlassContext = React.createContext(false);

/* ── 标签页（Tabs） ── */
export function Tabs({
  className,
  orientation = "horizontal",
  value,
  defaultValue,
  onValueChange,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState<
    string | undefined
  >(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;

  const handleValueChange = React.useCallback(
    (next: string) => {
      if (value === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
    },
    [onValueChange, value],
  );

  const ctxValue = React.useMemo<TabsValueContextValue>(
    () => ({ value: currentValue ?? null, orientation }),
    [currentValue, orientation],
  );

  return (
    <TabsValueContext.Provider value={ctxValue}>
      <TabsPrimitive.Root
        data-slot="tabs"
        data-orientation={orientation}
        orientation={orientation}
        {...(value !== undefined ? { value } : {})}
        {...(defaultValue !== undefined ? { defaultValue } : {})}
        onValueChange={handleValueChange}
        className={cn(
          "group/tabs flex flex-col gap-3 data-[orientation=vertical]:flex-row",
          className,
        )}
        {...props}
      />
    </TabsValueContext.Provider>
  );
}

export const tabsListVariants = cva(
  "group/tabs-list inline-flex items-center gap-1 group-data-[orientation=vertical]/tabs:flex-col",
  {
    variants: {
      variant: {
        segmented:
          "w-fit rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-0.5",
        default:
          "w-fit rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-0.5",
        underline: "border-b border-[var(--kf-border)]",
        line: "gap-1 rounded-none border-b border-[var(--kf-border)] bg-transparent",
      },
    },
    defaultVariants: {
      variant: "segmented",
    },
  },
);

const NON_PILL_OR_CLIPPING_TABS_RE =
  /\b(?:bg-transparent|rounded-none|overflow-(?:hidden|clip))\b/;

export function TabsList({
  className,
  variant = "segmented",
  disableGlass = false,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants> & {
    disableGlass?: boolean;
  }) {
  const liquidGlass = useLiquidGlassRuntime();
  const { value, orientation } = React.useContext(TabsValueContext);
  const isPillTrack = variant === "segmented" || variant === "default";
  const isPlainOrClippingList =
    typeof className === "string" &&
    NON_PILL_OR_CLIPPING_TABS_RE.test(className);
  const useGlassLens =
    liquidGlass.active &&
    isPillTrack &&
    !props.asChild &&
    !disableGlass &&
    !isPlainOrClippingList;
  const GlassLayer = useGlassLens ? liquidGlass.kit?.GlassLayer : undefined;
  const GlassLens = useGlassLens ? liquidGlass.kit?.GlassLens : undefined;

  return (
    <TabsListGlassContext.Provider value={useGlassLens}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={variant}
        data-glass-host={useGlassLens ? "" : undefined}
        className={cn(
          tabsListVariants({ variant }),
          useGlassLens &&
            "relative isolate rounded-full border-transparent bg-white/70 p-1 backdrop-blur-md dark:bg-neutral-800/70",
          className,
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="hybrid"
            swell={false}
            optics={GLASS_TRACK_OPTICS}
          />
        ) : null}
        {GlassLens ? (
          <GlassLens value={value} orientation={orientation} surface="hybrid" />
        ) : null}
        {children}
      </TabsPrimitive.List>
    </TabsListGlassContext.Provider>
  );
}

export function TabsTrigger({
  className,
  children,
  value,
  asChild,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const inGlassList = React.useContext(TabsListGlassContext);
  const { value: activeValue } = React.useContext(TabsValueContext);
  const decorateGlass = inGlassList && !asChild;
  const isActive = decorateGlass && activeValue === value;

  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      value={value}
      {...(asChild !== undefined ? { asChild } : {})}
      className={cn(
        "relative inline-flex min-h-[var(--kf-control-h-sm)] cursor-pointer items-center justify-center gap-1.5 rounded-[var(--kf-radius-sm)] px-3 text-xs font-medium text-[var(--kf-fg-muted)] whitespace-nowrap transition-[background-color,color] duration-[var(--kf-duration-fast)] select-none hover:text-[var(--kf-fg)] data-[state=active]:bg-[var(--kf-card)] data-[state=active]:text-[var(--kf-fg)] data-[state=active]:shadow-[var(--kf-shadow-xs)] group-data-[variant=line]/tabs-list:rounded-none group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent group-data-[variant=line]/tabs-list:data-[state=active]:shadow-none group-data-[variant=underline]/tabs-list:rounded-none group-data-[variant=underline]/tabs-list:data-[state=active]:bg-transparent group-data-[variant=underline]/tabs-list:data-[state=active]:shadow-none after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-[var(--kf-primary)] after:opacity-0 after:transition-opacity group-data-[variant=line]/tabs-list:data-[state=active]:after:opacity-100 group-data-[variant=underline]/tabs-list:data-[state=active]:after:opacity-100 disabled:pointer-events-none disabled:opacity-50",
        decorateGlass &&
          "rounded-full data-[state=active]:bg-transparent data-[state=active]:shadow-none [[data-glass-moving]_&]:transition-none",
        className,
      )}
      {...props}
    >
      {decorateGlass ? (
        <>
          {isActive ? (
            <span
              aria-hidden="true"
              data-glass-highlight=""
              className="pointer-events-none absolute inset-0 rounded-full bg-black/[0.075] dark:bg-black/[0.34] [[data-glass-moving]_&]:opacity-0"
            />
          ) : null}
          <span className="relative z-20 inline-flex items-center gap-[inherit]">
            {children}
          </span>
        </>
      ) : (
        children
      )}
    </TabsPrimitive.Trigger>
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("min-w-0", className)}
      {...props}
    />
  );
}

/* ── 下拉选择（Select） ── */
const EMPTY_SELECT_VALUE = "__kfw_select_empty__";

export type SelectItemOption = { value: string; label: string };

interface SelectContextValue {
  items: readonly SelectItemOption[] | undefined;
  currentValue: string | undefined;
}

const SelectContext = React.createContext<SelectContextValue>({
  items: undefined,
  currentValue: undefined,
});

function encodeSelectValue(
  value: string | undefined,
  hasEmptyOption: boolean,
): string | undefined {
  if (value === undefined) return undefined;
  return value === "" && hasEmptyOption ? EMPTY_SELECT_VALUE : value;
}

function decodeSelectValue(value: string): string {
  return value === EMPTY_SELECT_VALUE ? "" : value;
}

function hasEmptySelectOption(
  children: React.ReactNode,
  items?: readonly SelectItemOption[],
): boolean {
  if (items?.some((item) => item.value === "")) return true;
  let found = false;
  const walk = (node: React.ReactNode): void => {
    if (
      found ||
      node === null ||
      node === undefined ||
      typeof node === "boolean"
    ) {
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (
      React.isValidElement<{ value?: unknown; children?: React.ReactNode }>(
        node,
      )
    ) {
      if (
        (node.type === SelectItem || node.type === SelectPrimitive.Item) &&
        node.props.value === ""
      ) {
        found = true;
        return;
      }
      if (node.props.children !== undefined) {
        walk(node.props.children);
      }
    }
  };
  walk(children);
  return found;
}

export type SelectProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Root>,
  "value" | "defaultValue" | "onValueChange"
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  items?: readonly SelectItemOption[];
  "aria-label"?: string;
};

export function Select({
  value,
  defaultValue,
  onValueChange,
  items,
  children,
  "aria-label": _ariaLabel,
  ...props
}: SelectProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState<
    string | undefined
  >(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;

  const handleValueChange = React.useCallback(
    (next: string) => {
      const decoded = decodeSelectValue(next);
      if (value === undefined) setUncontrolledValue(decoded);
      onValueChange?.(decoded);
    },
    [onValueChange, value],
  );

  // 仅在选项列表确实包含空字符串项时才编码为哨兵值，
  // 避免受控空值在无空项场景下吞掉 Radix SelectValue 的 placeholder。
  const hasEmptyOption = hasEmptySelectOption(children, items);
  const encodedValue = encodeSelectValue(value, hasEmptyOption);
  const encodedDefault = encodeSelectValue(defaultValue, hasEmptyOption);
  const contextValue = React.useMemo(
    () => ({ items, currentValue }),
    [items, currentValue],
  );

  return (
    <SelectContext.Provider value={contextValue}>
      <SelectPrimitive.Root
        data-slot="select"
        {...(encodedValue !== undefined ? { value: encodedValue } : {})}
        {...(encodedDefault !== undefined
          ? { defaultValue: encodedDefault }
          : {})}
        onValueChange={handleValueChange}
        {...props}
      >
        {children}
      </SelectPrimitive.Root>
    </SelectContext.Provider>
  );
}

export function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("flex flex-col gap-0.5 scroll-my-1 p-1", className)}
      {...props}
    />
  );
}

export const selectTriggerVariants = cva(
  "box-border flex cursor-pointer items-center justify-between gap-2 border leading-none whitespace-nowrap outline-none transition-[border-color,background-color] duration-[var(--kf-duration-fast)] disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-[var(--kf-fg-subtle)] focus-visible:border-[var(--kf-focus-ring)] data-[state=open]:border-[var(--kf-focus-ring)] [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        input:
          "border-[var(--kf-input-border)] bg-[var(--kf-input)] text-[var(--kf-fg)] hover:border-[var(--kf-border-strong)]",
        default:
          "border-transparent bg-[var(--kf-primary)] text-[var(--kf-primary-fg)] hover:bg-[var(--kf-primary-hover)]",
        outline:
          "border-[var(--kf-border-strong)] bg-[var(--kf-card)] text-[var(--kf-fg)] hover:bg-[var(--kf-surface-hover)]",
        secondary:
          "border-transparent bg-[var(--kf-bg-alt)] text-[var(--kf-fg)] hover:bg-[var(--kf-surface-hover)]",
        ghost:
          "border-transparent bg-transparent text-[var(--kf-fg)] hover:bg-[var(--kf-surface-hover)]",
        destructive:
          "border-[color-mix(in_oklab,var(--kf-destructive)_35%,transparent)] bg-[var(--kf-destructive-surface)] text-[var(--kf-destructive)] hover:bg-[var(--kf-destructive)] hover:text-[var(--kf-destructive-fg)]",
      },
      size: {
        xs: "h-[var(--kf-control-h-xs)] rounded-[var(--kf-radius-xs)] pr-1.5 pl-2 text-xs [&_svg:not([class*='size-'])]:size-2.5",
        sm: "h-[var(--kf-control-h-sm)] rounded-[var(--kf-radius-sm)] pr-2 pl-2.5 text-xs [&_svg:not([class*='size-'])]:size-3",
        default:
          "h-[var(--kf-control-h-md)] rounded-[var(--kf-radius-md)] px-3 text-sm [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-[var(--kf-control-h-lg)] rounded-[var(--kf-radius-md)] pr-2.5 pl-3.5 text-sm [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: {
      variant: "input",
      size: "default",
    },
  },
);

const SELECT_GLASS_SKIP_CLASS_RE =
  /\b(?:bg-transparent|border-0|border-none|overflow-(?:hidden|clip))\b/;

export function SelectTrigger({
  className,
  variant = "input",
  size = "default",
  children,
  hideChevron = false,
  chevronClassName,
  indicator,
  asChild,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> &
  VariantProps<typeof selectTriggerVariants> & {
    hideChevron?: boolean;
    chevronClassName?: string;
    indicator?: React.ReactNode;
  }) {
  const liquidGlass = useLiquidGlassRuntime();
  const insideGlassSurface = useInsideGlassFloatingSurface();
  const blocksGlass =
    insideGlassSurface ||
    (typeof className === "string" &&
      SELECT_GLASS_SKIP_CLASS_RE.test(className));
  const enableGlass =
    liquidGlass.active && variant !== "ghost" && !asChild && !blocksGlass;
  const GlassLayer = enableGlass ? liquidGlass.kit?.GlassLayer : undefined;

  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-variant={variant}
      data-size={size}
      data-glass-host={enableGlass ? "" : undefined}
      {...(asChild !== undefined ? { asChild } : {})}
      className={cn(
        selectTriggerVariants({ variant, size }),
        enableGlass && "relative isolate overflow-visible",
        liquidGlass.active &&
          insideGlassSurface &&
          variant !== "ghost" &&
          "border-current/15 bg-current/6 hover:bg-current/10",
        className,
      )}
      {...props}
    >
      {GlassLayer ? (
        <GlassLayer
          surface="hybrid"
          material={variant === "default" ? "tinted" : "clear"}
          swell={!props.disabled}
          pull={!props.disabled}
        />
      ) : null}
      {children}
      {hideChevron ? null : (
        <SelectPrimitive.Icon asChild>
          {indicator ? (
            indicator
          ) : (
            <span aria-hidden="true" className={chevronClassName}>
              <ChevronDownIcon className="size-3.5 text-[var(--kf-fg-muted)]" />
            </span>
          )}
        </SelectPrimitive.Icon>
      )}
    </SelectPrimitive.Trigger>
  );
}

export function SelectValue({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value> & {
  className?: string;
}) {
  const { items, currentValue } = React.useContext(SelectContext);
  const resolvedLabel =
    children !== undefined
      ? children
      : items && currentValue !== undefined
        ? items.find((item) => item.value === currentValue)?.label
        : undefined;

  return (
    <span data-slot="select-value" className={className}>
      <SelectPrimitive.Value {...props}>{resolvedLabel}</SelectPrimitive.Value>
    </span>
  );
}

export function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn(
        "z-10 flex shrink-0 cursor-default items-center justify-center py-1 text-[var(--kf-fg-muted)] [&_svg:not([class*='size-'])]:size-3.5",
        liquidGlassActive ? "bg-transparent" : "bg-[var(--kf-popover)]",
        className,
      )}
      {...props}
    >
      <ChevronUpIcon aria-hidden="true" />
    </SelectPrimitive.ScrollUpButton>
  );
}

export function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn(
        "z-10 flex shrink-0 cursor-default items-center justify-center py-1 text-[var(--kf-fg-muted)] [&_svg:not([class*='size-'])]:size-3.5",
        liquidGlassActive ? "bg-transparent" : "bg-[var(--kf-popover)]",
        className,
      )}
      {...props}
    >
      <ChevronDownIcon aria-hidden="true" />
    </SelectPrimitive.ScrollDownButton>
  );
}

export function SelectContent({
  className,
  children,
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  position = "popper",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassCard = liquidGlass.active ? liquidGlass.kit?.GlassCard : undefined;
  const surfaceCard = liquidGlass.active
    ? liquidGlass.kit?.SURFACE_CARD
    : undefined;
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  const viewport = (
    <>
      <SelectScrollUpButton />
      <SelectPrimitive.Viewport
        data-position={position}
        className={cn(
          "flex min-w-0 flex-col gap-0.5 data-[position=popper]:w-full",
          liquidGlass.active && "min-h-0 flex-1 overflow-y-auto",
        )}
      >
        {liquidGlass.active ? (
          <GlassFloatingSurfaceContext.Provider value={true}>
            {children}
          </GlassFloatingSurfaceContext.Provider>
        ) : (
          children
        )}
      </SelectPrimitive.Viewport>
      <SelectScrollDownButton />
    </>
  );

  if (liquidGlass.active && GlassCard && surfaceCard) {
    return (
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          asChild
          data-slot="select-content"
          data-align-trigger={position === "item-aligned"}
          position={position}
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={sideOffset}
          {...props}
        >
          <GlassCard
            {...surfaceCard}
            className={cn(
              "group/glass relative z-[60] flex max-h-(--radix-select-content-available-height) max-w-[calc(100vw-1rem)] min-w-[calc(var(--radix-select-trigger-width)+0.5rem)] origin-(--radix-select-content-transform-origin) flex-col rounded-3xl p-1.5 text-sm text-neutral-900 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 [app-region:no-drag] dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900",
              className,
              "overflow-visible!",
            )}
          >
            {viewport}
          </GlassCard>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    );
  }

  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        data-align-trigger={position === "item-aligned"}
        data-glass-host={liquidGlass.active ? "" : undefined}
        position={position}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={cn(
          "relative z-[60] flex max-h-(--radix-select-content-available-height) max-w-[calc(100vw-1rem)] min-w-[calc(var(--radix-select-trigger-width)+0.5rem)] origin-(--radix-select-content-transform-origin) flex-col duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 [app-region:no-drag]",
          liquidGlass.active
            ? "overflow-visible rounded-3xl border border-black/10 bg-white/80 p-1.5 text-neutral-900 shadow-[var(--kf-shadow-md)] dark:border-white/15 dark:bg-neutral-900/80 dark:text-white"
            : "overflow-x-hidden overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="frosted"
            floating
            swell={false}
            optics={STATIC_MENU_GLASS_OPTICS}
          />
        ) : null}
        {viewport}
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  value,
  trailing,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & {
  trailing?: React.ReactNode;
}) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      value={value === "" ? EMPTY_SELECT_VALUE : value}
      className={cn(
        "relative flex w-full cursor-pointer items-center gap-2 text-sm outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        liquidGlassActive
          ? "rounded-2xl py-1.5 pr-8 pl-3 font-medium data-[highlighted]:bg-current/10 data-[highlighted]:text-current"
          : "rounded-[var(--kf-radius-sm)] py-1.5 pr-8 pl-2.5 data-[highlighted]:bg-[var(--kf-accent)] data-[highlighted]:text-[var(--kf-accent-fg)]",
        className,
      )}
      {...props}
    >
      {trailing ? (
        <span className="pointer-events-auto absolute right-2 flex items-center justify-center">
          {trailing}
        </span>
      ) : null}
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="pointer-events-none absolute right-2 flex items-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}

export function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(
        liquidGlassActive
          ? "px-3 py-1.5 text-xs font-medium opacity-55"
          : "px-2.5 py-1.5 text-xs text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    />
  );
}

export function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn(
        "pointer-events-none h-px",
        liquidGlassActive
          ? "mx-3 my-1 bg-current/15"
          : "-mx-1 my-1 bg-[var(--kf-border)]",
        className,
      )}
      {...props}
    />
  );
}

/* ── 下拉菜单（DropdownMenu） ── */
type DropdownMenuMode = "radix" | "glass-menu" | "glass-dropdown";

const DropdownMenuModeContext = React.createContext<DropdownMenuMode>("radix");
const DropdownMenuInGroupContext = React.createContext(false);

type RadioItemSelectHandler = (event: Event) => void;
interface RadioGroupBridgeContextValue {
  selectRegistryRef: React.RefObject<Map<string, RadioItemSelectHandler>>;
  currentValue: string | undefined;
}
const STATIC_MENU_GLASS_OPTICS = Object.freeze({
  cursorLight: false,
  mirror: 0,
});

const RadioGroupBridgeContext =
  React.createContext<RadioGroupBridgeContextValue | null>(null);

export type DropdownMenuProps = React.ComponentProps<
  typeof DropdownMenuPrimitive.Root
> & {
  /**
   * 液态玻璃主题下的菜单弹出形态：
   * - `"surface"`（默认）：沿用 Radix 菜单并以原版 `SURFACE_CARD` 渲染浮层玻璃，兼容全部存量列表行与图标按钮调用；
   * - `"grow"`：委托上游原版 `GlassMenu`，由触发按钮的液态玻璃本体弹簧生长出菜单并收回；
   * - `"stretch"`：委托上游原版 `GlassDropdownMenu`，菜单由触发按钮液态颈部拉伸展开；
   * - `"morph"`：委托上游原版 `GlassDropdownMenu(over="edge")`，触发按钮沿边缘展开为菜单。
   */
  glassBehavior?: "surface" | "grow" | "stretch" | "morph" | undefined;
};

export function DropdownMenu({
  glassBehavior = "surface",
  children,
  open,
  defaultOpen,
  onOpenChange,
  modal,
  ...props
}: DropdownMenuProps) {
  const liquidGlass = useLiquidGlassRuntime();
  const inGlassGroup = useInGlassGroup();
  const GlassMenu =
    liquidGlass.active && glassBehavior === "grow" && !inGlassGroup
      ? liquidGlass.kit?.GlassMenu
      : undefined;
  const GlassDropdownMenu =
    liquidGlass.active &&
    (glassBehavior === "stretch" || glassBehavior === "morph") &&
    !inGlassGroup
      ? liquidGlass.kit?.GlassDropdownMenu
      : undefined;

  if (GlassMenu) {
    return (
      <DropdownMenuModeContext.Provider value="glass-menu">
        <GlassMenu
          {...(open !== undefined ? { open } : {})}
          {...(defaultOpen !== undefined ? { defaultOpen } : {})}
          {...(onOpenChange !== undefined ? { onOpenChange } : {})}
          {...(modal !== undefined ? { modal } : {})}
        >
          {children}
        </GlassMenu>
      </DropdownMenuModeContext.Provider>
    );
  }

  if (GlassDropdownMenu) {
    return (
      <DropdownMenuModeContext.Provider value="glass-dropdown">
        <GlassDropdownMenu
          {...(glassBehavior === "morph" ? { over: "edge" as const } : {})}
          {...(open !== undefined ? { open } : {})}
          {...(defaultOpen !== undefined ? { defaultOpen } : {})}
          {...(onOpenChange !== undefined ? { onOpenChange } : {})}
          {...(modal !== undefined ? { modal } : {})}
        >
          {children}
        </GlassDropdownMenu>
      </DropdownMenuModeContext.Provider>
    );
  }

  return (
    <DropdownMenuModeContext.Provider value="radix">
      <DropdownMenuPrimitive.Root
        data-slot="dropdown-menu"
        {...(open !== undefined ? { open } : {})}
        {...(defaultOpen !== undefined ? { defaultOpen } : {})}
        {...(onOpenChange !== undefined ? { onOpenChange } : {})}
        {...(modal !== undefined ? { modal } : {})}
        {...props}
      >
        {children}
      </DropdownMenuPrimitive.Root>
    </DropdownMenuModeContext.Provider>
  );
}

export function DropdownMenuPortal({
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  const mode = React.useContext(DropdownMenuModeContext);
  if (mode !== "radix") {
    return <>{children}</>;
  }
  return (
    <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props}>
      {children}
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuTrigger({
  asChild,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const inGlassGroup = useInGlassGroup();
  const liquidGlass = useLiquidGlassRuntime();
  const popup = React.useContext(
    liquidGlass.kit?.GlassPopupContext ?? EMPTY_GLASS_POPUP_CONTEXT,
  );
  const UpstreamTrigger =
    mode === "glass-menu"
      ? liquidGlass.kit?.GlassMenuTrigger
      : mode === "glass-dropdown"
        ? liquidGlass.kit?.GlassDropdownMenuTrigger
        : undefined;
  const GlassPopupAnchor = liquidGlass.kit?.GlassPopupAnchor;

  if (UpstreamTrigger) {
    // 原生宿主元素（如 <button>）经 asChild 传入时补挂 GlassPopupAnchor，避免缺失触发画布导致弹窗透明卡住。
    if (
      asChild &&
      !inGlassGroup &&
      popup &&
      GlassPopupAnchor &&
      React.isValidElement<{
        children?: React.ReactNode;
        "data-glass-host"?: string;
      }>(children) &&
      typeof children.type === "string"
    ) {
      const anchored = React.cloneElement(children, {
        "data-glass-host": "",
        children: (
          <>
            <GlassPopupAnchor popup={popup} />
            <span className="inline-flex min-w-0 items-center justify-center gap-[inherit]">
              {children.props.children}
            </span>
          </>
        ),
      });
      return (
        <UpstreamTrigger asChild {...(props as Record<string, unknown>)}>
          {anchored}
        </UpstreamTrigger>
      );
    }

    return (
      <GlassPopupTriggerSlotContext.Provider value={true}>
        <UpstreamTrigger
          {...(asChild !== undefined ? { asChild } : {})}
          {...(className !== undefined ? { className } : {})}
          {...(props as Record<string, unknown>)}
        >
          {children}
        </UpstreamTrigger>
      </GlassPopupTriggerSlotContext.Provider>
    );
  }

  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...(asChild !== undefined ? { asChild } : {})}
      {...(className !== undefined ? { className } : {})}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.Trigger>
  );
}

export function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const UpstreamContent =
    mode === "glass-menu"
      ? liquidGlass.kit?.GlassMenuContent
      : mode === "glass-dropdown"
        ? liquidGlass.kit?.GlassDropdownMenuContent
        : undefined;

  if (UpstreamContent) {
    const {
      asChild: _asChild,
      onCloseAutoFocus: _onCloseAutoFocus,
      onEscapeKeyDown: _onEscapeKeyDown,
      onPointerDownOutside: _onPointerDownOutside,
      onFocusOutside: _onFocusOutside,
      onInteractOutside: _onInteractOutside,
      forceMount: _forceMount,
      avoidCollisions: _avoidCollisions,
      collisionBoundary: _collisionBoundary,
      collisionPadding,
      sticky: _sticky,
      hideWhenDetached: _hideWhenDetached,
      loop: _loop,
      updatePositionStrategy: _updatePositionStrategy,
      ...glassRest
    } = props;
    return (
      <UpstreamContent
        align={align}
        alignOffset={alignOffset}
        side={side}
        {...(sideOffset !== undefined
          ? { sideOffset }
          : mode === "glass-menu"
            ? { sideOffset: 8 }
            : {})}
        {...(typeof collisionPadding === "number" ? { collisionPadding } : {})}
        className={cn("z-[60]", className)}
        {...(glassRest as Record<string, unknown>)}
      >
        <GlassFloatingSurfaceContext.Provider value={true}>
          {children}
        </GlassFloatingSurfaceContext.Provider>
      </UpstreamContent>
    );
  }

  const resolvedSideOffset = sideOffset ?? 4;
  const GlassCard = liquidGlass.active ? liquidGlass.kit?.GlassCard : undefined;
  const surfaceCard = liquidGlass.active
    ? liquidGlass.kit?.SURFACE_CARD
    : undefined;
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  if (liquidGlass.active && GlassCard && surfaceCard) {
    return (
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          asChild
          data-slot="dropdown-menu-content"
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={resolvedSideOffset}
          {...props}
        >
          <GlassCard
            {...surfaceCard}
            className={cn(
              "group/glass z-[60] flex max-h-(--radix-dropdown-menu-content-available-height) min-w-44 origin-(--radix-dropdown-menu-content-transform-origin) flex-col gap-0.5 rounded-3xl p-1.5 text-sm text-neutral-900 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900",
              className,
              "overflow-visible!",
            )}
          >
            <div
              data-slot="dropdown-menu-scroll"
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
            >
              <GlassFloatingSurfaceContext.Provider value={true}>
                {children}
              </GlassFloatingSurfaceContext.Provider>
            </div>
          </GlassCard>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    );
  }

  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={resolvedSideOffset}
        className={cn(
          "z-[60] flex max-h-(--radix-dropdown-menu-content-available-height) min-w-36 origin-(--radix-dropdown-menu-content-transform-origin) flex-col gap-0.5 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "rounded-3xl border border-black/10 bg-white/80 p-1.5 text-neutral-900 shadow-[var(--kf-shadow-md)] dark:border-white/15 dark:bg-neutral-900/80 dark:text-white"
            : "overflow-x-hidden overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
          liquidGlass.active && "overflow-visible",
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="frosted"
            floating
            swell={false}
            optics={STATIC_MENU_GLASS_OPTICS}
          />
        ) : null}
        {liquidGlass.active ? (
          <div
            data-slot="dropdown-menu-scroll"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
          >
            <GlassFloatingSurfaceContext.Provider value={true}>
              {children}
            </GlassFloatingSurfaceContext.Provider>
          </div>
        ) : (
          children
        )}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuGroup({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuGroup =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuGroup
      : undefined;

  if (GlassMenuGroup) {
    return (
      <DropdownMenuInGroupContext.Provider value={true}>
        <GlassMenuGroup {...(className !== undefined ? { className } : {})}>
          {children}
        </GlassMenuGroup>
      </DropdownMenuInGroupContext.Provider>
    );
  }

  return (
    <DropdownMenuInGroupContext.Provider value={true}>
      <DropdownMenuPrimitive.Group
        data-slot="dropdown-menu-group"
        className={cn("flex flex-col gap-0.5", className)}
        {...props}
      >
        {children}
      </DropdownMenuPrimitive.Group>
    </DropdownMenuInGroupContext.Provider>
  );
}

export function DropdownMenuLabel({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  const mode = React.useContext(DropdownMenuModeContext);
  const inGroup = React.useContext(DropdownMenuInGroupContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuLabel =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuLabel
      : undefined;

  if (mode === "glass-menu" || mode === "glass-dropdown") {
    const { asChild: _asChild, ...labelRest } = props;
    // @ui-sdk MenuGroupLabel 仅允许位于 MenuGroup / MenuRadioGroup 内；顶层标签用同等样式的只读标题节点承接。
    if (inGroup && GlassMenuLabel) {
      return (
        <GlassMenuLabel
          className={cn(inset && "pl-8", className)}
          {...(labelRest as Record<string, unknown>)}
        >
          {children}
        </GlassMenuLabel>
      );
    }
    return (
      <div
        role="presentation"
        data-slot="dropdown-menu-label"
        className={cn(
          "px-3.5 pt-2 pb-1 text-xs font-medium opacity-55 select-none",
          inset && "pl-8",
          className,
        )}
        {...labelRest}
      >
        {children}
      </div>
    );
  }

  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        liquidGlass.active
          ? "px-3 pt-1.5 pb-1 text-xs font-medium opacity-55 data-inset:pl-8"
          : "px-2 py-1 text-xs font-medium text-[var(--kf-fg-muted)] data-inset:pl-7",
        className,
      )}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.Label>
  );
}

export function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  closeOnClick = true,
  onSelect,
  onClick,
  disabled,
  textValue,
  asChild,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  closeOnClick?: boolean;
}) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const UpstreamItem =
    mode === "glass-menu"
      ? liquidGlass.kit?.GlassMenuItem
      : mode === "glass-dropdown"
        ? liquidGlass.kit?.GlassDropdownMenuItem
        : undefined;

  if (UpstreamItem) {
    return (
      <UpstreamItem
        destructive={variant === "destructive"}
        closeOnSelect={closeOnClick}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(textValue !== undefined ? { label: textValue } : {})}
        onSelect={(event) => {
          onClick?.(event as unknown as React.MouseEvent<HTMLDivElement>);
          onSelect?.(event);
        }}
        className={cn(inset && "pl-8", className)}
        {...(props as Record<string, unknown>)}
      />
    );
  }

  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      {...(asChild !== undefined ? { asChild } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(textValue !== undefined ? { textValue } : {})}
      {...(onClick !== undefined ? { onClick } : {})}
      onSelect={(event) => {
        if (!closeOnClick) event.preventDefault();
        onSelect?.(event);
      }}
      className={cn(
        "group/dropdown-menu-item relative flex cursor-pointer items-center gap-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        liquidGlass.active
          ? "rounded-2xl px-3 py-1.5 font-medium focus:bg-current/10 focus:text-current data-[highlighted]:bg-current/10 data-[highlighted]:text-current data-inset:pl-8 data-[variant=destructive]:text-red-600 group-data-[glass-tone=dark]/glass:data-[variant=destructive]:text-red-400 data-[variant=destructive]:focus:bg-red-500/15 data-[variant=destructive]:focus:text-red-600 group-data-[glass-tone=dark]/glass:data-[variant=destructive]:focus:text-red-400"
          : "rounded-[var(--kf-radius-sm)] px-2 py-1.5 focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7 data-[variant=destructive]:text-[var(--kf-destructive)] data-[variant=destructive]:focus:bg-[var(--kf-destructive-surface)] data-[variant=destructive]:focus:text-[var(--kf-destructive)]",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSub({
  open,
  defaultOpen,
  onOpenChange,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuSub =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuSub
      : undefined;

  if (GlassMenuSub) {
    return (
      <GlassMenuSub
        {...(open !== undefined ? { open } : {})}
        {...(defaultOpen !== undefined ? { defaultOpen } : {})}
        {...(onOpenChange !== undefined ? { onOpenChange } : {})}
      >
        {children}
      </GlassMenuSub>
    );
  }

  return (
    <DropdownMenuPrimitive.Sub
      data-slot="dropdown-menu-sub"
      {...(open !== undefined ? { open } : {})}
      {...(defaultOpen !== undefined ? { defaultOpen } : {})}
      {...(onOpenChange !== undefined ? { onOpenChange } : {})}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.Sub>
  );
}

export function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  indicator,
  disabled,
  textValue,
  asChild,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
  indicator?: React.ReactNode;
}) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuSubTrigger =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuSubTrigger
      : undefined;

  if (GlassMenuSubTrigger) {
    return (
      <GlassMenuSubTrigger
        {...(disabled !== undefined ? { disabled } : {})}
        className={cn(inset && "pl-8", className)}
        {...(props as Record<string, unknown>)}
      >
        {children}
      </GlassMenuSubTrigger>
    );
  }

  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      {...(asChild !== undefined ? { asChild } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(textValue !== undefined ? { textValue } : {})}
      className={cn(
        "flex cursor-pointer items-center gap-2 text-sm outline-hidden select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        liquidGlass.active
          ? "rounded-2xl px-3 py-1.5 font-medium focus:bg-current/10 focus:text-current data-[highlighted]:bg-current/10 data-[highlighted]:text-current data-inset:pl-8 data-open:bg-current/10 data-open:text-current"
          : "rounded-[var(--kf-radius-sm)] px-2 py-1.5 focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7 data-open:bg-[var(--kf-accent)] data-open:text-[var(--kf-accent-fg)]",
        className,
      )}
      {...props}
    >
      {children}
      {indicator ?? (
        <ChevronRightIcon aria-hidden="true" className="ml-auto size-4" />
      )}
    </DropdownMenuPrimitive.SubTrigger>
  );
}

export function DropdownMenuSubContent({
  alignOffset,
  sideOffset,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuSubContent =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuSubContent
      : undefined;

  if (GlassMenuSubContent) {
    const {
      asChild: _asChild,
      onEscapeKeyDown: _onEscapeKeyDown,
      onPointerDownOutside: _onPointerDownOutside,
      onFocusOutside: _onFocusOutside,
      onInteractOutside: _onInteractOutside,
      forceMount: _forceMount,
      avoidCollisions: _avoidCollisions,
      collisionBoundary: _collisionBoundary,
      collisionPadding,
      sticky: _sticky,
      hideWhenDetached: _hideWhenDetached,
      loop: _loop,
      updatePositionStrategy: _updatePositionStrategy,
      ...glassRest
    } = props;
    return (
      <GlassMenuSubContent
        {...(alignOffset !== undefined ? { alignOffset } : {})}
        {...(sideOffset !== undefined ? { sideOffset } : {})}
        {...(typeof collisionPadding === "number" ? { collisionPadding } : {})}
        className={cn("z-[60]", className)}
        {...(glassRest as Record<string, unknown>)}
      >
        <GlassFloatingSurfaceContext.Provider value={true}>
          {children}
        </GlassFloatingSurfaceContext.Provider>
      </GlassMenuSubContent>
    );
  }

  const resolvedAlignOffset = alignOffset ?? -3;
  const resolvedSideOffset = sideOffset ?? 4;
  const GlassCard = liquidGlass.active ? liquidGlass.kit?.GlassCard : undefined;
  const surfaceCard = liquidGlass.active
    ? liquidGlass.kit?.SURFACE_CARD
    : undefined;
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  if (liquidGlass.active && GlassCard && surfaceCard) {
    return (
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.SubContent
          asChild
          data-slot="dropdown-menu-sub-content"
          alignOffset={resolvedAlignOffset}
          sideOffset={resolvedSideOffset}
          {...props}
        >
          <GlassCard
            {...surfaceCard}
            className={cn(
              "group/glass z-[60] flex max-h-(--radix-dropdown-menu-content-available-height) w-auto min-w-44 origin-(--radix-dropdown-menu-content-transform-origin) flex-col gap-0.5 rounded-3xl p-1.5 text-sm text-neutral-900 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900",
              className,
              "overflow-visible!",
            )}
          >
            <div
              data-slot="dropdown-menu-sub-scroll"
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
            >
              <GlassFloatingSurfaceContext.Provider value={true}>
                {children}
              </GlassFloatingSurfaceContext.Provider>
            </div>
          </GlassCard>
        </DropdownMenuPrimitive.SubContent>
      </DropdownMenuPrimitive.Portal>
    );
  }

  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        className={cn(
          "z-[60] flex max-h-(--radix-dropdown-menu-content-available-height) w-auto min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) flex-col gap-0.5 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "rounded-3xl border border-black/10 bg-white/80 p-1.5 text-neutral-900 shadow-[var(--kf-shadow-md)] dark:border-white/15 dark:bg-neutral-900/80 dark:text-white"
            : "overflow-x-hidden overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
          liquidGlass.active && "overflow-visible",
        )}
        alignOffset={resolvedAlignOffset}
        sideOffset={resolvedSideOffset}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="frosted"
            floating
            swell={false}
            optics={STATIC_MENU_GLASS_OPTICS}
          />
        ) : null}
        {liquidGlass.active ? (
          <div
            data-slot="dropdown-menu-sub-scroll"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
          >
            <GlassFloatingSurfaceContext.Provider value={true}>
              {children}
            </GlassFloatingSurfaceContext.Provider>
          </div>
        ) : (
          children
        )}
      </DropdownMenuPrimitive.SubContent>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  onCheckedChange,
  disabled,
  textValue,
  asChild,
  onSelect,
  closeOnClick,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  inset?: boolean;
  closeOnClick?: boolean;
}) {
  const fallbackValue = React.useId();
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuCheckboxItem =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuCheckboxItem
      : undefined;

  if (GlassMenuCheckboxItem) {
    const resolvedCloseOnSelect =
      closeOnClick ?? (onSelect && !onCheckedChange ? true : undefined);
    return (
      <GlassMenuCheckboxItem
        value={textValue ?? fallbackValue}
        {...(checked !== undefined ? { checked: checked === true } : {})}
        onCheckedChange={(nextChecked) => {
          onCheckedChange?.(nextChecked);
          if (onSelect) {
            onSelect(new Event("select", { cancelable: true }));
          }
        }}
        {...(resolvedCloseOnSelect !== undefined
          ? { closeOnSelect: resolvedCloseOnSelect }
          : {})}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(textValue !== undefined ? { label: textValue } : {})}
        className={cn(inset && "pl-8", className)}
        {...(props as Record<string, unknown>)}
      >
        {children}
      </GlassMenuCheckboxItem>
    );
  }

  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-pointer items-center gap-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50",
        liquidGlass.active
          ? "rounded-2xl py-1.5 pr-8 pl-3 font-medium focus:bg-current/10 focus:text-current data-[highlighted]:bg-current/10 data-[highlighted]:text-current data-inset:pl-8"
          : "rounded-[var(--kf-radius-sm)] py-1.5 pr-8 pl-2 focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7",
        className,
      )}
      {...(asChild !== undefined ? { asChild } : {})}
      {...(checked !== undefined ? { checked } : {})}
      {...(onCheckedChange !== undefined ? { onCheckedChange } : {})}
      {...(onSelect !== undefined || closeOnClick === false
        ? {
            onSelect: (event: Event) => {
              if (closeOnClick === false) event.preventDefault();
              onSelect?.(event);
            },
          }
        : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(textValue !== undefined ? { textValue } : {})}
      {...props}
    >
      <span className="pointer-events-none absolute right-2 flex items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

export function DropdownMenuRadioGroup({
  className,
  value,
  onValueChange,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const selectRegistryRef = React.useRef<Map<string, RadioItemSelectHandler>>(
    new Map(),
  );
  const bridgeContextValue = React.useMemo<RadioGroupBridgeContextValue>(
    () => ({ selectRegistryRef, currentValue: value }),
    [value],
  );
  const GlassMenuRadioGroup =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuRadioGroup
      : undefined;

  if (GlassMenuRadioGroup) {
    const { asChild: _asChild, ...radioGroupRest } = props;
    return (
      <DropdownMenuInGroupContext.Provider value={true}>
        <RadioGroupBridgeContext.Provider value={bridgeContextValue}>
          <GlassMenuRadioGroup
            {...(value !== undefined ? { value } : {})}
            onValueChange={(nextValue, details) => {
              const itemHandler = selectRegistryRef.current.get(nextValue);
              if (itemHandler) {
                const event = new Event("select", { cancelable: true });
                itemHandler(event);
                if (event.defaultPrevented) {
                  details?.cancel?.();
                  return;
                }
              }
              onValueChange?.(nextValue);
            }}
            {...(className !== undefined ? { className } : {})}
            {...(radioGroupRest as Record<string, unknown>)}
          >
            {children}
          </GlassMenuRadioGroup>
        </RadioGroupBridgeContext.Provider>
      </DropdownMenuInGroupContext.Provider>
    );
  }

  return (
    <DropdownMenuInGroupContext.Provider value={true}>
      <DropdownMenuPrimitive.RadioGroup
        data-slot="dropdown-menu-radio-group"
        className={cn("flex flex-col gap-0.5", className)}
        {...(value !== undefined ? { value } : {})}
        {...(onValueChange !== undefined ? { onValueChange } : {})}
        {...props}
      >
        {children}
      </DropdownMenuPrimitive.RadioGroup>
    </DropdownMenuInGroupContext.Provider>
  );
}

export function DropdownMenuRadioItem({
  className,
  children,
  value,
  disabled,
  textValue,
  asChild,
  onSelect,
  onClick,
  closeOnClick,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & {
  inset?: boolean;
  closeOnClick?: boolean;
}) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const radioBridge = React.useContext(RadioGroupBridgeContext);
  const selectRegistryRef = radioBridge?.selectRegistryRef ?? null;
  const GlassMenuRadioItem =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuRadioItem
      : undefined;

  React.useEffect(() => {
    if (!selectRegistryRef || !onSelect) return;
    const registry = selectRegistryRef.current;
    registry.set(value, onSelect);
    return () => {
      if (registry.get(value) === onSelect) {
        registry.delete(value);
      }
    };
  }, [onSelect, selectRegistryRef, value]);

  if (GlassMenuRadioItem) {
    const resolvedCloseOnSelect = closeOnClick ?? true;
    return (
      <GlassMenuRadioItem
        value={value}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(textValue !== undefined ? { label: textValue } : {})}
        closeOnSelect={resolvedCloseOnSelect}
        onClick={(event: React.MouseEvent<HTMLDivElement>) => {
          onClick?.(event);
          // @ui-sdk 在重复点击已选中项时短路 onValueChange；显式补发 onSelect 保持与 Radix 一致。
          if (!disabled && onSelect && radioBridge?.currentValue === value) {
            onSelect(new Event("select", { cancelable: true }));
          }
        }}
        className={cn(inset && "pl-8", className)}
        {...(props as Record<string, unknown>)}
      >
        {children}
      </GlassMenuRadioItem>
    );
  }

  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      value={value}
      {...(asChild !== undefined ? { asChild } : {})}
      {...(onClick !== undefined ? { onClick } : {})}
      {...(onSelect !== undefined || closeOnClick === false
        ? {
            onSelect: (event: Event) => {
              if (closeOnClick === false) event.preventDefault();
              onSelect?.(event);
            },
          }
        : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(textValue !== undefined ? { textValue } : {})}
      className={cn(
        "relative flex cursor-pointer items-center gap-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50",
        liquidGlass.active
          ? "rounded-2xl py-1.5 pr-8 pl-3 font-medium focus:bg-current/10 focus:text-current data-[highlighted]:bg-current/10 data-[highlighted]:text-current data-inset:pl-8"
          : "rounded-[var(--kf-radius-sm)] py-1.5 pr-8 pl-2 focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7",
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute right-2 flex items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const UpstreamSeparator =
    mode === "glass-menu"
      ? liquidGlass.kit?.GlassMenuSeparator
      : mode === "glass-dropdown"
        ? liquidGlass.kit?.GlassDropdownMenuSeparator
        : undefined;

  if (UpstreamSeparator) {
    return (
      <UpstreamSeparator {...(className !== undefined ? { className } : {})} />
    );
  }

  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(
        "h-px",
        liquidGlass.active
          ? "mx-3 my-1 bg-current/15"
          : "-mx-1 my-1 bg-[var(--kf-border)]",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuShortcut({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  const mode = React.useContext(DropdownMenuModeContext);
  const liquidGlass = useLiquidGlassRuntime();
  const GlassMenuShortcut =
    mode === "glass-menu" || mode === "glass-dropdown"
      ? liquidGlass.kit?.GlassMenuShortcut
      : undefined;

  if (GlassMenuShortcut) {
    return (
      <GlassMenuShortcut {...(className !== undefined ? { className } : {})}>
        {children}
      </GlassMenuShortcut>
    );
  }

  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        liquidGlass.active
          ? "ml-auto pl-4 font-mono text-xs tracking-wider opacity-50"
          : "ml-auto font-mono text-xs tracking-wider text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

/* ── 选项驱动下拉选择（SelectField，支持分组与搜索） ── */
export type SelectFieldOption = LiquidGlassSelectOption;

export interface SelectFieldProps {
  label: React.ReactNode;
  options: SelectFieldOption[];
  value?: string | null | undefined;
  defaultValue?: string | null | undefined;
  onValueChange?: ((value: string | null) => void) | undefined;
  placeholder?: string | undefined;
  search?: string | undefined;
  empty?: React.ReactNode | undefined;
  disabled?: boolean | undefined;
  name?: string | undefined;
  className?: string | undefined;
}

/** 选项驱动选择器：液态玻璃模式下委托上游原版 GlassSelect（拉伸展开 + 分组 + 搜索过滤），其他主题使用统一 Radix Select。 */
export function SelectField({
  label,
  options,
  value,
  defaultValue,
  onValueChange,
  placeholder = "请选择",
  search,
  empty = "无匹配项",
  disabled,
  name,
  className,
}: SelectFieldProps) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassSelect = liquidGlass.active
    ? liquidGlass.kit?.GlassSelect
    : undefined;
  const [filterText, setFilterText] = React.useState("");

  if (GlassSelect) {
    return (
      <GlassSelect
        label={label}
        options={options}
        {...(value !== undefined ? { value } : {})}
        {...(defaultValue !== undefined ? { defaultValue } : {})}
        {...(onValueChange !== undefined ? { onValueChange } : {})}
        placeholder={placeholder}
        {...(search !== undefined ? { search } : {})}
        empty={empty}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(name !== undefined ? { name } : {})}
        {...(className !== undefined ? { className } : {})}
      />
    );
  }

  const normalizedFilter = filterText.trim().toLowerCase();
  const visibleOptions = normalizedFilter
    ? options.filter((opt) => {
        const text = typeof opt.label === "string" ? opt.label : opt.value;
        return (
          text.toLowerCase().includes(normalizedFilter) ||
          (opt.group ?? "").toLowerCase().includes(normalizedFilter)
        );
      })
    : options;

  const groupedRuns: Array<{
    group?: string | undefined;
    items: SelectFieldOption[];
  }> = [];
  for (const opt of visibleOptions) {
    const prev = groupedRuns.at(-1);
    if (prev && prev.group === opt.group) {
      prev.items.push(opt);
    } else {
      groupedRuns.push({ group: opt.group, items: [opt] });
    }
  }

  const labelString = typeof label === "string" ? label : undefined;
  return (
    <div data-slot="select-field" className={cn("grid gap-1.5", className)}>
      {label ? (
        <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
          {label}
        </span>
      ) : null}
      <Select
        items={options.map((opt) => ({
          value: opt.value,
          label:
            typeof opt.label === "string"
              ? opt.label
              : typeof opt.label === "number"
                ? String(opt.label)
                : opt.value,
        }))}
        {...(value !== undefined ? { value: value ?? "" } : {})}
        {...(defaultValue !== undefined
          ? { defaultValue: defaultValue ?? "" }
          : {})}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setFilterText("");
        }}
        onValueChange={(next) => {
          setFilterText("");
          onValueChange?.(next);
        }}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(name !== undefined ? { name } : {})}
      >
        <SelectTrigger
          {...(labelString ? { "aria-label": labelString } : {})}
          className="w-full"
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {search ? (
            <div className="p-1">
              <input
                type="search"
                value={filterText}
                onChange={(event) => setFilterText(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                placeholder={search}
                aria-label={search}
                className="h-7 w-full rounded-[var(--kf-radius-sm)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] px-2 text-xs text-[var(--kf-fg)] outline-none focus:border-[var(--kf-focus-ring)]"
              />
            </div>
          ) : null}
          {groupedRuns.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-[var(--kf-fg-muted)]">
              {empty}
            </div>
          ) : (
            groupedRuns.map((run) =>
              run.group ? (
                <SelectGroup key={`${run.group}-${run.items[0]?.value ?? ""}`}>
                  <SelectLabel>{run.group}</SelectLabel>
                  {run.items.map((opt) => (
                    <SelectItem
                      key={opt.value}
                      value={opt.value}
                      {...(opt.disabled !== undefined
                        ? { disabled: opt.disabled }
                        : {})}
                    >
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : (
                run.items.map((opt) => (
                  <SelectItem
                    key={opt.value}
                    value={opt.value}
                    {...(opt.disabled !== undefined
                      ? { disabled: opt.disabled }
                      : {})}
                  >
                    {opt.label}
                  </SelectItem>
                ))
              ),
            )
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

/* ── 折叠手风琴（Accordion） ── */
const AccordionGlassModeContext = React.createContext(false);

export type AccordionProps = React.ComponentProps<
  typeof AccordionPrimitive.Root
> & {
  /** 液态玻璃主题下的展示形态，默认 `"tiles"`（与常规折叠面板结构一致），可选 `"pills"`。 */
  glassVariant?: "tiles" | "pills" | undefined;
};

export function Accordion({
  className,
  glassVariant = "tiles",
  children,
  ...props
}: AccordionProps) {
  const extended = useLiquidGlassExtendedRuntime(true);
  const GlassAccordion = extended.active
    ? extended.kit?.GlassAccordion
    : undefined;
  const GlassAccordionList = extended.active
    ? extended.kit?.GlassAccordionList
    : undefined;

  if (GlassAccordion) {
    const isMultiple = props.type === "multiple";
    const toArray = (v: string | string[] | undefined): string[] | undefined =>
      v === undefined ? undefined : Array.isArray(v) ? v : v ? [v] : [];
    const valueArr = toArray(props.value as string | string[] | undefined);
    const defaultValueArr = toArray(
      props.defaultValue as string | string[] | undefined,
    );
    const collapsible =
      !isMultiple && "collapsible" in props ? Boolean(props.collapsible) : true;
    const handleGlassChange = (next: string[]) => {
      if (isMultiple) {
        (props.onValueChange as ((v: string[]) => void) | undefined)?.(next);
      } else {
        (props.onValueChange as ((v: string) => void) | undefined)?.(
          next[0] ?? "",
        );
      }
    };

    return (
      <AccordionGlassModeContext.Provider value={true}>
        <GlassAccordion
          variant={glassVariant}
          multiple={isMultiple}
          collapsible={collapsible}
          {...(valueArr !== undefined ? { value: valueArr } : {})}
          {...(defaultValueArr !== undefined
            ? { defaultValue: defaultValueArr }
            : {})}
          onValueChange={handleGlassChange}
          {...(props.disabled !== undefined
            ? { disabled: props.disabled }
            : {})}
          className={cn(className)}
        >
          {glassVariant === "pills" && GlassAccordionList ? (
            <GlassAccordionList>{children}</GlassAccordionList>
          ) : (
            children
          )}
        </GlassAccordion>
      </AccordionGlassModeContext.Provider>
    );
  }

  return (
    <AccordionGlassModeContext.Provider value={false}>
      <AccordionPrimitive.Root
        data-slot="accordion"
        className={cn(
          "flex w-full flex-col overflow-hidden rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)]",
          className,
        )}
        {...props}
      >
        {children}
      </AccordionPrimitive.Root>
    </AccordionGlassModeContext.Provider>
  );
}

export function AccordionItem({
  className,
  value,
  disabled,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Item>) {
  const isGlass = React.useContext(AccordionGlassModeContext);
  const extended = useLiquidGlassExtendedRuntime(isGlass);
  const GlassAccordionItem =
    isGlass && extended.active ? extended.kit?.GlassAccordionItem : undefined;

  if (GlassAccordionItem) {
    return (
      <GlassAccordionItem
        value={value}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(className !== undefined ? { className } : {})}
      >
        {children}
      </GlassAccordionItem>
    );
  }

  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      value={value}
      {...(disabled !== undefined ? { disabled } : {})}
      className={cn(
        "border-b border-[var(--kf-border)] last:border-b-0 data-[state=open]:bg-[var(--kf-surface)]",
        className,
      )}
      {...props}
    >
      {children}
    </AccordionPrimitive.Item>
  );
}

export function AccordionTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Trigger>) {
  const isGlass = React.useContext(AccordionGlassModeContext);
  const extended = useLiquidGlassExtendedRuntime(isGlass);
  const GlassAccordionTrigger =
    isGlass && extended.active
      ? extended.kit?.GlassAccordionTrigger
      : undefined;

  if (GlassAccordionTrigger) {
    return (
      <GlassAccordionTrigger
        {...(className !== undefined ? { className } : {})}
      >
        {children}
      </GlassAccordionTrigger>
    );
  }

  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "group/accordion-trigger relative flex flex-1 cursor-pointer items-center justify-between gap-4 px-3 py-2.5 text-left text-sm font-medium text-[var(--kf-fg)] transition-colors outline-none hover:bg-[var(--kf-surface-hover)] disabled:pointer-events-none disabled:opacity-50",
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDownIcon
          aria-hidden="true"
          data-slot="accordion-trigger-icon"
          className="pointer-events-none size-4 shrink-0 text-[var(--kf-fg-muted)] transition-transform duration-[var(--kf-duration-fast)] group-data-[state=open]/accordion-trigger:rotate-180"
        />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
}

export function AccordionContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Content>) {
  const isGlass = React.useContext(AccordionGlassModeContext);
  const extended = useLiquidGlassExtendedRuntime(isGlass);
  const GlassAccordionContent =
    isGlass && extended.active
      ? extended.kit?.GlassAccordionContent
      : undefined;

  if (GlassAccordionContent) {
    return (
      <GlassAccordionContent
        {...(className !== undefined ? { className } : {})}
      >
        {children}
      </GlassAccordionContent>
    );
  }

  return (
    <AccordionPrimitive.Content
      data-slot="accordion-content"
      className="overflow-hidden px-3 text-sm text-[var(--kf-fg-muted)] data-[state=open]:animate-accordion-down data-[state=closed]:animate-accordion-up"
      {...props}
    >
      <div className={cn("pt-0 pb-3", className)}>{children}</div>
    </AccordionPrimitive.Content>
  );
}

/* ── 多层聚合搜索（SearchField） ── */
export type SearchFieldItem = LiquidGlassSearchItem;
export type SearchFieldLayer = LiquidGlassSearchLayer;

export interface SearchFieldProps {
  layers: SearchFieldLayer[];
  label: string;
  placeholder?: string | undefined;
  onAction?:
    | ((item: SearchFieldItem, layer: SearchFieldLayer) => unknown)
    | undefined;
  onQueryChange?: ((query: string) => void) | undefined;
  defaultLayer?: string | null | undefined;
  onLayerChange?: ((layer: string | null) => void) | undefined;
  layersAfter?: number | undefined;
  arrive?: boolean | undefined;
  empty?: React.ReactNode | undefined;
  limit?: number | undefined;
  surface?: "liquid" | "frosted" | "hybrid" | undefined;
  tint?: number | undefined;
  blur?: number | undefined;
  optics?: Record<string, unknown> | undefined;
  tempo?: "default" | "quick" | undefined;
  className?: string | undefined;
}

// 液态玻璃搜索默认启用光学折射材质：兼顾边缘折射色散通透感与展开列表覆盖正文/图片时的 WCAG 4.5:1 可读对比度。
const DEFAULT_GLASS_SEARCH_OPTICS: Record<string, unknown> = Object.freeze({
  refraction: 1.25,
  dispersion: 0.16,
  rim: 1.05,
  inner: 0.4,
  reflection: 0.5,
  caustic: 0.4,
  mirror: 0.4,
  saturation: 1.55,
  dark: { tint: 0.62 },
});

function matchesSearchItem(item: SearchFieldItem, normalized: string): boolean {
  if (!normalized) return true;
  if (item.label.toLowerCase().includes(normalized)) return true;
  if (item.description?.toLowerCase().includes(normalized)) return true;
  return Boolean(
    item.keywords?.some((kw) => kw.toLowerCase().includes(normalized)),
  );
}

/**
 * 多源聚合搜索框：
 * - 液态玻璃主题下完整委托上游原版 GlassSearch（水滴图层分裂、异步搜索层接入、文本补全与弹窗生长）；
 * - 其他主题渲染统一令牌的多层搜索组合框（图层筛选胶囊 + 异步搜索 + 键盘上下/回车导航）。
 */
export function SearchField({
  layers,
  label,
  placeholder = "搜索…",
  onAction,
  onQueryChange,
  defaultLayer = null,
  onLayerChange,
  layersAfter,
  arrive,
  empty = "无匹配结果",
  limit = 50,
  surface,
  tint,
  blur,
  optics,
  tempo,
  className,
}: SearchFieldProps) {
  const extended = useLiquidGlassExtendedRuntime(true);
  const GlassSearch = extended.active ? extended.kit?.GlassSearch : undefined;
  const [query, setQuery] = React.useState("");
  const [activeLayer, setActiveLayer] = React.useState<string | null>(
    defaultLayer,
  );
  const [asyncItems, setAsyncItems] = React.useState<
    Record<string, SearchFieldItem[]>
  >({});
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const listboxId = React.useId();

  React.useEffect(() => {
    if (GlassSearch) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setAsyncItems({});
      return;
    }
    const controller = new AbortController();
    const targets = layers.filter(
      (layer) =>
        layer.search && (activeLayer === null || activeLayer === layer.value),
    );
    for (const layer of targets) {
      void layer
        .search?.(trimmed, controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          setAsyncItems((prev) => ({ ...prev, [layer.value]: items }));
        })
        .catch(() => {});
    }
    return () => controller.abort();
  }, [GlassSearch, activeLayer, layers, query]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleEntries = React.useMemo(() => {
    if (GlassSearch || !normalizedQuery) return [];
    const results: Array<{ item: SearchFieldItem; layer: SearchFieldLayer }> =
      [];
    for (const layer of layers) {
      if (activeLayer !== null && layer.value !== activeLayer) continue;
      for (const item of layer.items ?? []) {
        if (matchesSearchItem(item, normalizedQuery)) {
          results.push({ item, layer });
        }
      }
      for (const item of asyncItems[layer.value] ?? []) {
        results.push({ item, layer });
      }
    }
    return results.slice(0, limit);
  }, [GlassSearch, activeLayer, asyncItems, layers, limit, normalizedQuery]);

  React.useEffect(() => {
    setHighlightedIndex(0);
  }, [normalizedQuery, activeLayer]);

  if (GlassSearch) {
    const resolvedSurface = surface ?? "liquid";
    const resolvedTint =
      tint ?? (resolvedSurface === "liquid" ? 0.58 : undefined);
    const resolvedBlur =
      blur ?? (resolvedSurface === "liquid" ? 4.5 : undefined);
    const resolvedOptics =
      optics ??
      (resolvedSurface === "liquid" ? DEFAULT_GLASS_SEARCH_OPTICS : undefined);
    return (
      <GlassSearch
        layers={layers}
        label={label}
        placeholder={placeholder}
        {...(onAction !== undefined ? { onAction } : {})}
        {...(onQueryChange !== undefined ? { onQueryChange } : {})}
        defaultLayer={defaultLayer}
        {...(onLayerChange !== undefined ? { onLayerChange } : {})}
        {...(layersAfter !== undefined ? { layersAfter } : {})}
        {...(arrive !== undefined ? { arrive } : {})}
        empty={empty}
        limit={limit}
        surface={resolvedSurface}
        {...(resolvedTint !== undefined ? { tint: resolvedTint } : {})}
        {...(resolvedBlur !== undefined ? { blur: resolvedBlur } : {})}
        {...(resolvedOptics !== undefined ? { optics: resolvedOptics } : {})}
        {...(tempo !== undefined ? { tempo } : {})}
        {...(className !== undefined ? { className } : {})}
      />
    );
  }

  const selectLayer = (next: string | null) => {
    setActiveLayer(next);
    onLayerChange?.(next);
  };

  const runEntry = (entry: {
    item: SearchFieldItem;
    layer: SearchFieldLayer;
  }) => {
    if (entry.item.disabled) return;
    void onAction?.(entry.item, entry.layer);
    setQuery("");
    onQueryChange?.("");
  };

  return (
    <div
      data-slot="search-field"
      className={cn("relative flex w-full max-w-md flex-col gap-2", className)}
    >
      <div className="flex h-10 items-center gap-2 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] px-3 text-sm text-[var(--kf-fg)] transition-[border-color,background-color] duration-[var(--kf-duration-fast)] focus-within:border-[var(--kf-focus-ring)] focus-within:bg-[var(--kf-card)]">
        <SearchIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-[var(--kf-fg-subtle)]"
        />
        {activeLayer ? (
          <button
            type="button"
            onClick={() => selectLayer(null)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[var(--kf-accent)] px-2 py-0.5 text-xs font-medium text-[var(--kf-accent-fg)]"
          >
            <span>
              {layers.find((layer) => layer.value === activeLayer)?.label ??
                activeLayer}
            </span>
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        ) : null}
        <input
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded={Boolean(normalizedQuery)}
          aria-controls={listboxId}
          value={query}
          placeholder={placeholder}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            onQueryChange?.(next);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && visibleEntries.length > 0) {
              event.preventDefault();
              setHighlightedIndex((i) => (i + 1) % visibleEntries.length);
            } else if (event.key === "ArrowUp" && visibleEntries.length > 0) {
              event.preventDefault();
              setHighlightedIndex(
                (i) => (i - 1 + visibleEntries.length) % visibleEntries.length,
              );
            } else if (event.key === "Enter" && visibleEntries.length > 0) {
              event.preventDefault();
              const chosen = visibleEntries[highlightedIndex];
              if (chosen) runEntry(chosen);
            } else if (event.key === "Escape") {
              if (query) {
                setQuery("");
                onQueryChange?.("");
              } else if (activeLayer) {
                selectLayer(null);
              }
            } else if (
              event.key === "Backspace" &&
              !query &&
              activeLayer !== null
            ) {
              selectLayer(null);
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-inherit outline-none placeholder:text-[var(--kf-fg-subtle)]"
        />
      </div>

      {layers.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {layers.map((layer) => {
            const selected = activeLayer === layer.value;
            return (
              <button
                key={layer.value}
                type="button"
                aria-pressed={selected}
                onClick={() => selectLayer(selected ? null : layer.value)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors [&_svg]:size-3",
                  selected
                    ? "border-[var(--kf-primary)] bg-[var(--kf-primary)] text-[var(--kf-primary-fg)]"
                    : "border-[var(--kf-border)] bg-[var(--kf-bg-alt)] text-[var(--kf-fg-muted)] hover:text-[var(--kf-fg)]",
                )}
              >
                <span aria-hidden="true">{layer.icon}</span>
                <span>{layer.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {normalizedQuery ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label={label}
          className="flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 shadow-[var(--kf-shadow-md)]"
        >
          {visibleEntries.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-[var(--kf-fg-muted)]">
              {empty}
            </div>
          ) : (
            visibleEntries.map((entry, index) => {
              const highlighted = index === highlightedIndex;
              return (
                <button
                  key={`${entry.layer.value}:${entry.item.value}`}
                  type="button"
                  role="option"
                  aria-selected={highlighted}
                  disabled={entry.item.disabled}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onClick={() => runEntry(entry)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2.5 rounded-[var(--kf-radius-sm)] px-2.5 py-2 text-left text-sm transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
                    highlighted
                      ? "bg-[var(--kf-accent)] text-[var(--kf-accent-fg)]"
                      : "text-[var(--kf-fg)] hover:bg-[var(--kf-surface-hover)]",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="text-[var(--kf-fg-muted)]"
                  >
                    {entry.item.icon ?? entry.layer.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {entry.item.label}
                    </span>
                    {entry.item.description ? (
                      <span className="block truncate text-xs text-[var(--kf-fg-muted)]">
                        {entry.item.description}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--kf-fg-subtle)]">
                    {entry.layer.label}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
