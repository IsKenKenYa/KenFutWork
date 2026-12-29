"use client";

import {
  createContext,
  type ComponentProps,
  type ReactNode,
  useContext,
} from "react";
import { twMerge } from "tailwind-merge";
import { GlassSlider } from "./controls/lenses.js";
import { GlassCheckbox, GlassSwitch } from "./controls/toggles.js";
import { GlassBadge } from "./glass-badge.js";
import {
  Bar,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassButtonGroupText,
} from "./glass-button-group.js";
import { CARD_OPTICS, DARK, GlassCard } from "./glass-card.js";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "./glass-dialog.js";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuTrigger,
} from "./glass-dropdown-menu.js";
import { GlassInput } from "./glass-input.js";
import { GlassLayer } from "./glass-layer.js";
import { GlassLens } from "./glass-lens.js";
import {
  GlassMenu,
  GlassMenuCheckboxItem,
  GlassMenuContent,
  GlassMenuGroup,
  GlassMenuItem,
  GlassMenuLabel,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  GlassMenuSeparator,
  GlassMenuShortcut,
  GlassMenuSub,
  GlassMenuSubContent,
  GlassMenuSubTrigger,
  GlassMenuTrigger,
} from "./glass-menu.js";
import {
  GlassPopover,
  GlassPopoverContent,
  GlassPopoverTrigger,
} from "./glass-popover.js";
import {
  GlassPopupAnchor,
  GlassPopupContext,
  surfaceCard,
} from "./glass-popup.js";
import { GlassSearch } from "./glass-search.js";
import * as Select from "./glass-select.js";
import { GlassSlideToConfirm } from "./glass-slide-to-confirm.js";
import { PANEL_DARK } from "./glass-surface.js";
import { GlassTabBar } from "./glass-tab-bar.js";
import { GlassTabs } from "./glass-tabs.js";

const panelOptics = { ...CARD_OPTICS, pointerLight: false, dark: DARK };
const trackOptics = { pointerLight: false, cursorLight: false, mirror: 0 };
const floatingOptics = surfaceCard(PANEL_DARK.controls);

function FloatingCard({ className, ...props }: ComponentProps<"div">) {
  return (
    <GlassCard
      {...floatingOptics}
      data-glass-skip=""
      className={twMerge(
        "group/glass rounded-[26px] p-1 text-neutral-900 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900 overflow-visible!",
        className,
      )}
      {...props}
    />
  );
}

// 模式栏和项目标签共用同一组光学参数，按压由移动的透镜接收。
function GlassTrack(
  props: Pick<ComponentProps<typeof GlassLens>, "value" | "orientation">,
) {
  return (
    <>
      <GlassLayer surface="hybrid" swell={false} optics={trackOptics} />
      <GlassLens {...props} surface="hybrid" />
    </>
  );
}

const Group = createContext(false);

function GlassGroup({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div
      role="group"
      data-slot="glass-group"
      data-glass-host=""
      className={twMerge(
        "relative isolate inline-flex items-center gap-1 rounded-full border border-[var(--kf-border)] bg-white/55 p-1 backdrop-blur-md dark:bg-white/10",
        className,
      )}
      {...props}
    >
      <GlassLayer surface="hybrid" />
      <Group.Provider value={true}>{children}</Group.Provider>
    </div>
  );
}

// 工作台和设置各有独立背景。浮层在 body 中，需读取浮层下面的页面。
const backdrop = "[data-desktop-window-frame], .kenfutwork-code-shell";

function WorkbenchCard(props: ComponentProps<"div">) {
  return <GlassCard {...props} surface="frosted" adaptive={false} />;
}

// 数字、图标和状态保留原字形，只有短提示使用 GlassBadge 的滚动文字。
function StatusBadge({ children, ...props }: ComponentProps<"span">) {
  if (useContext(Bar)) return <span {...props}>{children}</span>;
  return (
    <span data-glass-host="" {...props}>
      <GlassLayer material="tinted" swell={false} />
      {children}
    </span>
  );
}

function WorkbenchInput({
  value,
  defaultValue,
  size,
  htmlSize,
  className,
  start,
  onClear,
  clearLabel,
  clearTestId,
  ...props
}: Omit<ComponentProps<"input">, "size"> & {
  size?: "xs" | "sm" | "default" | "lg" | null | undefined;
  htmlSize?: number | undefined;
  start?: ReactNode;
  onClear?: (() => void) | undefined;
  clearLabel?: string | undefined;
  clearTestId?: string | undefined;
}) {
  return (
    <GlassInput
      size={size === "lg" ? "md" : "sm"}
      htmlSize={htmlSize}
      data-size={size}
      className={className}
      start={start}
      value={value === undefined ? undefined : String(value)}
      defaultValue={
        defaultValue === undefined ? undefined : String(defaultValue)
      }
      clearable={!!onClear}
      onClear={onClear}
      clearLabel={clearLabel}
      clearTestId={clearTestId}
      {...props}
    />
  );
}

