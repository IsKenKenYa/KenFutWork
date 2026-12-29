"use client";

import {
  type ComponentType,
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
} from "react";

/** 效果层只负责绘制。按钮、焦点、表单和弹窗仍由原控件管理。 */
export interface GlassLayers {
  button: ReactElement;
  tinted: ReactElement;
  panel: ReactElement;
  field: ReactElement;
  switch: ReactElement;
  checkbox: ReactElement;
  Slider: ComponentType<{ progress: number }>;
}

export const GlassContext = createContext<GlassLayers | null>(null);

export function GlassDecoration({
  kind,
}: {
  kind: Exclude<keyof GlassLayers, "Slider">;
}) {
  return useContext(GlassContext)?.[kind] ?? null;
}

/** Radix 的 asChild 需要直接接收唯一的原元素。 */
export function withGlassPanel({
  asChild,
  children,
}: {
  asChild?: boolean | undefined;
  children?: ReactNode;
}) {
  if (asChild) return children;
  return (
    <>
      <GlassDecoration kind="panel" />
      {children}
    </>
  );
}

export function GlassButtonLayer({
  variant,
}: {
  variant?: string | null | undefined;
}) {
  if (variant === "ghost" || variant === "link") return null;
  return (
    <GlassDecoration
      kind={
        variant === "outline" || variant === "secondary" ? "button" : "tinted"
      }
    />
  );
}
