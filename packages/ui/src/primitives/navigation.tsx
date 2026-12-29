"use client";

import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import {
  DropdownMenu as DropdownMenuPrimitive,
  Select as SelectPrimitive,
  Tabs as TabsPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import {
  GlassFloatingSurfaceContext,
  useGlass,
  withGlassPanel,
} from "../theme/glass-decoration.js";

/* ── 标签页（Tabs） ── */
const TabsValue = React.createContext<{
  value: string | null;
  orientation: "horizontal" | "vertical";
}>({ value: null, orientation: "horizontal" });
const GlassTabsList = React.createContext(false);

export function Tabs({
  className,
  orientation = "horizontal",
  value,
  defaultValue,
  onValueChange,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const [selected, setSelected] = React.useState(defaultValue);
  const current = value ?? selected ?? null;
  const context = React.useMemo(
    () => ({ value: current, orientation }),
    [current, orientation],
  );
  return (
    <TabsValue.Provider value={context}>
      <TabsPrimitive.Root
        data-slot="tabs"
        orientation={orientation}
        {...(value !== undefined && { value })}
        {...(defaultValue !== undefined && { defaultValue })}
        onValueChange={(next) => {
          if (value === undefined) setSelected(next);
          onValueChange?.(next);
        }}
        className={cn("flex flex-col gap-3", className)}
        {...props}
      />
    </TabsValue.Provider>
  );
}

export function TabsList({
  className,
  variant = "segmented",
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & {
  variant?: "segmented" | "underline" | "default" | "line";
}) {
  const glass = useGlass();
  const track = React.useContext(TabsValue);
  const segmented = variant === "segmented" || variant === "default";
  // 终端和文档等平直标签栏允许滚动，只有胶囊形分段控件显示透镜。
  const lens =
    glass &&
    segmented &&
    !props.asChild &&
    !/\b(?:bg-transparent|rounded-none|overflow-(?:hidden|clip))\b/.test(
      className ?? "",
    );
  return (
    <GlassTabsList.Provider value={!!lens}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={variant}
        data-glass-host={lens ? "" : undefined}
        className={cn(
          "inline-flex items-center gap-1",
          segmented
            ? "w-fit rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-0.5"
            : "border-b border-[var(--kf-border)]",
          lens &&
            "relative isolate rounded-full border-transparent bg-white/70 p-1 backdrop-blur-md dark:bg-neutral-800/70",
          className,
        )}
        {...props}
      >
        {lens ? (
          <>
            <glass.GlassTrack {...track} />
            {children}
          </>
        ) : (
          children
        )}
      </TabsPrimitive.List>
    </GlassTabsList.Provider>
  );
}

export function TabsTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const glass = useGlass();
  const track = React.useContext(TabsValue);
  const lens = React.useContext(GlassTabsList) && glass && !props.asChild;
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex min-h-[var(--kf-control-h-sm)] cursor-pointer items-center justify-center gap-1.5 rounded-[var(--kf-radius-sm)] px-3 text-xs font-medium text-[var(--kf-fg-muted)] whitespace-nowrap transition-[background-color,color] duration-[var(--kf-duration-fast)] select-none hover:text-[var(--kf-fg)] data-[state=active]:bg-[var(--kf-card)] data-[state=active]:text-[var(--kf-fg)] data-[state=active]:shadow-[var(--kf-shadow-xs)] disabled:pointer-events-none disabled:opacity-50",
        className,
        lens &&
          "relative rounded-full data-[state=active]:bg-transparent data-[state=active]:shadow-none data-active:bg-transparent dark:data-active:bg-transparent [[data-glass-moving]_&]:transition-none",
      )}
      {...props}
    >
      {lens ? (
        <>
          {props.value === track.value && glass.highlight}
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
  closeFocus?: React.RefObject<
    React.ComponentProps<typeof SelectPrimitive.Content>["onCloseAutoFocus"]
  >;
}

const SelectContext = React.createContext<SelectContextValue>({
  items: undefined,
  currentValue: undefined,
});

function encodeSelectValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value === "" ? EMPTY_SELECT_VALUE : value;
}

function decodeSelectValue(value: string): string {
  return value === EMPTY_SELECT_VALUE ? "" : value;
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
  "aria-label": _ariaLabel,
  ...props
}: SelectProps) {
  const glass = useGlass();
  const closeFocus =
    React.useRef<
      React.ComponentProps<typeof SelectPrimitive.Content>["onCloseAutoFocus"]
    >(undefined);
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

  const encodedValue = encodeSelectValue(value);
  const encodedDefault = encodeSelectValue(defaultValue);
  const contextValue = React.useMemo(
    () => ({ items, currentValue, closeFocus }),
    [items, currentValue],
  );

  if (glass) {
    return (
      <SelectContext.Provider value={contextValue}>
        <glass.Select.Root
          {...props}
          {...(value !== undefined && { value })}
          {...(defaultValue !== undefined && { defaultValue })}
          onValueChange={(next) => {
            if (next === null) return;
            if (value === undefined) setUncontrolledValue(next);
            onValueChange?.(next);
          }}
          onOpenChangeComplete={(open) => {
            if (!open)
              closeFocus.current?.(
                new Event("closeAutoFocus", { cancelable: true }),
              );
          }}
        />
      </SelectContext.Provider>
    );
  }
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
      />
    </SelectContext.Provider>
  );
}

