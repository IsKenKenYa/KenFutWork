"use client";

import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { FocusScope } from "@radix-ui/react-focus-scope";
import type { ChangeDetails } from "@ui-sdk/core";
import type { PopoverOpenChangeReason } from "@ui-sdk/core/popover";
import { XIcon } from "lucide-react";
import {
  Dialog as DialogPrimitive,
  Popover as PopoverPrimitive,
  Slot,
  Tooltip as TooltipPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import {
  FloatingSurfaceContext,
  SurfaceDecoration,
  useThemeComponents,
  withPanelSurface,
} from "../theme/components.js";
import { Button } from "./actions.js";

export type DialogSize = "sm" | "md" | "lg" | "xl";

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-4xl",
};

type DialogContextValue = {
  open: boolean;
  registerKeepMounted: () => void;
};

const DialogContext = React.createContext<DialogContextValue | null>(null);

/** 全站唯一弹窗原语：固定 4 档尺寸与 Header / Body / Footer 骨架，同时兼容 keepMounted 场景。 */
export function Dialog({
  open: openProp,
  defaultOpen,
  onOpenChange,
  modal: modalProp,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(
    defaultOpen ?? false,
  );
  const [hasKeepMounted, setHasKeepMounted] = React.useState(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : uncontrolledOpen;

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );

  const registerKeepMounted = React.useCallback(() => {
    setHasKeepMounted(true);
  }, []);

  const contextValue = React.useMemo(
    () => ({ open, registerKeepMounted }),
    [open, registerKeepMounted],
  );

  const effectiveModal =
    modalProp !== undefined ? modalProp : hasKeepMounted ? false : undefined;

  return (
    <DialogContext.Provider value={contextValue}>
      <DialogPrimitive.Root
        data-slot="dialog"
        {...(openProp !== undefined ? { open: openProp } : {})}
        {...(defaultOpen !== undefined ? { defaultOpen } : {})}
        {...(effectiveModal !== undefined ? { modal: effectiveModal } : {})}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </DialogContext.Provider>
  );
}

export function DialogTrigger(
  props: React.ComponentProps<typeof DialogPrimitive.Trigger>,
) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

export function DialogPortal({
  keepMounted: _keepMounted,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal> & {
  keepMounted?: boolean;
}) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

export function DialogClose(
  props: React.ComponentProps<typeof DialogPrimitive.Close>,
) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/50 duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  children,
  size = "md",
  showCloseButton = true,
  closeLabel = "关闭对话框",
  portalProps,
  overlayProps,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: DialogSize;
  showCloseButton?: boolean;
  closeLabel?: string;
  portalProps?: React.ComponentProps<typeof DialogPrimitive.Portal> & {
    keepMounted?: boolean;
  };
  overlayProps?: React.ComponentProps<typeof DialogPrimitive.Overlay>;
}) {
  const {
    keepMounted,
    forceMount: portalForceMount,
    ...restPortalProps
  } = portalProps ?? {};
  const dialogContext = React.useContext(DialogContext);
  const isOpen = dialogContext?.open ?? true;
  const hasOpenedRef = React.useRef(isOpen);
  if (isOpen) hasOpenedRef.current = true;
  const registerKeepMounted = dialogContext?.registerKeepMounted;

  React.useLayoutEffect(() => {
    if (keepMounted) registerKeepMounted?.();
  }, [keepMounted, registerKeepMounted]);

  const shouldKeepMounted = Boolean(keepMounted && hasOpenedRef.current);
  const forceMount = shouldKeepMounted ? true : portalForceMount;
  const [contentEl, setContentEl] = React.useState<HTMLDivElement | null>(null);

  React.useLayoutEffect(() => {
    if (
      !shouldKeepMounted ||
      !isOpen ||
      !contentEl ||
      typeof document === "undefined"
    ) {
      return;
    }
    const modified: Array<{ el: Element; previous: string | null }> = [];
    for (const child of Array.from(document.body.children)) {
      if (child === contentEl || child.contains(contentEl)) continue;
      if (child.getAttribute("data-slot") === "dialog-overlay") continue;
      modified.push({ el: child, previous: child.getAttribute("aria-hidden") });
      child.setAttribute("aria-hidden", "true");
    }
    return () => {
      for (const { el, previous } of modified) {
        if (previous === null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", previous);
      }
    };
  }, [shouldKeepMounted, isOpen, contentEl]);

  return (
    <DialogPortal {...restPortalProps} {...(forceMount ? { forceMount } : {})}>
      <DialogOverlay
        {...(shouldKeepMounted ? { forceMount: true as const } : {})}
        {...overlayProps}
        className={cn(
          shouldKeepMounted && "data-[state=closed]:hidden",
          overlayProps?.className,
        )}
      />
      <DialogPrimitive.Content
        ref={setContentEl}
        data-slot="dialog-content"
        data-size={size}
        {...(shouldKeepMounted ? { forceMount: true as const } : {})}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid max-h-[min(88dvh,820px)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-[var(--kf-radius-xl)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-5 text-sm text-[var(--kf-fg)] shadow-[var(--kf-shadow-lg)] duration-150 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          DIALOG_SIZE_CLASS[size],
          shouldKeepMounted && "data-[state=closed]:hidden",
          className,
        )}
        {...props}
      >
        <SurfaceDecoration kind="panel" />
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={closeLabel}
              className="absolute top-3 right-3"
            >
              <XIcon aria-hidden="true" className="size-4" />
            </Button>
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export function DialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 pr-8", className)}
      {...props}
    />
  );
}

export function DialogBody({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn("min-w-0 space-y-3", className)}
      {...props}
    />
  );
}

