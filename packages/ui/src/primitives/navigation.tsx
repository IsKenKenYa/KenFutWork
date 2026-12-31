"use client";

import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { DismissableLayer } from "@radix-ui/react-dismissable-layer";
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
  FloatingSurfaceContext,
  useThemeComponents,
  withoutUndefined,
  withPanelSurface,
} from "../theme/components.js";

type ThemeComponents = ReturnType<typeof useThemeComponents>;
type ActiveMenu = NonNullable<ThemeComponents["Menu"]>;
const ActiveMenu: React.Context<ActiveMenu | null> =
  React.createContext<ActiveMenu | null>(null);

export function useDropdownMenuTheme(): ActiveMenu | null {
  return React.useContext(ActiveMenu);
}

const InMenuGroup = React.createContext(false);
const MenuRadioGroup = React.createContext<{
  value: string | undefined;
  handlers: Map<string, (event: Event) => void>;
} | null>(null);

/* ── 标签页（Tabs） ── */
const TabsValue = React.createContext<{
  value: string | null;
  orientation: "horizontal" | "vertical";
}>({ value: null, orientation: "horizontal" });
const ThemedTabsList = React.createContext(false);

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
  const { Tabs: tabs } = useThemeComponents();
  const track = React.useContext(TabsValue);
  const segmented = variant === "segmented" || variant === "default";
  // 终端和文档等平直标签栏允许滚动，只有胶囊形分段控件显示透镜。
  const decorated =
    tabs &&
    segmented &&
    !props.asChild &&
    !/\b(?:bg-transparent|rounded-none|overflow-(?:hidden|clip))\b/.test(
      className ?? "",
    );
  return (
    <ThemedTabsList.Provider value={!!decorated}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={variant}
        {...(decorated && tabs.list)}
        className={cn(
          "inline-flex items-center gap-1",
          segmented
            ? "w-fit rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] p-0.5"
            : "border-b border-[var(--kf-border)]",
          decorated && "border-transparent",
          decorated && tabs.list.className,
          className,
        )}
        {...props}
      >
        {decorated ? (
          <>
            <tabs.Track {...track} />
            {children}
          </>
        ) : (
          children
        )}
      </TabsPrimitive.List>
    </ThemedTabsList.Provider>
  );
}

export function TabsTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const theme = useThemeComponents();
  const track = React.useContext(TabsValue);
  const tabs = React.useContext(ThemedTabsList) && !props.asChild && theme.Tabs;
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex min-h-[var(--kf-control-h-sm)] cursor-pointer items-center justify-center gap-1.5 rounded-[var(--kf-radius-sm)] px-3 text-xs font-medium text-[var(--kf-fg-muted)] whitespace-nowrap transition-[background-color,color] duration-[var(--kf-duration-fast)] select-none hover:text-[var(--kf-fg)] data-[state=active]:bg-[var(--kf-card)] data-[state=active]:text-[var(--kf-fg)] data-[state=active]:shadow-[var(--kf-shadow-xs)] disabled:pointer-events-none disabled:opacity-50",
        className,
        tabs && tabs.trigger,
      )}
      {...props}
    >
      {tabs ? (
        <>
          {props.value === track.value && tabs.highlight}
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
  triggerRef?: React.RefCallback<HTMLButtonElement>;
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
  open,
  defaultOpen,
  onOpenChange,
  items,
  "aria-label": _ariaLabel,
  ...props
}: SelectProps) {
  const theme = useThemeComponents();
  const closeFocus =
    React.useRef<
      React.ComponentProps<typeof SelectPrimitive.Content>["onCloseAutoFocus"]
    >(undefined);
  const [uncontrolledValue, setUncontrolledValue] = React.useState<
    string | undefined
  >(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;
  // 切换组件时只将焦点交给原本聚焦的那个选择框。
  const focused = React.useRef(false);
  const triggerRef = React.useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    if (focused.current) node.focus({ preventScroll: true });
    return () => {
      focused.current = node.ownerDocument.activeElement === node;
    };
  }, []);
  // 主题加载完成时会更换 Root，已展开的列表和当前选项由公共组件保留。
  const [localOpen, setLocalOpen] = React.useState(defaultOpen ?? false);
  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (open === undefined) setLocalOpen(next);
      onOpenChange?.(next);
    },
    [open, onOpenChange],
  );
  const handleValueChange = React.useCallback(
    (next: string | null) => {
      if (next === null) return;
      if (value === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
    },
    [onValueChange, value],
  );
  const rootProps = {
    ...props,
    open: open ?? localOpen,
    onOpenChange: handleOpenChange,
  };
  const encodedDefault = encodeSelectValue(defaultValue);
  const contextValue = React.useMemo(
    () => ({ items, currentValue, closeFocus, triggerRef }),
    [items, currentValue, triggerRef],
  );

  // Radix 先登记最上层的控件，再让 UI SDK 把焦点移入列表。
  // 切换组件时也要等新按钮挂载。关闭仍立即生效。
  const activeSelect = React.useDeferredValue(
    rootProps.open && theme.Select ? theme.Select : null,
    null,
  );
  if (theme.Select) {
    return (
      <SelectContext.Provider value={contextValue}>
        {rootProps.open && <DismissableLayer hidden />}
        <theme.Select.Root
          {...rootProps}
          open={rootProps.open && activeSelect === theme.Select}
          value={currentValue ?? null}
          {...(defaultValue !== undefined && { defaultValue })}
          onValueChange={handleValueChange}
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
        value={encodeSelectValue(currentValue) ?? ""}
        {...(encodedDefault !== undefined
          ? { defaultValue: encodedDefault }
          : {})}
        onValueChange={(next) => handleValueChange(decodeSelectValue(next))}
        {...rootProps}
      />
    </SelectContext.Provider>
  );
}

export function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  const theme = useThemeComponents();
  if (theme.Select)
    return <theme.Select.Group className={className} {...props} />;
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("flex flex-col gap-0.5 scroll-my-1 p-1", className)}
      {...props}
    />
  );
}

