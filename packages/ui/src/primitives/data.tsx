"use client";

import type * as React from "react";
import { cn } from "../lib/cn.js";

/** 可键盘滚动的数据表格容器（WCAG 1.4.10：窄视口下表格独立横向滚动，不撑破整页）。 */
export function Table({
  className,
  regionLabel = "数据表",
  ...props
}: React.ComponentProps<"table"> & { regionLabel?: string }) {
  return (
    <section
      aria-label={regionLabel}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 横向滚动表格区域需要键盘焦点以便方向键滚动（WCAG 2.1.1）。
      tabIndex={0}
      data-slot="table-container"
      className="kf-scroll w-full overflow-x-auto rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)]"
    >
      <table
        data-slot="table"
        className={cn("w-full border-collapse text-left text-sm", className)}
        {...props}
      />
    </section>
  );
}

export function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn(
        "caption-top border-b border-[var(--kf-border)] px-4 py-2.5 text-left text-xs font-medium text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    />
  );
}

export function TableHeader({
  className,
  ...props
}: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn(
        "border-b border-[var(--kf-border)] bg-[var(--kf-bg-alt)]/60 text-xs font-medium text-[var(--kf-fg-muted)]",
        className,
      )}
      {...props}
    />
  );
}

export function TableBody({
  className,
  ...props
}: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn(
        "[&_tr:not(:last-child)]:border-b [&_tr]:border-[var(--kf-border)]",
        className,
      )}
      {...props}
    />
  );
}

export function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "transition-colors duration-[var(--kf-duration-fast)] hover:bg-[var(--kf-surface)]",
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({
  className,
  scope = "col",
  ...props
}: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      scope={scope}
      className={cn("px-4 py-2.5 font-medium whitespace-nowrap", className)}
      {...props}
    />
  );
}

export function TableCell({
  className,
  numeric = false,
  ...props
}: React.ComponentProps<"td"> & { numeric?: boolean }) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-4 py-2.5 text-[var(--kf-fg)]",
        numeric && "kf-tabular text-right font-mono text-xs",
        className,
      )}
      {...props}
    />
  );
}