export function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & { showCloseButton?: boolean }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-5 -mb-5 flex flex-col-reverse gap-2 rounded-b-[var(--kf-radius-xl)] border-t border-[var(--kf-border)] bg-[var(--kf-bg-alt)]/70 px-5 py-3.5 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton ? (
        <DialogPrimitive.Close asChild>
          <Button type="button" variant="outline">
            关闭
          </Button>
        </DialogPrimitive.Close>
      ) : null}
    </div>
  );
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "kf-heading text-base leading-snug font-semibold text-[var(--kf-fg)]",
        className,
      )}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-[var(--kf-fg-muted)]", className)}
      {...props}
    />
  );
}

/** 统一确认弹窗：危险操作默认将初始焦点落在安全取消按钮上（遵循无障碍规范）。 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  destructive = false,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}) {
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        onOpenAutoFocus={(event) => {
          if (destructive && cancelRef.current) {
            event.preventDefault();
            cancelRef.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            ref={cancelRef}
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={busy}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ── 抽屉面板（Sheet） ── */
export const Sheet = Dialog;
export const SheetTrigger = DialogTrigger;
export const SheetClose = DialogClose;

const SHEET_SIDE_CLASS = {
  right:
    "inset-y-0 right-0 h-dvh w-full max-w-md border-l border-[var(--kf-border-strong)] rounded-l-[var(--kf-radius-xl)]",
  left: "inset-y-0 left-0 h-dvh w-full max-w-sm border-r border-[var(--kf-border-strong)] rounded-r-[var(--kf-radius-xl)]",
  bottom:
    "inset-x-0 bottom-0 max-h-[85dvh] w-full border-t border-[var(--kf-border-strong)] rounded-t-[var(--kf-radius-xl)] pb-[max(1.25rem,var(--kf-safe-bottom))]",
} as const;

