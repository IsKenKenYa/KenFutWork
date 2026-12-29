"use client";

import { createContext, type ReactNode, useContext } from "react";

export type GlassLayers = typeof import("../liquid-glass/index.js").glassLayers;

export const GlassContext = createContext<GlassLayers | null>(null);

export function useGlass() {
  return useContext(GlassContext);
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
  const glass = useGlass();
  return glass && textInputs.has(type ?? "text") ? glass.Input : null;
}

export function GlassDecoration({
  kind,
}: {
  kind: "panel" | "switch" | "checkbox";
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
