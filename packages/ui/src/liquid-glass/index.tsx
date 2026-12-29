"use client";

import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useContext,
} from "react";
import { GlassSlider } from "./controls/lenses.js";
import { GlassCheckbox, GlassSwitch } from "./controls/toggles.js";
import { GlassBadge } from "./glass-badge.js";
import { GlassButton } from "./glass-button.js";
import {
  Bar,
  GlassButtonGroup,
  GlassButtonGroupItem,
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
  GlassSelect,
  SelectAnchor,
  SelectPanel,
  SelectPopup,
} from "./glass-select.js";
import { GlassSlideToConfirm } from "./glass-slide-to-confirm.js";
import { GlassTabBar } from "./glass-tab-bar.js";
import { GlassTabs } from "./glass-tabs.js";

const panelOptics = { ...CARD_OPTICS, pointerLight: false, dark: DARK };
const trackOptics = { pointerLight: false, cursorLight: false, mirror: 0 };

// 与合并前的模式栏和项目标签共用同一组光学参数，按压由移动的透镜接收。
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

// 工作台和设置各有独立背景。浮层在 body 中，需读取浮层下面的页面。
const backdrop = "[data-desktop-window-frame], .kenfutwork-code-shell";

function WorkbenchCard(props: ComponentProps<"div">) {
  return (
    <GlassCard
      {...props}
      backdrop={backdrop}
      surface="liquid"
      optics={panelOptics}
    />
  );
}

// 数字、图标和状态保留原字形，只有短提示使用 GlassBadge 的滚动文字。
function StatusBadge({ children, ...props }: ComponentProps<"span">) {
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

function WorkbenchButton(
  props: ComponentProps<"button"> & { "data-variant"?: string | null },
) {
  const grouped = useContext(Bar);
  const variant = props["data-variant"];
  if (grouped)
    return (
      <GlassButtonGroupItem asChild disabled={props.disabled}>
        <button {...props} />
      </GlassButtonGroupItem>
    );
  if (variant === "link" || variant === "ghost") return <button {...props} />;
  const { onClick, ...rest } = props;
  return (
    <GlassButton
      size="inherit"
      material={
        variant === "secondary" || variant === "outline" ? "clear" : "tinted"
      }
      {...rest}
      onClick={
        onClick && ((event) => onClick(event as MouseEvent<HTMLButtonElement>))
      }
    />
  );
}

export const glassLayers = {
  Button: WorkbenchButton,
  Input: WorkbenchInput,
  GlassBadge,
  StatusBadge,
  GlassCard: WorkbenchCard,
  GlassButtonGroup,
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
    Root: GlassMenu,
    Trigger: GlassMenuTrigger,
    Content: GlassMenuContent,
    Group: GlassMenuGroup,
    Item: GlassMenuItem,
    Label: GlassMenuLabel,
    RadioGroup: GlassMenuRadioGroup,
    RadioItem: GlassMenuRadioItem,
    Separator: GlassMenuSeparator,
    Shortcut: GlassMenuShortcut,
    Sub: GlassMenuSub,
    SubContent: GlassMenuSubContent,
    SubTrigger: GlassMenuSubTrigger,
  },
  DropdownMenu: {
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
  GlassSelect,
  SelectAnchor,
  SelectPanel,
  SelectPopup,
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
