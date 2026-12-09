import type { WorkbenchBootstrapResponse } from "@kenfutwork/shared";

const SHARED_BOOTSTRAP_KEY = Symbol.for("kenfutwork.workbenchBootstrapCache");

interface SharedBootstrapStore {
  data: WorkbenchBootstrapResponse | null;
  expiresAt: number;
  fetchRef: typeof globalThis.fetch | null;
  inflight: {
    promise: Promise<WorkbenchBootstrapResponse | null>;
    fetchRef: typeof globalThis.fetch;
  } | null;
  consumedSlices: Set<string>;
}

/**
 * 壳内只读访问外层工作台启动聚合缓存（通过 `Symbol.for` 共享，不跨包依赖 `@/*`）。
 * 仅复用同周期在途或新鲜缓存，绝不主动发起请求。
 */
export async function readSharedBootstrapSlice<
  K extends keyof WorkbenchBootstrapResponse,
>(
  key: K,
  options?: { consumeOnce?: boolean },
): Promise<NonNullable<WorkbenchBootstrapResponse[K]> | null> {
  const holder = globalThis as Record<symbol, unknown>;
  const cache = holder[SHARED_BOOTSTRAP_KEY] as
    | SharedBootstrapStore
    | undefined;
  if (!cache) return null;
  const currentFetch = globalThis.fetch;
  let data: WorkbenchBootstrapResponse | null = null;
  if (
    cache.data &&
    cache.fetchRef === currentFetch &&
    cache.expiresAt > Date.now()
  ) {
    data = cache.data;
  } else if (cache.inflight && cache.inflight.fetchRef === currentFetch) {
    data = await cache.inflight.promise;
  }
  if (!data) return null;
  if (options?.consumeOnce) {
    if (cache.consumedSlices.has(key)) return null;
    cache.consumedSlices.add(key);
  }
  const value = data[key];
  return (value ?? null) as NonNullable<WorkbenchBootstrapResponse[K]> | null;
}
