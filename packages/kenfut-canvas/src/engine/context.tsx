import { createContext, useContext } from "react";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasStoreApi } from "./store.js";

export interface CanvasEngineContextValue {
  store: CanvasStoreApi;
  registry?: NodeRegistry;
  adapter?: KenFutCanvasHostAdapter;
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
