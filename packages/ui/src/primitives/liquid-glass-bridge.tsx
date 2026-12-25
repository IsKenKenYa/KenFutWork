"use client";

import * as React from "react";

export interface LiquidGlassLookOptions {
  amount?: number;
  color?: string;
  adaptive?: boolean;
}

export interface LiquidGlassLayerAdapterProps {
  surface?: "liquid" | "frosted" | "hybrid" | "clear";
  darkSurface?: "liquid" | "frosted" | "hybrid";
  material?: "clear" | "tinted";
  look?: LiquidGlassLookOptions;
  floating?: boolean;
  swell?: boolean;
  pull?: boolean;
  disabled?: boolean;
  live?: boolean;
  tint?: number;
  blur?: number;
  optics?: Record<string, unknown>;
}

export interface LiquidGlassCardAdapterProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "className"> {
  children?: React.ReactNode;
  material?: "clear" | "tinted";
  surface?: "frosted" | "clear" | "liquid" | "hybrid";
  tintAmount?: "clear" | "default" | "tinted" | number;
  tintColor?: string;
  adaptive?: boolean;
  tint?: number;
  blur?: number;
  live?: boolean;
  optics?: Record<string, unknown>;
  className?: string;
}

export interface LiquidGlassLensAdapterProps {
  value: string | number | null;
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassSwitchAdapterProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  theme?: "light" | "dark";
  color?: string;
  size?: "sm" | "md" | "lg";
  labelSide?: "left" | "right";
  disabled?: boolean;
  name?: string;
  lensScale?: number;
  refraction?: number;
  knobBounce?: number;
}

export interface LiquidGlassCheckboxAdapterProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  theme?: "light" | "dark";
  color?: string;
  shape?: "rounded" | "circle";
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  name?: string;
  swell?: number;
}

export interface LiquidGlassSurfaceCardPreset {
  surface: "liquid" | "frosted" | "hybrid";
  tint: number;
  blur: number;
  optics: Record<string, unknown>;
}

export interface LiquidGlassPopupHandle {
  setTrigger: (canvas: HTMLCanvasElement | null) => () => void;
  setPanel: (
    canvas: HTMLCanvasElement | null,
    hold: HTMLElement | null,
    cardShadow: HTMLElement | null,
  ) => () => void;
  setTempo: (next: "default" | "quick" | undefined) => void;
  setSurface: (next: "liquid" | "frosted" | "hybrid") => void;
}

export interface LiquidGlassMenuAdapterProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean | "pointer";
  loop?: boolean;
  tempo?: "default" | "quick";
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassMenuTriggerAdapterProps {
  children?: React.ReactNode;
  asChild?: boolean;
  className?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassMenuContentAdapterProps {
  children?: React.ReactNode;
  className?: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  collisionPadding?: number;
  [key: string]: unknown;
}

export interface LiquidGlassMenuItemAdapterProps {
  children?: React.ReactNode;
  className?: string;
  label?: string;
  disabled?: boolean;
  destructive?: boolean;
  closeOnSelect?: boolean;
  onSelect?: (event: Event) => void;
  [key: string]: unknown;
}

export interface LiquidGlassMenuCheckboxItemAdapterProps {
  children?: React.ReactNode;
  className?: string;
  value: string;
  label?: string;
  disabled?: boolean;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  closeOnSelect?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassMenuRadioGroupAdapterProps {
  children?: React.ReactNode;
  className?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  [key: string]: unknown;
}

export interface LiquidGlassMenuRadioItemAdapterProps {
  children?: React.ReactNode;
  className?: string;
  value: string;
  label?: string;
  disabled?: boolean;
  closeOnSelect?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassMenuSubAdapterProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface LiquidGlassMenuSubTriggerAdapterProps {
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

export interface LiquidGlassRuntimeKit {
  GlassLayer: React.ComponentType<LiquidGlassLayerAdapterProps>;
  GlassLens: React.ComponentType<LiquidGlassLensAdapterProps>;
  GlassCard?: React.ComponentType<LiquidGlassCardAdapterProps>;
  GlassSwitch: React.ComponentType<LiquidGlassSwitchAdapterProps>;
  GlassCheckbox?: React.ComponentType<LiquidGlassCheckboxAdapterProps>;
  GlassStyles?: React.ComponentType;
  SURFACE_CARD?: LiquidGlassSurfaceCardPreset;
  GlassPopupContext?: React.Context<LiquidGlassPopupHandle | null>;
  GlassPopupAnchor?: React.ComponentType<{ popup: LiquidGlassPopupHandle }>;
  GlassMenu?: React.ComponentType<LiquidGlassMenuAdapterProps>;
  GlassMenuTrigger?: React.ComponentType<LiquidGlassMenuTriggerAdapterProps>;
  GlassMenuContent?: React.ComponentType<LiquidGlassMenuContentAdapterProps>;
  GlassMenuItem?: React.ComponentType<LiquidGlassMenuItemAdapterProps>;
  GlassMenuCheckboxItem?: React.ComponentType<LiquidGlassMenuCheckboxItemAdapterProps>;
  GlassMenuRadioGroup?: React.ComponentType<LiquidGlassMenuRadioGroupAdapterProps>;
  GlassMenuRadioItem?: React.ComponentType<LiquidGlassMenuRadioItemAdapterProps>;
  GlassMenuGroup?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassMenuLabel?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassMenuSeparator?: React.ComponentType<{ className?: string }>;
  GlassMenuShortcut?: React.ComponentType<{
    children?: React.ReactNode;
    className?: string;
  }>;
  GlassMenuSub?: React.ComponentType<LiquidGlassMenuSubAdapterProps>;
  GlassMenuSubTrigger?: React.ComponentType<LiquidGlassMenuSubTriggerAdapterProps>;
  GlassMenuSubContent?: React.ComponentType<LiquidGlassMenuContentAdapterProps>;
}

type LiquidGlassLoader = () => Promise<LiquidGlassRuntimeKit>;

let activeSnapshot = false;
let loadedKit: LiquidGlassRuntimeKit | null = null;
let loadPromise: Promise<void> | null = null;
let registeredLoader: LiquidGlassLoader | null = null;
let observer: MutationObserver | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** 判定当前文档是否处于液态玻璃光学模式（仅在对应主题包或显式 liquid 材质时启用）。 */
export function isLiquidGlassDocumentActive(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  if (root.getAttribute("data-kf-surface") === "liquid") return true;
  const pack = root.getAttribute("data-kf-pack");
  if (pack) return pack === "liquid-glass";
  return root.getAttribute("data-ui-theme") === "liquid-glass";
}

function triggerLoadIfNeeded(): void {
  if (!activeSnapshot || loadedKit || loadPromise || !registeredLoader) {
    return;
  }
  const loader = registeredLoader;
  loadPromise = loader()
    .then((mod) => {
      loadedKit = mod;
      notifyListeners();
    })
    .catch(() => {
      // 加载失败时保持 CSS 磨砂回退，允许后续重试。
      loadPromise = null;
    });
}

function syncActiveFromDocument(): void {
  const next = isLiquidGlassDocumentActive();
  if (next !== activeSnapshot) {
    activeSnapshot = next;
    notifyListeners();
  }
  if (next) {
    triggerLoadIfNeeded();
  }
}

function ensureObserver(): void {
  if (typeof document === "undefined" || observer) return;
  activeSnapshot = isLiquidGlassDocumentActive();
  if (activeSnapshot) {
    triggerLoadIfNeeded();
  }
  observer = new MutationObserver(() => {
    syncActiveFromDocument();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-kf-pack", "data-kf-surface", "data-ui-theme"],
  });
}

function subscribe(listener: () => void): () => void {
  ensureObserver();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && observer) {
      observer.disconnect();
      observer = null;
    }
  };
}

let cachedSnapshot: { active: boolean; kit: LiquidGlassRuntimeKit | null } = {
  active: false,
  kit: null,
};

function getClientSnapshot(): {
  active: boolean;
  kit: LiquidGlassRuntimeKit | null;
} {
  const active = isLiquidGlassDocumentActive();
  if (active !== activeSnapshot) {
    activeSnapshot = active;
    if (active) {
      triggerLoadIfNeeded();
    }
  }
  if (cachedSnapshot.active !== active || cachedSnapshot.kit !== loadedKit) {
    cachedSnapshot = { active, kit: loadedKit };
  }
  return cachedSnapshot;
}

const SERVER_SNAPSHOT: { active: boolean; kit: LiquidGlassRuntimeKit | null } =
  {
    active: false,
    kit: null,
  };

function getServerSnapshot(): {
  active: boolean;
  kit: LiquidGlassRuntimeKit | null;
} {
  return SERVER_SNAPSHOT;
}

/**
 * 注册液态玻璃按需加载器（通常由应用根 Provider 注入 `() => import("@kenfutwork/ui/liquid-glass")`）。
 * 未切换到液态玻璃主题时不会执行该加载器，保持零首屏包体与零 WebGL2 占用。
 */
export function registerLiquidGlassLoader(loader: LiquidGlassLoader): void {
  registeredLoader = loader;
  if (typeof document !== "undefined") {
    activeSnapshot = isLiquidGlassDocumentActive();
    if (activeSnapshot) {
      triggerLoadIfNeeded();
    }
  }
}

/** 读取当前是否处于液态玻璃模式及已按需加载的 WebGL2 光学运行时。 */
export function useLiquidGlassRuntime(): {
  active: boolean;
  kit: LiquidGlassRuntimeKit | null;
} {
  return React.useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot,
  );
}

/** 在宿主元素（需标有 data-glass-host）内部作为首个子节点挂载上游原版 WebGL2 液态玻璃折射层。 */
export function LiquidGlassSurfaceOverlay(
  props: LiquidGlassLayerAdapterProps,
): React.ReactElement | null {
  const { active, kit } = useLiquidGlassRuntime();
  if (!active || !kit) return null;
  const GlassLayer = kit.GlassLayer;
  return <GlassLayer {...props} />;
}

/** 在分段控制器 / 标签栏容器内挂载上游原版 WebGL2 光学放大透镜。 */
export function LiquidGlassLensOverlay(
  props: LiquidGlassLensAdapterProps,
): React.ReactElement | null {
  const { active, kit } = useLiquidGlassRuntime();
  if (!active || !kit) return null;
  const GlassLens = kit.GlassLens;
  return <GlassLens {...props} />;
}
