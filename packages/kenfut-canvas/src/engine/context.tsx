import { createContext, type ReactNode, useContext } from "react";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasStoreApi } from "./store.js";

export interface CanvasGlassChromeOptions {
  surface?: "hybrid" | "frosted" | "liquid";
  floating?: boolean;
  swell?: boolean;
  pull?: boolean;
}

/** 宿主可选注入的液态玻璃光学折射层渲染函数，保持画布引擎对外部 UI 库零依赖。 */
export type CanvasGlassChromeRenderer = (
  options?: CanvasGlassChromeOptions,
) => ReactNode;

export interface CanvasEngineContextValue {
  store: CanvasStoreApi;
  registry?: NodeRegistry;
  adapter?: KenFutCanvasHostAdapter;
  renderGlassChrome?: CanvasGlassChromeRenderer;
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
