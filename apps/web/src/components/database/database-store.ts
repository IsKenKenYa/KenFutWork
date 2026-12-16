"use client";

import type {
  DatabaseConnectionSummary,
  DatabaseQueryExecuteResponse,
  DatabaseSchemaOverviewResponse,
} from "@kenfutwork/shared";
import { create } from "zustand";
import { databaseApi } from "./database-api";

/**
 * 数据库工作台三态布局共享状态（DEC-27 / DB-4）：
 * - `modal` / `modal-max`：侧边栏弹窗（同米家，可全屏）
 * - `side-pane`：停靠右侧内容面板（画布位置 `DocumentPane`），与左侧 AI 对话并排
 * - `main-full`：像 Work 模式组件一样占满整个右侧主区（`WorkspaceShellLayout`）
 *
 * 三态共用本 Store，切换位置时 SQL 草稿、打开的查询 Tab、当前连接、表预览与暂存改动 100% 保留。
 */

export type DatabasePlacement =
  | "closed"
  | "modal"
  | "modal-max"
  | "side-pane"
  | "main-full";

export type DatabasePreferredPlacement = "modal" | "side-pane" | "main-full";

export type DatabaseActiveTab =
  | "sql"
  | "table"
  | "schema"
  | "redis"
  | "policy"
  | "audit"
  | "drivers";

export interface SqlQueryTab {
  id: string;
  title: string;
  connectionId: string | null;
  sql: string;
  running: boolean;
  error: string | null;
  result: DatabaseQueryExecuteResponse | null;
}

export const DATABASE_PLACEMENT_EVENT = "kenfutwork:database-placement";
export const DATABASE_SHELL_SYNC_EVENT = "kenfutwork:database-shell-sync";
export const DATABASE_SEND_TO_AI_EVENT = "kenfutwork:database-send-to-ai";

const PREFERRED_PLACEMENT_KEY = "kenfutwork.database.preferredPlacement";
const SQL_TABS_STORAGE_KEY = "kenfutwork.database.sqlTabs.v1";
const MAX_PERSISTED_SQL_TABS = 20;
const MAX_PERSISTED_SQL_BYTES = 100_000;

interface PersistedSqlTab {
  id: string;
  title: string;
  connectionId: string | null;
  sql: string;
}

function readPersistedSqlTabs(): {
  tabs: SqlQueryTab[];
  activeId: string;
} | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SQL_TABS_STORAGE_KEY);
    if (!raw || raw.length > MAX_PERSISTED_SQL_BYTES) return null;
    const parsed = JSON.parse(raw) as {
      tabs?: unknown;
      activeId?: unknown;
    } | null;
    if (!parsed || !Array.isArray(parsed.tabs) || parsed.tabs.length === 0) {
      return null;
    }
    const tabs: SqlQueryTab[] = [];
    for (const item of parsed.tabs.slice(0, MAX_PERSISTED_SQL_TABS)) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<PersistedSqlTab>;
      if (typeof rec.id !== "string" || typeof rec.sql !== "string") continue;
      tabs.push({
        id: rec.id,
        title:
          typeof rec.title === "string" && rec.title.trim()
            ? rec.title
            : "查询",
        connectionId:
          typeof rec.connectionId === "string" ? rec.connectionId : null,
        sql: rec.sql,
        running: false,
        error: null,
        result: null,
      });
    }
    if (tabs.length === 0) return null;
    const activeId =
      typeof parsed.activeId === "string" &&
      tabs.some((t) => t.id === parsed.activeId)
        ? parsed.activeId
        : tabs[0]!.id;
    return { tabs, activeId };
  } catch {
    return null;
  }
}

function persistSqlTabs(tabs: readonly SqlQueryTab[], activeId: string): void {
  if (typeof window === "undefined") return;
  try {
    const slim: PersistedSqlTab[] = tabs
      .slice(0, MAX_PERSISTED_SQL_TABS)
      .map((t) => ({
        id: t.id,
        title: t.title,
        connectionId: t.connectionId,
        sql: t.sql,
      }));
    const serialized = JSON.stringify({ tabs: slim, activeId });
    if (serialized.length <= MAX_PERSISTED_SQL_BYTES) {
      window.localStorage.setItem(SQL_TABS_STORAGE_KEY, serialized);
    }
  } catch {
    // 忽略配额不足或受限存储环境错误
  }
}