const TriggerSlot = createContext(false);
const capsuleSizes = new Set(["lg", "icon", "icon-sm", "icon-md", "icon-lg"]);

function WorkbenchButton(
  props: ComponentProps<"button"> & {
    "data-variant"?: string | null;
    "data-size"?: string | null;
  },
) {
  const grouped = useContext(Bar);
  const shared = useContext(Group);
  const popup = useContext(GlassPopupContext);
  const trigger = useContext(TriggerSlot);
  const variant = props["data-variant"];
  if (grouped)
    return (
      <GlassButtonGroupItem asChild disabled={props.disabled}>
        <button {...props} />
      </GlassButtonGroupItem>
    );
  if (shared)
    return (
      <button
        {...props}
        className={twMerge(
          props.className,
          "relative z-10 rounded-full border-transparent bg-transparent shadow-none hover:border-transparent hover:bg-[var(--kf-surface-hover)]",
          variant === "default" &&
            "bg-[var(--kf-primary)] text-[var(--kf-primary-fg)] hover:bg-[var(--kf-primary-hover)]",
          variant === "destructive" &&
            "text-[var(--kf-destructive)] hover:bg-[var(--kf-destructive)] hover:text-[var(--kf-destructive-fg)]",
          variant === "warning" &&
            "text-[var(--kf-warning)] hover:bg-[var(--kf-warning)] hover:text-[var(--kf-warning-fg)]",
        )}
      />
    );
  const size = props["data-size"] ?? "default";
  const anchor = trigger && popup;
  if (!anchor) {
    if (variant === "link" || variant === "ghost") return <button {...props} />;
    if (size === "xs" || size === "icon-xs") {
      return (
        <button
          {...props}
          className={twMerge(props.className, "backdrop-blur-xs")}
        />
      );
    }
  }
  const tinted =
    variant === "default" || variant === "destructive" || variant === "warning";
  return (
    <button
      {...props}
      data-glass-host=""
      className={twMerge(
        props.className,
        "active:scale-100",
        capsuleSizes.has(size) && "rounded-full",
      )}
    >
      {anchor ? (
        <>
          <GlassPopupAnchor popup={anchor} />
          <span className="inline-flex min-w-0 items-center justify-center gap-[inherit]">
            {props.children}
          </span>
        </>
      ) : (
        <>
          <GlassLayer
            surface="hybrid"
            material={tinted ? "tinted" : "clear"}
            swell={!props.disabled}
            pull={!props.disabled}
          />
          {props.children}
        </>
      )}
    </button>
  );
}

const menuParts = {
  Group: GlassMenuGroup,
  Label: GlassMenuLabel,
  CheckboxItem: GlassMenuCheckboxItem,
  RadioGroup: GlassMenuRadioGroup,
  RadioItem: GlassMenuRadioItem,
  Separator: GlassMenuSeparator,
  Shortcut: GlassMenuShortcut,
  Sub: GlassMenuSub,
  SubContent: GlassMenuSubContent,
  SubTrigger: GlassMenuSubTrigger,
  TriggerSlot,
};

export const glassLayers = {
  composer: (
    <GlassLayer surface="frosted" floating swell={false} optics={trackOptics} />
  ),
  FloatingCard,
  Button: WorkbenchButton,
  Input: WorkbenchInput,
  GlassBadge,
  StatusBadge,
  GlassCard: WorkbenchCard,
  GlassGroup,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassButtonGroupText,
  GlassTrack,
  highlight: (
    <span
      aria-hidden="true"
      data-glass-highlight=""
      className="pointer-events-none absolute inset-0 rounded-full bg-black/[0.075] dark:bg-black/[0.34] [[data-glass-moving]_&]:opacity-0"
    />
  ),
  Dialog: {
    Root: GlassDialog,
    Content: GlassDialogContent,
    Title: GlassDialogTitle,
    Description: GlassDialogDescription,
    Footer: GlassDialogFooter,
    Close: GlassDialogClose,
  },
  GlassSlideToConfirm,
  Menu: {
    ...menuParts,
    Root: GlassMenu,
    Trigger: GlassMenuTrigger,
    Content: GlassMenuContent,
    Item: GlassMenuItem,
  },
  DropdownMenu: {
    ...menuParts,
    Root: GlassDropdownMenu,
    Trigger: GlassDropdownMenuTrigger,
    Content: GlassDropdownMenuContent,
    Item: GlassDropdownMenuItem,
  },
  Popover: {
    Root: GlassPopover,
    Trigger: GlassPopoverTrigger,
    Content: GlassPopoverContent,
  },
  GlassSearch,
  GlassSelect: Select.GlassSelect,
  Select,
  GlassLayer,
  GlassTabBar,
  GlassTabs,
  panel: (
    <GlassLayer
      backdrop={backdrop}
      swell={false}
      tint={0.85}
      blur={3}
      optics={panelOptics}
    />
  ),
  Switch: GlassSwitch,
  Checkbox: GlassCheckbox,
  Slider: GlassSlider,
};
