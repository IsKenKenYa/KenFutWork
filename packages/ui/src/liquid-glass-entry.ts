"use client";

/**
 * KenFut DesignSystem 可选液态玻璃光学运行时核心入口（@kenfutwork/ui/liquid-glass）。
 *
 * 仅封装并导出工作台与基础原语按需使用的上游原版核心组件，保持上游 `src/liquid-glass/` 逐字节零修改；
 * 完整组件矩阵与实验室演示由 `@kenfutwork/ui/liquid-glass-lab` 独立代码分割入口提供。
 */

export {
  Checkbox as GlassCheckbox,
  type CheckboxProps as GlassCheckboxProps,
} from "./liquid-glass/controls/Checkbox";
export {
  Switch as GlassSwitch,
  type SwitchProps as GlassSwitchProps,
} from "./liquid-glass/controls/Switch";
export {
  type GlassTempo,
  glassTempo,
  QUICK,
  setGlassTempo,
} from "./liquid-glass/engine";
export { GlassCard, type GlassCardProps } from "./liquid-glass/glass-card";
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
  type GlassPopup,
  GlassPopupAnchor,
  GlassPopupContext,
  GlassPopupSurface,
  SURFACE_CARD,
  useGlassPopup,
} from "./liquid-glass/glass-popup";
export {
  DEFAULT_SURFACE,
  type GlassLook,
  type GlassSurface,
  GlassSurfaceProvider,
  useGlassSurface,
} from "./liquid-glass/glass-surface";