export function SheetContent({
  side = "right",
  className,
  children,
  closeLabel = "关闭抽屉",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  side?: keyof typeof SHEET_SIDE_CLASS;
  closeLabel?: string;
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "fixed z-50 flex flex-col gap-4 overflow-y-auto bg-[var(--kf-popover)] p-5 text-sm text-[var(--kf-fg)] shadow-[var(--kf-shadow-lg)] duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          SHEET_SIDE_CLASS[side],
          className,
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={closeLabel}
            className="absolute top-3 right-3"
          >
            <XIcon aria-hidden="true" className="size-4" />
          </Button>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export const SheetHeader = DialogHeader;
export const SheetBody = DialogBody;
export const SheetFooter = DialogFooter;
export const SheetTitle = DialogTitle;
export const SheetDescription = DialogDescription;

/* ── 气泡浮层（Popover） ── */
type ThemePopover = NonNullable<
  ReturnType<
    typeof import("../theme/components.js").useThemeComponents
  >["Popover"]
>;
type RadixPopoverAnchorProps = React.ComponentProps<
  typeof PopoverPrimitive.Anchor
>;
type RadixPopoverContentProps = React.ComponentProps<
  typeof PopoverPrimitive.Content
> & {
  initialFocus?: string;
  finalFocus?: string;
};
type ContentCallbacks = Pick<
  RadixPopoverContentProps,
  | "onInteractOutside"
  | "onEscapeKeyDown"
  | "onFocusOutside"
  | "onPointerDownOutside"
>;
type AnchorSource = NonNullable<RadixPopoverAnchorProps["virtualRef"]>;
type ActivePopoverValue = {
  theme: ThemePopover | null;
  open: boolean;
  anchor: AnchorSource | null;
  setAnchor: React.Dispatch<React.SetStateAction<AnchorSource | null>>;
  callbacks: React.RefObject<ContentCallbacks>;
};
const ActivePopover = React.createContext<ActivePopoverValue | null>(null);
const popoverTriggerLayout =
  /^(?:\[app-region:no-drag\]|shrink(?:-\d+)?|grow(?:-\d+)?|flex(?:-\S+)?|gap-\S+|justify-\S+|self-\S+|-?m[xytrbl]?-\S+|min-w-\S+|max-w-\S+)$/;

export function usePopoverTheme(): ThemePopover | null {
  return React.useContext(ActivePopover)?.theme ?? null;
}

type DefinedProps<T extends object> = {
  [Key in keyof T]?: Exclude<T[Key], undefined>;
};

function withoutUndefined<T extends object>(props: T): DefinedProps<T> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) result[key] = value;
  }
  return result as DefinedProps<T>;
}

type PopoverRootProps = React.ComponentProps<typeof PopoverPrimitive.Root> & {
  from?: "top" | "bottom";
};

function shouldBlockDismissal(
  details: ChangeDetails<PopoverOpenChangeReason>,
  callbacks: ContentCallbacks,
): boolean {
  if (details.reason === "escape-key" && callbacks.onEscapeKeyDown) {
    // UI SDK 已处理浏览器的 Escape，调用方可单独取消这次关闭。
    const event = new KeyboardEvent("keydown", details.event);
    callbacks.onEscapeKeyDown(event);
    return event.defaultPrevented;
  }
  if (details.reason !== "outside-press" && details.reason !== "focus-out")
    return false;
  const handler =
    details.reason === "outside-press"
      ? callbacks.onPointerDownOutside
      : callbacks.onFocusOutside;
  const target = details.event?.target;
  if (!target || (!handler && !callbacks.onInteractOutside)) return false;
  // 与 Radix DismissableLayer 一样，两个回调共享同一个可取消事件。
  const event = new CustomEvent(`popover.${details.reason}`, {
    cancelable: true,
    detail: { originalEvent: details.event },
  });
  target.addEventListener(
    event.type,
    () => {
      if (details.reason === "outside-press") {
        const press = event as CustomEvent<{ originalEvent: PointerEvent }>;
        callbacks.onPointerDownOutside?.(press);
        callbacks.onInteractOutside?.(press);
      } else {
        const focus = event as CustomEvent<{ originalEvent: FocusEvent }>;
        callbacks.onFocusOutside?.(focus);
        callbacks.onInteractOutside?.(focus);
      }
    },
    { once: true },
  );
  return !target.dispatchEvent(event);
}

