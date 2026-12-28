import { createContext, type ReactNode, useContext } from "react";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasStoreApi } from "./store.js";

export interface CanvasGlassChromeOptions {
  surface?: "hybrid" | "frosted" | "liquid";
  floating?: boolean;
  swell?: boolean;
  flash?: number;
  pull?: boolean;
  restHeight?: number;
}

/** 宿主可选注入的液态玻璃光学折射层渲染函数，保持画布引擎对外部 UI 库零依赖。 */
export type CanvasGlassChromeRenderer = (
  options?: CanvasGlassChromeOptions,
) => ReactNode;

export interface CanvasSelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
}

export interface CanvasSelectProps {
  id?: string | undefined;
  ariaLabel?: string | undefined;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly CanvasSelectOption[];
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/** 宿主可选注入的下拉选择器渲染函数，保持独立画布包对外部 UI 库零依赖。 */
export type CanvasSelectRenderer = (props: CanvasSelectProps) => ReactNode;

export interface CanvasEngineContextValue {
  store: CanvasStoreApi;
  registry?: NodeRegistry;
  adapter?: KenFutCanvasHostAdapter;
  renderGlassChrome?: CanvasGlassChromeRenderer;
  renderSelect?: CanvasSelectRenderer;
}

export type CanvasHdScale = 1 | 2 | 2.5;

/**
 * 画布高倍缩放分档重采样倍率（带滞回区间，防止缩放边界抖动）：
 * - <= 1.15× 维持 1× 零额外开销；
 * - > 1.15× 升至 2×；> 2.05× 升至 2.5×，让 WebKit / Blink 按放大后的真实密度矢量重绘节点 DOM。
 */
export function resolveCanvasHdScale(
  zoom: number,
  current: CanvasHdScale,
): CanvasHdScale {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  if (current === 1) {
    if (zoom > 2.05) return 2.5;
    if (zoom > 1.15) return 2;
    return 1;
  }
  if (current === 2) {
    if (zoom > 2.05) return 2.5;
    if (zoom < 1.07) return 1;
    return 2;
  }
  if (zoom < 1.07) return 1;
  if (zoom < 1.97) return 2;
  return 2.5;
}

export const CanvasHdScaleContext = createContext<CanvasHdScale>(1);

export function useCanvasHdScale(): CanvasHdScale {
  return useContext(CanvasHdScaleContext);
}

export const CanvasEngineContext =
  createContext<CanvasEngineContextValue | null>(null);

export function useCanvasEngine(): CanvasEngineContextValue {
  const ctx = useContext(CanvasEngineContext);
  if (!ctx) {
    throw new Error(
      "useCanvasEngine must be used inside a <KenFutCanvas /> component.",
    );
  }
  return ctx;
}

export function useCanvasStore(): CanvasStoreApi {
  return useCanvasEngine().store;
}

export function useCanvasRegistry(): NodeRegistry | undefined {
  return useCanvasEngine().registry;
}

export function useCanvasAdapter(): KenFutCanvasHostAdapter | undefined {
  return useCanvasEngine().adapter;
}

export function useCanvasGlassChrome(): CanvasGlassChromeRenderer | undefined {
  return useContext(CanvasEngineContext)?.renderGlassChrome;
}

export function useCanvasSelectRenderer(): CanvasSelectRenderer | undefined {
  return useContext(CanvasEngineContext)?.renderSelect;
}
