import * as React from "react";
import { GlassFloatingSurfaceContext, useGlass, withGlassPanel } from "@kenfutwork/ui";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { CheckIcon, ChevronRightIcon } from "lucide-react";

import { cn } from "../lib/utils";

type Glass = NonNullable<ReturnType<typeof useGlass>>;
const ActiveMenu = React.createContext<Glass["Menu"] | Glass["DropdownMenu"] | null>(null);
const InGroup = React.createContext(false);
const RadioGroup = React.createContext<{
  value: string | undefined;
  handlers: Map<string, (event: Event) => void>;
} | null>(null);

function DropdownMenu({
  glassBehavior,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root> & {
  glassBehavior?: "grow" | "stretch";
}) {
  const glass = useGlass();
  const menu = glass && glassBehavior ? (glassBehavior === "grow" ? glass.Menu : glass.DropdownMenu) : null;
  const Root = menu?.Root ?? DropdownMenuPrimitive.Root;
  return (
    <ActiveMenu.Provider value={menu}>
      <Root data-slot="dropdown-menu" {...props} />
    </ActiveMenu.Provider>
  );
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  if (React.useContext(ActiveMenu)) return <>{props.children}</>;
  return <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  const menu = React.useContext(ActiveMenu);
  if (menu) return (
    <menu.TriggerSlot.Provider value={true}>
      <menu.Trigger
        {...props}
        onPointerDownCapture={(event) => {
          props.onPointerDownCapture?.(event);
          // WebKit 鼠标点击按钮时保留原焦点，菜单关闭后会回到整个面板。
          if (!event.defaultPrevented && event.pointerType === "mouse" && event.button === 0) {
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
      />
    </menu.TriggerSlot.Provider>
  );
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

// 圆角规范迁移：旧菜单沿用 xl/lg，统一为独立外壳 lg、内部选项 md；子菜单重新起算。
function DropdownMenuContent({
  className,
  align = "start",
  sideOffset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { onCloseAutoFocus, collisionPadding, avoidCollisions: _avoidCollisions, ...content } = props;
    return (
      <GlassFloatingSurfaceContext.Provider value={true}>
        <menu.Content
          {...content}
          data-slot="dropdown-menu-content"
          align={align}
          sideOffset={sideOffset}
          collisionPadding={typeof collisionPadding === "number" ? collisionPadding : undefined}
          className={cn("z-[60]", className)}
          finalFocus={onCloseAutoFocus ? () => {
            const event = new Event("closeAutoFocus", { cancelable: true });
            onCloseAutoFocus(event);
            return event.defaultPrevented && document.activeElement instanceof HTMLElement
              ? document.activeElement : undefined;
          } : undefined}
        />
      </GlassFloatingSurfaceContext.Provider>
    );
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
          className,
        )}
        {...props}
      >
        {withGlassPanel(props)}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  const menu = React.useContext(ActiveMenu);
  if (menu) return (
    <InGroup.Provider value={true}>
      <menu.Group className={className} {...props} />
    </InGroup.Provider>
  );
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
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { textValue, ...item } = props;
    return (
      <menu.Item
        {...item}
        label={textValue}
        destructive={variant === "destructive"}
        className={cn(inset && "pl-8", className)}
      />
    );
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
  const menu = React.useContext(ActiveMenu);
  const id = React.useId();
  if (menu) {
    const { onSelect, onCheckedChange, textValue, ...item } = props;
    return (
      <menu.CheckboxItem
        {...item}
        className={cn(inset && "pl-8", className)}
        value={textValue ?? id}
        label={textValue}
        checked={checked === undefined ? undefined : checked === true}
        closeOnSelect
        onCheckedChange={(next, details) => {
          const event = new Event("select", { cancelable: true });
          onSelect?.(event);
          if (event.defaultPrevented) details.cancel();
          else onCheckedChange?.(next);
        }}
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
        "relative flex min-h-7 cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-ui-base text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-inset:pl-7.5 data-disabled:pointer-events-none data-disabled:text-foreground-subtlest data-disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      {...props}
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
  const menu = React.useContext(ActiveMenu);
  const handlers = React.useRef(new Map<string, (event: Event) => void>()).current;
  if (menu) {
    const { value, onValueChange, defaultValue, ...group } = props;
    return (
      <RadioGroup.Provider value={{ value, handlers }}>
        <menu.RadioGroup
          {...group}
          className={className}
          defaultValue={typeof defaultValue === "string" ? defaultValue : undefined}
          value={value}
          onValueChange={(next, details) => {
            const event = new Event("select", { cancelable: true });
            handlers.get(next)?.(event);
            if (event.defaultPrevented) details.cancel();
            else onValueChange?.(next);
          }}
        />
      </RadioGroup.Provider>
    );
  }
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
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & {
  inset?: boolean;
}) {
  const menu = React.useContext(ActiveMenu);
  const group = React.useContext(RadioGroup);
  const handlers = group?.handlers;
  const { onSelect, value } = props;
  React.useEffect(() => {
    if (!handlers || !onSelect) return;
    handlers.set(value, onSelect);
    return () => { handlers.delete(value); };
  }, [handlers, value, onSelect]);
  if (menu) {
    const { onSelect: _select, textValue, onClick, ...item } = props;
    return (
      <menu.RadioItem
        {...item}
        label={textValue}
        className={cn(inset && "pl-8", className)}
        closeOnSelect
        onClick={(event) => {
          onClick?.(event);
          // 再次选择当前项时，UI SDK 不发送值变更事件。
          if (!item.disabled && value === group?.value) onSelect?.(event.nativeEvent);
        }}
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
        "relative flex min-h-7 cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-ui-base text-foreground outline-hidden select-none data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-inset:pl-7.5 data-disabled:pointer-events-none data-disabled:text-foreground-subtlest data-disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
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
  const menu = React.useContext(ActiveMenu);
  const grouped = React.useContext(InGroup);
  if (menu) {
    const Label = grouped ? menu.Label : "div";
    return <Label {...props} className={cn("px-3.5 py-1 text-xs font-medium opacity-60", className)} />;
  }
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
  const menu = React.useContext(ActiveMenu);
  if (menu) return <menu.Separator className={className} />;
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  const menu = React.useContext(ActiveMenu);
  if (menu) return <menu.Shortcut className={className} {...props} />;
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

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  const menu = React.useContext(ActiveMenu);
  if (menu) return <menu.Sub {...props} />;
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;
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
  const menu = React.useContext(ActiveMenu);
  if (menu) return (
    <menu.SubTrigger className={cn(inset && "pl-8", className)} {...props}>
      {children}
    </menu.SubTrigger>
  );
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
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const menu = React.useContext(ActiveMenu);
  if (menu) {
    const { collisionPadding, ...content } = props;
    return <menu.SubContent
      {...content}
      collisionPadding={typeof collisionPadding === "number" ? collisionPadding : undefined}
      className={cn("z-[61]", className)}
    />;
  }
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "z-[60] flex flex-col gap-0.5 min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden rounded-lg border border-popover-border bg-menu p-1 text-foreground !shadow-md focus:!shadow-md focus-visible:!shadow-md duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className,
      )}
      {...props}
    />
  );
}

export const standardMenu = {
  Root: DropdownMenu,
  Trigger: DropdownMenuTrigger,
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
