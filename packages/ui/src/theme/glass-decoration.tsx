"use client";

import { createContext, type ReactNode, useContext } from "react";

export type GlassLayers = typeof import("../liquid-glass/index.js").glassLayers;

export const GlassContext = createContext<GlassLayers | null>(null);

export function useGlass() {
  return useContext(GlassContext);
}

// 菜单内的表单与菜单共用一块玻璃。子菜单仍然有自己的表面。
export const GlassFloatingSurfaceContext = createContext(false);

export function useGlassControl() {
  const glass = useGlass();
  return useContext(GlassFloatingSurfaceContext) ? null : glass;
}

const textInputs = new Set([
  "text",
  "search",
  "url",
  "email",
  "password",
  "tel",
]);

export function useGlassInput(type: string | undefined) {
  const glass = useGlassControl();
  return glass && textInputs.has(type ?? "text") ? glass.Input : null;
}

export function GlassDecoration({ kind }: { kind: "panel" }) {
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
      <GlassFloatingSurfaceContext.Provider value={true}>
        {children}
      </GlassFloatingSurfaceContext.Provider>
    </>
  );
}