function readPreferredPlacement(): DatabasePreferredPlacement {
  if (typeof window === "undefined") return "modal";
  const raw = window.localStorage.getItem(PREFERRED_PLACEMENT_KEY);
  if (raw === "side-pane" || raw === "main-full" || raw === "modal") return raw;
  return "modal";
}

function savePreferredPlacement(mode: DatabasePreferredPlacement): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFERRED_PLACEMENT_KEY, mode);
  } catch {
    // 忽略受限存储环境错误
  }
}

export function emitDatabasePlacement(placement: DatabasePlacement): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ placement: DatabasePlacement }>(
      DATABASE_PLACEMENT_EVENT,
      { detail: { placement } },
    ),
  );
}

export function emitDatabaseSendToAi(prompt: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ prompt: string }>(DATABASE_SEND_TO_AI_EVENT, {
      detail: { prompt },
    }),
  );
}

function createInitialSqlTab(connectionId: string | null = null): SqlQueryTab {
  return {
    id: `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: "查询 1",
    connectionId,
    sql: "",
    running: false,
    error: null,
    result: null,
  };
}

interface DatabaseWorkbenchState {
  placement: DatabasePlacement;
  preferredPlacement: DatabasePreferredPlacement;
  connections: DatabaseConnectionSummary[];
  connectionsLoading: boolean;
  connectionsError: string | null;
  activeConnectionId: string | null;
  activeTab: DatabaseActiveTab;
  selectedTable: { schema: string; table: string } | null;
  schemaByConnection: Record<string, DatabaseSchemaOverviewResponse>;
  sqlTabs: SqlQueryTab[];
  activeSqlTabId: string;
  /** 操作接口 */
  openFromSidebar(): void;
  setPlacement(next: DatabasePlacement): void;
  /** 壳层主动关闭右侧 Tab 或切换主区视图时反向同步状态，不重复广播事件。 */
  syncPlacementFromShell(next: DatabasePlacement): void;
  closeWorkbench(): void;
  loadConnections(): Promise<void>;
  setActiveConnectionId(id: string | null): void;
  setActiveTab(tab: DatabaseActiveTab): void;
  selectTable(
    schema: string,
    table: string,
    openTab?: "table" | "schema",
  ): void;
  setSchemaOverview(
    connectionId: string,
    overview: DatabaseSchemaOverviewResponse,
  ): void;
  addSqlTab(initialSql?: string, title?: string): void;
  closeSqlTab(tabId: string): void;
  setActiveSqlTabId(tabId: string): void;
  updateSqlTab(tabId: string, patch: Partial<Omit<SqlQueryTab, "id">>): void;
}

const initialTab = createInitialSqlTab(null);
const restoredSql = readPersistedSqlTabs();

export const useDatabaseWorkbenchStore = create<DatabaseWorkbenchState>(
  (set, get) => ({
    placement: "closed",
    preferredPlacement: readPreferredPlacement(),
    connections: [],
    connectionsLoading: false,
    connectionsError: null,
    activeConnectionId: null,
    activeTab: "sql",
    selectedTable: null,
    schemaByConnection: {},
    sqlTabs: restoredSql?.tabs ?? [initialTab],
    activeSqlTabId: restoredSql?.activeId ?? initialTab.id,

    openFromSidebar() {
      const { placement, preferredPlacement } = get();
      if (placement !== "closed") {
        // 已打开时保持并重新聚焦当前承载态
        emitDatabasePlacement(placement);
        return;
      }
      const next: DatabasePlacement = preferredPlacement;
      set({ placement: next });
      emitDatabasePlacement(next);
      void get().loadConnections();
    },

    setPlacement(next) {
      if (next === "modal" || next === "side-pane" || next === "main-full") {
        savePreferredPlacement(next);
        set({ placement: next, preferredPlacement: next });
      } else {
        set({ placement: next });
      }
      emitDatabasePlacement(next);
    },

    syncPlacementFromShell(next) {
      set((state) => (state.placement === next ? state : { placement: next }));
    },

    closeWorkbench() {
      set({ placement: "closed" });
      emitDatabasePlacement("closed");
    },

    async loadConnections() {
      set({ connectionsLoading: true, connectionsError: null });
      try {
        const res = await databaseApi.listConnections();
        set((state) => {
          const exists = state.activeConnectionId
            ? res.connections.some((c) => c.id === state.activeConnectionId)
            : false;
          const nextActive = exists
            ? state.activeConnectionId
            : (res.connections[0]?.id ?? null);
          const activeConn = res.connections.find((c) => c.id === nextActive);
          const nextTab =
            activeConn?.engine === "redis" &&
            (state.activeTab === "table" || state.activeTab === "schema")
              ? "redis"
              : state.activeTab;
          return {
            connections: res.connections,
            connectionsLoading: false,
            activeConnectionId: nextActive,
            activeTab: nextTab,
          };
        });
      } catch (error) {
        set({
          connectionsLoading: false,
          connectionsError:
            error instanceof Error ? error.message : "加载数据库连接失败",
        });
      }
    },

    setActiveConnectionId(id) {
      set((state) => {
        const target = state.connections.find((c) => c.id === id);
        let nextTab = state.activeTab;
        if (
          target?.engine === "redis" &&
          (nextTab === "table" || nextTab === "schema")
        ) {
          nextTab = "redis";
        } else if (target && target.engine !== "redis" && nextTab === "redis") {
          nextTab = "sql";
        }
        return {
          activeConnectionId: id,
          selectedTable: null,
          activeTab: nextTab,
        };
      });
    },

    setActiveTab(tab) {
      set({ activeTab: tab });
    },

    selectTable(schema, table, openTab = "table") {
      set({ selectedTable: { schema, table }, activeTab: openTab });
    },

    setSchemaOverview(connectionId, overview) {
      set((state) => ({
        schemaByConnection: {
          ...state.schemaByConnection,
          [connectionId]: overview,
        },
      }));
    },

    addSqlTab(initialSql = "", title) {
      set((state) => {
        const nextNum = state.sqlTabs.length + 1;
        const tab: SqlQueryTab = {
          id: `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title: title ?? `查询 ${nextNum}`,
          connectionId: state.activeConnectionId,
          sql: initialSql,
          running: false,
          error: null,
          result: null,
        };
        const nextTabs = [...state.sqlTabs, tab];
        persistSqlTabs(nextTabs, tab.id);
        return {
          sqlTabs: nextTabs,
          activeSqlTabId: tab.id,
          activeTab: "sql",
        };
      });
    },

    closeSqlTab(tabId) {
      set((state) => {
        if (state.sqlTabs.length <= 1) {
          const fresh = createInitialSqlTab(state.activeConnectionId);
          persistSqlTabs([fresh], fresh.id);
          return { sqlTabs: [fresh], activeSqlTabId: fresh.id };
        }
        const remaining = state.sqlTabs.filter((t) => t.id !== tabId);
        const nextActive =
          state.activeSqlTabId === tabId
            ? (remaining[remaining.length - 1]?.id ?? remaining[0]!.id)
            : state.activeSqlTabId;
        persistSqlTabs(remaining, nextActive);
        return { sqlTabs: remaining, activeSqlTabId: nextActive };
      });
    },

    setActiveSqlTabId(tabId) {
      set((state) => {
        persistSqlTabs(state.sqlTabs, tabId);
        return { activeSqlTabId: tabId };
      });
    },

    updateSqlTab(tabId, patch) {
      set((state) => {
        const nextTabs = state.sqlTabs.map((t) =>
          t.id === tabId ? { ...t, ...patch } : t,
        );
        if (
          patch.sql !== undefined ||
          patch.title !== undefined ||
          patch.connectionId !== undefined
        ) {
          persistSqlTabs(nextTabs, state.activeSqlTabId);
        }
        return { sqlTabs: nextTabs };
      });
    },
  }),
);