// resize 大会话时 Select trigger 跟随基础控件批量重排，
// transition-all 会把布局/滚动条相关属性也动画化；这里限定为颜色过渡。
export const selectTriggerVariants = cva(
  "flex w-fit items-center justify-between gap-1.5 border whitespace-nowrap transition-colors outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 data-placeholder:text-foreground-subtlest *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        input:
          "border-input-border bg-input text-foreground hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused focus-visible:ring-0",
        default:
          "border-transparent bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-transparent text-foreground hover:bg-input/50 hover:text-foreground aria-expanded:bg-selected aria-expanded:text-foreground",
        secondary:
          "border-transparent bg-secondary text-foreground hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-foreground",
        ghost:
          "border-transparent bg-transparent text-foreground hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground",
        destructive:
          "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 aria-expanded:bg-destructive aria-expanded:text-destructive-foreground",
      },
      size: {
        xs: "h-5 rounded-sm pl-2 pr-1 text-ui-base [&_svg:not([class*='size-'])]:size-2.5",
        sm: "h-6 rounded-md pl-2 pr-1 text-ui-base/relaxed [&_svg:not([class*='size-'])]:size-3",
        default:
          "h-7 rounded-md pl-2 pr-1 text-ui-base/relaxed [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-8 rounded-lg pl-3 pr-2 text-ui-base [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: {
      variant: "input",
      size: "default",
    },
  },
);

export type SelectTriggerProps = React.ComponentProps<
  typeof SelectPrimitive.Trigger
> &
  VariantProps<typeof selectTriggerVariants> & {
    indicator?: React.ReactNode;
    hideChevron?: boolean;
    chevronClassName?: string;
  };

