"use client";

import {
  Children,
  type ComponentProps,
  Fragment,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import {
  Button,
  SegmentedControl,
  type SegmentedControlProps,
} from "../primitives/actions.js";
import { Surface } from "../primitives/display.js";
import {
  DropdownMenuContent,
  DropdownMenuTrigger,
  useDropdownMenuTheme,
} from "../primitives/navigation.js";
import { useThemeComponents } from "../theme/components.js";

type ToolbarButtonProps = Omit<ComponentProps<"button">, "className">;

export function ToolbarMenuTrigger({
  iconOnly,
  className,
  ...props
}: ComponentProps<typeof DropdownMenuTrigger> & { iconOnly?: boolean }) {
  const toolbar = useDropdownMenuTheme()?.toolbar;
  return (
    <DropdownMenuTrigger
      {...props}
      className={(iconOnly ? toolbar?.icon : toolbar?.button) ?? className}
    />
  );
}

export function ToolbarMenuContent({
  className,
  surfaceClassName,
  ...props
}: ComponentProps<typeof DropdownMenuContent> & { surfaceClassName?: string }) {
  const toolbar = useDropdownMenuTheme()?.toolbar;
  return (
    <DropdownMenuContent
      align="start"
      sideOffset={toolbar?.offset ?? 6}
      className={toolbar ? className : (surfaceClassName ?? className)}
      {...props}
    />
  );
}

// 顶栏换行时只改变面板的起始位置，保持画布和选区挂载。
function observeCanvasHeader(header: HTMLDivElement | null) {
  const root = header?.parentElement;
  if (!header || !root) return;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry || entry.contentRect.height === 0) return;
    root.style.setProperty(
      "--kfc-host-floating-bar-top",
      `${Math.ceil(entry.contentRect.height) + 20}px`,
    );
  });
  observer.observe(header);
  return () => {
    observer.disconnect();
    root.style.removeProperty("--kfc-host-floating-bar-top");
  };
}

