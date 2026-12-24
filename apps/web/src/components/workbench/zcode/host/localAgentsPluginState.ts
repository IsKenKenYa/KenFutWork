import {
  type GroupChatSummary,
  type HarnessIconKind,
  LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
} from "@kenfutwork/shared";
import {
  fetchAgentConversations,
  inferAgentIconKind,
  resolveAgentIconLabel,
} from "@zui/lib/agentDirectory.js";
import { useEffect, useSyncExternalStore } from "react";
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
const AGENTS_CHANGED_EVENT = "kenfutwork:agents-changed";
const CACHE_TTL_MS = 2_000;

let pluginEnabledSnapshot = false;
let pluginLoadedSnapshot = false;
let pluginCheckedAt = 0;
let pluginFetchRef: typeof globalThis.fetch | null = null;
let inflightPluginCheck: Promise<void> | null = null;
const pluginListeners = new Set<() => void>();
let windowListenersBound = false;

export interface ConversationAgentInfo {
  kind: "single" | "group";
  agentRef: string;
  displayName: string;
  iconKind: HarnessIconKind;
  memberCount?: number;
}

let conversationAgentsSnapshot: ReadonlyMap<string, string> = new Map();
let conversationInfoSnapshot: ReadonlyMap<string, ConversationAgentInfo> =
  new Map();
let conversationAgentsFetchedAt = 0;
let inflightAgentMap: Promise<void> | null = null;
const agentMapListeners = new Set<() => void>();
let pendingDraftAgentRef: string | null = null;

/** 记录「从已有消息对话点击新建对话」时要预选到新草稿的 agentRef。 */
export function setPendingDraftAgentRef(agentRef: string | null) {
  pendingDraftAgentRef = agentRef;
}

/** 读取并消费待预选的草稿 agentRef（仅在进入草稿态时消费）。 */
export function consumePendingDraftAgentRef(
  sessionId: string | null,
): string | null {
  if (sessionId !== null || !pendingDraftAgentRef) return null;
  const next = pendingDraftAgentRef;
  pendingDraftAgentRef = null;
  return next;
}

function publishPluginEnabled(next: boolean) {
  pluginEnabledSnapshot = next;
  pluginLoadedSnapshot = true;
  pluginCheckedAt = Date.now();
  pluginFetchRef = globalThis.fetch;
  for (const listener of pluginListeners) listener();
}

function publishAgentMap(
  next: ReadonlyMap<string, string>,
  nextInfo: ReadonlyMap<string, ConversationAgentInfo>,
) {
  conversationAgentsSnapshot = next;
  conversationInfoSnapshot = nextInfo;
  conversationAgentsFetchedAt = Date.now();
  for (const listener of agentMapListeners) listener();
}

function buildConversationInfo(item: GroupChatSummary): ConversationAgentInfo {
  if (item.conversationKind === "group") {
    const adminRef = item.groupAdminAgentRef ?? item.agentRef ?? "first-party";
    const adminMember = item.groupMembers.find(
      (member) => member.agentRef === adminRef,
    );
    const iconKind = adminMember?.iconKind ?? inferAgentIconKind(adminRef);
    return {
      kind: "group",
      agentRef: adminRef,
      displayName: adminMember?.displayName || resolveAgentIconLabel(iconKind),
      iconKind,
      memberCount: item.groupMembers.length,
    };
  }
  const ref = item.agentRef || "first-party";
  const iconKind = inferAgentIconKind(ref);
  return {
    kind: "single",
    agentRef: ref,
    displayName: resolveAgentIconLabel(iconKind),
    iconKind,
  };
}

function loadConversationAgentCache(force: boolean) {
  const isFresh = !force && Date.now() - conversationAgentsFetchedAt < 5_000;
  if (isFresh || inflightAgentMap) return;
  const task = fetchAgentConversations()
    .then((list) => {
      const next = new Map<string, string>();
      const nextInfo = new Map<string, ConversationAgentInfo>();
      for (const item of list) {
        nextInfo.set(item.id, buildConversationInfo(item));
        if (
          item.conversationKind === "single" &&
          item.agentRef &&
          item.agentRef !== "first-party"
        ) {
          next.set(item.id, item.agentRef);
        }
      }
      publishAgentMap(next, nextInfo);
    })
    .catch(() => {})
    .finally(() => {
      if (inflightAgentMap === task) inflightAgentMap = null;
    });
  inflightAgentMap = task;
}

