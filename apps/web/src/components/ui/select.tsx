/*
 * 按 shadcn 注册表模板（MIT，风格 radix-nova）编写的组件封装，运行时依赖 Radix UI（MIT，
 * radix-ui）与 lucide-react（ISC）。
 */
"use client";

import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import * as React from "react";
import { cn } from "@/lib/utils";

/** 自定义下拉（替换原生 <select>）：修原生 option 无法样式化的问题（蓝底系统菜单），高亮走灰色 token。 */

const EMPTY_SELECT_VALUE = "__kfw_select_empty__";

type SelectItemOption = { value: string; label: string };

interface SelectContextValue {
  items: readonly SelectItemOption[] | undefined;
  currentValue: string | undefined;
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

type SelectRootProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Root>,
  "value" | "defaultValue" | "onValueChange"
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  items?: readonly SelectItemOption[];
  "aria-label"?: string;
};

function Select({
  value,
  defaultValue,
  onValueChange,
  items,
  "aria-label": _ariaLabel,
  ...props
}: SelectRootProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState<
    string | undefined
  >(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;

  const handleValueChange = React.useCallback(
    (next: string) => {
      const decoded = decodeSelectValue(next);
      if (value === undefined) {
        setUncontrolledValue(decoded);
      }
      onValueChange?.(decoded);
    },
    [onValueChange, value],
  );

  const encodedValue = encodeSelectValue(value);
  const encodedDefault = encodeSelectValue(defaultValue);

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
      />
    </SelectContext.Provider>
  );
}

function SelectTrigger({
  className,
  children,
  /** 不显示右侧箭头（图标按钮当菜单用时，箭头会和图标叠在一起）。 */
  hideChevron = false,
  /** 箭头自己的类名：窄列下按容器查询隐藏（用户口径：缩小时除模型外别的箭头都不要显示）。 */
  chevronClassName,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  hideChevron?: boolean;
  chevronClassName?: string;
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        "flex cursor-pointer items-center justify-between gap-1.5 rounded-md border border-input bg-transparent px-2.5 py-1.5 text-sm whitespace-nowrap outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground data-[state=open]:border-ring [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {children}
      {hideChevron ? null : (
        <SelectPrimitive.Icon asChild>
          <span className={chevronClassName}>
            <ChevronDownIcon className="size-3.5 opacity-50" />
          </span>
        </SelectPrimitive.Icon>
      )}
    </SelectPrimitive.Trigger>
  );
}

function SelectValue({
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

  // Radix SelectValue 会丢弃 className，外层保留 data-slot="select-value" 与 className 以兼容容器查询。
  return (
    <span data-slot="select-value" className={className}>
      <SelectPrimitive.Value {...props}>{resolvedLabel}</SelectPrimitive.Value>
    </span>
  );
}

function SelectContent({
  className,
  children,
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  position = "popper",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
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
          "z-50 max-h-(--radix-select-content-available-height) min-w-[calc(var(--radix-select-trigger-width)+0.5rem)] origin-(--radix-select-content-transform-origin) overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport>{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({
  className,
  children,
  value,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      value={value === "" ? EMPTY_SELECT_VALUE : value}
      className={cn(
        "relative flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-sm outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="absolute right-2 flex items-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-3.5" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
