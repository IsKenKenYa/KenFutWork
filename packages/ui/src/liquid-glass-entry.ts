"use client";

/**
 * KenFut DesignSystem 可选液态玻璃光学运行时核心入口（@kenfutwork/ui/liquid-glass）。
 *
 * 导出工作台与基础原语按需使用的光学组件。
 * 完整组件矩阵与实验室演示由 `@kenfutwork/ui/liquid-glass-lab` 独立代码分割入口提供。
 */

import { surfaceCard } from "./liquid-glass/glass-popup";
import { PANEL_DARK } from "./liquid-glass/glass-surface";

/** 工作台的 Radix 浮层使用与默认混合材质控件相同的上游配色。 */
export const SURFACE_CARD = surfaceCard(PANEL_DARK.controls);

export {
  Checkbox as GlassCheckbox,
  type CheckboxProps as GlassCheckboxProps,
} from "./liquid-glass/controls/Checkbox";
export {
  RangeSlider as GlassRangeSlider,
  type RangeSliderProps as GlassRangeSliderProps,
} from "./liquid-glass/controls/RangeSlider";
export {
  Switch as GlassSwitch,
  type SwitchProps as GlassSwitchProps,
} from "./liquid-glass/controls/Switch";
export {
  type GlassTempo,
  getGlassEngine,
  glassTempo,
  QUICK,
  setGlassTempo,
} from "./liquid-glass/engine";
export { GlassBadge, type GlassBadgeProps } from "./liquid-glass/glass-badge";
export {
  GlassButtonGroup,
  GlassButtonGroupItem,
  type GlassButtonGroupItemProps,
  type GlassButtonGroupOrientation,
  type GlassButtonGroupProps,
  GlassButtonGroupSeparator,
  type GlassButtonGroupSize,
  GlassButtonGroupText,
} from "./liquid-glass/glass-button-group";
export { GlassCard, type GlassCardProps } from "./liquid-glass/glass-card";
export {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  type GlassDropdownMenuContentProps,
  GlassDropdownMenuItem,
  type GlassDropdownMenuItemProps,
  type GlassDropdownMenuProps,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
  type GlassDropdownMenuTriggerProps,
} from "./liquid-glass/glass-dropdown-menu";
export {
  followGlass,
  GLASS_CSS,
  GLASS_REVEAL,
  type GlassDroplet,
  GlassLayer,
  type GlassLayerProps,
  type GlassMaterial,
  type GlassOptics,
  GlassReveal,
  GlassStyles,
  GlassSwap,
  useGlassTempo,
} from "./liquid-glass/glass-layer";
export { GlassLens, type GlassLensProps } from "./liquid-glass/glass-lens";
export {
  GlassMenu,
  GlassMenuCheckboxItem,
  type GlassMenuCheckboxItemProps,
  GlassMenuContent,
  type GlassMenuContentProps,
  GlassMenuGroup,
  GlassMenuItem,
  type GlassMenuItemProps,
  GlassMenuLabel,
  type GlassMenuProps,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  type GlassMenuRadioItemProps,
  GlassMenuSeparator,
  GlassMenuShortcut,
  GlassMenuSub,
  GlassMenuSubContent,
  GlassMenuSubTrigger,
  type GlassMenuSubTriggerProps,
  GlassMenuTrigger,
  type GlassMenuTriggerProps,
} from "./liquid-glass/glass-menu";
export {
  GlassPopover,
  GlassPopoverClose,
  type GlassPopoverCloseProps,
  GlassPopoverContent,
  type GlassPopoverContentProps,
  GlassPopoverDescription,
  type GlassPopoverProps,
  GlassPopoverTitle,
  GlassPopoverTrigger,
  type GlassPopoverTriggerProps,
} from "./liquid-glass/glass-popover";
export {
  type GlassPopup,
  GlassPopupAnchor,
  GlassPopupContext,
  GlassPopupSurface,
  useGlassPopup,
} from "./liquid-glass/glass-popup";
export {
  GlassSelect,
  type GlassSelectOption,
  type GlassSelectProps,
} from "./liquid-glass/glass-select";
export {
  DEFAULT_SURFACE,
  type GlassLook,
  type GlassSurface,
  GlassSurfaceProvider,
  useGlassSurface,
} from "./liquid-glass/glass-surface";
export {
  createToaster,
  GlassToast,
  GlassToastAction,
  GlassToastClose,
  GlassToastDescription,
  GlassToaster,
  type GlassToasterProps,
  type GlassToastProps,
  GlassToastTitle,
  toast as glassToast,
} from "./liquid-glass/glass-toast";
