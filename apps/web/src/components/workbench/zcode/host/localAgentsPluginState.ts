import { LOCAL_AGENTS_PLUGIN_BUNDLE_NAME } from "@kenfutwork/shared";
import { useEffect, useSyncExternalStore } from "react";
import { fetchAgentConversations } from "@/lib/agent-directory";
import { getServerBaseUrl } from "@/lib/env";
import { PLUGIN_INVENTORY_CHANGED_EVENT_NAME } from "./hostBridge";
import { getSurfaceApiBase, surfaceJson } from "./surfaceApi";
import { readSharedBootstrapSlice } from "./workbenchBootstrapShared";

/**
 * 本机智能体插件（`kenfutwork-local-agents`）的安装/启用态门控与群聊列表刷新广播。
 *
 * 与 `openDesignHost.ts` 共用插件清单缓存与 `PLUGIN_INVENTORY_CHANGED_EVENT_NAME`，
 * 插件未安装或已停用时，侧栏「群聊」分组与输入框切换入口自动隐藏，不摆空壳。
 */

interface SharedPluginListEntry {
  name: string;
  installed: boolean;
  enabled: boolean;
}

const GROUP_CHATS_CHANGED_EVENT = "kenfutwork:group-chats-changed";
const CACHE_TTL_MS = 2_000;

let pluginEnabledSnapshot = false;
let pluginCheckedAt = 0;
let pluginFetchRef: typeof globalThis.fetch | null = null;
let inflightPluginCheck: Promise<void> | null = null;
const pluginListeners = new Set<() => void>();
let windowListenersBound = false;

let conversationAgentsSnapshot: ReadonlyMap<string, string> = new Map();
let conversationAgentsFetchedAt = 0;
let inflightAgentMap: Promise<void> | null = null;
const agentMapListeners = new Set<() => void>();

function publishPluginEnabled(next: boolean) {
  pluginEnabledSnapshot = next;
  pluginCheckedAt = Date.now();
  pluginFetchRef = globalThis.fetch;
  for (const listener of pluginListeners) listener();
}

function publishAgentMap(next: ReadonlyMap<string, string>) {
  conversationAgentsSnapshot = next;
  conversationAgentsFetchedAt = Date.now();
  for (const listener of agentMapListeners) listener();
}

function ensureWindowListeners() {
  if (windowListenersBound || typeof window === "undefined") return;
  windowListenersBound = true;
  window.addEventListener(PLUGIN_INVENTORY_CHANGED_EVENT_NAME, () => {
    pluginCheckedAt = 0;
    void refreshLocalAgentsPluginEnabled();
  });
  window.addEventListener("message", (event: MessageEvent) => {
    const allowedOrigins = new Set(
      [
        window.location.origin,
        getSurfaceApiBase().replace(/\/$/u, ""),
        getServerBaseUrl().replace(/\/$/u, ""),
      ].filter(Boolean),
    );
    if (!allowedOrigins.has(event.origin)) return;
    const data = event.data as { type?: unknown } | null;
    if (data?.type === GROUP_CHATS_CHANGED_EVENT) {
      notifyGroupChatsChanged();
    }
  });
}

export function notifyGroupChatsChanged() {
  conversationAgentsFetchedAt = 0;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(GROUP_CHATS_CHANGED_EVENT));
  }
}

export function subscribeGroupChatsChanged(listener: () => void): () => void {
  ensureWindowListeners();
  if (typeof window === "undefined") return () => {};
  window.addEventListener(GROUP_CHATS_CHANGED_EVENT, listener);
  return () => {
    window.removeEventListener(GROUP_CHATS_CHANGED_EVENT, listener);
  };
}

async function readPlugins(): Promise<SharedPluginListEntry[]> {
  try {
    const primed = await readSharedBootstrapSlice("plugins");
    if (Array.isArray(primed)) return primed;
  } catch {
    /* 回落直接请求 */
  }
  try {
    const base = getSurfaceApiBase();
    const data = await surfaceJson<{ plugins?: SharedPluginListEntry[] }>(
      "/api/plugins",
    );
    void base;
    return Array.isArray(data.plugins) ? data.plugins : [];
  } catch {
    return [];
  }
}

export async function refreshLocalAgentsPluginEnabled(): Promise<void> {
  if (inflightPluginCheck) return inflightPluginCheck;
  const task = (async () => {
    const plugins = await readPlugins();
    const enabled = plugins.some(
      (item) =>
        item.name === LOCAL_AGENTS_PLUGIN_BUNDLE_NAME &&
        item.installed === true &&
        item.enabled === true,
    );
    publishPluginEnabled(enabled);
  })().finally(() => {
    if (inflightPluginCheck === task) inflightPluginCheck = null;
  });
  inflightPluginCheck = task;
  return task;
}

export function useLocalAgentsPluginEnabled(): boolean {
  useEffect(() => {
    ensureWindowListeners();
    const isFresh =
      pluginFetchRef === globalThis.fetch &&
      Date.now() - pluginCheckedAt < CACHE_TTL_MS;
    if (!isFresh) {
      void refreshLocalAgentsPluginEnabled();
    }
  }, []);
  return useSyncExternalStore(
    (listener) => {
      pluginListeners.add(listener);
      return () => {
        pluginListeners.delete(listener);
      };
    },
    () => pluginEnabledSnapshot,
    () => false,
  );
}

/**
 * 共享的「单人对话 ID → 绑定外部 agentRef」缓存映射，供侧栏任务行展示对应 Agent 图标。
 * 仅在插件已启用时按需拉取，避免未安装插件时产生多余请求。
 */
export function useConversationAgentRef(taskId: string): string | null {
  const enabled = useLocalAgentsPluginEnabled();
  useEffect(() => {
    if (!enabled) return;
    const isFresh = Date.now() - conversationAgentsFetchedAt < 5_000;
    if (isFresh || inflightAgentMap) return;
    const task = fetchAgentConversations()
      .then((list) => {
        const next = new Map<string, string>();
        for (const item of list) {
          if (
            item.conversationKind === "single" &&
            item.agentRef &&
            item.agentRef !== "first-party"
          ) {
            next.set(item.id, item.agentRef);
          }
        }
        publishAgentMap(next);
      })
      .catch(() => {})
      .finally(() => {
        if (inflightAgentMap === task) inflightAgentMap = null;
      });
    inflightAgentMap = task;
  }, [enabled]);

  const map = useSyncExternalStore(
    (listener) => {
      agentMapListeners.add(listener);
      return () => {
        agentMapListeners.delete(listener);
      };
    },
    () => conversationAgentsSnapshot,
    () => new Map<string, string>(),
  );
  return enabled ? (map.get(taskId) ?? null) : null;
}
