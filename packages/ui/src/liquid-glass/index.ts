"use client";

/**
 * KenFut DesignSystem 可选液态玻璃光学核心子包（@kenfutwork/ui/liquid-glass）。
 *
 * 源自 bilalgursen/liquid-glass（MIT，Copyright (c) 2026 Bilal Abdullah Gürşen），
 * 底层无障碍状态机基于 @ui-sdk/core 与 @ui-sdk/react（Apache-2.0）。
 * 仅导出工作台运行时真正消费的光学原语（GlassLayer / GlassLens / GlassSwitch / GlassCheckbox），
 * 独立演示包装组件收归 `@kenfutwork/ui/liquid-glass-lab` 以减小首屏体积。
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
  DEFAULT_SURFACE,
  type GlassLook,
  type GlassSurface,
  GlassSurfaceProvider,
  useGlassSurface,
} from "./glass-surface";
