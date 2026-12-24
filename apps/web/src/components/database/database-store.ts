"use client";

import type {
  DatabaseConnectionSummary,
  DatabaseObjectDefinitionKind,
  DatabaseObjectKind,
  DatabaseObjectSummary,
  DatabaseQueryExecuteResponse,
  DatabaseSchemaOverviewResponse,
  DatabaseTableDetailResponse,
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
  | "object"
  | "redis"
  | "policy"
  | "audit"
  | "drivers";

/** 当前在「对象定义」页查看的扩展对象。 */
export interface DatabaseSelectedObject {
  schema: string;
  kind: DatabaseObjectDefinitionKind;
  name: string;
  tableName: string | null;
  detail: string | null;
}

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

export function schemaCacheKey(connectionId: string, schema?: string): string {
  const clean = schema?.trim();
  return `${connectionId}::${clean || "__default__"}`;
}

export function tableDetailCacheKey(
  connectionId: string,
  schema: string,
  table: string,
): string {
  return `${connectionId}::${schema}::${table}`;
}

export function objectsCacheKey(
  connectionId: string,
  schema: string,
  kind: DatabaseObjectKind,
): string {
  return `${connectionId}::${schema}::${kind}`;
}

export function treeConnKey(connectionId: string): string {
  return `conn:${connectionId}`;
}

export function treeSchemasGroupKey(connectionId: string): string {
  return `conn:${connectionId}:schemas`;
}

export function treeSchemaKey(connectionId: string, schema: string): string {
  return `conn:${connectionId}:schema:${schema}`;
}

export function treeFolderKey(
  connectionId: string,
  schema: string,
  folder: string,
): string {
  return `conn:${connectionId}:schema:${schema}:folder:${folder}`;
}

export function treeTablespacesKey(connectionId: string): string {
  return `conn:${connectionId}:tablespaces`;
}

export function treeTableKey(
  connectionId: string,
  schema: string,
  table: string,
): string {
  return `conn:${connectionId}:schema:${schema}:table:${table}`;
}

export function treeTableSubKey(
  connectionId: string,
  schema: string,
  table: string,
  sub: "columns" | "indexes" | "fks",
): string {
  return `conn:${connectionId}:schema:${schema}:table:${table}:sub:${sub}`;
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
  selectedObject: DatabaseSelectedObject | null;
  /** 每次从对象菜单选「编辑」递增，通知对象定义页聚焦编辑区。 */
  objectEditSeq: number;
  /** 当前对象是否应直接进入编辑态（从菜单「编辑」打开时为 true）。 */
  objectEditMode: boolean;
  schemaByConnection: Record<string, DatabaseSchemaOverviewResponse>;
  /** 统一对象树展开节点（支持同时展开多个连接与多个模式）。 */
  expandedTreeKeys: string[];
  /** 按 `(connectionId, schema)` 独立缓存的表/视图概览，避免多连接/多模式互相覆盖。 */
  schemaOverviewCache: Record<string, DatabaseSchemaOverviewResponse>;
  /** 按 `(connectionId, schema, table)` 独立缓存的表结构详情。 */
  tableDetailCache: Record<string, DatabaseTableDetailResponse>;
  /** 按 `(connectionId, schema, kind)` 独立缓存的懒加载扩展对象。 */
  objectsCache: Record<string, DatabaseObjectSummary[]>;
  /** 每个 Redis 连接当前选中的 db 序号。 */
  redisDbByConnection: Record<string, number>;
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
  selectTableInConnection(
    connectionId: string,
    schema: string,
    table: string,
    openTab?: "table" | "schema",
  ): void;
  selectObjectInConnection(
    connectionId: string,
    target: DatabaseSelectedObject,
    options?: { edit?: boolean },
  ): void;
  clearSelectedObject(): void;
  setSchemaOverview(
    connectionId: string,
    overview: DatabaseSchemaOverviewResponse,
  ): void;
  setSchemaOverviewForSchema(
    connectionId: string,
    schema: string | undefined,
    overview: DatabaseSchemaOverviewResponse,
  ): void;
  setTableDetailCached(
    connectionId: string,
    schema: string,
    table: string,
    detail: DatabaseTableDetailResponse,
  ): void;
  setObjectsCached(
    connectionId: string,
    schema: string,
    kind: DatabaseObjectKind,
    objects: DatabaseObjectSummary[],
  ): void;
  reloadObjects(
    connectionId: string,
    schema: string,
    kind: DatabaseObjectKind,
  ): Promise<void>;
  invalidateConnectionCache(connectionId: string, schema?: string): void;
  toggleTreeKey(key: string): void;
  setTreeKeysExpanded(keys: readonly string[], open: boolean): void;
  collapseAllTreeKeys(): void;
  setRedisDb(connectionId: string, db: number): void;
  addSqlTab(initialSql?: string, title?: string): void;
  openSqlTabForConnection(
    connectionId: string,
    initialSql?: string,
    title?: string,
  ): void;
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
    selectedObject: null,
    objectEditSeq: 0,
    objectEditMode: false,
    schemaByConnection: {},
    expandedTreeKeys: [],
    schemaOverviewCache: {},
    tableDetailCache: {},
    objectsCache: {},
    redisDbByConnection: {},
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
            (state.activeTab === "table" ||
              state.activeTab === "schema" ||
              state.activeTab === "object")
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
          (nextTab === "table" || nextTab === "schema" || nextTab === "object")
        ) {
          nextTab = "redis";
        } else if (target && target.engine !== "redis" && nextTab === "redis") {
          nextTab = "sql";
        }
        return {
          activeConnectionId: id,
          selectedTable:
            state.activeConnectionId === id ? state.selectedTable : null,
          selectedObject:
            state.activeConnectionId === id ? state.selectedObject : null,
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

    selectTableInConnection(connectionId, schema, table, openTab = "table") {
      set({
        activeConnectionId: connectionId,
        selectedTable: { schema, table },
        activeTab: openTab,
      });
    },

    selectObjectInConnection(connectionId, target, options) {
      set((state) => ({
        activeConnectionId: connectionId,
        selectedObject: target,
        activeTab: "object",
        objectEditSeq: options?.edit
          ? state.objectEditSeq + 1
          : state.objectEditSeq,
        objectEditMode: Boolean(options?.edit),
      }));
    },

    clearSelectedObject() {
      set({ selectedObject: null, objectEditMode: false });
    },

    setSchemaOverview(connectionId, overview) {
      set((state) => ({
        schemaByConnection: {
          ...state.schemaByConnection,
          [connectionId]: overview,
        },
        schemaOverviewCache: {
          ...state.schemaOverviewCache,
          [schemaCacheKey(connectionId, undefined)]: overview,
          ...(overview.currentSchema
            ? {
                [schemaCacheKey(connectionId, overview.currentSchema)]:
                  overview,
              }
            : {}),
        },
      }));
    },

    setSchemaOverviewForSchema(connectionId, schema, overview) {
      set((state) => {
        const nextCache = {
          ...state.schemaOverviewCache,
          [schemaCacheKey(connectionId, schema)]: overview,
        };
        if (overview.currentSchema) {
          nextCache[schemaCacheKey(connectionId, overview.currentSchema)] =
            overview;
        }
        const existingRoot = state.schemaByConnection[connectionId];
        const nextByConn =
          !schema ||
          !existingRoot ||
          existingRoot.currentSchema === overview.currentSchema
            ? {
                ...state.schemaByConnection,
                [connectionId]: overview,
              }
            : state.schemaByConnection;
        return {
          schemaByConnection: nextByConn,
          schemaOverviewCache: nextCache,
        };
      });
    },

    setTableDetailCached(connectionId, schema, table, detail) {
      set((state) => ({
        tableDetailCache: {
          ...state.tableDetailCache,
          [tableDetailCacheKey(connectionId, schema, table)]: detail,
        },
      }));
    },

    setObjectsCached(connectionId, schema, kind, objects) {
      set((state) => ({
        objectsCache: {
          ...state.objectsCache,
          [objectsCacheKey(connectionId, schema, kind)]: objects,
        },
      }));
    },

    async reloadObjects(connectionId, schema, kind) {
      const result = await databaseApi.listObjects(connectionId, {
        schema,
        kind,
      });
      get().setObjectsCached(connectionId, schema, kind, result.objects);
    },

    invalidateConnectionCache(connectionId, schema) {
      set((state) => {
        const prefix = `${connectionId}::`;
        const schemaPrefix =
          schema !== undefined ? `${connectionId}::${schema}::` : null;
        const nextOverview: Record<string, DatabaseSchemaOverviewResponse> = {};
        for (const [k, v] of Object.entries(state.schemaOverviewCache)) {
          if (!k.startsWith(prefix)) {
            nextOverview[k] = v;
            continue;
          }
          if (
            schema !== undefined &&
            k !== schemaCacheKey(connectionId, schema) &&
            k !== schemaCacheKey(connectionId, undefined)
          ) {
            nextOverview[k] = v;
          }
        }
        const nextDetails: Record<string, DatabaseTableDetailResponse> = {};
        for (const [k, v] of Object.entries(state.tableDetailCache)) {
          if (
            schemaPrefix ? !k.startsWith(schemaPrefix) : !k.startsWith(prefix)
          ) {
            nextDetails[k] = v;
          }
        }
        const nextObjects: Record<string, DatabaseObjectSummary[]> = {};
        for (const [k, v] of Object.entries(state.objectsCache)) {
          if (
            schemaPrefix ? !k.startsWith(schemaPrefix) : !k.startsWith(prefix)
          ) {
            nextObjects[k] = v;
          }
        }
        const nextByConn = { ...state.schemaByConnection };
        if (schema === undefined) {
          delete nextByConn[connectionId];
        } else if (nextByConn[connectionId]?.currentSchema === schema) {
          delete nextByConn[connectionId];
        }
        return {
          schemaByConnection: nextByConn,
          schemaOverviewCache: nextOverview,
          tableDetailCache: nextDetails,
          objectsCache: nextObjects,
        };
      });
    },

    toggleTreeKey(key) {
      set((state) => {
        const exists = state.expandedTreeKeys.includes(key);
        return {
          expandedTreeKeys: exists
            ? state.expandedTreeKeys.filter((k) => k !== key)
            : [...state.expandedTreeKeys, key],
        };
      });
    },

    setTreeKeysExpanded(keys, open) {
      if (keys.length === 0) return;
      set((state) => {
        const next = new Set(state.expandedTreeKeys);
        for (const key of keys) {
          if (open) next.add(key);
          else next.delete(key);
        }
        return { expandedTreeKeys: [...next] };
      });
    },

    collapseAllTreeKeys() {
      set({ expandedTreeKeys: [] });
    },

    setRedisDb(connectionId, db) {
      set((state) => ({
        redisDbByConnection: {
          ...state.redisDbByConnection,
          [connectionId]: db,
        },
      }));
    },

    addSqlTab(initialSql = "", title) {
      const targetConnId = get().activeConnectionId;
      if (targetConnId) {
        get().openSqlTabForConnection(targetConnId, initialSql, title);
        return;
      }
      set((state) => {
        const nextNum = state.sqlTabs.length + 1;
        const tab: SqlQueryTab = {
          id: `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title: title ?? `查询 ${nextNum}`,
          connectionId: null,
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

    openSqlTabForConnection(connectionId, initialSql = "", title) {
      set((state) => {
        const nextNum = state.sqlTabs.length + 1;
        const tab: SqlQueryTab = {
          id: `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title: title ?? `查询 ${nextNum}`,
          connectionId,
          sql: initialSql,
          running: false,
          error: null,
          result: null,
        };
        const nextTabs = [...state.sqlTabs, tab];
        persistSqlTabs(nextTabs, tab.id);
        return {
          activeConnectionId: connectionId,
          selectedTable:
            state.activeConnectionId === connectionId
              ? state.selectedTable
              : null,
          selectedObject:
            state.activeConnectionId === connectionId
              ? state.selectedObject
              : null,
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
