"use client";

import { cva, type VariantProps } from "class-variance-authority";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
} from "lucide-react";
import {
  DropdownMenu as DropdownMenuPrimitive,
  Select as SelectPrimitive,
  Tabs as TabsPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import {
  LIQUID_GLASS_FIELD_OPTICS,
  LIQUID_GLASS_OVERLAY_OPTICS,
  LIQUID_GLASS_TRACK_OPTICS,
  useLiquidGlassRuntime,
} from "./liquid-glass-bridge.js";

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
            "relative isolate rounded-full border-transparent bg-white/55 p-1 backdrop-blur-md dark:bg-white/10",
          className,
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="hybrid"
            swell={false}
            optics={LIQUID_GLASS_TRACK_OPTICS}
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
              className="pointer-events-none absolute inset-0 rounded-full bg-white/90 shadow-[var(--kf-shadow-xs)] dark:bg-white/20 [[data-glass-moving]_&]:opacity-0"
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
  const blocksGlass =
    typeof className === "string" && SELECT_GLASS_SKIP_CLASS_RE.test(className);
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
        className,
      )}
      {...props}
    >
      {GlassLayer ? (
        <GlassLayer
          surface="hybrid"
          material={variant === "default" ? "tinted" : "clear"}
          swell={false}
          pull={false}
          optics={LIQUID_GLASS_FIELD_OPTICS}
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
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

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
          "relative z-[60] flex max-h-(--radix-select-content-available-height) min-w-[calc(var(--radix-select-trigger-width)+0.5rem)] origin-(--radix-select-content-transform-origin) flex-col rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 [app-region:no-drag]",
          liquidGlass.active
            ? "overflow-visible shadow-[var(--kf-shadow-md)]"
            : "overflow-x-hidden overflow-y-auto !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="hybrid"
            floating
            swell={false}
            optics={LIQUID_GLASS_OVERLAY_OPTICS}
          />
        ) : null}
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          data-position={position}
          className={cn(
            "flex flex-col gap-0.5 data-[position=popper]:w-full data-[position=popper]:min-w-(--radix-select-trigger-width)",
            liquidGlass.active && "min-h-0 flex-1 overflow-y-auto",
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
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
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      value={value === "" ? EMPTY_SELECT_VALUE : value}
      className={cn(
        "relative flex w-full cursor-pointer items-center gap-2 rounded-[var(--kf-radius-sm)] py-1.5 pr-8 pl-2.5 text-sm outline-none select-none data-[highlighted]:bg-[var(--kf-accent)] data-[highlighted]:text-[var(--kf-accent-fg)] data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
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
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(
        "px-2.5 py-1.5 text-xs text-[var(--kf-fg-muted)]",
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
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn(
        "pointer-events-none -mx-1 my-1 h-px bg-[var(--kf-border)]",
        className,
      )}
      {...props}
    />
  );
}

/* ── 下拉菜单（DropdownMenu） ── */
export function DropdownMenu(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Root>,
) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

export function DropdownMenuPortal(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>,
) {
  return (
    <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
  );
}

export function DropdownMenuTrigger(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>,
) {
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
    />
  );
}

export function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={cn(
          "z-[60] flex max-h-(--radix-dropdown-menu-content-available-height) min-w-36 origin-(--radix-dropdown-menu-content-transform-origin) flex-col gap-0.5 rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "shadow-[var(--kf-shadow-md)]"
            : "overflow-x-hidden overflow-y-auto !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
          liquidGlass.active && "overflow-visible",
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="hybrid"
            floating
            swell={false}
            optics={LIQUID_GLASS_OVERLAY_OPTICS}
          />
        ) : null}
        {liquidGlass.active ? (
          <div
            data-slot="dropdown-menu-scroll"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
          >
            {children}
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
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return (
    <DropdownMenuPrimitive.Group
      data-slot="dropdown-menu-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

export function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "px-2 py-1 text-xs font-medium text-[var(--kf-fg-muted)] data-inset:pl-7",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  closeOnClick = true,
  onSelect,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  closeOnClick?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      onSelect={(event) => {
        if (!closeOnClick) event.preventDefault();
        onSelect?.(event);
      }}
      className={cn(
        "group/dropdown-menu-item relative flex cursor-pointer items-center gap-2 rounded-[var(--kf-radius-sm)] px-2 py-1.5 text-sm outline-hidden select-none focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7 data-[variant=destructive]:text-[var(--kf-destructive)] data-[variant=destructive]:focus:bg-[var(--kf-destructive-surface)] data-[variant=destructive]:focus:text-[var(--kf-destructive)] data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSub(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>,
) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;
}

export function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  indicator,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
  indicator?: React.ReactNode;
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-[var(--kf-radius-sm)] px-2 py-1.5 text-sm outline-hidden select-none focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7 data-open:bg-[var(--kf-accent)] data-open:text-[var(--kf-accent-fg)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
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
  alignOffset = -3,
  sideOffset = 4,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        className={cn(
          "z-[60] flex max-h-(--radix-dropdown-menu-content-available-height) w-auto min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) flex-col gap-0.5 rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "shadow-[var(--kf-shadow-md)]"
            : "overflow-x-hidden overflow-y-auto !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
          liquidGlass.active && "overflow-visible",
        )}
        alignOffset={alignOffset}
        sideOffset={sideOffset}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer
            surface="hybrid"
            floating
            swell={false}
            optics={LIQUID_GLASS_OVERLAY_OPTICS}
          />
        ) : null}
        {liquidGlass.active ? (
          <div
            data-slot="dropdown-menu-sub-scroll"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
          >
            {children}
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
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-pointer items-center gap-2 rounded-[var(--kf-radius-sm)] py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...(checked !== undefined ? { checked } : {})}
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
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

export function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-pointer items-center gap-2 rounded-[var(--kf-radius-sm)] py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-[var(--kf-accent)] focus:text-[var(--kf-accent-fg)] data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50",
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
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-[var(--kf-border)]", className)}
      {...props}
    />
  );
}

export function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto font-mono text-xs tracking-wider text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    />
  );
}
