"use client";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider as UiTooltipProvider,
} from "@kenfutwork/ui";
import type * as React from "react";

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof UiTooltipProvider>) {
  return <UiTooltipProvider delayDuration={delayDuration} {...props} />;
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
