"use client";

import { type Popover as RadixPopover, Slot } from "radix-ui";
import {
  type ComponentProps,
  isValidElement,
  lazy,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { twMerge } from "tailwind-merge";
import { GlassSlider } from "./controls/lenses.js";
import { GlassCheckbox, GlassSwitch } from "./controls/toggles.js";
import { Accordion } from "./glass-accordion.js";
import {
  Bar,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassButtonGroupText,
} from "./glass-button-group.js";
import { CARD_OPTICS, DARK, GlassCard } from "./glass-card.js";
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
  GlassButtonSurface,
  GlassPopupAnchor,
  GlassPopupContext,
  surfaceCard,
} from "./glass-popup.js";
import { GlassSearch } from "./glass-search.js";
import * as Select from "./glass-select.js";
import { PANEL_DARK } from "./glass-surface.js";
import { Toast } from "./glass-toast.js";
import { GlassTabs } from "./glass-tabs.js";

const panelOptics = { ...CARD_OPTICS, pointerLight: false, dark: DARK };
const trackOptics = { pointerLight: false, cursorLight: false, mirror: 0 };
const floatingOptics = surfaceCard(PANEL_DARK.controls);

function FloatingCard({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <GlassCard
      {...floatingOptics}
      data-glass-skip=""
      className={twMerge(
        "group/glass rounded-[26px] p-1 text-neutral-900 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900 overflow-visible!",
        className,
      )}
      {...props}
    >
      <GlassButtonSurface.Provider value="panel">
        {children}
      </GlassButtonSurface.Provider>
    </GlassCard>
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
      <GlassButtonSurface.Provider value="group">
        {children}
      </GlassButtonSurface.Provider>
    </div>
  );
}

// 工作台和设置各有独立背景。浮层在 body 中，需读取浮层下面的页面。
const backdrop = "[data-desktop-window-frame], .kenfutwork-code-shell";

function WorkbenchCard(props: ComponentProps<"div">) {
  return <GlassCard {...props} surface="frosted" adaptive={false} />;
}

// 数字、图标和状态保留原字形。
function StatusBadge({ children, ...props }: ComponentProps<"span">) {
  if (useContext(Bar)) return <span {...props}>{children}</span>;
  return (
    <span data-glass-host="" {...props}>
      <GlassLayer material="tinted" swell={false} />
      {children}
    </span>
  );
}

