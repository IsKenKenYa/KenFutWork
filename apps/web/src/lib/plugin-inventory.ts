"use client";

import type { PluginMarketEntry } from "@kenfutwork/shared";
import { getServerBaseUrl } from "@/lib/env";
import { bearerHeaders, serverFetch } from "@/lib/local-access";
import { readBootstrapSlice } from "@/lib/workbench-bootstrap";

export const PLUGIN_INVENTORY_CHANGED_EVENT =
  "kenfutwork:plugin-inventory-changed";

// 局部请求去重窗口（非治理项）：合并工作台启动期间多路探针对 `/api/plugins` 的并发重复查询。
const PLUGIN_INVENTORY_CACHE_TTL_MS = 2_000;

export interface SharedPluginInventoryCacheEntry {
  plugins: PluginMarketEntry[];
  expiresAt: number;
  fetchRef: typeof globalThis.fetch;
}

export interface SharedPluginInventoryCache {
  entries: Map<string, SharedPluginInventoryCacheEntry>;
  inflight: Map<
    string,
    { promise: Promise<PluginMarketEntry[]>; fetchRef: typeof globalThis.fetch }
  >;
  listenerBound: boolean;
}

const SHARED_CACHE_KEY = Symbol.for("kenfutwork.pluginInventoryCache");

function getSharedCache(): SharedPluginInventoryCache {
  const holder = globalThis as Record<symbol, unknown>;
  let cache = holder[SHARED_CACHE_KEY] as
    | SharedPluginInventoryCache
    | undefined;
  if (!cache) {
    cache = {
      entries: new Map(),
      inflight: new Map(),
      listenerBound: false,
    };
    holder[SHARED_CACHE_KEY] = cache;
  }
  if (!cache.listenerBound && typeof window !== "undefined") {
    cache.listenerBound = true;
    window.addEventListener(PLUGIN_INVENTORY_CHANGED_EVENT, () => {
      cache?.entries.clear();
    });
  }
  return cache;
}

function normalizedPluginsCacheKey(
  baseUrl: string,
  accessToken: string | null,
): string {
  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "http://127.0.0.1:3000";
  const resolved = baseUrl
    ? `${baseUrl.replace(/\/$/u, "")}/api/plugins`
    : `${origin.replace(/\/$/u, "")}/api/plugins`;
  return `${resolved}|${accessToken ?? ""}`;
}

export function invalidatePluginInventoryCache(): void {
  const cache = getSharedCache();
  cache.entries.clear();
}

export async function fetchPluginInventory(options?: {
  accessToken?: string | null;
  forceRefresh?: boolean;
}): Promise<PluginMarketEntry[]> {
  const accessToken = options?.accessToken ?? null;
  const baseUrl = getServerBaseUrl();
  const key = normalizedPluginsCacheKey(baseUrl, accessToken);
  const cache = getSharedCache();
  const now = Date.now();
  const currentFetch = globalThis.fetch;

  if (options?.forceRefresh) {
    cache.entries.delete(key);
  } else {
    const cached = cache.entries.get(key);
    if (cached && cached.fetchRef === currentFetch && cached.expiresAt > now) {
      return cached.plugins;
    }
    if (!accessToken) {
      const primed = await readBootstrapSlice("plugins");
      if (primed) {
        cache.entries.set(key, {
          plugins: primed,
          expiresAt: Date.now() + PLUGIN_INVENTORY_CACHE_TTL_MS,
          fetchRef: currentFetch,
        });
        return primed;
      }
    }
  }

  if (!options?.forceRefresh) {
    const existing = cache.inflight.get(key);
    if (existing && existing.fetchRef === currentFetch) {
      return existing.promise;
    }
  }

  const promise = (async () => {
    const response = await serverFetch(`${baseUrl}/api/plugins`, {
      headers: bearerHeaders(accessToken),
    });
    const data = (await response.json()) as {
      plugins?: PluginMarketEntry[];
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(data.error?.message ?? "插件入口读取失败");
    }
    const plugins = Array.isArray(data.plugins) ? data.plugins : [];
    cache.entries.set(key, {
      plugins,
      expiresAt: Date.now() + PLUGIN_INVENTORY_CACHE_TTL_MS,
      fetchRef: currentFetch,
    });
    return plugins;
  })().finally(() => {
    const active = cache.inflight.get(key);
    if (active?.promise === promise) {
      cache.inflight.delete(key);
    }
  });

  cache.inflight.set(key, { promise, fetchRef: currentFetch });
  return promise;
}
