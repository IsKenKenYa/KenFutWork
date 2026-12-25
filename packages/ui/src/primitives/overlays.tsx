"use client";

import { ChevronRightIcon, XIcon } from "lucide-react";
import {
  ContextMenu as ContextMenuPrimitive,
  Dialog as DialogPrimitive,
  Popover as PopoverPrimitive,
  Tooltip as TooltipPrimitive,
} from "radix-ui";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { Button } from "./actions.js";
import { useLiquidGlassRuntime } from "./liquid-glass-bridge.js";

export type DialogSize = "sm" | "md" | "lg" | "xl" | "auto";

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-4xl",
  auto: "",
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

const DIALOG_BLOCKS_GLASS_RE =
  /\b(?:bg-transparent|overflow-(?:hidden|clip|auto|scroll|y-auto|x-hidden))\b/;

export function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      data-glass-skip=""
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
  showOverlay = true,
  disableGlass = false,
  overlayClassName,
  closeLabel = "关闭对话框",
  portalProps,
  overlayProps,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: DialogSize;
  showCloseButton?: boolean;
  showOverlay?: boolean;
  disableGlass?: boolean;
  overlayClassName?: string;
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

  const liquidGlass = useLiquidGlassRuntime();
  const blocksGlassLayer =
    typeof className === "string" && DIALOG_BLOCKS_GLASS_RE.test(className);
  const enableGlass = liquidGlass.active && !disableGlass && !blocksGlassLayer;
  const GlassLayer = enableGlass ? liquidGlass.kit?.GlassLayer : undefined;

  return (
    <DialogPortal {...restPortalProps} {...(forceMount ? { forceMount } : {})}>
      {showOverlay ? (
        <DialogOverlay
          {...(shouldKeepMounted ? { forceMount: true as const } : {})}
          {...overlayProps}
          className={cn(
            shouldKeepMounted && "data-[state=closed]:hidden",
            overlayClassName,
            overlayProps?.className,
          )}
        />
      ) : null}
      <DialogPrimitive.Content
        ref={setContentEl}
        data-slot="dialog-content"
        data-size={size}
        data-glass-host={enableGlass ? "" : undefined}
        {...(shouldKeepMounted ? { forceMount: true as const } : {})}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid max-h-[min(88dvh,820px)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-[var(--kf-radius-xl)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-5 text-sm text-[var(--kf-fg)] shadow-[var(--kf-shadow-lg)] duration-150 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 [app-region:no-drag]",
          enableGlass ? "overflow-visible" : "overflow-y-auto",
          DIALOG_SIZE_CLASS[size],
          shouldKeepMounted && "data-[state=closed]:hidden",
          className,
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer surface="frosted" floating swell={false} />
        ) : null}
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={closeLabel}
              className="absolute top-3 right-3 z-20 [app-region:no-drag]"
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
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "min-w-0 space-y-3",
        liquidGlassActive && "max-h-[min(65dvh,640px)] overflow-y-auto",
        className,
      )}
      {...props}
    />
  );
}

export function DialogFooter({
  className,
  showCloseButton = false,
  plain = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
  plain?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        plain
          ? "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"
          : "-mx-5 -mb-5 flex flex-col-reverse gap-2 rounded-b-[var(--kf-radius-xl)] border-t border-[var(--kf-border)] bg-[var(--kf-bg-alt)]/70 px-5 py-3.5 sm:flex-row sm:justify-end",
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
  disableGlass = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  side?: keyof typeof SHEET_SIDE_CLASS;
  closeLabel?: string;
  disableGlass?: boolean;
}) {
  const liquidGlass = useLiquidGlassRuntime();
  const blocksGlassLayer =
    typeof className === "string" && DIALOG_BLOCKS_GLASS_RE.test(className);
  const enableGlass = liquidGlass.active && !disableGlass && !blocksGlassLayer;
  const GlassLayer = enableGlass ? liquidGlass.kit?.GlassLayer : undefined;

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        data-glass-host={enableGlass ? "" : undefined}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-[var(--kf-popover)] text-sm text-[var(--kf-fg)] shadow-[var(--kf-shadow-lg)] duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          SHEET_SIDE_CLASS[side],
          enableGlass ? "p-0" : "overflow-y-auto p-5",
          className,
          enableGlass && "overflow-visible p-0",
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer surface="frosted" floating swell={false} />
        ) : null}
        {enableGlass ? (
          <div
            data-slot="sheet-scroll"
            className={cn(
              "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5",
              side === "bottom" && "pb-[max(1.25rem,var(--kf-safe-bottom))]",
            )}
          >
            {children}
          </div>
        ) : (
          children
        )}
        <DialogPrimitive.Close asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={closeLabel}
            className="absolute top-3 right-3 z-20"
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
export function Popover(
  props: React.ComponentProps<typeof PopoverPrimitive.Root>,
) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