export function CanvasTopBar({
  centerRef,
  trailingRef,
  children,
}: {
  centerRef: Ref<HTMLDivElement>;
  trailingRef: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const { ButtonGroup } = useThemeComponents();
  if (!ButtonGroup) {
    return (
      <div
        data-testid="canvas-top-bar"
        className="absolute top-2.5 left-3 z-20 flex h-8 items-center gap-1.5"
      >
        {children}
      </div>
    );
  }
  return (
    <div
      ref={observeCanvasHeader}
      data-testid="canvas-top-bar"
      className="pointer-events-none absolute inset-x-3 top-2.5 z-20 flex flex-wrap items-center justify-between gap-2"
    >
      <div className="pointer-events-auto order-1 flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {children}
      </div>
      <div
        ref={centerRef}
        data-testid="canvas-top-bar-center"
        className="pointer-events-auto order-3 flex w-full min-w-0 flex-wrap items-center gap-2 @[960px]/canvas-header:order-2 @[960px]/canvas-header:w-auto @[960px]/canvas-header:justify-center"
      />
      <div
        ref={trailingRef}
        data-testid="canvas-top-bar-trailing"
        className="pointer-events-auto order-2 ml-auto flex shrink-0 items-center gap-2 @[960px]/canvas-header:order-3 @[960px]/canvas-header:ml-0"
      />
    </div>
  );
}

export function CanvasToolbarTitle({ children }: { children: ReactNode }) {
  const { Group } = useThemeComponents();
  if (!Group) return children;
  return (
    <Group aria-label="画布名称" className="h-9 min-w-0 shrink px-1">
      {children}
    </Group>
  );
}

export function CanvasToolbarAction({
  iconOnly,
  ...props
}: ToolbarButtonProps & { iconOnly?: boolean }) {
  const { ButtonGroup: group, Button: Action } = useThemeComponents();
  if (group && iconOnly) {
    return (
      <group.Root
        size="sm"
        aria-label={props["aria-label"]}
        className="size-9 shrink-0 justify-center"
      >
        <group.Item className="h-7 min-w-7 px-0! text-foreground" {...props} />
      </group.Root>
    );
  }
  const Control = Action ?? "button";
  return (
    <Control
      className={
        iconOnly
          ? "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card text-muted-foreground shadow-[var(--kfc-shadow-float)] transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          : group
            ? "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs text-foreground"
            : "flex h-8 items-center gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card px-2.5 text-xs text-muted-foreground shadow-[var(--kfc-shadow-float)] transition-colors hover:bg-accent hover:text-foreground"
      }
      {...props}
    />
  );
}

type ToolbarProps = {
  container?: HTMLElement | null | undefined;
  children: ReactNode;
};

export function CanvasInspectorBar({ container, children }: ToolbarProps) {
  const { ButtonGroup: group } = useThemeComponents();
  if (!group) {
    return (
      <div className="absolute top-3 right-3 z-20 flex gap-1 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-1 text-foreground shadow-[var(--kfc-shadow-float)]">
        {children}
      </div>
    );
  }
  const bar = (
    <group.Root size="sm" aria-label="画布检查器" className="h-9 shrink-0">
      {children}
    </group.Root>
  );
  if (container === null) return null;
  return container ? (
    createPortal(bar, container)
  ) : (
    <div className="absolute top-3 right-3 z-20">{bar}</div>
  );
}

export function CanvasInspectorAction(
  props: ToolbarButtonProps & { "aria-label": string },
) {
  const { ButtonGroup: group } = useThemeComponents();
  if (group) {
    return (
      <group.Item
        reveal={props["aria-label"]}
        className="h-7 min-w-7 text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--kf-selected)] aria-pressed:text-foreground"
        {...props}
      />
    );
  }
  return (
    <button
      className="rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
      {...props}
    />
  );
}

export function CanvasViewTools<T extends string>({
  container,
  children,
  ...props
}: SegmentedControlProps<T> & ToolbarProps) {
  const { ButtonGroup: group, SegmentedControl: tabs } = useThemeComponents();
  const views = (
    <SegmentedControl
      {...props}
      size={tabs ? "sm" : "default"}
      className={
        tabs
          ? "shrink-0"
          : "border-0 bg-transparent p-0 shadow-none backdrop-blur-none [&_[data-slot=segmented-control-item]]:rounded-[var(--kfc-chrome-radius,var(--kfc-radius))]"
      }
    />
  );
  if (!group) {
    return (
      <Surface
        variant="glass"
        padding="none"
        className="absolute top-2.5 left-1/2 z-20 flex h-8 -translate-x-1/2 items-center gap-1 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-0.5 text-foreground shadow-[var(--kfc-shadow-float)]"
      >
        {views}
        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border/70" />
        {children}
      </Surface>
    );
  }
  if (container === null) return null;
  const bar = (
    <>
      {views}
      <group.Root size="sm" aria-label="画布工具面板" className="h-9 shrink-0">
        {Children.map(children, (child, index) => (
          <Fragment>
            {index > 0 && <group.Separator />}
            {child}
          </Fragment>
        ))}
      </group.Root>
    </>
  );
  return container ? (
    createPortal(bar, container)
  ) : (
    <div className="absolute top-2.5 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-2">
      {bar}
    </div>
  );
}

export function CanvasToolButton(props: ToolbarButtonProps) {
  const { ButtonGroup: group } = useThemeComponents();
  if (group) {
    return (
      <group.Item
        className="h-7 shrink-0 gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--kf-primary)] aria-pressed:text-[var(--kf-primary-fg)]"
        {...props}
      />
    );
  }
  return (
    <Button
      size="sm"
      variant={props["aria-pressed"] ? "default" : "ghost"}
      className="h-7 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] px-2.5 text-xs font-medium aria-[pressed=false]:text-muted-foreground aria-[pressed=false]:hover:bg-accent aria-[pressed=false]:hover:text-foreground"
      {...props}
    />
  );
}
