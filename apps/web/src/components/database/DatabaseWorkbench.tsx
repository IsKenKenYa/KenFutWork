"use client";

import {
  DATABASE_ENGINE_META,
  type DatabaseConnectionSummary,
  type DatabaseObjectDefinitionKind,
  type DatabaseSavedQuery,
  type DatabaseTableDetailResponse,
} from "@kenfutwork/shared";
import {
  Bookmark,
  ChevronDown,
  Database,
  FlaskConical,
  HardDrive,
  History,
  LayoutPanelLeft,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  Shield,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConnectionFormDialog, ENVIRONMENT_META } from "./ConnectionFormDialog";
import {
  DatabaseActionDialog,
  DatabaseDialogPortal,
} from "./DatabaseActionDialog";
import { DatabaseObjectTree } from "./DatabaseObjectTree";
import { DataGridPanel } from "./DataGridPanel";
import { databaseApi } from "./database-api";
import {
  type DatabasePlacement,
  emitDatabaseSendToAi,
  schemaCacheKey,
  tableDetailCacheKey,
  treeConnKey,
  treeFolderKey,
  treeSchemaKey,
  treeSchemasGroupKey,
  useDatabaseWorkbenchStore,
} from "./database-store";
import {
  buildDropObjectDdl,
  buildRenameTableDdl,
  buildTruncateTableDdl,
  type DatabaseDroppableKind,
} from "./ddl-builder";
import { ObjectDefinitionPanel } from "./ObjectDefinitionPanel";
import {
  AuditLogPanel,
  DriverManagerPanel,
  PolicyEditorPanel,
} from "./PolicyAndAuditPanel";
import { RedisBrowserPanel } from "./RedisBrowserPanel";
import { formatSqlForEngine, SqlCodeEditor } from "./SqlCodeEditor";
import { TableStructureDesigner } from "./TableStructureDesigner";

const EDITOR_RATIO_STORAGE_KEY = "kenfutwork.database.editorRatio";
const SIDEBAR_WIDTH_STORAGE_KEY = "kenfutwork.database.sidebarWidth";
const DEFAULT_SIDEBAR_WIDTH = 296;

const DROP_KIND_LABELS: Record<DatabaseDroppableKind, string> = {
  table: "表",
  view: "视图",
  materialized_view: "物化视图",
  index: "索引",
  procedure: "存储过程",
  function: "函数",
  sequence: "序列",
  trigger: "触发器",
  data_type: "数据类型",
};