function WorkbenchSelect({ open, ...props }: ComponentProps<typeof Select.Root>) {
  // UI SDK 只在展开时聚焦选项。接手已打开的列表时，先挂载按钮再于首帧前展开。
  const [mounted, setMounted] = useState(!open);
  useLayoutEffect(() => {
    if (!mounted) setMounted(true);
  }, [mounted]);
  return (
    <Select.Root {...props} {...(open !== undefined && { open: mounted && open })} />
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
      inputClassName={
        props.type === "number"
          ? "[text-align:inherit] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          : undefined
      }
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

const capsuleSizes = new Set(["lg", "icon", "icon-sm", "icon-md", "icon-lg"]);

function WorkbenchButton(
  props: ComponentProps<"button"> & {
    "data-variant"?: string | null;
    "data-size"?: string | null;
  },
) {
  const grouped = useContext(Bar);
  const surface = useContext(GlassButtonSurface);
  const popup = useContext(GlassPopupContext);
  const variant = props["data-variant"];
  if (grouped)
    return (
      <GlassButtonGroupItem asChild disabled={props.disabled}>
        <button {...props} />
      </GlassButtonGroupItem>
    );
  if (surface === "group")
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
  const anchor = props["aria-haspopup"] === "menu" && popup;
  if (!anchor) {
    // 列表里的普通选项共用面板玻璃，独立按钮与子菜单仍保留各自的动效。
    if (surface === "panel" && !variant) return <button {...props} />;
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
  toolbar: {
    icon: "size-9! px-0!",
    button: "h-9! shrink-0 gap-1.5! px-3! text-xs! font-medium",
    offset: 8,
  },
  compactItem: "h-9! gap-1.5! px-2.5! text-sm! [&>span:last-child]:pl-2!",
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
};

const popoverTriggerLayout =
  /^(?:\[app-region:no-drag\]|shrink(?:-\d+)?|grow(?:-\d+)?|flex(?:-\S+)?|gap-\S+|justify-\S+|self-\S+|-?m[xytrbl]?-\S+|min-w-\S+|max-w-\S+)$/;

function WorkbenchPopoverTrigger({
  asChild,
  children,
  className,
  ...trigger
}: ComponentProps<typeof RadixPopover.Trigger>) {
  if (
    !asChild ||
    !isValidElement<
      ComponentProps<"button"> & {
        size?: string;
        variant?: string;
        bare?: boolean;
      }
    >(children)
  ) {
    return (
      <GlassPopoverTrigger {...trigger} className={className}>
        {children}
      </GlassPopoverTrigger>
    );
  }
  const {
    size,
    variant: _variant,
    bare: _bare,
    className: layout,
    ...button
  } = children.props;
  const caption = layout?.includes("--windows-caption-control-width");
  return (
    <Slot.Root {...trigger}>
      <GlassPopoverTrigger
        {...button}
        className={twMerge(
          layout?.split(/\s+/).filter((item) => popoverTriggerLayout.test(item)),
          caption
            ? "h-full! w-[var(--windows-caption-control-width,46px)]! rounded-none! px-0!"
            : size?.startsWith("icon")
              ? "size-8! min-w-8! px-0! text-xs!"
              : size === "sm" || size === "xs"
                ? "h-8! px-2.5! text-xs!"
                : "h-9! px-3! text-xs!",
          className,
        )}
      />
    </Slot.Root>
  );
}

function WorkbenchPopoverContent({
  sideOffset,
  ...props
}: ComponentProps<typeof GlassPopoverContent>) {
  // 按钮从自身边缘展开，输入框或选区的独立锚点保留指定间距。
  return (
    <GlassPopoverContent
      {...props}
      over="edge"
      sideOffset={props.anchor ? (sideOffset ?? 0) : undefined}
    />
  );
}

function WorkbenchSearch(props: ComponentProps<typeof GlassSearch>) {
  return <GlassSearch {...props} arrive tempo="quick" />;
}

function WorkbenchAccordion(props: ComponentProps<typeof Accordion.Root>) {
  return <Accordion.Root {...props} variant="tiles" />;
}

export const liquidGlassComponents = {
  Preview: lazy(() => import("./preview.js")),
  Accordion: {
    Root: WorkbenchAccordion,
    Item: Accordion.Item,
    Trigger: Accordion.Trigger,
    Content: Accordion.Content,
  },
  Toast,
  composer: {
    surface: {
      "data-glass-host": "",
      className:
        "isolate overflow-visible rounded-[24px] focus-within:border-input-border-focused",
    },
    decoration: (
      <GlassLayer surface="frosted" floating swell={false} optics={trackOptics} />
    ),
    headerClassName:
      "rounded-[26px] border border-black/[0.08] bg-white/45 p-0.5 dark:border-white/[0.12] dark:bg-[#141923]/55",
  },
  FloatingCard,
  floatingTabs: {
    list: "rounded-full bg-current/8",
    item: "rounded-full py-1",
    active: "bg-white/80 text-neutral-900 shadow-xs dark:bg-white/20 dark:text-white",
  },
  Button: WorkbenchButton,
  Input: WorkbenchInput,
  StatusBadge,
  Card: {
    Surface: WorkbenchCard,
    content: { "data-glass-content-card": "", className: "overflow-clip" },
  },
  Group: GlassGroup,
  ButtonGroup: {
    Root: GlassButtonGroup,
    Item: GlassButtonGroupItem,
    Separator: GlassButtonGroupSeparator,
    Text: GlassButtonGroupText,
  },
  Tabs: {
    Track: GlassTrack,
    highlight: (
      <span
        aria-hidden="true"
        data-glass-highlight=""
        className="pointer-events-none absolute inset-0 rounded-full bg-black/[0.075] dark:bg-black/[0.34] [[data-glass-moving]_&]:opacity-0"
      />
    ),
    list: {
      "data-glass-host": "",
      className:
        "relative isolate rounded-full bg-white/70 p-1 backdrop-blur-md dark:bg-neutral-800/70",
    },
    trigger:
      "relative rounded-full data-[state=active]:bg-transparent data-[state=active]:shadow-none data-active:bg-transparent dark:data-active:bg-transparent [[data-glass-moving]_&]:transition-none",
    navigation: "gap-1",
    navigationItem:
      "relative rounded-full text-foreground-subtle data-[active=true]:text-foreground [[data-glass-moving]_&]:transition-none",
    document:
      "!rounded-full px-2.5 data-active:!bg-white/80 data-active:text-foreground data-active:shadow-[inset_0_1px_0_rgba(255,255,255,0.72),0_1px_3px_rgba(15,23,42,0.08)] data-active:backdrop-blur-md dark:data-active:!bg-white/14 dark:data-active:shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_1px_4px_rgba(0,0,0,0.32)]",
    dragPreview: "rounded-full px-2.5",
    sidebar: "overflow-visible",
    toolbar: "pt-2 pb-1",
  },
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
    Trigger: WorkbenchPopoverTrigger,
    Content: WorkbenchPopoverContent,
  },
  Search: WorkbenchSearch,
  Select: {
    triggerClassName: "rounded-full",
    Root: WorkbenchSelect,
    Trigger: Select.Trigger,
    Content: Select.Content,
    List: Select.List,
    Value: Select.Value,
    Item: Select.Item,
    Group: Select.Group,
    Label: Select.Label,
    Separator: Select.Separator,
  },
  SegmentedControl: GlassTabs,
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
