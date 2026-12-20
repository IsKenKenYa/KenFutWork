"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

const surfaceVariants = cva(
  "rounded-xl border border-border bg-card text-card-foreground",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        elevated: "bg-popover text-popover-foreground shadow-sm",
        muted: "border-border/70 bg-muted/60 text-foreground",
        glass:
          "border-border/70 bg-card/90 text-card-foreground shadow-sm backdrop-blur-md",
      },
      padding: {
        none: "p-0",
        sm: "p-2",
        md: "p-3",
      },
    },
    defaultVariants: {
      variant: "default",
      padding: "none",
    },
  },
);

function Surface({
  className,
  variant = "default",
  padding = "none",
  asChild = false,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof surfaceVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "div";

  return (
    <Comp
      data-slot="surface"
      data-variant={variant}
      data-padding={padding}
      className={cn(surfaceVariants({ variant, padding, className }))}
      {...props}
    />
  );
}

export { Surface, surfaceVariants };
