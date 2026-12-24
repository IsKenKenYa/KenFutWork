"use client";

/**
 * KenFut DesignSystem 可选液态玻璃光学组件子包（@kenfutwork/ui/liquid-glass）。
 *
 * 源自 bilalgursen/liquid-glass（MIT，Copyright (c) 2026 Bilal Abdullah Gürşen），
 * 底层无障碍状态机基于 @ui-sdk/core 与 @ui-sdk/react（Apache-2.0）。
 * 通过独立子路径按需加载，未启用液态玻璃样式时零 WebGL2 运行时与包体开销。
 */

export {
  Checkbox as GlassCheckbox,
  type CheckboxProps as GlassCheckboxProps,
} from "./controls/Checkbox";
export {
  Switch as GlassSwitch,
  type SwitchProps as GlassSwitchProps,
} from "./controls/Switch";
export {
  computeAdaptiveGlassDpr,
  type GlassTempo,
  MAX_GLASS_VIEW_PIXELS,
} from "./engine";
export { GlassBadge, type GlassBadgeProps } from "./glass-badge";
export {
  GlassButton,
  type GlassButtonProps,
  type GlassButtonSize,
} from "./glass-button";
export {
  GlassButtonGroup,
  GlassButtonGroupItem,
  type GlassButtonGroupItemProps,
  type GlassButtonGroupOrientation,
  type GlassButtonGroupProps,
  GlassButtonGroupSeparator,
  type GlassButtonGroupSize,
  GlassButtonGroupText,
} from "./glass-button-group";
export { GlassCard, type GlassCardProps } from "./glass-card";
export {
  createAlertDialogController,
  createConfirm,
  createDialogController,
  GlassDialog,
  GlassDialogClose,
  type GlassDialogCloseProps,
  GlassDialogContent,
  type GlassDialogContentProps,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  type GlassDialogProps,
  GlassDialogTitle,
  GlassDialogTrigger,
  type GlassDialogTriggerProps,
} from "./glass-dialog";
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
} from "./glass-dropdown-menu";
export {
  GlassInput,
  GlassInputError,
  type GlassInputErrorProps,
  type GlassInputProps,
  type GlassInputSize,
} from "./glass-input";
export {
  followGlass,
  type GlassDroplet,
  GlassLayer,
  type GlassLayerProps,
  type GlassMaterial,
  type GlassOptics,
  GlassReveal,
  GlassStyles,
  GlassSwap,
  lightGlass,
  stretchGlass,
  useGlassTempo,
} from "./glass-layer";
export { GlassLens, type GlassLensProps } from "./glass-lens";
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
} from "./glass-popover";
export {
  GlassSelect,
  type GlassSelectOption,
  type GlassSelectProps,
} from "./glass-select";
export {
  DEFAULT_SURFACE,
  type GlassLook,
  type GlassSurface,
  GlassSurfaceProvider,
  useGlassSurface,
} from "./glass-surface";
export {
  type GlassTabOption,
  GlassTabs,
  type GlassTabsProps,
} from "./glass-tabs";
