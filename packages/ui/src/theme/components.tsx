"use client";

import type { AppearanceCustomTheme } from "@kenfutwork/shared";
import {
  type Context,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  loadThemeComponents,
  resolveComponentThemeId,
  classicComponents as standard,
  type ThemeComponents,
} from "./component-themes.js";
import { findThemeById } from "./engine.js";

export const ThemeComponentsContext: Context<ThemeComponents> =
  createContext(standard);

export function ComponentThemeProvider({
  activeThemeId,
  customThemes,
  children,
}: {
  activeThemeId: string;
  customThemes: readonly AppearanceCustomTheme[];
  children: ReactNode;
}) {
  const active = findThemeById(activeThemeId, customThemes);
  const custom = active && active.kind !== "builtin" ? active.theme : undefined;
  const id = resolveComponentThemeId(
    custom ?? { id: activeThemeId, basePack: "zcode-classic" },
  );
  const choices = custom?.components;
  const classic = id === "zcode-classic" && !choices;
  const [components, setComponents] = useState<ThemeComponents>(standard);
  useEffect(() => {
    if (classic || !window.matchMedia) {
      setComponents(standard);
      return;
    }
    const forced = window.matchMedia("(forced-colors: active)");
    let frame = 0;
    let cancelled = false;
    const sync = () => {
      cancelAnimationFrame(frame);
      if (forced.matches) {
        setComponents(standard);
        return;
      }
      // 先显示主题色与可操作的控件，再按需加载选中的交互组件。
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(async () => {
          const next = await loadThemeComponents(id, choices);
          if (!cancelled && !forced.matches) setComponents(next);
        });
      });
    };
    sync();
    forced.addEventListener("change", sync);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      forced.removeEventListener("change", sync);
    };
  }, [id, choices, classic]);
  return (
    <ThemeComponentsContext.Provider value={classic ? standard : components}>
      {children}
    </ThemeComponentsContext.Provider>
  );
}

export function useThemeComponents(): ThemeComponents {
  return useContext(ThemeComponentsContext);
}

type DefinedProps<T extends object> = {
  [Key in keyof T]?: Exclude<T[Key], undefined>;
};

export function withoutUndefined<T extends object>(props: T): DefinedProps<T> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) result[key] = value;
  }
  return result as DefinedProps<T>;
}

// 菜单内表单由所在面板提供背景，子菜单仍有自己的表面。
export const FloatingSurfaceContext = createContext(false);

export function useThemeControl(): ThemeComponents {
  const theme = useThemeComponents();
  return useContext(FloatingSurfaceContext) ? standard : theme;
}

const fieldTypes = new Set([
  "text",
  "number",
  "search",
  "url",
  "email",
  "password",
  "tel",
]);

export function useThemedInput(type: string | undefined) {
  const theme = useThemeControl();
  return fieldTypes.has(type ?? "text") ? theme.Input : null;
}

export function SurfaceDecoration({ kind }: { kind: "panel" | "composer" }) {
  const theme = useThemeComponents();
  return kind === "panel" ? theme.panel : theme.composer?.decoration;
}

/** Radix 的 asChild 需要直接接收唯一的原元素。 */
export function withPanelSurface({
  asChild,
  children,
}: {
  asChild?: boolean | undefined;
  children?: ReactNode;
}) {
  if (asChild) return children;
  return (
    <>
      <SurfaceDecoration kind="panel" />
      <FloatingSurfaceContext.Provider value={true}>
        {children}
      </FloatingSurfaceContext.Provider>
    </>
  );
}
