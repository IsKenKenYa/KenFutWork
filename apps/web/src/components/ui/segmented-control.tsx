"use client";

import type * as React from "react";

import { cn } from "@/lib/utils";
import { Surface } from "./surface";

interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  testId?: string;
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string = string> {
  options: Array<SegmentedControlOption<T>>;
  value: T;
  onValueChange: (value: T) => void;
  ariaLabel: string;
  size?: "sm" | "default";
  className?: string;
}

function SegmentedControl<T extends string = string>({
  options,
  value,
  onValueChange,
  ariaLabel,
  size = "default",
  className,
}: SegmentedControlProps<T>) {
  return (
    <Surface
      role="tablist"
      aria-label={ariaLabel}
      variant="glass"
      padding="none"
      data-slot="segmented-control"
      data-size={size}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={option.disabled}
            data-slot="segmented-control-item"
            data-active={active ? "true" : undefined}
            data-testid={option.testId}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
              size === "sm"
                ? "px-2.5 py-0.5 text-xs [&_svg:not([class*='size-'])]:size-3"
                : "px-3 py-1 text-xs [&_svg:not([class*='size-'])]:size-3.5",
              active
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </Surface>
  );
}

export {
  SegmentedControl,
  type SegmentedControlOption,
  type SegmentedControlProps,
};