export function PopoverTrigger(
  props: React.ComponentProps<typeof PopoverPrimitive.Trigger>,
) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

export function PopoverAnchor(
  props: React.ComponentProps<typeof PopoverPrimitive.Anchor>,
) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

export function PopoverContent({
  className,
  align = "center",
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassCard = liquidGlass.active ? liquidGlass.kit?.GlassCard : undefined;
  const surfaceCard = liquidGlass.active
    ? liquidGlass.kit?.SURFACE_CARD
    : undefined;
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  if (liquidGlass.active && GlassCard && surfaceCard) {
    return (
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          asChild
          data-slot="popover-content"
          align={align}
          sideOffset={sideOffset}
          {...props}
        >
          <GlassCard
            {...surfaceCard}
            className={cn(
              "group/glass z-[60] w-72 origin-(--radix-popover-content-transform-origin) rounded-[26px] p-4 text-sm text-neutral-900 outline-none duration-150 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900",
              className,
              "overflow-visible!",
            )}
          >
            {children}
          </GlassCard>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    );
  }

  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "z-[60] w-72 origin-(--radix-popover-content-transform-origin) p-4 text-sm duration-150 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "overflow-visible rounded-[26px] border border-black/10 bg-white/80 text-neutral-900 shadow-[var(--kf-shadow-md)] dark:border-white/15 dark:bg-neutral-900/80 dark:text-white"
            : "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] text-[var(--kf-fg)] !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer surface="frosted" floating swell={false} />
        ) : null}
        {children}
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
      className={cn("text-sm font-medium text-[var(--kf-fg)]", className)}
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
      className={cn("text-xs text-[var(--kf-fg-muted)]", className)}
      {...props}
    />
  );
}

/* ── 右键上下文菜单（ContextMenu） ── */
export function ContextMenu(
  props: React.ComponentProps<typeof ContextMenuPrimitive.Root>,
) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

export function ContextMenuTrigger(
  props: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>,
) {
  return (
    <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />
  );
}

export function ContextMenuContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassCard = liquidGlass.active ? liquidGlass.kit?.GlassCard : undefined;
  const surfaceCard = liquidGlass.active
    ? liquidGlass.kit?.SURFACE_CARD
    : undefined;
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  if (liquidGlass.active && GlassCard && surfaceCard) {
    return (
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
          asChild
          data-slot="context-menu-content"
          {...props}
        >
          <GlassCard
            {...surfaceCard}
            className={cn(
              "group/glass z-[60] flex max-h-[80dvh] min-w-44 origin-(--radix-context-menu-content-transform-origin) flex-col gap-0.5 rounded-3xl p-1.5 text-sm text-neutral-900 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900",
              className,
              "overflow-visible!",
            )}
          >
            <div
              data-slot="context-menu-scroll"
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
            >
              {children}
            </div>
          </GlassCard>
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    );
  }

  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        className={cn(
          "z-[60] flex max-h-[80dvh] min-w-44 origin-(--radix-context-menu-content-transform-origin) flex-col gap-0.5 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "rounded-3xl border border-black/10 bg-white/80 p-1.5 text-neutral-900 shadow-[var(--kf-shadow-md)] dark:border-white/15 dark:bg-neutral-900/80 dark:text-white"
            : "overflow-hidden rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
          liquidGlass.active && "overflow-visible",
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer surface="frosted" floating swell={false} />
        ) : null}
        {liquidGlass.active ? (
          <div
            data-slot="context-menu-scroll"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
          >
            {children}
          </div>
        ) : (
          children
        )}
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "group/context-menu-item relative flex min-h-7 cursor-pointer items-center gap-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        liquidGlassActive
          ? "rounded-2xl px-3 py-1.5 font-medium data-[highlighted]:bg-current/10 data-[highlighted]:text-current data-inset:pl-8 data-[variant=destructive]:text-red-600 group-data-[glass-tone=dark]/glass:data-[variant=destructive]:text-red-400 data-[variant=destructive]:data-[highlighted]:bg-red-500/15 data-[variant=destructive]:data-[highlighted]:text-red-600 group-data-[glass-tone=dark]/glass:data-[variant=destructive]:data-[highlighted]:text-red-400"
          : "rounded-[var(--kf-radius-sm)] px-2 py-1 text-[var(--kf-fg)] data-[highlighted]:bg-[var(--kf-accent)] data-[highlighted]:text-[var(--kf-accent-fg)] data-inset:pl-7 data-[variant=destructive]:text-[var(--kf-destructive)] data-[variant=destructive]:data-[highlighted]:bg-[var(--kf-destructive-surface)] data-[variant=destructive]:data-[highlighted]:text-[var(--kf-destructive)]",
        className,
      )}
      {...props}
    />
  );
}

