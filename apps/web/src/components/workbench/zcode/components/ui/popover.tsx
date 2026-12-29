"use client";

import * as React from "react";
import { GlassFloatingSurfaceContext, useGlass, withGlassPanel } from "@kenfutwork/ui";
import { Popover as PopoverPrimitive } from "radix-ui";

import { cn } from "../lib/utils";

type GlassPopover = NonNullable<ReturnType<typeof useGlass>>["Popover"];
const ActivePopover = React.createContext<GlassPopover | null>(null);
const triggerLayout = /^(?:\[app-region:no-drag\]|shrink(?:-\d+)?|grow(?:-\d+)?|flex(?:-\S+)?|gap-\S+|justify-\S+|self-\S+|-?m[xytrbl]?-\S+|min-w-\S+|max-w-\S+)$/;

function Popover({
  glassBehavior, glassFrom, ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root> & {
  glassBehavior?: "morph";
  glassFrom?: "top" | "bottom";
}) {
  const glass = useGlass();
  const popover = glassBehavior === "morph" ? glass?.Popover : null;
  return (
    <ActivePopover.Provider value={popover ?? null}>
      {popover ? (
        <popover.Root from={glassFrom} {...props} />
      ) : (
        <PopoverPrimitive.Root data-slot="popover" {...props} />
      )}
    </ActivePopover.Provider>
  );
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  const popover = React.useContext(ActivePopover);
  if (popover) {
    const { asChild, children, className, ...trigger } = props;
    if (asChild && React.isValidElement<React.ComponentProps<"button"> & { size?: string; variant?: string }>(children)) {
      const { size, variant: _variant, className: layout, ...button } = children.props;
      const caption = layout?.includes("--windows-caption-control-width");
      return (
        <popover.Trigger
          {...button}
          {...trigger}
          className={cn(
            layout?.split(/\s+/).filter((item) => triggerLayout.test(item)),
            caption ? "h-full! w-[var(--windows-caption-control-width,46px)]! rounded-none! px-0!" :
              size?.startsWith("icon") ? "size-8! min-w-8! px-0! text-xs!" :
              size === "sm" || size === "xs" ? "h-8! px-2.5! text-xs!" : "h-9! px-3! text-xs!",
            className,
          )}
        />
      );
    }
    return <popover.Trigger {...trigger} className={className}>{children}</popover.Trigger>;
  }
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  align = "center",
  sideOffset,
  initialFocus,
  finalFocus,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  initialFocus?: string;
  finalFocus?: string;
}) {
  const popover = React.useContext(ActivePopover);
  if (popover) {
    const {
      side, onOpenAutoFocus: _onOpenAutoFocus, onCloseAutoFocus: _onCloseAutoFocus,
      collisionPadding, avoidCollisions: _avoidCollisions, ...content
    } = props;
    return (
      <GlassFloatingSurfaceContext.Provider value={true}>
        <popover.Content
          {...content}
          over="edge"
          collisionPadding={typeof collisionPadding === "number" ? collisionPadding : undefined}
          align={align}
          side={side === "top" ? "top" : "bottom"}
          sideOffset={sideOffset}
          className={cn("z-[60]", className)}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
        />
      </GlassFloatingSurfaceContext.Provider>
    );
  }
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset ?? 4}
        className={cn(
          // Popover 与 tooltip 同为 z-50 时，后挂载的辅助提示会覆盖正在操作的浮层。
          "z-[60] flex w-72 origin-(--radix-popover-content-transform-origin) flex-col gap-4 rounded-xl bg-popover p-2.5 text-ui-base text-popover-foreground shadow-md border border-border overflow-hidden outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      >
        {withGlassPanel(props)}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-ui-base", className)}
      {...props}
    />
  );
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("text-ui-base font-medium", className)}
      {...props}
    />
  );
}

function PopoverDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