export function Popover({ from, ...props }: PopoverRootProps) {
  const theme = useThemeComponents();
  const popover = theme.Popover ?? null;
  const { open, defaultOpen, onOpenChange, ...rootRest } = props;
  const [localOpen, setLocalOpen] = React.useState(defaultOpen ?? false);
  const visible = open ?? localOpen;
  const [anchor, setAnchor] = React.useState<AnchorSource | null>(null);
  const callbacks = React.useRef<ContentCallbacks>({});
  const value = React.useMemo<ActivePopoverValue>(
    () => ({ theme: popover, open: visible, anchor, setAnchor, callbacks }),
    [popover, visible, anchor],
  );
  const handleOpenChange = React.useCallback(
    (nextOpen: boolean, details: ChangeDetails<PopoverOpenChangeReason>) => {
      if (!nextOpen && shouldBlockDismissal(details, callbacks.current)) {
        details.cancel();
        return;
      }
      if (open === undefined) setLocalOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [open, onOpenChange],
  );
  return (
    <ActivePopover.Provider value={value}>
      {popover ? (
        <popover.Root
          {...withoutUndefined(rootRest)}
          {...(from !== undefined ? { from } : {})}
          open={visible}
          onOpenChange={handleOpenChange}
        />
      ) : (
        <PopoverPrimitive.Root data-slot="popover" {...props} />
      )}
    </ActivePopover.Provider>
  );
}

export function PopoverTrigger(
  props: React.ComponentProps<typeof PopoverPrimitive.Trigger>,
) {
  const popover = usePopoverTheme();
  if (!popover)
    return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
  const { asChild, children, className, ...trigger } = props;
  if (
    asChild &&
    React.isValidElement<
      React.ComponentProps<"button"> & {
        size?: string;
        variant?: string;
        bare?: boolean;
      }
    >(children)
  ) {
    const {
      size,
      variant: _variant,
      bare: _bare,
      className: layout,
      ...button
    } = children.props;
    const caption = layout?.includes("--windows-caption-control-width");
    return (
      <popover.Trigger
        {...withoutUndefined(button)}
        {...withoutUndefined(trigger)}
        className={cn(
          layout
            ?.split(/\s+/)
            .filter((item) => popoverTriggerLayout.test(item)),
          caption
            ? "h-full! w-[var(--windows-caption-control-width,46px)]! rounded-none! px-0!"
            : size?.startsWith("icon")
              ? "size-8! min-w-8! px-0! text-xs!"
              : size === "sm" || size === "xs"
                ? "h-8! px-2.5! text-xs!"
                : "h-9! px-3! text-xs!",
          className,
        )}
      />
    );
  }
  return (
    <popover.Trigger
      {...withoutUndefined(trigger)}
      {...(className !== undefined ? { className } : {})}
    >
      {children}
    </popover.Trigger>
  );
}

export function PopoverAnchor(props: RadixPopoverAnchorProps) {
  const popover = usePopoverTheme();
  if (!popover) {
    return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
  }
  return <ThemedPopoverAnchor {...props} />;
}

function ThemedPopoverAnchor({
  asChild,
  virtualRef,
  ref,
  ...props
}: RadixPopoverAnchorProps) {
  const setAnchor = React.useContext(ActivePopover)?.setAnchor;
  const element = React.useRef<HTMLDivElement>(null);
  const composedRef = useComposedRefs(ref, element);
  React.useLayoutEffect(() => {
    setAnchor?.(virtualRef ?? element);
    return () => setAnchor?.(null);
  }, [setAnchor, virtualRef]);
  if (virtualRef) return null;
  const Anchor = asChild ? Slot.Root : "div";
  return <Anchor ref={composedRef} data-slot="popover-anchor" {...props} />;
}

// 退出动画期间面板仍在页面中。只在展开时让 FocusScope 持有它，连续打开也能重新聚焦。
function PopoverFocusTarget({
  ref,
  ...props
}: React.ComponentProps<typeof Slot.Root>) {
  const open = React.useContext(ActivePopover)?.open;
  return <Slot.Root {...props} ref={open ? ref : null} />;
}

function ThemedPopoverContent({
  Content,
  align = "center",
  side,
  initialFocus,
  finalFocus,
  collisionPadding,
  avoidCollisions: _avoidCollisions,
  className,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onInteractOutside,
  onEscapeKeyDown,
  onFocusOutside,
  onPointerDownOutside,
  ...props
}: RadixPopoverContentProps & { Content: ThemePopover["Content"] }) {
  const context = React.useContext(ActivePopover);
  React.useLayoutEffect(() => {
    if (!context) return;
    context.callbacks.current = withoutUndefined({
      onInteractOutside,
      onEscapeKeyDown,
      onFocusOutside,
      onPointerDownOutside,
    });
    return () => {
      context.callbacks.current = {};
    };
  }, [
    context,
    onInteractOutside,
    onEscapeKeyDown,
    onFocusOutside,
    onPointerDownOutside,
  ]);
  const content = (
    <Content
      {...withoutUndefined(props)}
      anchor={context?.anchor?.current ?? null}
      over="edge"
      {...(typeof collisionPadding === "number" ? { collisionPadding } : {})}
      align={align}
      {...(side === "top" || side === "bottom" ? { side } : {})}
      className={cn("z-[60]", className)}
      initialFocus={onOpenAutoFocus ? "none" : (initialFocus ?? "auto")}
      finalFocus={onCloseAutoFocus ? "none" : (finalFocus ?? "trigger")}
    />
  );
  if (!onOpenAutoFocus && !onCloseAutoFocus) return content;
  // 只在面板实际出现时交给 Radix 调用焦点回调，未指定的方向沿用 UI SDK。
  return (
    <FocusScope
      asChild
      onMountAutoFocus={(event) => {
        if (onOpenAutoFocus) onOpenAutoFocus(event);
        else event.preventDefault();
      }}
      onUnmountAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (!onCloseAutoFocus || document.activeElement !== document.body)
          event.preventDefault();
      }}
    >
      <PopoverFocusTarget>{content}</PopoverFocusTarget>
    </FocusScope>
  );
}

