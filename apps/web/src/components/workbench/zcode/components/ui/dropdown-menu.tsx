import type * as React from "react";
import {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem as SharedCheckboxItem,
  DropdownMenuContent as SharedContent,
  DropdownMenuGroup as SharedGroup,
  DropdownMenuItem as SharedItem,
  DropdownMenuLabel as SharedLabel,
  DropdownMenuRadioGroup as SharedRadioGroup,
  DropdownMenuRadioItem as SharedRadioItem,
  DropdownMenuSeparator as SharedSeparator,
  DropdownMenuShortcut as SharedShortcut,
  DropdownMenuSubContent as SharedSubContent,
  DropdownMenuSubTrigger as SharedSubTrigger,
  useDropdownMenuTheme,
  withPanelSurface,
} from "@kenfutwork/ui";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { CheckIcon, ChevronRightIcon } from "lucide-react";

import { ControlHintTooltip } from "../../ControlHintTooltip";
import { cn } from "../lib/utils";
import { Button } from "./button";

function IconTrigger({ label, children }: { label: string; children: React.ReactNode }) {
  if (useDropdownMenuTheme()) {
    return (
      <DropdownMenuTrigger aria-label={label} title={label} className="size-7! px-0!">
        {children}
      </DropdownMenuTrigger>
    );
  }
  return (
    <ControlHintTooltip title={label}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className="shrink-0 text-foreground-subtle hover:text-foreground"
        >
          {children}
        </Button>
      </DropdownMenuTrigger>
    </ControlHintTooltip>
  );
}

export function DropdownMenuScrollArea({ children }: { children: React.ReactNode }) {
  return useDropdownMenuTheme()
    ? <div className="min-h-0 max-h-72 overflow-y-auto">{children}</div>
    : <>{children}</>;
}

export function DropdownMenuFooter({ children }: { children: React.ReactNode }) {
  const style = useDropdownMenuTheme()
    ? "shrink-0"
    : "sticky bottom-0 z-10 bg-menu after:absolute after:left-0 after:top-full after:h-1 after:w-full after:bg-menu after:content-['']";
  return <div className={style}>{children}</div>;
}

