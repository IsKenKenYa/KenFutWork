"use client";

import { GlassCheckbox, GlassSlider, GlassSwitch } from "./controls/lenses.js";
import { GlassLayer, type GlassOptics } from "./glass-layer.js";

// 沿用上游 GlassCard 的静态折射与明暗配色，阴影由原面板样式控制。
const panelOptics: GlassOptics = {
  bendMode: "radial",
  borderWidth: 0.95,
  borderAlpha: 0,
  outlineWidth: 0.1,
  outlineAlpha: 0,
  saturation: 1.5,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
  dispersion: 0,
  magnify: 0,
  light: 0,
  cursorLight: false,
  pointerLight: false,
  shadow: 0,
  dark: {
    tintColor: "#282828",
    tint: 0.62,
    borderColor: "#ffffff",
    borderAlpha: 0.45,
    outlineColor: "#000000",
    outlineAlpha: 0.17,
  },
};

// 工作台和设置各有独立背景。浮层在 body 中，需读取浮层下面的页面。
const backdrop = "[data-desktop-window-frame], .kenfutwork-code-shell";

/** 仅装饰现有控件，触摸、键盘、表单行为继续由宿主处理。 */
export const glassLayers = {
  button: <GlassLayer backdrop={backdrop} pull={false} />,
  tinted: <GlassLayer backdrop={backdrop} material="tinted" pull={false} />,
  field: (
    <GlassLayer backdrop={backdrop} swell={false} optics={{ shadow: 0 }} />
  ),
  panel: (
    <GlassLayer
      backdrop={backdrop}
      swell={false}
      tint={0.85}
      blur={3}
      optics={panelOptics}
    />
  ),
  switch: <GlassSwitch />,
  checkbox: <GlassCheckbox />,
  Slider: GlassSlider,
};
