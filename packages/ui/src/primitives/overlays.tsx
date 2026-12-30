"use client";

import type { ChangeDetails } from "@ui-sdk/core";
import type {
  PopoverFinalFocus,
  PopoverInitialFocus,
  PopoverOpenChangeReason,
} from "@ui-sdk/core/popover";
import { XIcon } from "lucide-react";
import {
  Dialog as DialogPrimitive,
  Popover as PopoverPrimitive,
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
type ContentCallbacks = {
  onOpenAutoFocus?:
    | ((
        event: Parameters<
          NonNullable<RadixPopoverContentProps["onOpenAutoFocus"]>
        >[0],
      ) => void)
    | undefined;
  onCloseAutoFocus?:
    | ((
        event: Parameters<
          NonNullable<RadixPopoverContentProps["onCloseAutoFocus"]>
        >[0],
      ) => void)
    | undefined;
  onInteractOutside?:
    | ((
        event: Parameters<
          NonNullable<RadixPopoverContentProps["onInteractOutside"]>
        >[0],
      ) => void)
    | undefined;
  onEscapeKeyDown?:
    | ((
        event: Parameters<
          NonNullable<RadixPopoverContentProps["onEscapeKeyDown"]>
        >[0],
      ) => void)
    | undefined;
  onFocusOutside?:
    | ((
        event: Parameters<
          NonNullable<RadixPopoverContentProps["onFocusOutside"]>
        >[0],
      ) => void)
    | undefined;
  onPointerDownOutside?:
    | ((
        event: Parameters<
          NonNullable<RadixPopoverContentProps["onPointerDownOutside"]>
        >[0],
      ) => void)
    | undefined;
};
type AnchorSource =
  | { kind: "element"; element: HTMLElement | null }
  | {
      kind: "virtual";
      ref: React.RefObject<
        HTMLElement | { getBoundingClientRect: () => DOMRect } | null
      > | null;
    };
type PopoverRuntime = {
  callbacks: React.MutableRefObject<ContentCallbacks>;
};
type ActivePopoverValue = {
  theme: ThemePopover | null;
  anchor: AnchorSource | null;
  setAnchor: React.Dispatch<React.SetStateAction<AnchorSource | null>>;
  runtime: PopoverRuntime;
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

type ResolvableAnchor = HTMLElement | { getBoundingClientRect: () => DOMRect };

function anchorFromSource(
  source: AnchorSource | null,
): ResolvableAnchor | undefined {
  if (!source) return undefined;
  if (source.kind === "element") return source.element ?? undefined;
  const current = source.ref?.current ?? null;
  if (!current) return undefined;
  if (current instanceof HTMLElement) return current;
  if (typeof current.getBoundingClientRect === "function") return current;
  return undefined;
}

/** 把 Radix 的外部事件转为可被调用方阻止的独立事件对象。 */
function syntheticEvent(
  original: Event | undefined,
  currentTarget: HTMLElement | null = null,
  useTargetAsCurrent = false,
) {
  let prevented = false;
  const base = original ?? new Event("synthetic", { cancelable: true });
  const detail =
    original &&
    "detail" in original &&
    typeof original.detail === "object" &&
    original.detail !== null &&
    "originalEvent" in original.detail
      ? original.detail
      : { originalEvent: base };
  return new Proxy(base, {
    get(target, property) {
      if (property === "preventDefault") {
        return () => {
          prevented = true;
        };
      }
      if (property === "defaultPrevented") return prevented;
      if (property === "detail") return detail;
      if (property === "currentTarget") {
        return currentTarget ?? (target as Event).currentTarget;
      }
      if (property === "target" && useTargetAsCurrent && currentTarget) {
        return currentTarget;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as Event & { defaultPrevented: boolean };
}

function shouldBlockDismissal(
  details: ChangeDetails<PopoverOpenChangeReason>,
  callbacks: ContentCallbacks,
): boolean {
  if (details.reason === "escape-key") {
    const event = syntheticEvent(details.event);
    callbacks.onEscapeKeyDown?.(
      event as Parameters<NonNullable<ContentCallbacks["onEscapeKeyDown"]>>[0],
    );
    return event.defaultPrevented;
  }
  if (details.reason === "outside-press") {
    const pointerEvent = syntheticEvent(details.event);
    callbacks.onPointerDownOutside?.(
      pointerEvent as Parameters<
        NonNullable<ContentCallbacks["onPointerDownOutside"]>
      >[0],
    );
    const interactEvent = syntheticEvent(details.event);
    callbacks.onInteractOutside?.(
      interactEvent as Parameters<
        NonNullable<ContentCallbacks["onInteractOutside"]>
      >[0],
    );
    return pointerEvent.defaultPrevented || interactEvent.defaultPrevented;
  }
  if (details.reason === "focus-out") {
    const focusEvent = syntheticEvent(details.event);
    callbacks.onFocusOutside?.(
      focusEvent as Parameters<
        NonNullable<ContentCallbacks["onFocusOutside"]>
      >[0],
    );
    const interactEvent = syntheticEvent(details.event);
    callbacks.onInteractOutside?.(
      interactEvent as Parameters<
        NonNullable<ContentCallbacks["onInteractOutside"]>
      >[0],
    );
    // Radix 非模态浮层默认阻止焦点移到外部关闭，这里保持相同行为。
    return true;
  }
  return false;
}

export function Popover({ from, ...props }: PopoverRootProps) {
  const theme = useThemeComponents();
  const popover = theme.Popover ?? null;
  const [anchor, setAnchor] = React.useState<AnchorSource | null>(null);
  const callbacks = React.useRef<ContentCallbacks>({});
  const runtime = React.useMemo<PopoverRuntime>(() => ({ callbacks }), []);
  const value = React.useMemo<ActivePopoverValue>(
    () => ({ theme: popover, anchor, setAnchor, runtime }),
    [popover, anchor, runtime],
  );
  const { onOpenChange, ...rootRest } = props;
  const handleOpenChange = React.useCallback(
    (nextOpen: boolean, details?: ChangeDetails<PopoverOpenChangeReason>) => {
      // UI SDK 的内部状态通知不带 details，直接转发给调用方。
      if (!details) {
        onOpenChange?.(nextOpen);
        return;
      }
      if (!nextOpen && shouldBlockDismissal(details, callbacks.current)) {
        details.cancel();
        return;
      }
      onOpenChange?.(nextOpen);
    },
    [onOpenChange],
  );
  return (
    <ActivePopover.Provider value={value}>
      {popover ? (
        <popover.Root
          {...(withoutUndefined(rootRest) as Record<string, unknown>)}
          {...(from !== undefined ? { from } : {})}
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
      React.ComponentProps<"button"> & { size?: string; variant?: string }
    >(children)
  ) {
    const {
      size,
      variant: _variant,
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

function ThemedPopoverAnchor(props: RadixPopoverAnchorProps) {
  const context = React.useContext(ActivePopover);
  const {
    asChild,
    children,
    virtualRef,
    ref: forwardedRef,
    className,
    style,
    ...rest
  } = props as RadixPopoverAnchorProps & {
    virtualRef?: React.RefObject<
      HTMLElement | { getBoundingClientRect: () => DOMRect } | null
    >;
  };
  const setAnchor = context?.setAnchor;
  const anchorRef = React.useRef<HTMLElement | null>(null);
  const childRefRef = React.useRef<React.Ref<HTMLElement> | undefined>(
    undefined,
  );
  const forwardedRefRef = React.useRef(forwardedRef);
  forwardedRefRef.current = forwardedRef;
  const handleRef = React.useCallback(
    (node: HTMLElement | null) => {
      anchorRef.current = node;
      setAnchor?.(node ? { kind: "element", element: node } : null);
      const outRef = forwardedRefRef.current as
        | React.Ref<HTMLDivElement>
        | undefined;
      if (typeof outRef === "function") outRef(node as HTMLDivElement | null);
      else if (outRef && typeof outRef === "object") {
        (outRef as React.MutableRefObject<HTMLDivElement | null>).current =
          node as HTMLDivElement | null;
      }
      const childRef = childRefRef.current as
        | React.Ref<HTMLDivElement>
        | undefined;
      if (typeof childRef === "function")
        childRef(node as HTMLDivElement | null);
      else if (childRef && typeof childRef === "object") {
        (childRef as React.MutableRefObject<HTMLDivElement | null>).current =
          node as HTMLDivElement | null;
      }
    },
    [setAnchor],
  );
  React.useLayoutEffect(() => {
    if (!virtualRef) return undefined;
    setAnchor?.({
      kind: "virtual",
      ref: virtualRef as React.RefObject<
        HTMLElement | { getBoundingClientRect: () => DOMRect } | null
      >,
    });
    return () => setAnchor?.(null);
  }, [setAnchor, virtualRef]);
  if (virtualRef) {
    return null;
  }
  if (asChild) {
    const child = React.Children.only(children) as React.ReactElement<{
      ref?: React.Ref<HTMLElement>;
    }>;
    childRefRef.current = child.props.ref;
    return React.cloneElement(child, {
      ...(rest as Record<string, unknown>),
      ...(className !== undefined ? { className } : {}),
      ...(style !== undefined ? { style } : {}),
      ref: handleRef,
    });
  }
  return (
    <div
      ref={handleRef}
      data-slot="popover-anchor"
      className={className}
      style={style}
      {...(rest as React.ComponentProps<"div">)}
    >
      {children}
    </div>
  );
}

function ThemedPopoverContent({
  popover,
  align,
  side,
  initialFocus,
  finalFocus,
  collisionPadding,
  className,
  content,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onInteractOutside,
  onEscapeKeyDown,
  onFocusOutside,
  onPointerDownOutside,
}: {
  popover: ThemePopover;
  align: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right" | "start" | "end" | undefined;
  initialFocus?: string | undefined;
  finalFocus?: string | undefined;
  collisionPadding?: number | undefined;
  className?: string | undefined;
  content: Omit<
    React.ComponentProps<typeof PopoverPrimitive.Content>,
    | "className"
    | "align"
    | "side"
    | "sideOffset"
    | "collisionPadding"
    | "onOpenAutoFocus"
    | "onCloseAutoFocus"
    | "onInteractOutside"
    | "onEscapeKeyDown"
    | "onFocusOutside"
    | "onPointerDownOutside"
  >;
  onOpenAutoFocus: ContentCallbacks["onOpenAutoFocus"];
  onCloseAutoFocus: ContentCallbacks["onCloseAutoFocus"];
  onInteractOutside: ContentCallbacks["onInteractOutside"];
  onEscapeKeyDown: ContentCallbacks["onEscapeKeyDown"];
  onFocusOutside: ContentCallbacks["onFocusOutside"];
  onPointerDownOutside: ContentCallbacks["onPointerDownOutside"];
}) {
  const context = React.useContext(ActivePopover);
  const callbacksRef = React.useRef<ContentCallbacks>({});
  callbacksRef.current = {
    onOpenAutoFocus,
    onCloseAutoFocus,
    onInteractOutside,
    onEscapeKeyDown,
    onFocusOutside,
    onPointerDownOutside,
  };
  const lastElementRef = React.useRef<HTMLElement | null>(null);
  const callerRef = (content as { ref?: React.Ref<HTMLElement> }).ref;
  const callerRefRef = React.useRef(callerRef);
  callerRefRef.current = callerRef;
  const handleContentRef = React.useCallback((node: HTMLElement | null) => {
    if (node) lastElementRef.current = node;
    const out = callerRefRef.current;
    if (typeof out === "function") out(node);
    else if (out && typeof out === "object") {
      (out as React.MutableRefObject<HTMLElement | null>).current = node;
    }
  }, []);
  React.useLayoutEffect(() => {
    if (context) context.runtime.callbacks.current = callbacksRef.current;
  });
  React.useLayoutEffect(() => {
    if (!onOpenAutoFocus) return;
    const content = lastElementRef.current;
    const event = syntheticEvent(undefined, content, true);
    onOpenAutoFocus(
      event as Parameters<NonNullable<ContentCallbacks["onOpenAutoFocus"]>>[0],
    );
    if (event.defaultPrevented || !content) return;
    const selector = initialFocus ?? "auto";
    if (selector === "none") return;
    if (selector === "content") {
      content.focus({ preventScroll: true });
      return;
    }
    if (selector === "auto") {
      const focusable = content.querySelector<HTMLElement>(
        "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]",
      );
      (focusable ?? content).focus({ preventScroll: true });
      return;
    }
    const target = content.querySelector<HTMLElement>(selector);
    (target ?? content).focus({ preventScroll: true });
    // 只在内容挂载时触发一次，与 Radix onOpenAutoFocus 一致。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { ref: _callerRef, ...contentProps } = content as typeof content & {
    ref?: React.Ref<HTMLElement>;
  };
  const anchor = anchorFromSource(context?.anchor ?? null);
  // 调用方的 onOpenAutoFocus 已在本组件挂载时处理，交给 UI SDK 的初始聚焦必须关闭。
  const resolvedInitialFocus: PopoverInitialFocus | undefined =
    onOpenAutoFocus !== undefined
      ? "none"
      : initialFocus !== undefined
        ? initialFocus
        : undefined;
  const resolvedFinalFocus: PopoverFinalFocus | undefined =
    onCloseAutoFocus !== undefined || finalFocus !== undefined
      ? () => {
          const handler = callbacksRef.current.onCloseAutoFocus;
          let prevented = false;
          if (handler) {
            const content = lastElementRef.current;
            const event = syntheticEvent(undefined, content, true);
            handler(
              event as Parameters<
                NonNullable<ContentCallbacks["onCloseAutoFocus"]>
              >[0],
            );
            prevented = event.defaultPrevented;
          }
          if (finalFocus !== undefined) {
            if (finalFocus === "none") return document.body;
            if (finalFocus === "trigger") return null;
            return document.querySelector<HTMLElement>(finalFocus);
          }
          if (prevented) {
            // preventDefault 表示不回到触发按钮：停在内容外的当前焦点，否则移出文档焦点。
            const active = document.activeElement;
            const content = lastElementRef.current;
            return active instanceof HTMLElement &&
              active !== document.body &&
              !content?.contains(active)
              ? active
              : document.body;
          }
          return null;
        }
      : undefined;
  const contentPropsWithoutUndefined = withoutUndefined(contentProps);
  return (
    <popover.Content
      {...(contentPropsWithoutUndefined as Record<string, unknown>)}
      {...(anchor !== undefined ? { anchor: anchor as never } : {})}
      ref={handleContentRef as never}
      over="edge"
      {...(typeof collisionPadding === "number" ? { collisionPadding } : {})}
      align={align}
      {...(side === "top" || side === "bottom" ? { side } : {})}
      className={cn("z-[60]", className)}
      {...(resolvedInitialFocus !== undefined
        ? { initialFocus: resolvedInitialFocus }
        : {})}
      {...(resolvedFinalFocus !== undefined
        ? { finalFocus: resolvedFinalFocus }
        : {})}
    />
  );
}

export function PopoverContent({
  className,
  align = "center",
  sideOffset,
  initialFocus,
  finalFocus,
  ...props
}: RadixPopoverContentProps) {
  const popover = usePopoverTheme();
  if (popover) {
    const {
      ref: _contentRef,
      side,
      onOpenAutoFocus,
      onCloseAutoFocus,
      onInteractOutside,
      onEscapeKeyDown,
      onFocusOutside,
      onPointerDownOutside,
      collisionPadding,
      avoidCollisions: _avoidCollisions,
      ...content
    } = props as RadixPopoverContentProps & {
      ref?: React.Ref<HTMLElement>;
    };
    return (
      <FloatingSurfaceContext.Provider value={true}>
        <ThemedPopoverContent
          popover={popover}
          align={align}
          side={side}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          collisionPadding={
            typeof collisionPadding === "number" ? collisionPadding : undefined
          }
          className={className}
          content={content}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          onInteractOutside={onInteractOutside}
          onEscapeKeyDown={onEscapeKeyDown}
          onFocusOutside={onFocusOutside}
          onPointerDownOutside={onPointerDownOutside}
        />
      </FloatingSurfaceContext.Provider>
    );
  }
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset ?? 6}
        className={cn(
          "z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-4 text-sm text-[var(--kf-fg)] shadow-[var(--kf-shadow-md)] duration-150 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 [app-region:no-drag]",
          className,
        )}
        {...props}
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
      className={cn("flex flex-col gap-1 text-sm", className)}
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
      className={cn("text-sm font-medium", className)}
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