export function PopoverContent(props: RadixPopoverContentProps) {
  const popover = usePopoverTheme();
  if (popover) {
    return (
      <FloatingSurfaceContext.Provider value={true}>
        <ThemedPopoverContent Content={popover.Content} {...props} />
      </FloatingSurfaceContext.Provider>
    );
  }
  const {
    className,
    align = "center",
    sideOffset = 4,
    initialFocus: _initialFocus,
    finalFocus: _finalFocus,
    ...rest
  } = props;
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "z-[60] flex w-72 origin-(--radix-popover-content-transform-origin) flex-col gap-4 rounded-xl bg-popover p-2.5 text-ui-base text-popover-foreground shadow-md border border-border overflow-hidden outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...rest}
      >
        {withPanelSurface(props)}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

export function PopoverHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-ui-base", className)}
      {...props}
    />
  );
}

export function PopoverTitle({
  className,
  ...props
}: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("text-ui-base font-medium", className)}
      {...props}
    />
  );
}

export function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

/* ── 提示（Tooltip） ── */
export function TooltipProvider({
  delayDuration = 280,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />;
}

export function Tooltip(
  props: React.ComponentProps<typeof TooltipPrimitive.Root>,
) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

export function TooltipTrigger(
  props: React.ComponentProps<typeof TooltipPrimitive.Trigger>,
) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-w-xs rounded-[var(--kf-radius-sm)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] px-2.5 py-1.5 text-xs text-[var(--kf-fg)] shadow-[var(--kf-shadow-sm)]",
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
