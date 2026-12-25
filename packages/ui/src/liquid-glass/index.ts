"use client";

/**
 * KenFut DesignSystem 可选液态玻璃光学核心子包（@kenfutwork/ui/liquid-glass）。
 *
 * Phase 4 单屏零回读 WebGL2 Overlay 合成引擎：
 * - 全页仅维护单一全视口透明 WebGL2 上下文（0 次 dom-snapshot CPU 遍历、0 次 drawImage 回读）；
 * - 浏览器原生硬件 backdrop-filter 负责 120Hz 实时内容模糊，WebGL2 专注 G² 连续曲率折射、
 *   Dual-Kawase 四级壁纸金字塔、RGB 色散、同组 SDF 液态融接与模板遮罩分层；
 * - 独立演示包装组件收归 `@kenfutwork/ui/liquid-glass-lab` 按需加载。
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
  type GlassDroplet,
  GlassLayer,
  type GlassLayerProps,
  type GlassMaterial,
  type GlassOptics,
  GlassStyles,
  lightGlass,
  stretchGlass,
} from "./glass-layer";
export { GlassLens, type GlassLensProps } from "./glass-lens";
export {
  DEFAULT_SURFACE,
  type GlassLook,
  type GlassSurface,
  GlassSurfaceProvider,
  useGlassSurface,
} from "./glass-surface";
export {
  type GlassEngineStats,
  getGlassEngineStats,
  getOverlayGlassEngine,
} from "./overlay-engine";
export {
  computeAdaptiveGlassDpr,
  type GlassTempo,
  MAX_GLASS_VIEW_PIXELS,
} from "./overlay-math";
