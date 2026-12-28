"use client";

import {
  type WorkbenchBootstrapResponse,
  workbenchBootstrapResponseSchema,
} from "@kenfutwork/shared";
import { getServerBaseUrl } from "@/lib/env";
import { serverFetch } from "@/lib/local-access";
import { PLUGIN_INVENTORY_CHANGED_EVENT } from "@/lib/plugin-inventory";

// 启动期短缓存（非治理项）：合并工作台挂载瞬间多路并行探针为单次 /api/workbench/bootstrap 往返。
const WORKBENCH_BOOTSTRAP_TTL_MS = 3_000;
const SHARED_BOOTSTRAP_KEY = Symbol.for("kenfutwork.workbenchBootstrapCache");

export interface SharedWorkbenchBootstrapCache {
  data: WorkbenchBootstrapResponse | null;
  expiresAt: number;
  fetchRef: typeof globalThis.fetch | null;
  inflight: {
    promise: Promise<WorkbenchBootstrapResponse | null>;
    fetchRef: typeof globalThis.fetch;
  } | null;
  consumedSlices: Set<string>;
  listenerBound: boolean;
}

function getSharedBootstrapCache(): SharedWorkbenchBootstrapCache {
  const holder = globalThis as Record<symbol, unknown>;
  let cache = holder[SHARED_BOOTSTRAP_KEY] as
    | SharedWorkbenchBootstrapCache
    | undefined;
  if (!cache) {
    cache = {
      data: null,
      expiresAt: 0,
      fetchRef: null,
      inflight: null,
      consumedSlices: new Set(),
      listenerBound: false,
    };
    holder[SHARED_BOOTSTRAP_KEY] = cache;
  }
  if (!cache.listenerBound && typeof window !== "undefined") {
    cache.listenerBound = true;
    window.addEventListener(PLUGIN_INVENTORY_CHANGED_EVENT, () => {
      if (!cache?.data) return;
      cache.data = {
        ...cache.data,
        plugins: null,
        flowStatus: null,
        workStatus: null,
        openDesignStatus: null,
      };
    });
  }
  return cache;
}

/**
 * 发起或复用工作台首屏聚合请求（`GET /api/workbench/bootstrap`）。
 * 若端点返回非 200（例如仅模拟单个接口的单元测试环境），静默返回 `null` 由各调用方回落单接口。
 */
export function prefetchWorkbenchBootstrap(options?: {
  /** 启动期探测复用 bootstrap 替代 /api/instance 时，401 交由调用方统一处理，避免提前派发断连事件覆盖票据错误。 */
  silentAuth?: boolean;
}): Promise<WorkbenchBootstrapResponse | null> {
  const cache = getSharedBootstrapCache();
  const currentFetch = globalThis.fetch;
  const now = Date.now();
  if (cache.data && cache.fetchRef === currentFetch && cache.expiresAt > now) {
    return Promise.resolve(cache.data);
  }
  if (cache.inflight && cache.inflight.fetchRef === currentFetch) {
    return cache.inflight.promise;
  }

  const promise = (async (): Promise<WorkbenchBootstrapResponse | null> => {
    try {
      const response = options?.silentAuth
        ? await fetch(`${getServerBaseUrl()}/api/workbench/bootstrap`, {
            credentials: "include",
          })
        : await serverFetch(`${getServerBaseUrl()}/api/workbench/bootstrap`);
      if (!response.ok) return null;
      const parsed = workbenchBootstrapResponseSchema.safeParse(
        await response.json(),
      );
      if (!parsed.success) return null;
      cache.data = parsed.data;
      cache.expiresAt = Date.now() + WORKBENCH_BOOTSTRAP_TTL_MS;
      cache.fetchRef = currentFetch;
      cache.consumedSlices.clear();
      return parsed.data;
    } catch {
      return null;
    }
  })().finally(() => {
    if (cache.inflight?.promise === promise) {
      cache.inflight = null;
    }
  });

  cache.inflight = { promise, fetchRef: currentFetch };
  return promise;
}

/**
 * 读取已触发的聚合启动分片：仅当同一次 `globalThis.fetch` 周期内存在有效缓存或
 * 在途请求时才返回数据，绝不主动发起额外网络请求。
 */
export async function readBootstrapSlice<
  K extends keyof WorkbenchBootstrapResponse,
>(
  key: K,
  options?: { consumeOnce?: boolean },
): Promise<NonNullable<WorkbenchBootstrapResponse[K]> | null> {
  const cache = getSharedBootstrapCache();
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

/** 写操作后立即失效对应启动分片，避免后续读取命中旧值。 */
export function invalidateBootstrapSlice(
  key: keyof WorkbenchBootstrapResponse,
): void {
  const cache = getSharedBootstrapCache();
  if (cache.data) {
    cache.data = { ...cache.data, [key]: null };
  }
  cache.consumedSlices.add(key);
}

/** 清空启动聚合缓存（供测试隔离使用）。 */
export function resetWorkbenchBootstrapCache(): void {
  const cache = getSharedBootstrapCache();
  cache.data = null;
  cache.expiresAt = 0;
  cache.fetchRef = null;
  cache.inflight = null;
  cache.consumedSlices.clear();
}