function readStoredSidebarWidth(): number {
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_WIDTH;
  try {
    const raw = Number(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    return Number.isFinite(raw)
      ? Math.min(480, Math.max(220, raw))
      : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

function readStoredEditorRatio(): number {
  if (typeof window === "undefined") return 44;
  try {
    const raw = Number(window.localStorage.getItem(EDITOR_RATIO_STORAGE_KEY));
    return Number.isFinite(raw) ? Math.min(80, Math.max(20, raw)) : 44;
  } catch {
    return 44;
  }
}

export interface DatabaseWorkbenchProps {
  /** 当前承载形态：弹窗 / 全屏弹窗 / 右侧画布槽位 / 占满整个右侧主区。 */
  surfaceMode: Exclude<DatabasePlacement, "closed">;
}

export function DatabaseWorkbench({ surfaceMode }: DatabaseWorkbenchProps) {
  const {
    placement,
    connections,
    connectionsLoading,
    connectionsError,
    activeConnectionId,
    activeTab,
    selectedTable,
    selectedObject,
    objectEditSeq,
    objectEditMode,
    schemaByConnection,
    schemaOverviewCache,
    tableDetailCache,
    redisDbByConnection,
    sqlTabs,
    activeSqlTabId,
    setPlacement,
    closeWorkbench,
    loadConnections,
    setActiveConnectionId,
    setActiveTab,
    selectTableInConnection,
    selectObjectInConnection,
    clearSelectedObject,
    setSchemaOverviewForSchema,
    setTableDetailCached,
    invalidateConnectionCache,
    setTreeKeysExpanded,
    setRedisDb,
    reloadObjects,
    addSqlTab,
    openSqlTabForConnection,
    closeSqlTab,
    setActiveSqlTabId,
    updateSqlTab,
  } = useDatabaseWorkbenchStore();

  const [sidebarOpen, setSidebarOpen] = useState(surfaceMode !== "side-pane");
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    readStoredSidebarWidth,
  );
  const [creatingTable, setCreatingTable] = useState<{
    connectionId: string;
    schema: string;
  } | null>(null);
  const [tableDetailVersion, setTableDetailVersion] = useState(0);
  const lastFetchedDetailVersionRef = useRef(0);
  const [tableDataVersion, setTableDataVersion] = useState(0);

  // 新建/编辑连接弹窗
  const [connDialogOpen, setConnDialogOpen] = useState(false);
  const [editingConn, setEditingConn] =
    useState<DatabaseConnectionSummary | null>(null);

  // 当前选中表的结构详情（用于表结构页与表数据主键编辑）
  const [tableDetail, setTableDetail] =
    useState<DatabaseTableDetailResponse | null>(null);
  const [tableDetailLoading, setTableDetailLoading] = useState(false);
  const [tableDetailError, setTableDetailError] = useState<string | null>(null);

  // 常用查询片段与窄屏管理菜单
  const [savedQueries, setSavedQueries] = useState<DatabaseSavedQuery[]>([]);
  const [showSavedMenu, setShowSavedMenu] = useState(false);
  const [showManageMenu, setShowManageMenu] = useState(false);
  const savedMenuRef = useRef<HTMLDivElement | null>(null);
  const manageMenuRef = useRef<HTMLDivElement | null>(null);

  // SQL 编辑器 / 结果区可拖拽高度比例（20%–80%）
  const [editorRatio, setEditorRatio] = useState<number>(readStoredEditorRatio);
  const sqlSplitRef = useRef<HTMLDivElement | null>(null);

  // 慢 SQL 取消控制器（按 Tab 维度隔离）
  const abortControllersRef = useRef(new Map<string, AbortController>());

  // 替代原生 window.prompt / window.confirm 的统一应用内弹窗
  const [saveQueryDialogOpen, setSaveQueryDialogOpen] = useState(false);
  const [pendingDeleteConn, setPendingDeleteConn] =
    useState<DatabaseConnectionSummary | null>(null);
  const [pendingRenameTable, setPendingRenameTable] = useState<{
    conn: DatabaseConnectionSummary;
    schema: string;
    table: string;
  } | null>(null);
  const [pendingTruncateTable, setPendingTruncateTable] = useState<{
    conn: DatabaseConnectionSummary;
    schema: string;
    table: string;
  } | null>(null);
  const [pendingDropObject, setPendingDropObject] = useState<{
    conn: DatabaseConnectionSummary;
    schema: string;
    name: string;
    kind: DatabaseDroppableKind;
    tableName: string | null;
  } | null>(null);
  const [toast, setToast] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((kind: "success" | "error", text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

  // 点击空白处或按 Esc 自动关闭下拉菜单
  useEffect(() => {
    if (!showSavedMenu && !showManageMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        showSavedMenu &&
        savedMenuRef.current &&
        target &&
        !savedMenuRef.current.contains(target)
      ) {
        setShowSavedMenu(false);
      }
      if (
        showManageMenu &&
        manageMenuRef.current &&
        target &&
        !manageMenuRef.current.contains(target)
      ) {
        setShowManageMenu(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowSavedMenu(false);
        setShowManageMenu(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showSavedMenu, showManageMenu]);

  // 组件卸载时中止所有仍在进行的查询
  useEffect(() => {
    const controllers = abortControllersRef.current;
    return () => {
      for (const ctrl of controllers.values()) {
        ctrl.abort();
      }
      controllers.clear();
    };
  }, []);

  const activeConnection = useMemo(
    () => connections.find((c) => c.id === activeConnectionId) ?? null,
    [connections, activeConnectionId],
  );
  const activeSchema = activeConnection
    ? (schemaOverviewCache[schemaCacheKey(activeConnection.id, undefined)] ??
      schemaByConnection[activeConnection.id] ??
      null)
    : null;
  const activeSqlTab = useMemo(
    () => sqlTabs.find((t) => t.id === activeSqlTabId) ?? sqlTabs[0]!,
    [sqlTabs, activeSqlTabId],
  );

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  const refreshSchemaInStore = useCallback(
    async (conn: DatabaseConnectionSummary, schemaName?: string) => {
      if (conn.engine === "redis") return null;
      invalidateConnectionCache(conn.id, schemaName);
      try {
        const overview = await databaseApi.inspectSchema(conn.id, {
          ...(schemaName ? { schema: schemaName } : {}),
        });
        setSchemaOverviewForSchema(conn.id, schemaName, overview);
        return overview;
      } catch {
        return null;
      }
    },
    [invalidateConnectionCache, setSchemaOverviewForSchema],
  );

  useEffect(() => {
    if (!activeConnection) return;
    void databaseApi
      .listSavedQueries(activeConnection.id)
      .then((res) => setSavedQueries(res.queries))
      .catch(() => setSavedQueries([]));
  }, [activeConnection]);

  useEffect(() => {
    if (
      !activeConnection ||
      activeConnection.engine === "redis" ||
      !selectedTable
    ) {
      setTableDetail(null);
      setTableDetailError(null);
      return;
    }
    const cacheKey = tableDetailCacheKey(
      activeConnection.id,
      selectedTable.schema,
      selectedTable.table,
    );
    const cached =
      useDatabaseWorkbenchStore.getState().tableDetailCache[cacheKey];
    const forceRefresh =
      tableDetailVersion !== lastFetchedDetailVersionRef.current;
    lastFetchedDetailVersionRef.current = tableDetailVersion;
    if (cached && !forceRefresh) {
      setTableDetail(cached);
      setTableDetailError(null);
      setTableDetailLoading(false);
      return;
    }
    let cancelled = false;
    setTableDetailLoading(true);
    setTableDetailError(null);
    void databaseApi
      .inspectTableDetail(activeConnection.id, {
        schema: selectedTable.schema,
        table: selectedTable.table,
      })
      .then((detail) => {
        if (!cancelled) {
          setTableDetail(detail);
          setTableDetailCached(
            activeConnection.id,
            selectedTable.schema,
            selectedTable.table,
            detail,
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setTableDetailError(
            err instanceof Error ? err.message : "读取表结构失败",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setTableDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeConnection,
    selectedTable,
    setTableDetailCached,
    tableDetailVersion,
  ]);

  // CodeMirror 表名/列名自动补全映射（聚合当前连接已加载的全部模式）
  const editorSchemaMap = useMemo(() => {
    const map: Record<string, string[]> = {};
    if (!activeConnection) return map;
    const prefix = `${activeConnection.id}::`;
    for (const [k, ov] of Object.entries(schemaOverviewCache)) {
      if (!k.startsWith(prefix)) continue;
      for (const t of ov.tables) {
        if (!(t.name in map)) map[t.name] = [];
        if (t.schema && !(`${t.schema}.${t.name}` in map)) {
          map[`${t.schema}.${t.name}`] = [];
        }
      }
    }
    for (const [k, det] of Object.entries(tableDetailCache)) {
      if (!k.startsWith(prefix)) continue;
      const colNames = det.columns.map((c) => c.name);
      map[det.table] = colNames;
      if (det.schema) map[`${det.schema}.${det.table}`] = colNames;
    }
    if (tableDetail) {
      const colNames = tableDetail.columns.map((c) => c.name);
      map[tableDetail.table] = colNames;
      if (tableDetail.schema) {
        map[`${tableDetail.schema}.${tableDetail.table}`] = colNames;
      }
    }
    return map;
  }, [activeConnection, schemaOverviewCache, tableDetailCache, tableDetail]);

  const runSql = useCallback(
    async (sqlText: string, options: { dryRun: boolean }) => {
      if (!activeConnection) return;
      const trimmed = sqlText.trim();
      if (!trimmed) return;
      const tabId = activeSqlTab.id;
      abortControllersRef.current.get(tabId)?.abort();
      const controller = new AbortController();
      abortControllersRef.current.set(tabId, controller);
      updateSqlTab(tabId, { running: true, error: null });
      try {
        const res = await databaseApi.executeQuery(
          activeConnection.id,
          {
            sql: trimmed,
            ...(selectedTable?.schema
              ? { schema: selectedTable.schema }
              : activeSchema?.currentSchema
                ? { schema: activeSchema.currentSchema }
                : {}),
            dryRun: options.dryRun,
            readOnly: false,
          },
          controller.signal,
        );
        updateSqlTab(tabId, { running: false, result: res, error: null });
        // 执行了改结构的语句（建表 / 删表 / 索引 / 函数等）：立即刷新对象树，目录数量不用再手动点开
        const changesSchema =
          !options.dryRun &&
          res.classification.statements.some(
            (item) =>
              item.category === "SCHEMA_CREATE" ||
              item.category === "SCHEMA_DESTRUCTIVE",
          );
        if (changesSchema) {
          void refreshSchemaInStore(
            activeConnection,
            selectedTable?.schema ?? activeSchema?.currentSchema,
          );
        }
      } catch (err) {
        const isAbort =
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError");
        updateSqlTab(tabId, {
          running: false,
          error: isAbort
            ? "已取消执行"
            : err instanceof Error
              ? err.message
              : "SQL 执行失败",
        });
      } finally {
        if (abortControllersRef.current.get(tabId) === controller) {
          abortControllersRef.current.delete(tabId);
        }
      }
    },
    [
      activeConnection,
      activeSchema?.currentSchema,
      activeSqlTab.id,
      refreshSchemaInStore,
      selectedTable?.schema,
      updateSqlTab,
    ],
  );

  const cancelActiveSql = useCallback(() => {
    const ctrl = abortControllersRef.current.get(activeSqlTab.id);
    if (ctrl) {
      ctrl.abort();
    } else {
      updateSqlTab(activeSqlTab.id, { running: false, error: "已取消执行" });
    }
  }, [activeSqlTab.id, updateSqlTab]);

  const handleSaveCurrentQuery = () => {
    if (!activeSqlTab.sql.trim()) return;
    setSaveQueryDialogOpen(true);
  };

  const confirmSaveCurrentQuery = async (name: string) => {
    const trimmedSql = activeSqlTab.sql.trim();
    if (!trimmedSql || !name.trim()) return;
    try {
      const saved = await databaseApi.createSavedQuery({
        connectionId: activeConnection?.id ?? null,
        name: name.trim(),
        sql: trimmedSql,
      });
      setSavedQueries((prev) => [saved, ...prev]);
      setSaveQueryDialogOpen(false);
    } catch (err) {
      setSaveQueryDialogOpen(false);
      updateSqlTab(activeSqlTab.id, {
        error: err instanceof Error ? err.message : "保存查询失败",
      });
    }
  };

  const handleDeleteConnection = (conn: DatabaseConnectionSummary) => {
    setPendingDeleteConn(conn);
  };

  const confirmDeleteConnection = async () => {
    if (!pendingDeleteConn) return;
    const target = pendingDeleteConn;
    setPendingDeleteConn(null);
    await databaseApi.deleteConnection(target.id);
    invalidateConnectionCache(target.id);
    await loadConnections();
  };

  const handleTestConnection = async (conn: DatabaseConnectionSummary) => {
    try {
      const res = await databaseApi.testConnection({ connectionId: conn.id });
      if (res.ok) {
        showToast(
          "success",
          `${conn.name} 连接正常（${res.latencyMs} ms${res.serverVersion ? ` · ${res.serverVersion}` : ""}）`,
        );
      } else {
        showToast("error", `${conn.name} 连接失败：${res.message}`);
      }
    } catch (err) {
      showToast(
        "error",
        `${conn.name} 连接失败：${err instanceof Error ? err.message : "未知错误"}`,
      );
    }
  };

  const confirmRenameTable = async (newName: string) => {
    if (!pendingRenameTable) return;
    const { conn, schema, table } = pendingRenameTable;
    const trimmed = newName.trim();
    if (!trimmed || trimmed === table) {
      setPendingRenameTable(null);
      return;
    }
    const sql = buildRenameTableDdl(conn.engine, schema, table, trimmed);
    await databaseApi.executeQuery(conn.id, {
      sql,
      ...(schema ? { schema } : {}),
      dryRun: false,
      readOnly: false,
    });
    setPendingRenameTable(null);
    await refreshSchemaInStore(conn, schema);
    if (
      activeConnectionId === conn.id &&
      selectedTable?.schema === schema &&
      selectedTable?.table === table
    ) {
      selectTableInConnection(
        conn.id,
        schema,
        trimmed,
        activeTab === "schema" ? "schema" : "table",
      );
    }
    showToast("success", `已重命名为 ${trimmed}`);
  };

  const confirmTruncateTable = async () => {
    if (!pendingTruncateTable) return;
    const { conn, schema, table } = pendingTruncateTable;
    const sql = buildTruncateTableDdl(conn.engine, schema, table);
    await databaseApi.executeQuery(conn.id, {
      sql,
      ...(schema ? { schema } : {}),
      dryRun: false,
      readOnly: false,
    });
    setPendingTruncateTable(null);
    if (
      activeConnectionId === conn.id &&
      selectedTable?.schema === schema &&
      selectedTable?.table === table
    ) {
      setTableDataVersion((v) => v + 1);
    }
    showToast("success", `已清空表 ${table}`);
  };

  const confirmDropObject = async () => {
    if (!pendingDropObject) return;
    const { conn, schema, name, kind, tableName } = pendingDropObject;
    const sql = buildDropObjectDdl(conn.engine, schema, name, kind, tableName);
    await databaseApi.executeQuery(conn.id, {
      sql,
      ...(schema ? { schema } : {}),
      dryRun: false,
      readOnly: false,
    });
    setPendingDropObject(null);
    const isExtendedObject =
      kind !== "table" && kind !== "view" && kind !== "materialized_view";
    if (isExtendedObject) {
      await reloadObjects(conn.id, schema, kind);
    } else {
      await refreshSchemaInStore(conn, schema);
    }
    if (
      activeConnectionId === conn.id &&
      selectedTable?.schema === schema &&
      selectedTable?.table === name
    ) {
      useDatabaseWorkbenchStore.setState({ selectedTable: null });
      setTableDetail(null);
    }
    if (
      activeConnectionId === conn.id &&
      selectedObject?.schema === schema &&
      selectedObject.name === name &&
      selectedObject.kind === kind
    ) {
      clearSelectedObject();
    }
    showToast("success", `已删除 ${name}`);
  };

  const handleStartSidebarResize = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    let latest = startWidth;
    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.round(
        Math.min(480, Math.max(220, startWidth + (moveEvent.clientX - startX))),
      );
      setSidebarWidth(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      try {
        window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(latest));
      } catch {
        // 忽略受限存储环境错误
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleStartSqlSplitResize = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const container = sqlSplitRef.current;
    if (!container) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    if (rect.height <= 0) return;
    let latestRatio = editorRatio;
    const onMove = (moveEvent: PointerEvent) => {
      const pct = ((moveEvent.clientY - rect.top) / rect.height) * 100;
      latestRatio = Math.round(Math.min(80, Math.max(20, pct)));
      setEditorRatio(latestRatio);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      try {
        window.localStorage.setItem(
          EDITOR_RATIO_STORAGE_KEY,
          String(latestRatio),
        );
      } catch {
        // 忽略受限存储环境错误
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleSendContextToAi = () => {
    if (!activeConnection) return;
    const lines = [
      `请帮我基于数据库连接「${activeConnection.name}」（ID: ${activeConnection.id} · 类型: ${DATABASE_ENGINE_META[activeConnection.engine].label}）进行分析：`,
    ];
    if (activeTab === "sql" && activeSqlTab.sql.trim()) {
      lines.push("当前 SQL：", "```sql", activeSqlTab.sql.trim(), "```");
      if (activeSqlTab.error) {
        lines.push(`执行报错：${activeSqlTab.error}`);
      }
    } else if (selectedTable) {
      lines.push(
        `当前选中表：${selectedTable.schema ? `${selectedTable.schema}.` : ""}${selectedTable.table}`,
      );
      if (tableDetail?.ddl) {
        lines.push("表 DDL：", "```sql", tableDetail.ddl, "```");
      }
    }
    emitDatabaseSendToAi(lines.join("\n"));
  };

  const isRedis = activeConnection?.engine === "redis";
  const isSidePane = surfaceMode === "side-pane";
  const isManageTab =
    activeTab === "policy" || activeTab === "audit" || activeTab === "drivers";
  const manageTabLabel =
    activeTab === "policy"
      ? "AI 权限"
      : activeTab === "audit"
        ? "审计"
        : activeTab === "drivers"
          ? "驱动"
          : "管理";

  const underlineTabClass = (active: boolean) =>
    `relative -mb-px inline-flex h-full shrink-0 items-center gap-1.5 border-b-2 px-0 text-xs transition-colors ${
      active
        ? "border-foreground font-medium text-foreground"
        : "border-transparent text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div
      data-testid="database-workbench"
      data-surface-mode={surfaceMode}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
    >
      {/* 第一层：单行不折行主顶栏（左侧仅保留图标与「数据库」，与下方导航/连接栏共享 12px 左对齐线） */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 pr-2.5 pl-3">
        <div className="flex min-w-0 items-center gap-2">
          {!isSidePane ? (
            <>
              <Database className="size-4 shrink-0 text-muted-foreground" />
              <span className="shrink-0 text-sm font-semibold tracking-tight">
                数据库
              </span>
            </>
          ) : null}
        </div>

        {/* 右侧：发给 AI + 无边框三态布局切换器 + 关闭（仅非右侧停靠态显示） */}
        <div className="flex shrink-0 items-center gap-0.5">
          {activeConnection ? (
            <Button
              bare
              type="button"
              onClick={handleSendContextToAi}
              title="将当前内容发给 AI"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Sparkles className="size-3.5" />
              <span>发给 AI</span>
            </Button>
          ) : null}

          {activeConnection ? (
            <span className="mx-1 h-3.5 w-px bg-border/80" aria-hidden="true" />
          ) : null}

          <div
            role="group"
            aria-label="切换数据库窗口布局"
            className="flex items-center gap-0.5"
          >
            <Button
              bare
              type="button"
              data-testid="db-layout-modal"
              onClick={() =>
                setPlacement(placement === "modal" ? "modal-max" : "modal")
              }
              title={
                placement === "modal"
                  ? "全屏弹窗"
                  : placement === "modal-max"
                    ? "标准弹窗"
                    : "悬浮弹窗"
              }
              className={`inline-flex size-7 items-center justify-center rounded-md transition-colors ${
                surfaceMode === "modal" || surfaceMode === "modal-max"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
            >
              {surfaceMode === "modal-max" ? (
                <Minimize2 className="size-3.5" />
              ) : (
                <Maximize2 className="size-3.5" />
              )}
            </Button>
            <Button
              bare
              type="button"
              data-testid="db-layout-side-pane"
              onClick={() => setPlacement("side-pane")}
              title="移至右侧面板"
              className={`inline-flex size-7 items-center justify-center rounded-md transition-colors ${
                isSidePane
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
            >
              <PanelRight className="size-3.5" />
            </Button>
            <Button
              bare
              type="button"
              data-testid="db-layout-main-full"
              onClick={() => setPlacement("main-full")}
              title="占满整个右侧主区"
              className={`inline-flex size-7 items-center justify-center rounded-md transition-colors ${
                surfaceMode === "main-full"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
            >
              <LayoutPanelLeft className="size-3.5" />
            </Button>
          </div>

          {!isSidePane ? (
            <Button
              bare
              type="button"
              data-testid="db-layout-close"
              onClick={closeWorkbench}
              aria-label="关闭数据库工作台"
              title="关闭数据库工作台"
              className="ml-0.5 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* 主体：左侧连接与对象树 + 右侧核心内容（连接栏与视图导航共享首行 40px） */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen ? (
          <>
            <aside
              style={{ width: sidebarWidth }}
              className="flex shrink-0 flex-col border-r border-border/70"
            >
              <DatabaseObjectTree
                connections={connections}
                loading={connectionsLoading}
                error={connectionsError}
                activeConnectionId={activeConnectionId}
                selectedTable={selectedTable}
                onNewConnection={() => {
                  setEditingConn(null);
                  setConnDialogOpen(true);
                }}
                onEditConnection={(conn) => {
                  setEditingConn(conn);
                  setConnDialogOpen(true);
                }}
                onDeleteConnection={handleDeleteConnection}
                onTestConnection={(conn) => void handleTestConnection(conn)}
                onSelectConnection={(connId) => {
                  if (creatingTable && creatingTable.connectionId !== connId) {
                    setCreatingTable(null);
                  }
                  setActiveConnectionId(connId);
                }}
                onOpenTable={(conn, schema, table, tab) => {
                  setCreatingTable(null);
                  selectTableInConnection(conn.id, schema, table, tab);
                }}
                onCreateTable={(conn, schema) => {
                  const targetSchema =
                    schema ||
                    conn.schema.trim() ||
                    (conn.engine === "mysql" ? conn.database.trim() : "") ||
                    (conn.engine === "postgresql" || conn.engine === "kingbase"
                      ? "public"
                      : conn.username || "");
                  setActiveConnectionId(conn.id);
                  setCreatingTable({
                    connectionId: conn.id,
                    schema: targetSchema,
                  });
                  setActiveTab("schema");
                }}
                onRenameTable={(conn, schema, table) =>
                  setPendingRenameTable({ conn, schema, table })
                }
                onTruncateTable={(conn, schema, table) =>
                  setPendingTruncateTable({ conn, schema, table })
                }
                onDropObject={(conn, schema, name, kind, tableName) =>
                  setPendingDropObject({
                    conn,
                    schema,
                    name,
                    kind,
                    tableName: tableName ?? null,
                  })
                }
                onOpenObject={(conn, schema, object, mode) => {
                  if (object.kind === "tablespace") return;
                  selectObjectInConnection(
                    conn.id,
                    {
                      schema,
                      kind: object.kind as DatabaseObjectDefinitionKind,
                      name: object.name,
                      tableName: object.tableName,
                      detail: object.detail,
                    },
                    { edit: mode === "edit" },
                  );
                }}
                onNewQuery={(conn, initialSql, title) =>
                  openSqlTabForConnection(conn.id, initialSql, title)
                }
                onSelectRedisDb={(conn, db) => {
                  setCreatingTable(null);
                  setRedisDb(conn.id, db);
                  setActiveConnectionId(conn.id);
                  setActiveTab("redis");
                }}
                onRefreshAll={() => void loadConnections()}
                onCollapseSidebar={() => setSidebarOpen(false)}
              />
            </aside>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="调整左侧连接栏宽度"
              onPointerDown={handleStartSidebarResize}
              onDoubleClick={() => {
                setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
                try {
                  window.localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
                } catch {
                  // 忽略受限存储环境错误
                }
              }}
              className="relative w-0 shrink-0 cursor-col-resize select-none"
            >
              <div className="absolute inset-y-0 -left-1 z-20 w-2 transition-colors hover:bg-primary/25" />
            </div>
          </>
        ) : null}

        {/* 右侧主区内容 */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* 右侧首行：视图导航（与左侧「连接」顶栏同一行 40px 齐平；侧栏收起时左侧显示展开钮与当前连接） */}
          <div
            data-testid="database-main-nav"
            className="flex h-10 shrink-0 items-center justify-between gap-4 border-b border-border/60 px-3"
          >
            <div className="flex h-full min-w-0 items-center gap-5">
              {!sidebarOpen ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    bare
                    type="button"
                    data-testid="db-sidebar-expand-btn"
                    onClick={() => setSidebarOpen(true)}
                    aria-label="展开侧栏"
                    title="展开侧栏"
                    className="-ml-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <PanelLeft className="size-3.5" />
                  </Button>
                  {activeConnection ? (
                    <div className="flex min-w-0 items-center gap-1 text-xs">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${
                          ENVIRONMENT_META[activeConnection.environment]
                            .dotClass
                        }`}
                        title={
                          ENVIRONMENT_META[activeConnection.environment].label
                        }
                      />
                      {connections.length > 1 ? (
                        <Select
                          value={activeConnection.id}
                          onValueChange={(val) => setActiveConnectionId(val)}
                        >
                          <SelectTrigger
                            aria-label="切换数据库连接"
                            className="h-6 max-w-[140px] border-transparent bg-transparent px-1 py-0 text-xs font-medium text-foreground shadow-none hover:bg-accent/50"
                          >
                            <SelectValue className="truncate" />
                          </SelectTrigger>
                          <SelectContent className="z-[130]">
                            {connections.map((c) => (
                              <SelectItem
                                key={c.id}
                                value={c.id}
                                className="py-1 text-xs"
                              >
                                {c.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className="max-w-[120px] truncate text-xs text-muted-foreground">
                          {activeConnection.name}
                        </span>
                      )}
                    </div>
                  ) : null}
                  <span
                    className="ml-1 h-3.5 w-px bg-border/70"
                    aria-hidden="true"
                  />
                </div>
              ) : null}
              {isRedis ? (
                <Button
                  bare
                  type="button"
                  onClick={() => setActiveTab("redis")}
                  className={underlineTabClass(
                    activeTab === "redis" || activeTab === "sql",
                  )}
                >
                  Redis 浏览器
                </Button>
              ) : (
                <>
                  <Button
                    bare
                    type="button"
                    onClick={() => setActiveTab("sql")}
                    className={underlineTabClass(activeTab === "sql")}
                  >
                    SQL 查询
                  </Button>
                  <Button
                    bare
                    type="button"
                    onClick={() => setActiveTab("table")}
                    className={underlineTabClass(activeTab === "table")}
                  >
                    表数据
                  </Button>
                  <Button
                    bare
                    type="button"
                    onClick={() => setActiveTab("schema")}
                    className={underlineTabClass(activeTab === "schema")}
                  >
                    表结构
                  </Button>
                  <Button
                    bare
                    type="button"
                    onClick={() => setActiveTab("object")}
                    className={underlineTabClass(activeTab === "object")}
                  >
                    对象定义
                  </Button>
                </>
              )}
            </div>

            {isSidePane ? (
              <div
                ref={manageMenuRef}
                className="relative flex h-full items-center"
              >
                <Button
                  bare
                  type="button"
                  onClick={() => setShowManageMenu((v) => !v)}
                  className={underlineTabClass(isManageTab)}
                >
                  <span>{manageTabLabel}</span>
                  <ChevronDown className="size-3 opacity-70" />
                </Button>
                {showManageMenu ? (
                  <div className="absolute top-full right-0 z-30 mt-1 w-32 rounded-lg border border-border bg-popover p-1 shadow-lg">
                    <Button
                      bare
                      type="button"
                      onClick={() => {
                        setActiveTab("policy");
                        setShowManageMenu(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                        activeTab === "policy"
                          ? "bg-accent font-medium text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      }`}
                    >
                      <Shield className="size-3.5" />
                      AI 权限
                    </Button>
                    <Button
                      bare
                      type="button"
                      onClick={() => {
                        setActiveTab("audit");
                        setShowManageMenu(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                        activeTab === "audit"
                          ? "bg-accent font-medium text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      }`}
                    >
                      <History className="size-3.5" />
                      审计
                    </Button>
                    <Button
                      bare
                      type="button"
                      onClick={() => {
                        setActiveTab("drivers");
                        setShowManageMenu(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                        activeTab === "drivers"
                          ? "bg-accent font-medium text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      }`}
                    >
                      <HardDrive className="size-3.5" />
                      驱动
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex h-full items-center gap-5">
                <Button
                  bare
                  type="button"
                  onClick={() => setActiveTab("policy")}
                  className={underlineTabClass(activeTab === "policy")}
                >
                  AI 权限
                </Button>
                <Button
                  bare
                  type="button"
                  onClick={() => setActiveTab("audit")}
                  className={underlineTabClass(activeTab === "audit")}
                >
                  审计
                </Button>
                <Button
                  bare
                  type="button"
                  onClick={() => setActiveTab("drivers")}
                  className={underlineTabClass(activeTab === "drivers")}
                >
                  驱动
                </Button>
              </div>
            )}
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {activeTab === "drivers" ? (
              <DriverManagerPanel />
            ) : activeTab === "audit" ? (
              <AuditLogPanel connectionId={activeConnectionId} />
            ) : !activeConnection ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <div className="rounded-full bg-primary/10 p-4 text-primary">
                  <Database className="size-8" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold">数据库</h3>
                  <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                    支持 6 种常用数据库 · 数据编辑 · SQL · AI 权限
                  </p>
                </div>
                <Button
                  bare
                  type="button"
                  onClick={() => {
                    setEditingConn(null);
                    setConnDialogOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                >
                  <Plus className="size-4" />
                  新建第一个数据库连接
                </Button>
              </div>
            ) : activeTab === "policy" ? (
              <PolicyEditorPanel
                connection={activeConnection}
                onUpdated={() => void loadConnections()}
              />
            ) : isRedis ? (
              <RedisBrowserPanel
                connection={activeConnection}
                selectedDb={
                  redisDbByConnection[activeConnection.id] ??
                  activeConnection.options.redisDb ??
                  0
                }
                onDbChange={(db) => setRedisDb(activeConnection.id, db)}
              />
            ) : activeTab === "object" ? (
              <ObjectDefinitionPanel
                connection={activeConnection}
                target={selectedObject}
                editRequestSeq={objectEditSeq}
                startEditing={objectEditMode}
                onOpenInSql={(sql, title) =>
                  openSqlTabForConnection(activeConnection.id, sql, title)
                }
              />
            ) : activeTab === "table" ? (
              <DataGridPanel
                key={`${activeConnection.id}:${selectedTable?.schema ?? ""}:${selectedTable?.table ?? ""}:${tableDataVersion}`}
                mode="table"
                connectionId={activeConnection.id}
                {...(selectedTable?.schema
                  ? { schema: selectedTable.schema }
                  : {})}
                {...(selectedTable?.table
                  ? { table: selectedTable.table }
                  : {})}
                {...(tableDetail ? { tableColumns: tableDetail.columns } : {})}
              />
            ) : activeTab === "schema" ? (
              <TableStructureDesigner
                connection={activeConnection}
                mode={
                  creatingTable &&
                  creatingTable.connectionId === activeConnection.id
                    ? "create"
                    : "edit"
                }
                targetSchema={
                  creatingTable &&
                  creatingTable.connectionId === activeConnection.id
                    ? creatingTable.schema
                    : (selectedTable?.schema ??
                      activeSchema?.currentSchema ??
                      activeConnection.schema.trim() ??
                      (activeConnection.engine === "mysql"
                        ? activeConnection.database.trim()
                        : "public"))
                }
                detail={selectedTable ? tableDetail : null}
                loading={Boolean(selectedTable) && tableDetailLoading}
                error={tableDetailError}
                availableSchemas={activeSchema?.schemas ?? []}
                onStartCreateTable={(schema) =>
                  setCreatingTable({
                    connectionId: activeConnection.id,
                    schema:
                      schema ||
                      activeSchema?.currentSchema ||
                      activeConnection.schema.trim() ||
                      "public",
                  })
                }
                onCancelCreate={() => setCreatingTable(null)}
                onOpenTableData={(schema, table) =>
                  selectTableInConnection(
                    activeConnection.id,
                    schema,
                    table,
                    "table",
                  )
                }
                onApplied={async ({ schema, table }) => {
                  setCreatingTable(null);
                  await refreshSchemaInStore(activeConnection, schema);
                  setTreeKeysExpanded(
                    [
                      treeConnKey(activeConnection.id),
                      treeSchemasGroupKey(activeConnection.id),
                      ...(schema
                        ? [
                            treeSchemaKey(activeConnection.id, schema),
                            treeFolderKey(
                              activeConnection.id,
                              schema,
                              "tables",
                            ),
                          ]
                        : []),
                    ],
                    true,
                  );
                  if (table) {
                    selectTableInConnection(
                      activeConnection.id,
                      schema,
                      table,
                      "schema",
                    );
                  }
                  setTableDetailVersion((v) => v + 1);
                  setTableDataVersion((v) => v + 1);
                }}
              />
            ) : (
              /* SQL 查询多标签页（标签与运行动作合并为单行，编辑器贴边平铺） */
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 text-xs">
                  <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {sqlTabs.map((tab) => {
                      const active = tab.id === activeSqlTab.id;
                      return (
                        <div
                          key={tab.id}
                          className={`group flex h-7 shrink-0 items-center gap-1 rounded-md px-2 transition-colors ${
                            active
                              ? "bg-accent font-medium text-foreground"
                              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                          }`}
                        >
                          <Button
                            bare
                            type="button"
                            onClick={() => setActiveSqlTabId(tab.id)}
                            className="max-w-[120px] truncate"
                          >
                            {tab.title}
                          </Button>
                          <Button
                            bare
                            type="button"
                            aria-label={`关闭 ${tab.title}`}
                            onClick={() => closeSqlTab(tab.id)}
                            className={`rounded p-0.5 hover:bg-background/60 ${
                              active
                                ? "opacity-70 hover:opacity-100"
                                : "opacity-0 group-hover:opacity-70 hover:!opacity-100"
                            }`}
                          >
                            <X className="size-3" />
                          </Button>
                        </div>
                      );
                    })}
                    <Button
                      bare
                      type="button"
                      onClick={() => addSqlTab()}
                      title="新建查询标签"
                      aria-label="新建查询标签"
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      bare
                      type="button"
                      data-testid="db-dry-run-sql-btn"
                      disabled={
                        activeSqlTab.running || !activeSqlTab.sql.trim()
                      }
                      onClick={() =>
                        void runSql(activeSqlTab.sql, { dryRun: true })
                      }
                      title="试跑（执行后回滚）"
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                    >
                      <FlaskConical className="size-3.5" />
                      <span>试跑</span>
                    </Button>
                    <Button
                      bare
                      type="button"
                      onClick={() =>
                        updateSqlTab(activeSqlTab.id, {
                          sql: formatSqlForEngine(
                            activeSqlTab.sql,
                            activeConnection.engine,
                          ),
                        })
                      }
                      title="格式化 SQL"
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <Wand2 className="size-3.5" />
                      <span className="hidden sm:inline">格式化</span>
                    </Button>
                    <Button
                      bare
                      type="button"
                      disabled={!activeSqlTab.sql.trim()}
                      onClick={() => void handleSaveCurrentQuery()}
                      title="收藏当前 SQL"
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                    >
                      <Bookmark className="size-3.5" />
                      <span className="hidden sm:inline">收藏</span>
                    </Button>
                    {savedQueries.length > 0 ? (
                      <div ref={savedMenuRef} className="relative">
                        <Button
                          bare
                          type="button"
                          onClick={() => setShowSavedMenu((v) => !v)}
                          className="inline-flex h-7 items-center rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        >
                          已收藏 ({savedQueries.length})
                        </Button>
                        {showSavedMenu ? (
                          <div className="absolute right-0 top-full z-30 mt-1 w-64 rounded-lg border border-border bg-popover p-1 shadow-lg">
                            {savedQueries.map((q) => (
                              <div
                                key={q.id}
                                className="flex items-center justify-between gap-1 rounded px-2 py-1 hover:bg-accent"
                              >
                                <Button
                                  bare
                                  type="button"
                                  onClick={() => {
                                    updateSqlTab(activeSqlTab.id, {
                                      sql: q.sql,
                                      title: q.name,
                                    });
                                    setShowSavedMenu(false);
                                  }}
                                  className="min-w-0 flex-1 truncate text-left"
                                >
                                  {q.name}
                                </Button>
                                <Button
                                  bare
                                  type="button"
                                  onClick={() => {
                                    void databaseApi
                                      .deleteSavedQuery(q.id)
                                      .then(() =>
                                        setSavedQueries((prev) =>
                                          prev.filter(
                                            (item) => item.id !== q.id,
                                          ),
                                        ),
                                      );
                                  }}
                                  className="text-muted-foreground hover:text-destructive"
                                >
                                  <Trash2 className="size-3" />
                                </Button>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {activeSqlTab.running ? (
                      <Button
                        bare
                        type="button"
                        data-testid="db-cancel-sql-btn"
                        onClick={cancelActiveSql}
                        title="取消当前正在执行的 SQL"
                        className="ml-1 inline-flex h-7 items-center gap-1 rounded-md bg-destructive px-3 font-medium text-destructive-foreground transition-colors hover:bg-destructive/90"
                      >
                        <Square className="size-3 fill-current" />
                        停止
                      </Button>
                    ) : (
                      <Button
                        bare
                        type="button"
                        data-testid="db-run-sql-btn"
                        disabled={!activeSqlTab.sql.trim()}
                        onClick={() =>
                          void runSql(activeSqlTab.sql, { dryRun: false })
                        }
                        title="运行 SQL (Ctrl+Enter)"
                        className="ml-1 inline-flex h-7 items-center gap-1 rounded-md bg-primary px-3 font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                      >
                        <Play className="size-3" />
                        运行
                      </Button>
                    )}
                  </div>
                </div>

                {/* 上方编辑器 + 可拖拽分隔线 + 下方结果表格 */}
                <div ref={sqlSplitRef} className="flex min-h-0 flex-1 flex-col">
                  <div
                    style={{ height: `${editorRatio}%` }}
                    className="min-h-[96px] shrink-0"
                  >
                    <SqlCodeEditor
                      value={activeSqlTab.sql}
                      onChange={(next) =>
                        updateSqlTab(activeSqlTab.id, { sql: next })
                      }
                      engine={activeConnection.engine}
                      schemaMap={editorSchemaMap}
                      onRun={(text) => void runSql(text, { dryRun: false })}
                    />
                  </div>
                  <div
                    role="separator"
                    tabIndex={0}
                    aria-orientation="horizontal"
                    aria-label="拖拽调整 SQL 编辑器与结果区高度"
                    aria-valuemin={20}
                    aria-valuemax={80}
                    aria-valuenow={editorRatio}
                    data-testid="db-sql-resizer"
                    onPointerDown={handleStartSqlSplitResize}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setEditorRatio((r) => Math.max(20, r - 4));
                      } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setEditorRatio((r) => Math.min(80, r + 4));
                      }
                    }}
                    className="group relative h-px shrink-0 cursor-row-resize bg-border/70 transition-colors hover:bg-foreground/40 focus:outline-none focus-visible:bg-primary"
                  >
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -top-1.5 -bottom-1.5"
                    />
                  </div>
                  <div className="min-h-0 flex-1">
                    <DataGridPanel
                      mode="query"
                      queryResult={activeSqlTab.result}
                      loading={activeSqlTab.running}
                      error={activeSqlTab.error}
                      onRefresh={() =>
                        void runSql(activeSqlTab.sql, { dryRun: false })
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>

      {/* 新建 / 编辑连接弹窗 */}
      <ConnectionFormDialog
        open={connDialogOpen}
        editing={editingConn}
        onClose={() => setConnDialogOpen(false)}
        onSaved={(conn) => {
          void loadConnections().then(() => setActiveConnectionId(conn.id));
        }}
      />

      {/* 收藏 SQL 命名弹窗 */}
      <DatabaseActionDialog
        open={saveQueryDialogOpen}
        mode="prompt"
        title="收藏常用查询"
        description="保存后可在「已收藏」载入"
        initialValue={activeSqlTab.title}
        placeholder="例如：近 7 日订单汇总"
        confirmLabel="保存"
        onCancel={() => setSaveQueryDialogOpen(false)}
        onConfirm={confirmSaveCurrentQuery}
      />

      {/* 删除连接确认弹窗 */}
      <DatabaseActionDialog
        open={pendingDeleteConn !== null}
        mode="confirm"
        danger
        title="删除数据库连接"
        description={
          pendingDeleteConn
            ? `确认删除「${pendingDeleteConn.name}」吗？仅移除连接配置与本地凭据 · 保留远端数据与审计记录`
            : ""
        }
        confirmLabel="删除连接"
        onCancel={() => setPendingDeleteConn(null)}
        onConfirm={confirmDeleteConnection}
      />

      {/* 重命名表弹窗 */}
      <DatabaseActionDialog
        open={pendingRenameTable !== null}
        mode="prompt"
        title="重命名表"
        description={
          pendingRenameTable
            ? `将表「${pendingRenameTable.table}」重命名为：`
            : ""
        }
        initialValue={pendingRenameTable?.table ?? ""}
        placeholder="输入新表名"
        confirmLabel="重命名"
        onCancel={() => setPendingRenameTable(null)}
        onConfirm={confirmRenameTable}
      />

      {/* 清空表确认弹窗 */}
      <DatabaseActionDialog
        open={pendingTruncateTable !== null}
        mode="confirm"
        danger
        title="清空表数据"
        description={
          pendingTruncateTable
            ? `将执行 TRUNCATE 清空表「${pendingTruncateTable.table}」 · 数据无法恢复`
            : ""
        }
        confirmLabel="确认清空"
        onCancel={() => setPendingTruncateTable(null)}
        onConfirm={confirmTruncateTable}
      />

      {/* 删除表 / 视图确认弹窗（需输入精确名称） */}
      <DatabaseActionDialog
        open={pendingDropObject !== null}
        mode="prompt"
        danger
        title={`删除${DROP_KIND_LABELS[pendingDropObject?.kind ?? "table"]}`}
        description={
          pendingDropObject
            ? `此操作将永久删除「${pendingDropObject.name}」${
                pendingDropObject.kind === "table" ? "及其全部数据" : ""
              }。请输入名称 ${pendingDropObject.name} 以确认：`
            : ""
        }
        placeholder={pendingDropObject?.name ?? ""}
        {...(pendingDropObject
          ? { requiredMatch: pendingDropObject.name }
          : {})}
        confirmLabel="确认删除"
        onCancel={() => setPendingDropObject(null)}
        onConfirm={confirmDropObject}
      />

      {/* 轻量操作提示 */}
      {toast ? (
        <DatabaseDialogPortal>
          <div
            role="status"
            className={`pointer-events-none fixed right-6 bottom-6 z-[115] max-w-sm rounded-lg border px-3.5 py-2 text-xs shadow-lg ${
              toast.kind === "success"
                ? "border-emerald-500/30 bg-background text-emerald-700 dark:text-emerald-300"
                : "border-destructive/30 bg-background text-destructive"
            }`}
          >
            {toast.text}
          </div>
        </DatabaseDialogPortal>
      ) : null}
    </div>
  );
}