function ensureWindowListeners() {
  if (windowListenersBound || typeof window === "undefined") return;
  windowListenersBound = true;
  window.addEventListener(PLUGIN_INVENTORY_CHANGED_EVENT_NAME, () => {
    pluginCheckedAt = 0;
    void refreshLocalAgentsPluginEnabled();
  });
  window.addEventListener("message", (event: MessageEvent) => {
    const surfaceOrigin =
      typeof getSurfaceApiBase === "function"
        ? getSurfaceApiBase().replace(/\/$/u, "")
        : "";
    const envOrigin =
      typeof process !== "undefined" && process.env?.NEXT_PUBLIC_SERVER_BASE_URL
        ? process.env.NEXT_PUBLIC_SERVER_BASE_URL.trim().replace(/\/$/u, "")
        : "";
    const allowedOrigins = new Set(
      [window.location.origin, surfaceOrigin, envOrigin].filter(Boolean),
    );
    if (!allowedOrigins.has(event.origin)) return;
    const data = event.data as { type?: unknown } | null;
    if (data?.type === GROUP_CHATS_CHANGED_EVENT) {
      notifyGroupChatsChanged();
    } else if (data?.type === AGENTS_CHANGED_EVENT) {
      notifyAgentsChanged();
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

export function notifyAgentsChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AGENTS_CHANGED_EVENT));
  }
}

export function subscribeAgentsChanged(listener: () => void): () => void {
  ensureWindowListeners();
  if (typeof window === "undefined") return () => {};
  window.addEventListener(AGENTS_CHANGED_EVENT, listener);
  return () => {
    window.removeEventListener(AGENTS_CHANGED_EVENT, listener);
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
    const data = await surfaceJson<{ plugins?: SharedPluginListEntry[] }>(
      "/api/plugins",
    );
    return Array.isArray(data?.plugins) ? data.plugins : [];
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

export function useLocalAgentsPluginStatus(): {
  enabled: boolean;
  loaded: boolean;
} {
  useEffect(() => {
    ensureWindowListeners();
    const isFresh =
      pluginFetchRef === globalThis.fetch &&
      Date.now() - pluginCheckedAt < CACHE_TTL_MS;
    if (!isFresh) {
      void refreshLocalAgentsPluginEnabled();
    }
  }, []);
  const enabled = useSyncExternalStore(
    (listener) => {
      pluginListeners.add(listener);
      return () => {
        pluginListeners.delete(listener);
      };
    },
    () => pluginEnabledSnapshot,
    () => false,
  );
  const loaded = useSyncExternalStore(
    (listener) => {
      pluginListeners.add(listener);
      return () => {
        pluginListeners.delete(listener);
      };
    },
    () => pluginLoadedSnapshot,
    () => false,
  );
  return { enabled, loaded };
}

export function useLocalAgentsPluginEnabled(): boolean {
  return useLocalAgentsPluginStatus().enabled;
}

/**
 * 共享的「单人对话 ID → 绑定外部 agentRef」缓存映射，供侧栏任务行展示对应 Agent 图标。
 * 仅在插件已启用时按需拉取，避免未安装插件时产生多余请求。
 */
export function useConversationAgentRef(taskId: string): string | null {
  const enabled = useLocalAgentsPluginEnabled();
  useEffect(() => {
    if (!enabled) return;
    loadConversationAgentCache(false);
    return subscribeGroupChatsChanged(() => loadConversationAgentCache(true));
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

/**
 * 读取指定会话的当前智能体（单聊）或管理员智能体（群聊）信息，供顶栏等位置展示。
 */
export function useConversationAgentInfo(
  taskId: string | null | undefined,
): ConversationAgentInfo | null {
  useEffect(() => {
    if (!taskId) return;
    loadConversationAgentCache(false);
    return subscribeGroupChatsChanged(() => loadConversationAgentCache(true));
  }, [taskId]);

  const infoMap = useSyncExternalStore(
    (listener) => {
      agentMapListeners.add(listener);
      return () => {
        agentMapListeners.delete(listener);
      };
    },
    () => conversationInfoSnapshot,
    () => new Map<string, ConversationAgentInfo>(),
  );
  if (!taskId) return null;
  return infoMap.get(taskId) ?? null;
}