// 圆角规范迁移：旧菜单沿用 xl/lg，统一为独立外壳 lg、内部选项 md；子菜单重新起算。
function DropdownMenuContent({
  className,
  align = "start",
  sideOffset,
  scrollable,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & { scrollable?: boolean }) {
  if (useDropdownMenuTheme()) {
    return <SharedContent align={align} sideOffset={sideOffset} className={className} {...props} />;
  }
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset ?? 2}
        align={align}
        className={cn(
          // 共享菜单栈需要行距，且与 tooltip 同层时不能被辅助提示覆盖。
          // 菜单刚打开时根节点持有焦点；全局 focus reset 会清除普通 shadow-md，
          // 因此用 important focus 声明保证阴影从首帧到 item hover 始终一致。
          // 宽度不能用 w-(...) 绑定触发器宽度变量 --radix-dropdown-menu-trigger-width：图标按钮触发器只有
          // ~28px，实际宽度被 min-w-32 卡死在 128px，「恢复 User 默认」等较长菜单项被迫折行，
          // 全仓 40+ 处调用因此各自传 w-*/min-w-* 兜底。菜单不是 Select，宽度应按内容撑开
          // （Radix popper 外层是 min-width:max-content），只保留 min-w-32 下限，并用可用宽度
          // 变量做上限，窄屏 Web 端长文案才回退折行而不是撑出视口。
          "z-[60] flex flex-col gap-0.5 max-h-(--radix-dropdown-menu-content-available-height) max-w-(--radix-dropdown-menu-content-available-width) min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg border border-popover-border bg-menu p-1 text-foreground !shadow-md focus:!shadow-md focus-visible:!shadow-md duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          scrollable && "max-h-72 overflow-y-auto",
          className,
        )}
        {...props}
      >
        {withPanelSurface(props)}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  if (useDropdownMenuTheme()) return <SharedGroup className={className} {...props} />;
  return (
    <DropdownMenuPrimitive.Group
      data-slot="dropdown-menu-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  if (useDropdownMenuTheme()) {
    return <SharedItem {...props} variant={variant} inset={!!inset} className={className} />;
  }
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "group/dropdown-menu-item relative flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-ui-base/relaxed text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-inset:pl-7.5 data-[variant=destructive]:text-destructive data-[variant=destructive]:data-[highlighted]:bg-destructive data-[variant=destructive]:data-[highlighted]:text-destructive-foreground data-disabled:pointer-events-none data-disabled:text-foreground-subtlest data-disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-current data-[variant=destructive]:data-[highlighted]:*:[svg]:text-destructive-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  inset?: boolean;
}) {
  if (useDropdownMenuTheme()) {
    return (
      <SharedCheckboxItem {...props} inset={!!inset} className={className} checked={checked}>
        {children}
      </SharedCheckboxItem>
    );
  }
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex min-h-7 cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-ui-base text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-inset:pl-7.5 data-disabled:pointer-events-none data-disabled:text-foreground-subtlest data-disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
      {...(checked !== undefined ? { checked } : {})}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className="size-4 text-foreground-subtle" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  if (useDropdownMenuTheme()) return <SharedRadioGroup className={className} {...props} />;
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  compact,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & {
  inset?: boolean;
  compact?: boolean;
}) {
  const menu = useDropdownMenuTheme();
  if (menu) {
    return (
      <SharedRadioItem
        {...props}
        inset={!!inset}
        className={cn(className, compact && menu.compactItem)}
      >
        {children}
      </SharedRadioItem>
    );
  }
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex min-h-7 cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-ui-base text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-inset:pl-7.5 data-disabled:pointer-events-none data-disabled:text-foreground-subtlest data-disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        compact && "min-h-9 pl-2 pr-7",
        className,
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className="size-4 text-foreground-subtle" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  if (useDropdownMenuTheme()) return <SharedLabel {...props} className={className} inset={!!inset} />;
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "px-2 py-1.5 text-ui-base font-medium text-foreground-subtlest data-inset:pl-7.5",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  if (useDropdownMenuTheme()) return <SharedSeparator className={className} {...props} />;
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  if (useDropdownMenuTheme()) return <SharedShortcut className={className} {...props} />;
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto text-ui-xs tracking-widest text-foreground-subtlest group-data-[highlighted]/dropdown-menu-item:text-foreground-subtle",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  indicator,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
  indicator?: React.ReactNode;
}) {
  if (useDropdownMenuTheme()) {
    return (
      <SharedSubTrigger {...props} inset={!!inset} className={className}>
        {children}
      </SharedSubTrigger>
    );
  }
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "group/dropdown-menu-sub-trigger flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-ui-base text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-inset:pl-7.5 data-[state=open]:bg-menu-hover data-[state=open]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      {indicator ?? (
        <ChevronRightIcon className="ml-auto size-4 text-foreground-subtle group-data-[highlighted]/dropdown-menu-sub-trigger:text-foreground-subtle" />
      )}
    </DropdownMenuPrimitive.SubTrigger>
  );
}

function DropdownMenuSubContent({
  className,
  scrollable,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent> & { scrollable?: boolean }) {
  if (useDropdownMenuTheme()) return <SharedSubContent className={className} {...props} />;
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "z-[60] flex flex-col gap-0.5 min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden rounded-lg border border-popover-border bg-menu p-1 text-foreground !shadow-md focus:!shadow-md focus-visible:!shadow-md duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        scrollable && "max-h-72 overflow-y-auto",
        className,
      )}
      {...props}
    />
  );
}

export const Menu = {
  Root: DropdownMenu,
  Trigger: DropdownMenuTrigger,
  IconTrigger,
  Content: DropdownMenuContent,
  Group: DropdownMenuGroup,
  Item: DropdownMenuItem,
  Label: DropdownMenuLabel,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
  Separator: DropdownMenuSeparator,
  Shortcut: DropdownMenuShortcut,
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
};

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