export function SelectGroup(
  props: React.ComponentProps<typeof SelectPrimitive.Group>,
) {
  const glass = useGlass();
  return glass ? (
    <glass.Select.Group {...props} />
  ) : (
    <SelectPrimitive.Group {...props} />
  );
}

export function SelectTrigger({
  className,
  children,
  hideChevron = false,
  chevronClassName,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  hideChevron?: boolean;
  chevronClassName?: string;
}) {
  const glass = useGlass();
  if (glass)
    return (
      <glass.Select.Trigger
        {...props}
        className={cn(
          "h-auto min-h-[var(--kf-control-h-md)] w-fit gap-2 px-3 py-1.5 text-sm",
          className,
        )}
        indicator={
          hideChevron ? null : chevronClassName ? (
            <ChevronDownIcon aria-hidden="true" className={chevronClassName} />
          ) : undefined
        }
      >
        {children}
      </glass.Select.Trigger>
    );
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        "flex min-h-[var(--kf-control-h-md)] cursor-pointer items-center justify-between gap-2 rounded-[var(--kf-radius-md)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] px-3 py-1.5 text-sm text-[var(--kf-fg)] whitespace-nowrap transition-[border-color,background-color] duration-[var(--kf-duration-fast)] hover:border-[var(--kf-border-strong)] disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-[var(--kf-fg-subtle)] data-[state=open]:border-[var(--kf-focus-ring)] [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {props.asChild ? (
        children
      ) : (
        <>
          {children}
          {hideChevron ? null : (
            <SelectPrimitive.Icon asChild>
              <span aria-hidden="true" className={chevronClassName}>
                <ChevronDownIcon className="size-3.5 text-[var(--kf-fg-muted)]" />
              </span>
            </SelectPrimitive.Icon>
          )}
        </>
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
  const glass = useGlass();
  const resolvedLabel =
    children !== undefined
      ? children
      : items && currentValue !== undefined
        ? items.find((item) => item.value === currentValue)?.label
        : undefined;

  if (glass)
    return (
      <glass.Select.Value
        data-slot="select-value"
        className={className}
        {...props}
      >
        {resolvedLabel}
      </glass.Select.Value>
    );
  return (
    <span data-slot="select-value" className={className}>
      <SelectPrimitive.Value {...props}>{resolvedLabel}</SelectPrimitive.Value>
    </span>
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
  const glass = useGlass();
  const { closeFocus } = React.useContext(SelectContext);
  const { onCloseAutoFocus, collisionPadding } = props;
  React.useLayoutEffect(() => {
    if (glass && closeFocus) closeFocus.current = onCloseAutoFocus;
  }, [glass, closeFocus, onCloseAutoFocus]);
  if (glass)
    return (
      <glass.Select.Content
        align={align}
        alignOffset={alignOffset}
        side={side}
        {...(typeof collisionPadding === "number" && { collisionPadding })}
        onKeyDown={props.onKeyDown}
        style={props.style}
        className={cn(
          "z-[60] flex min-w-[max(var(--anchor-width),9rem)] max-w-[calc(100vw-1rem)] flex-col text-sm [app-region:no-drag]",
          className,
        )}
      >
        <GlassFloatingSurfaceContext.Provider value={true}>
          <glass.Select.List>{children}</glass.Select.List>
        </GlassFloatingSurfaceContext.Provider>
      </glass.Select.Content>
    );
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        position={position}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-h-(--radix-select-content-available-height) min-w-[calc(var(--radix-select-trigger-width)+0.5rem)] origin-(--radix-select-content-transform-origin) overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] shadow-[var(--kf-shadow-md)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport>{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  value,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  const glass = useGlass();
  if (glass) {
    const { textValue, ...itemProps } = props;
    return (
      <glass.Select.Item
        value={value}
        label={textValue}
        className={cn("gap-2", className)}
        {...itemProps}
      >
        {children}
      </glass.Select.Item>
    );
  }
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
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="absolute right-2 flex items-center">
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
  const glass = useGlass();
  if (glass) return <glass.Select.Label className={className} {...props} />;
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
  const glass = useGlass();
  if (glass) return <glass.Select.Separator className={className} {...props} />;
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
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-36 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] shadow-[var(--kf-shadow-md)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      >
        {withGlassPanel(props)}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuGroup(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Group>,
) {
  return (
    <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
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
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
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
      <ChevronRightIcon aria-hidden="true" className="ml-auto size-4" />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

export function DropdownMenuSubContent({
  alignOffset = -3,
  sideOffset = 4,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "z-50 w-auto min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] shadow-[var(--kf-shadow-md)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className,
      )}
      alignOffset={alignOffset}
      sideOffset={sideOffset}
      {...props}
    />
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

export function DropdownMenuRadioGroup(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>,
) {
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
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