export function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn(
        "h-px",
        liquidGlassActive
          ? "mx-3 my-1 bg-current/15"
          : "-mx-1 my-1 bg-[var(--kf-border)]",
        className,
      )}
      {...props}
    />
  );
}

export function ContextMenuSub(
  props: React.ComponentProps<typeof ContextMenuPrimitive.Sub>,
) {
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;
}

export function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex min-h-7 cursor-pointer items-center gap-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        liquidGlassActive
          ? "rounded-2xl px-3 py-1.5 font-medium data-[highlighted]:bg-current/10 data-[highlighted]:text-current data-inset:pl-8 data-[state=open]:bg-current/10 data-[state=open]:text-current"
          : "rounded-[var(--kf-radius-sm)] px-2 py-1 text-[var(--kf-fg)] data-[highlighted]:bg-[var(--kf-accent)] data-[highlighted]:text-[var(--kf-accent-fg)] data-inset:pl-7 data-[state=open]:bg-[var(--kf-accent)] data-[state=open]:text-[var(--kf-accent-fg)]",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon aria-hidden="true" className="ml-auto size-4" />
    </ContextMenuPrimitive.SubTrigger>
  );
}

export function ContextMenuSubContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  const liquidGlass = useLiquidGlassRuntime();
  const GlassCard = liquidGlass.active ? liquidGlass.kit?.GlassCard : undefined;
  const surfaceCard = liquidGlass.active
    ? liquidGlass.kit?.SURFACE_CARD
    : undefined;
  const GlassLayer = liquidGlass.active
    ? liquidGlass.kit?.GlassLayer
    : undefined;

  if (liquidGlass.active && GlassCard && surfaceCard) {
    return (
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.SubContent
          asChild
          data-slot="context-menu-sub-content"
          {...props}
        >
          <GlassCard
            {...surfaceCard}
            className={cn(
              "group/glass z-[60] flex max-h-[80dvh] min-w-44 origin-(--radix-context-menu-content-transform-origin) flex-col gap-0.5 rounded-3xl p-1.5 text-sm text-neutral-900 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900",
              className,
              "overflow-visible!",
            )}
          >
            <div
              data-slot="context-menu-sub-scroll"
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
            >
              {children}
            </div>
          </GlassCard>
        </ContextMenuPrimitive.SubContent>
      </ContextMenuPrimitive.Portal>
    );
  }

  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        data-slot="context-menu-sub-content"
        data-glass-host={liquidGlass.active ? "" : undefined}
        className={cn(
          "z-[60] flex max-h-[80dvh] min-w-32 origin-(--radix-context-menu-content-transform-origin) flex-col gap-0.5 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          liquidGlass.active
            ? "rounded-3xl border border-black/10 bg-white/80 p-1.5 text-neutral-900 shadow-[var(--kf-shadow-md)] dark:border-white/15 dark:bg-neutral-900/80 dark:text-white"
            : "overflow-hidden rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-[var(--kf-fg)] !shadow-[var(--kf-shadow-md)] focus:!shadow-[var(--kf-shadow-md)] focus-visible:!shadow-[var(--kf-shadow-md)]",
          className,
          liquidGlass.active && "overflow-visible",
        )}
        {...props}
      >
        {GlassLayer ? (
          <GlassLayer surface="frosted" floating swell={false} />
        ) : null}
        {liquidGlass.active ? (
          <div
            data-slot="context-menu-sub-scroll"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto"
          >
            {children}
          </div>
        ) : (
          children
        )}
      </ContextMenuPrimitive.SubContent>
    </ContextMenuPrimitive.Portal>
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
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-w-xs rounded-[var(--kf-radius-sm)] border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] px-2.5 py-1.5 text-xs text-[var(--kf-fg)] shadow-[var(--kf-shadow-sm)]",
          liquidGlassActive &&
            "rounded-[var(--kf-radius-md)] bg-[color-mix(in_oklab,var(--kf-popover)_78%,transparent)] backdrop-blur-md",
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
