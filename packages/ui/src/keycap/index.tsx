"use client";

import * as Picker from "@ui-sdk/react/select";
import { Check, ChevronDown, GripVertical } from "lucide-react";
import { Checkbox, Switch } from "radix-ui";
import { cn } from "../lib/cn.js";
import type { ThemeComponents } from "../theme/component-types.js";
import { withoutUndefined } from "../theme/components.js";

// 用内边缘表现键程，按下时只移动表面，保留工具栏原来的布局尺寸。
const keyFace =
  "rounded-[6px] border border-[var(--kf-border-strong)] bg-linear-to-b from-white/10 to-black/5 shadow-[inset_0_1px_0_#ffffff38,inset_0_-2px_0_#0002,0_1px_0_var(--kf-border-strong)]";
const press =
  "transition-[translate,box-shadow,background-color] duration-(--kf-duration-fast) ease-out enabled:active:translate-y-[2px] enabled:active:shadow-[inset_0_1px_2px_#0003] active:scale-100";

const select: NonNullable<ThemeComponents["Select"]> = {
  Root: Picker.Select,
  Trigger({ children, indicator, className, ...props }) {
    return (
      <Picker.SelectTrigger
        {...withoutUndefined(props)}
        data-slot="select-trigger"
        data-keycap="select"
        className={cn(
          className,
          keyFace,
          "group/keycap cursor-pointer pr-1 text-start aria-expanded:border-[var(--kf-fg-muted)]",
        )}
      >
        {children ?? <Picker.SelectValue />}
        {indicator === undefined ? (
          <span
            aria-hidden="true"
            className="flex h-2/3 w-5 shrink-0 items-center justify-center border-s border-current/20 ps-1"
          >
            <ChevronDown
              data-keycap="arrow"
              className="size-3.5 rotate-0 transition-[rotate] duration-(--kf-duration-slow) ease-[cubic-bezier(.22,1.5,.36,1)] group-aria-expanded/keycap:rotate-180"
            />
          </span>
        ) : (
          indicator
        )}
      </Picker.SelectTrigger>
    );
  },
  Content({ children, className, ...props }) {
    return (
      <Picker.SelectContent
        {...withoutUndefined(props)}
        data-keycap="panel"
        sideOffset={5}
        className={cn(
          "min-w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) rounded-lg border border-[var(--kf-border-strong)] bg-[var(--kf-popover)] p-1 text-sm text-[var(--kf-fg)] shadow-lg outline-none [app-region:no-drag]",
          "transition-[scale,opacity] duration-(--kf-duration-slow) ease-[cubic-bezier(.2,1.25,.4,1)] data-[starting-style]:scale-y-75 data-[starting-style]:opacity-0 data-[ending-style]:scale-y-90 data-[ending-style]:opacity-0 data-[ending-style]:duration-(--kf-duration-fast) data-[ending-style]:ease-in",
          className,
        )}
      >
        {children}
      </Picker.SelectContent>
    );
  },
  List({ children }) {
    return (
      <Picker.SelectList className="max-h-[min(18rem,calc(var(--available-height)-10px))] overflow-y-auto overscroll-contain outline-none">
        {children}
      </Picker.SelectList>
    );
  },
  Value({ children, placeholder, ...props }) {
    return (
      <Picker.SelectValue {...withoutUndefined(props)}>
        {(state) => children ?? (state.placeholder ? placeholder : state.label)}
      </Picker.SelectValue>
    );
  },
  Item({ children, className, value, ...props }) {
    return (
      <Picker.SelectItem
        {...withoutUndefined(props)}
        value={value}
        className={cn(
          "flex min-h-7 cursor-pointer items-center gap-2 rounded px-2 py-1 outline-none select-none data-[selected]:font-semibold data-[highlighted]:bg-[var(--kf-selected)] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45",
          className,
        )}
      >
        <span aria-hidden="true" className="w-3.5 shrink-0">
          <Picker.SelectItemIndicator>
            <Check className="size-3.5" />
          </Picker.SelectItemIndicator>
        </span>
        {children}
      </Picker.SelectItem>
    );
  },
  Group(props) {
    return <Picker.SelectGroup {...withoutUndefined(props)} />;
  },
  Label({ className, ...props }) {
    return (
      <Picker.SelectGroupLabel
        {...withoutUndefined(props)}
        className={cn(
          "px-2 pt-2 pb-1 text-xs text-[var(--kf-fg-muted)]",
          className,
        )}
      />
    );
  },
  Separator({ className, ...props }) {
    return (
      <Picker.SelectSeparator
        {...withoutUndefined(props)}
        className={cn("my-1 h-px bg-[var(--kf-border)]", className)}
      />
    );
  },
};

export const keycapComponents: ThemeComponents = {
  Select: select,
  Button({ className, ...props }) {
    const variant = props["data-variant"];
    if (!variant || variant === "link")
      return <button {...props} className={className} />;
    return (
      <button
        {...props}
        data-keycap="button"
        className={cn(className, variant !== "ghost" && keyFace, press)}
      />
    );
  },
  Switch: {
    Root({ className, ...props }) {
      return (
        <Switch.Root
          {...props}
          data-keycap="switch"
          className={cn(
            className,
            "rounded-[5px] border border-[var(--kf-border-strong)] p-px shadow-[inset_0_1px_3px_#0003] transition-colors duration-(--kf-duration-base)",
          )}
        />
      );
    },
    Thumb({ className, ...props }) {
      return (
        <Switch.Thumb
          {...props}
          className={cn(
            className,
            "flex h-full! w-1/2! items-center justify-center rounded-[3px] bg-[var(--kf-card)]! text-[var(--kf-fg-muted)] shadow-[0_1px_3px_#0004] transition-[translate] duration-(--kf-duration-slow) ease-[cubic-bezier(.25,1.35,.4,1)] data-[state=checked]:translate-x-full!",
          )}
        >
          <GripVertical aria-hidden="true" className="size-2.5" />
        </Switch.Thumb>
      );
    },
  },
  Checkbox: {
    Root({ className, ...props }) {
      return (
        <Checkbox.Root
          {...props}
          data-keycap="checkbox"
          className={cn(
            className,
            "inline-flex items-center justify-center rounded-[3px] shadow-[inset_0_1px_2px_#0002] transition-[scale,background-color] duration-(--kf-duration-fast) enabled:active:scale-90",
          )}
        />
      );
    },
    Indicator({ className, ...props }) {
      return (
        <Checkbox.Indicator
          {...props}
          forceMount
          className={cn(
            className,
            "transition-[scale,rotate,opacity] duration-(--kf-duration-slow) ease-[cubic-bezier(.15,1.6,.45,1)] data-[state=unchecked]:scale-50 data-[state=unchecked]:-rotate-45 data-[state=unchecked]:opacity-0",
          )}
        />
      );
    },
  },
};