export function SelectTrigger({
  className,
  variant = "input",
  size = "default",
  children,
  indicator,
  hideChevron = false,
  chevronClassName,
  ref,
  ...props
}: SelectTriggerProps) {
  const theme = useThemeComponents();
  const triggerRef = useComposedRefs(
    ref,
    React.useContext(SelectContext).triggerRef,
  );
  if (theme.Select) {
    return (
      <theme.Select.Trigger
        ref={triggerRef}
        data-variant={variant}
        data-size={size}
        className={cn(
          selectTriggerVariants({ size, variant }),
          theme.Select.triggerClassName,
          className,
        )}
        indicator={indicator}
        {...props}
      >
        {children}
      </theme.Select.Trigger>
    );
  }
  return (
    <SelectPrimitive.Trigger
      ref={triggerRef}
      data-slot="select-trigger"
      data-variant={variant}
      data-size={size}
      className={cn(selectTriggerVariants({ variant, size }), className)}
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
                {indicator ?? (
                  <ChevronDownIcon className="pointer-events-none size-3.5 text-foreground-subtle" />
                )}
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
  const theme = useThemeComponents();
  const resolvedLabel =
    children !== undefined
      ? children
      : items && currentValue !== undefined
        ? items.find((item) => item.value === currentValue)?.label
        : undefined;
  // 空串值会被编码成内部占位值交给 Radix，值节点不再自动显示 placeholder；
  // 调用方未提供选中项时补回 placeholder，保持原生空值语义。
  const emptyValuePlaceholder =
    resolvedLabel === undefined && currentValue === ""
      ? props.placeholder
      : undefined;

  if (theme.Select)
    return (
      <theme.Select.Value
        data-slot="select-value"
        className={className}
        {...props}
      >
        {resolvedLabel ?? emptyValuePlaceholder}
      </theme.Select.Value>
    );
  return (
    <span data-slot="select-value" className={className}>
      <SelectPrimitive.Value {...props}>
        {resolvedLabel ?? emptyValuePlaceholder}
      </SelectPrimitive.Value>
    </span>
  );
}

// 圆角规范迁移：旧菜单沿用 xl/lg，统一为独立外壳 lg、内部选项 md；子菜单重新起算。
export function SelectContent({
  className,
  children,
  position = "item-aligned",
  align = "center",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const theme = useThemeComponents();
  const { closeFocus } = React.useContext(SelectContext);
  const { onCloseAutoFocus, collisionPadding } = props;
  React.useLayoutEffect(() => {
    if (theme.Select && closeFocus) closeFocus.current = onCloseAutoFocus;
  }, [theme.Select, closeFocus, onCloseAutoFocus]);
  if (theme.Select) {
    const { alignOffset, side } = props;
    return (
      <theme.Select.Content
        align={align}
        className={className}
        {...(alignOffset !== undefined && { alignOffset })}
        {...(side !== undefined && { side })}
        {...(props.style !== undefined && { style: props.style })}
        {...(props.onKeyDown !== undefined && { onKeyDown: props.onKeyDown })}
        {...(typeof collisionPadding === "number" && { collisionPadding })}
      >
        <FloatingSurfaceContext.Provider value={true}>
          <theme.Select.List>{children}</theme.Select.List>
        </FloatingSurfaceContext.Provider>
      </theme.Select.Content>
    );
  }
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        data-align-trigger={position === "item-aligned"}
        className={cn(
          // 可操作的 Select 必须高于 z-50 tooltip，避免提示遮住选项。
          "relative z-[60] max-h-(--radix-select-content-available-height) min-w-32 origin-(--radix-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg border border-popover-border bg-menu p-1 text-foreground shadow-md duration-100 data-[align-trigger=true]:animate-none data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 [app-region:no-drag]",
          className,
        )}
        position={position}
        align={align}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          data-position={position}
          className={cn(
            // popper 模式下如果把 viewport 高度锁成 trigger 高度，
            // 会导致菜单可视区域被压成一行，无法完整展开选项。
            // 这里仅保留宽度对齐，交给内容容器的 max-height 控制可视高度。
            // Select 选项过去紧贴排列；在真正承载选项的 viewport 统一保留 2px。
            "flex flex-col gap-0.5 data-[position=popper]:w-full data-[position=popper]:min-w-(--radix-select-trigger-width)",
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export type SelectItemProps = React.ComponentProps<
  typeof SelectPrimitive.Item
> & {
  trailing?: React.ReactNode;
};

export const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  SelectItemProps
>(({ className, children, trailing, value, ...props }, ref) => {
  const theme = useThemeComponents();
  if (theme.Select) {
    const { textValue, ...itemProps } = props;
    return (
      <theme.Select.Item
        ref={ref}
        value={value}
        className={className}
        label={textValue}
        {...itemProps}
      >
        {children}
        {trailing ? (
          <span className="ml-auto flex items-center">{trailing}</span>
        ) : null}
      </theme.Select.Item>
    );
  }
  return (
    <SelectPrimitive.Item
      ref={ref}
      data-slot="select-item"
      value={value === "" ? EMPTY_SELECT_VALUE : value}
      className={cn(
        "relative flex min-h-7 w-full cursor-default items-center gap-2 rounded-md px-2 py-1 text-ui-base/relaxed text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-disabled:pointer-events-none data-disabled:text-foreground-subtlest data-disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      {trailing ? (
        <span className="pointer-events-auto absolute right-2 flex items-center justify-center">
          {trailing}
        </span>
      ) : null}
      <span className="pointer-events-none absolute right-2 flex items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="pointer-events-none size-4 text-foreground-subtle" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
});

SelectItem.displayName = "SelectItem";

export function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  const theme = useThemeComponents();
  if (theme.Select)
    return <theme.Select.Label className={className} {...props} />;
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(
        "px-2 py-1.5 text-ui-base text-foreground-subtlest",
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
  const theme = useThemeComponents();
  if (theme.Select)
    return <theme.Select.Separator className={className} {...props} />;
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-menu py-1 text-foreground-subtle [&_svg:not([class*='size-'])]:size-3.5",
        className,
      )}
      {...props}
    >
      <ChevronUpIcon />
    </SelectPrimitive.ScrollUpButton>
  );
}

export function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-menu py-1 text-foreground-subtle [&_svg:not([class*='size-'])]:size-3.5",
        className,
      )}
      {...props}
    >
      <ChevronDownIcon />
    </SelectPrimitive.ScrollDownButton>
  );
}

