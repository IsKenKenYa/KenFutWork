import {
  OPEN_DESIGN_PLUGIN_BUNDLE_NAME,
  type OpenDesignEntry,
  type OpenDesignHostStatusResponse,
  resolveOpenDesignEntry,
} from "@kenfutwork/shared";
import { useEffect, useSyncExternalStore } from "react";
import { PLUGIN_INVENTORY_CHANGED_EVENT_NAME } from "./hostBridge";
import { getSurfaceApiBase, surfaceJson } from "./surfaceApi";
import { readSharedBootstrapSlice } from "./workbenchBootstrapShared";

/**
 * OpenDesign 右侧栏入口的门控（壳内）。
 *
 * 两路探针（插件安装态 + 宿主就绪）都完成后一次性发布；同时与外层工作台共享
 * 插件清单短缓存与在途去重，避免多个面板挂载时重复请求 `/api/plugins` 与状态接口。
 */
let snapshot: OpenDesignEntry | null = null;
let snapshotUpdatedAt = 0;
let snapshotFetchRef: typeof globalThis.fetch | null = null;
let inflightRefresh: Promise<void> | null = null;
let inflightFetchRef: typeof globalThis.fetch | null = null;
let readGeneration = 0;
const listeners = new Set<() => void>();

// 局部去重窗口（非治理项）：合并启动期多个侧栏组件同时挂载触发的重复状态探针。
const OPEN_DESIGN_ENTRY_TTL_MS = 2_000;
const SHARED_PLUGIN_CACHE_KEY = Symbol.for("kenfutwork.pluginInventoryCache");

interface SharedPluginListEntry {
  name: string;
  installed: boolean;
  enabled: boolean;
}

interface SharedPluginCache {
  entries: Map<
    string,
    {
      plugins: SharedPluginListEntry[];
      expiresAt: number;
      fetchRef: typeof globalThis.fetch;
    }
  >;
  inflight: Map<
    string,
    {
      promise: Promise<SharedPluginListEntry[]>;
      fetchRef: typeof globalThis.fetch;
    }
  >;
  listenerBound: boolean;
}

function getSharedPluginCache(): SharedPluginCache {
  const holder = globalThis as Record<symbol, unknown>;
  let cache = holder[SHARED_PLUGIN_CACHE_KEY] as SharedPluginCache | undefined;
  if (!cache) {
    cache = {
      entries: new Map(),
      inflight: new Map(),
      listenerBound: false,
    };
    holder[SHARED_PLUGIN_CACHE_KEY] = cache;
  }
  if (!cache.listenerBound && typeof window !== "undefined") {
    cache.listenerBound = true;
    window.addEventListener(PLUGIN_INVENTORY_CHANGED_EVENT_NAME, () => {
      cache?.entries.clear();
      snapshotUpdatedAt = 0;
    });
  }
  return cache;
}

function publish(next: OpenDesignEntry | null) {
  snapshot = next;
  snapshotUpdatedAt = Date.now();
  snapshotFetchRef = globalThis.fetch;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function readPluginListShared(): Promise<SharedPluginListEntry[]> {
  const cache = getSharedPluginCache();
  const base = getSurfaceApiBase().replace(/\/$/u, "");
  const key = `${base}/api/plugins|`;
  const currentFetch = globalThis.fetch;
  const cached = cache.entries.get(key);
  if (
    cached &&
    cached.fetchRef === currentFetch &&
    cached.expiresAt > Date.now()
  ) {
    return cached.plugins;
  }
  const primed = await readSharedBootstrapSlice("plugins");
  if (primed) {
    cache.entries.set(key, {
      plugins: primed,
      expiresAt: Date.now() + OPEN_DESIGN_ENTRY_TTL_MS,
      fetchRef: currentFetch,
    });
    return primed;
  }
  const pending = cache.inflight.get(key);
  if (pending && pending.fetchRef === currentFetch) {
    return pending.promise;
  }
  const promise = surfaceJson<{ plugins?: SharedPluginListEntry[] }>(
    "/api/plugins",
  )
    .then((data) => {
      const plugins = Array.isArray(data.plugins) ? data.plugins : [];
      cache.entries.set(key, {
        plugins,
        expiresAt: Date.now() + OPEN_DESIGN_ENTRY_TTL_MS,
        fetchRef: currentFetch,
      });
      return plugins;
    })
    .finally(() => {
      const active = cache.inflight.get(key);
      if (active?.promise === promise) {
        cache.inflight.delete(key);
      }
    });
  cache.inflight.set(key, { promise, fetchRef: currentFetch });
  return promise;
}

async function readPluginInstallState(): Promise<{
  installed: boolean;
  enabled: boolean;
}> {
  try {
    const plugins = await readPluginListShared();
    const matches = plugins.filter(
      (candidate) => candidate.name === OPEN_DESIGN_PLUGIN_BUNDLE_NAME,
    );
    return {
      installed: matches.some((candidate) => candidate.installed === true),
      enabled: matches.some(
        (candidate) =>
          candidate.installed === true && candidate.enabled === true,
      ),
    };
  } catch {
    return { installed: false, enabled: false };
  }
}

async function readHostStatus(): Promise<OpenDesignHostStatusResponse | null> {
  try {
    const primed = await readSharedBootstrapSlice("openDesignStatus");
    if (primed) return primed;
    return await surfaceJson<OpenDesignHostStatusResponse>(
      "/api/open-design/host/status",
    );
  } catch {
    return null;
  }
}

/** 重新探活并发布（两路都完成后才写快照）。 */
export async function refreshOpenDesignEntry(): Promise<void> {
  const currentFetch = globalThis.fetch;
  if (inflightRefresh && inflightFetchRef === currentFetch) {
    return inflightRefresh;
  }
  const generation = ++readGeneration;
  const task = (async () => {
    const [plugin, status] = await Promise.all([
      readPluginInstallState(),
      readHostStatus(),
    ]);
    if (generation !== readGeneration) return;
    publish(
      resolveOpenDesignEntry({
        pluginInstalled: plugin.installed,
        pluginEnabled: plugin.enabled,
        status,
      }),
    );
  })().finally(() => {
    if (inflightRefresh === task) {
      inflightRefresh = null;
      inflightFetchRef = null;
    }
  });
  inflightRefresh = task;
  inflightFetchRef = currentFetch;
  return task;
}

/**
 * 入口状态。`null` 表示两路探针尚未全部完成；已有 2 秒内的新鲜快照时直接复用，避免重复请求。
 */
export function useOpenDesignEntry(): OpenDesignEntry | null {
  useEffect(() => {
    const isFresh =
      snapshot !== null &&
      snapshotFetchRef === globalThis.fetch &&
      Date.now() - snapshotUpdatedAt < OPEN_DESIGN_ENTRY_TTL_MS;
    if (!isFresh) {
      void refreshOpenDesignEntry();
    }
  }, []);
  return useSyncExternalStore(subscribe, () => snapshot);
}
