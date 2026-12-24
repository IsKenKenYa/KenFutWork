"use client";

import * as React from "react";

export interface LiquidGlassLayerAdapterProps {
  surface?: "liquid" | "frosted" | "hybrid" | "clear";
  material?: "clear" | "tinted";
  floating?: boolean;
  swell?: boolean;
  pull?: boolean;
  disabled?: boolean;
  tint?: number;
  blur?: number;
  optics?: Record<string, unknown>;
}

/**
 * 面向 macOS 大屏高性能调优的统一液态玻璃光学预设（禁止业务散写魔法数）：
 * - OVERLAY：浮层弹窗/抽屉/菜单/输入托盘，固定演播室光影 + 关闭二次周界反射遍历（省 50% DOM 快照与全部鼠标空闲重绘）。
 * - TRACK：分段器/标签栏/共享 GlassGroup 轨道，关闭悬停光标重绘、点击高亮与二次周界反射。
 * - FIELD：桌面端表单输入框与下拉触发器，克制边缘描边与折射，关闭空闲光标重绘与二次周界反射。
 * - BUTTON_CLEAR：次级描边交互按钮，保留微光与弹性按压反馈，跳过冗余周界二次 DOM 扫描。
 */
export const LIQUID_GLASS_OVERLAY_OPTICS = Object.freeze({
  cursorLight: false,
  mirror: 0,
});

export const LIQUID_GLASS_TRACK_OPTICS = Object.freeze({
  pointerLight: false,
  cursorLight: false,
  mirror: 0,
});

export const LIQUID_GLASS_FIELD_OPTICS = Object.freeze({
  cursorLight: false,
  mirror: 0,
  outlineAlpha: 0.12,
  outlineWidth: 0.85,
  inner: 0.22,
  reflection: 0.25,
  caustic: 0.22,
  rim: 0.72,
  saturation: 1.85,
  shadowFlush: true,
});

export const LIQUID_GLASS_BUTTON_CLEAR_OPTICS = Object.freeze({
  mirror: 0,
});

export interface LiquidGlassLensAdapterProps {
  value: string | number | null;
  orientation?: "horizontal" | "vertical";
  disabled?: boolean;
  surface?: "liquid" | "frosted" | "hybrid";
}

export interface LiquidGlassSwitchAdapterProps
  extends Omit<
    React.ComponentPropsWithoutRef<"button">,
    | "children"
    | "className"
    | "color"
    | "defaultChecked"
    | "onChange"
    | "style"
    | "type"
    | "value"
  > {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  name?: string;
  value?: string;
  required?: boolean;
  size?: "sm" | "md" | "lg";
  theme?: "light" | "dark";
}

export interface LiquidGlassCheckboxAdapterProps
  extends Omit<
    React.ComponentPropsWithoutRef<"button">,
    | "children"
    | "className"
    | "color"
    | "defaultChecked"
    | "onChange"
    | "style"
    | "type"
    | "value"
  > {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  name?: string;
  value?: string;
  required?: boolean;
  shape?: "rounded" | "circle";
  size?: "xs" | "sm" | "md" | "lg";
  theme?: "light" | "dark";
  ref?: React.Ref<HTMLButtonElement>;
}

export interface LiquidGlassRuntimeKit {
  GlassLayer: React.ComponentType<LiquidGlassLayerAdapterProps>;
  GlassLens: React.ComponentType<LiquidGlassLensAdapterProps>;
  GlassSwitch: React.ComponentType<LiquidGlassSwitchAdapterProps>;
  GlassCheckbox?: React.ComponentType<LiquidGlassCheckboxAdapterProps>;
  GlassStyles?: React.ComponentType;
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

/** 在宿主元素（需标有 data-glass-host）内部作为首个子节点挂载真实 WebGL2 液态玻璃折射层。 */
export function LiquidGlassSurfaceOverlay(
  props: LiquidGlassLayerAdapterProps,
): React.ReactElement | null {
  const { active, kit } = useLiquidGlassRuntime();
  if (!active || !kit) return null;
  const GlassLayer = kit.GlassLayer;
  return <GlassLayer {...props} />;
}

/** 在分段控制器 / 标签栏容器内挂载可点击与按住拖动的真实 WebGL2 光学放大透镜。 */
export function LiquidGlassLensOverlay(
  props: LiquidGlassLensAdapterProps,
): React.ReactElement | null {
  const { active, kit } = useLiquidGlassRuntime();
  if (!active || !kit) return null;
  const GlassLens = kit.GlassLens;
  return <GlassLens {...props} />;
}
