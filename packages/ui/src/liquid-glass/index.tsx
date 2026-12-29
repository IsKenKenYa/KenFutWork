"use client";

import { type ComponentProps, type MouseEvent, useContext } from "react";
import { GlassCheckbox, GlassSlider, GlassSwitch } from "./controls/lenses.js";
import { GlassButton } from "./glass-button.js";
import {
  Bar,
  GlassButtonGroup,
  GlassButtonGroupItem,
} from "./glass-button-group.js";
import { GlassLayer, type GlassOptics } from "./glass-layer.js";
import { GlassLens } from "./glass-lens.js";
import {
  GlassSelect,
  SelectAnchor,
  SelectPanel,
  SelectPopup,
} from "./glass-select.js";
import { GlassTabBar } from "./glass-tab-bar.js";
import { GlassTabs } from "./glass-tabs.js";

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
  GlassButtonGroup,
  GlassLens,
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
  switch: <GlassSwitch />,
  checkbox: <GlassCheckbox />,
  Slider: GlassSlider,
};