/* ── 下拉菜单（DropdownMenu） ── */
export function DropdownMenu({
  presentation,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root> & {
  presentation?: "grow" | "stretch";
}) {
  const theme = useThemeComponents();
  const menu =
    presentation === "stretch"
      ? (theme.DropdownMenu ?? theme.Menu)
      : (theme.Menu ?? theme.DropdownMenu);
  const Root = menu?.Root ?? DropdownMenuPrimitive.Root;
  return (
    <ActiveMenu.Provider value={menu ?? null}>
      <Root data-slot="dropdown-menu" {...props} />
    </ActiveMenu.Provider>
  );
}

export function DropdownMenuPortal(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>,
) {
  if (React.useContext(ActiveMenu)) return <>{props.children}</>;
  return (
    <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
  );
}

export function DropdownMenuTrigger(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>,
) {
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    return (
      <menu.Trigger
        {...withoutUndefined(props)}
        onPointerDownCapture={(event) => {
          props.onPointerDownCapture?.(event);
          // WebKit 鼠标点击时保留原焦点，先聚焦触发器以便关闭后返回。
          if (
            !event.defaultPrevented &&
            event.pointerType === "mouse" &&
            event.button === 0
          ) {
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
      />
    );
  }
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
    />
  );
}

export function DropdownMenuContent({
  align = "start",
  alignOffset,
  side,
  sideOffset,
  portalled = true,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  portalled?: boolean;
}) {
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const {
      onCloseAutoFocus,
      collisionPadding,
      avoidCollisions: _avoidCollisions,
      ...content
    } = props;
    const finalFocus = onCloseAutoFocus
      ? () => {
          const event = new Event("closeAutoFocus", { cancelable: true });
          onCloseAutoFocus(event);
          return event.defaultPrevented &&
            document.activeElement instanceof HTMLElement
            ? document.activeElement
            : undefined;
        }
      : undefined;
    return (
      <FloatingSurfaceContext.Provider value={true}>
        <menu.Content
          {...withoutUndefined({
            ...content,
            "data-slot": "dropdown-menu-content",
            align,
            alignOffset,
            side,
            sideOffset,
            ...(typeof collisionPadding === "number"
              ? { collisionPadding }
              : {}),
            className: cn("z-[60]", className),
            ...(finalFocus ? { finalFocus } : {}),
          })}
        />
      </FloatingSurfaceContext.Provider>
    );
  }
  const Portal = portalled ? DropdownMenuPrimitive.Portal : React.Fragment;
  return (
    <Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        align={align}
        alignOffset={alignOffset ?? 0}
        side={side ?? "bottom"}
        sideOffset={sideOffset ?? 4}
        className={cn(
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-36 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] shadow-[var(--kf-shadow-md)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      >
        {withPanelSurface(props)}
      </DropdownMenuPrimitive.Content>
    </Portal>
  );
}

export function DropdownMenuGroup(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Group>,
) {
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { className, ...groupProps } = props;
    return (
      <InMenuGroup.Provider value={true}>
        <menu.Group
          {...withoutUndefined({
            ...groupProps,
            ...(className !== undefined ? { className } : {}),
          })}
        />
      </InMenuGroup.Provider>
    );
  }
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
  const menu = React.useContext(ActiveMenu);
  const inGroup = React.useContext(InMenuGroup);
  if (menu) {
    const Label = inGroup ? menu.Label : "div";
    return (
      <Label
        {...withoutUndefined({
          ...props,
          className: cn(
            "px-3.5 py-1 text-xs font-medium opacity-60",
            className,
          ),
        })}
      />
    );
  }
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
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { textValue, ...item } = props;
    return (
      <menu.Item
        {...withoutUndefined({
          ...item,
          ...(textValue !== undefined ? { label: textValue } : {}),
          destructive: variant === "destructive",
          closeOnSelect: closeOnClick,
          className: cn(inset && "pl-8", className),
          ...(onSelect ? { onSelect } : {}),
        })}
      />
    );
  }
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
  const menu = React.useContext(ActiveMenu);
  if (menu) return <menu.Sub {...withoutUndefined(props)} />;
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
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { style, ...triggerProps } = props;
    return (
      <menu.SubTrigger
        {...withoutUndefined({
          ...triggerProps,
          ...(style !== undefined ? { style } : {}),
          className: cn(inset && "pl-8", className),
        })}
      >
        {children}
      </menu.SubTrigger>
    );
  }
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
  alignOffset,
  sideOffset,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { collisionPadding, ...content } = props;
    return (
      <menu.SubContent
        {...withoutUndefined({
          ...content,
          alignOffset,
          sideOffset,
          ...(typeof collisionPadding === "number" ? { collisionPadding } : {}),
          className: cn("z-[61]", className),
        })}
      />
    );
  }
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "z-50 w-auto min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] shadow-[var(--kf-shadow-md)] duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className,
      )}
      alignOffset={alignOffset ?? -3}
      sideOffset={sideOffset ?? 4}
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
  const menu = React.useContext(ActiveMenu);
  const id = React.useId();
  if (menu) {
    const { onSelect, onCheckedChange, textValue, ...item } = props;
    return (
      <menu.CheckboxItem
        {...withoutUndefined({
          ...item,
          className: cn(inset && "pl-8", className),
          ...(textValue !== undefined ? { label: textValue } : {}),
          ...(checked !== undefined ? { checked: checked === true } : {}),
          closeOnSelect: true,
          onCheckedChange: (next: boolean, details: { cancel: () => void }) => {
            const event = new Event("select", { cancelable: true });
            onSelect?.(event);
            if (event.defaultPrevented) details.cancel();
            else onCheckedChange?.(next);
          },
        })}
        value={textValue ?? id}
      >
        {children}
      </menu.CheckboxItem>
    );
  }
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
  const menu = React.useContext(ActiveMenu);
  const handlers = React.useRef(
    new Map<string, (event: Event) => void>(),
  ).current;
  if (menu) {
    const { value, onValueChange, defaultValue, ...group } = props;
    return (
      <MenuRadioGroup.Provider value={{ value, handlers }}>
        <menu.RadioGroup
          {...withoutUndefined({
            ...group,
            ...(typeof defaultValue === "string" ? { defaultValue } : {}),
            ...(value !== undefined ? { value } : {}),
            onValueChange: (next: string, details: { cancel: () => void }) => {
              const event = new Event("select", { cancelable: true });
              handlers.get(next)?.(event);
              if (event.defaultPrevented) details.cancel();
              else onValueChange?.(next);
            },
          })}
        />
      </MenuRadioGroup.Provider>
    );
  }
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
  const menu = React.useContext(ActiveMenu);
  const group = React.useContext(MenuRadioGroup);
  const handlers = group?.handlers;
  const { onSelect, value } = props;
  React.useEffect(() => {
    if (!handlers || !onSelect) return;
    handlers.set(value, onSelect);
    return () => {
      handlers.delete(value);
    };
  }, [handlers, value, onSelect]);
  if (menu) {
    const { onSelect: _select, textValue, onClick, ...item } = props;
    return (
      <menu.RadioItem
        {...withoutUndefined({
          ...item,
          ...(textValue !== undefined ? { label: textValue } : {}),
          className: cn(inset && "pl-8", className),
          closeOnSelect: true,
          onClick: (event: React.MouseEvent<HTMLDivElement>) => {
            onClick?.(event);
            // 再次选择当前项时，UI SDK 不发送值变更事件。
            if (!item.disabled && value === group?.value)
              onSelect?.(event.nativeEvent);
          },
        })}
        value={value}
      >
        {children}
      </menu.RadioItem>
    );
  }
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
  const menu = React.useContext(ActiveMenu);
  if (menu)
    return (
      <menu.Separator
        {...withoutUndefined({
          ...props,
          ...(className !== undefined ? { className } : {}),
        })}
      />
    );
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
  const menu = React.useContext(ActiveMenu);
  if (menu)
    return (
      <menu.Shortcut
        {...withoutUndefined({
          ...props,
          ...(className !== undefined ? { className } : {}),
        })}
      />
    );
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
