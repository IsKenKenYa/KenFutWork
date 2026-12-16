"use client";

import {
  DATABASE_ENGINE_META,
  type DatabaseConnectionSummary,
  type DatabaseSavedQuery,
  type DatabaseTableDetailResponse,
} from "@kenfutwork/shared";
import {
  Bookmark,
  ChevronDown,
  Code2,
  Columns3,
  Copy,
  Database,
  Edit3,
  FlaskConical,
  HardDrive,
  History,
  LayoutPanelLeft,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Square,
  Table2,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConnectionFormDialog, ENVIRONMENT_META } from "./ConnectionFormDialog";
import { DatabaseActionDialog } from "./DatabaseActionDialog";
import { DataGridPanel } from "./DataGridPanel";
import { databaseApi } from "./database-api";
import {
  type DatabasePlacement,
  emitDatabaseSendToAi,
  useDatabaseWorkbenchStore,
} from "./database-store";
import {
  AuditLogPanel,
  DriverManagerPanel,
  PolicyEditorPanel,
} from "./PolicyAndAuditPanel";
import { RedisBrowserPanel } from "./RedisBrowserPanel";
import { formatSqlForEngine, SqlCodeEditor } from "./SqlCodeEditor";

const EDITOR_RATIO_STORAGE_KEY = "kenfutwork.database.editorRatio";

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
    schemaByConnection,
    sqlTabs,
    activeSqlTabId,
    setPlacement,
    closeWorkbench,
    loadConnections,
    setActiveConnectionId,
    setActiveTab,
    selectTable,
    setSchemaOverview,
    addSqlTab,
    closeSqlTab,
    setActiveSqlTabId,
    updateSqlTab,
  } = useDatabaseWorkbenchStore();

  const [sidebarOpen, setSidebarOpen] = useState(surfaceMode !== "side-pane");
  const [tableSearch, setTableSearch] = useState("");
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [selectedSchemaFilter, setSelectedSchemaFilter] = useState<string>("");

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
    ? (schemaByConnection[activeConnection.id] ?? null)
    : null;
  const activeSqlTab = useMemo(
    () => sqlTabs.find((t) => t.id === activeSqlTabId) ?? sqlTabs[0]!,
    [sqlTabs, activeSqlTabId],
  );

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  const loadSchema = useCallback(
    async (conn: DatabaseConnectionSummary, schemaName?: string) => {
      if (conn.engine === "redis") return;
      setSchemaLoading(true);
      setSchemaError(null);
      try {
        const overview = await databaseApi.inspectSchema(conn.id, {
          ...(schemaName ? { schema: schemaName } : {}),
        });
        setSchemaOverview(conn.id, overview);
      } catch (err) {
        setSchemaError(err instanceof Error ? err.message : "加载表结构失败");
      } finally {
        setSchemaLoading(false);
      }
    },
    [setSchemaOverview],
  );

  useEffect(() => {
    setSelectedSchemaFilter("");
    setSchemaError(null);
    if (!activeConnection) return;
    if (
      activeConnection.engine !== "redis" &&
      !schemaByConnection[activeConnection.id]
    ) {
      void loadSchema(activeConnection);
    }
    void databaseApi
      .listSavedQueries(activeConnection.id)
      .then((res) => setSavedQueries(res.queries))
      .catch(() => setSavedQueries([]));
  }, [activeConnection, loadSchema, schemaByConnection]);

  useEffect(() => {
    if (
      !activeConnection ||
      activeConnection.engine === "redis" ||
      !selectedTable
    ) {
      setTableDetail(null);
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
        if (!cancelled) setTableDetail(detail);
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
  }, [activeConnection, selectedTable]);

  // CodeMirror 表名/列名自动补全映射
  const editorSchemaMap = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const t of activeSchema?.tables ?? []) {
      map[t.name] = [];
      if (t.schema) {
        map[`${t.schema}.${t.name}`] = [];
      }
    }
    if (tableDetail) {
      const colNames = tableDetail.columns.map((c) => c.name);
      map[tableDetail.table] = colNames;
      if (tableDetail.schema) {
        map[`${tableDetail.schema}.${tableDetail.table}`] = colNames;
      }
    }
    return map;
  }, [activeSchema, tableDetail]);

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    const list = activeSchema?.tables ?? [];
    if (!q) return list;
    return list.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.schema.toLowerCase().includes(q) ||
        (t.comment?.toLowerCase().includes(q) ?? false),
    );
  }, [activeSchema, tableSearch]);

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
            ...(selectedSchemaFilter ? { schema: selectedSchemaFilter } : {}),
            dryRun: options.dryRun,
            readOnly: false,
          },
          controller.signal,
        );
        updateSqlTab(tabId, { running: false, result: res, error: null });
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
    [activeConnection, activeSqlTab.id, selectedSchemaFilter, updateSqlTab],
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
    await loadConnections();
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
      `请帮我基于数据库连接「${activeConnection.name}」（ID: ${activeConnection.id}，类型: ${DATABASE_ENGINE_META[activeConnection.engine].label}）进行分析：`,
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
    `relative -mb-px inline-flex h-full shrink-0 items-center gap-1.5 border-b-2 px-1 text-xs transition-colors ${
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
      {/* 第一层：单行不折行主顶栏（停靠右侧面板时隐藏重复的「数据库」标题与内部关闭钮） */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label={sidebarOpen ? "收起连接与对象树" : "展开连接与对象树"}
            title={sidebarOpen ? "收起连接与对象树" : "展开连接与对象树"}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="size-4" />
            ) : (
              <PanelLeft className="size-4" />
            )}
          </button>
          {!isSidePane ? (
            <>
              <Database className="size-4 shrink-0 text-muted-foreground" />
              <span className="shrink-0 text-sm font-semibold tracking-tight">
                数据库
              </span>
              {activeConnection ? (
                <span className="text-muted-foreground/40">/</span>
              ) : null}
            </>
          ) : null}
          {activeConnection ? (
            <div className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs">
              <span
                className={`size-1.5 shrink-0 rounded-full ${
                  ENVIRONMENT_META[activeConnection.environment].dotClass
                }`}
                title={ENVIRONMENT_META[activeConnection.environment].label}
              />
              {connections.length > 1 ? (
                <Select
                  value={activeConnection.id}
                  onValueChange={(val) => setActiveConnectionId(val)}
                >
                  <SelectTrigger
                    aria-label="切换数据库连接"
                    className="h-7 max-w-[180px] border-transparent bg-transparent px-1 py-0 text-xs font-medium text-foreground shadow-none hover:bg-accent/50"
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
                <span className="truncate font-medium text-foreground">
                  {activeConnection.name}
                </span>
              )}
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {DATABASE_ENGINE_META[activeConnection.engine].shortLabel}
              </span>
            </div>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              未选择连接
            </span>
          )}
        </div>

        {/* 右侧：发给 AI + 无边框三态布局切换器 + 关闭（仅非右侧停靠态显示） */}
        <div className="flex shrink-0 items-center gap-0.5">
          {activeConnection ? (
            <button
              type="button"
              onClick={handleSendContextToAi}
              title="将当前连接/SQL/表结构发送到 AI 对话"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Sparkles className="size-3.5" />
              <span>发给 AI</span>
            </button>
          ) : null}

          {activeConnection ? (
            <span className="mx-1 h-3.5 w-px bg-border/80" aria-hidden="true" />
          ) : null}

          <div
            role="group"
            aria-label="切换数据库窗口布局"
            className="flex items-center gap-0.5"
          >
            <button
              type="button"
              data-testid="db-layout-modal"
              onClick={() =>
                setPlacement(placement === "modal" ? "modal-max" : "modal")
              }
              title={
                placement === "modal"
                  ? "全屏弹窗"
                  : placement === "modal-max"
                    ? "还原标准弹窗"
                    : "切换为悬浮弹窗"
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
            </button>
            <button
              type="button"
              data-testid="db-layout-side-pane"
              onClick={() => setPlacement("side-pane")}
              title="移至右侧面板（画布位置，与左侧 AI 对话并排）"
              className={`inline-flex size-7 items-center justify-center rounded-md transition-colors ${
                isSidePane
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
            >
              <PanelRight className="size-3.5" />
            </button>
            <button
              type="button"
              data-testid="db-layout-main-full"
              onClick={() => setPlacement("main-full")}
              title="占满整个右侧主区（类 Work 模式）"
              className={`inline-flex size-7 items-center justify-center rounded-md transition-colors ${
                surfaceMode === "main-full"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
            >
              <LayoutPanelLeft className="size-3.5" />
            </button>
          </div>

          {!isSidePane ? (
            <button
              type="button"
              data-testid="db-layout-close"
              onClick={closeWorkbench}
              aria-label="关闭数据库工作台"
              title="关闭数据库工作台"
              className="ml-0.5 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>
      </div>

      {/* 第二层：极轻无框下划线视图导航（宽屏展开管理项，右侧窄面板自动收纳） */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-4 border-b border-border/70 px-3.5">
        <div className="flex h-full items-center gap-4">
          {isRedis ? (
            <button
              type="button"
              onClick={() => setActiveTab("redis")}
              className={underlineTabClass(
                activeTab === "redis" || activeTab === "sql",
              )}
            >
              Redis 浏览器
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setActiveTab("sql")}
                className={underlineTabClass(activeTab === "sql")}
              >
                SQL 查询
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("table")}
                className={underlineTabClass(activeTab === "table")}
              >
                表数据
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("schema")}
                className={underlineTabClass(activeTab === "schema")}
              >
                表结构
              </button>
            </>
          )}
        </div>

        {isSidePane ? (
          <div
            ref={manageMenuRef}
            className="relative flex h-full items-center"
          >
            <button
              type="button"
              onClick={() => setShowManageMenu((v) => !v)}
              className={underlineTabClass(isManageTab)}
            >
              <span>{manageTabLabel}</span>
              <ChevronDown className="size-3 opacity-70" />
            </button>
            {showManageMenu ? (
              <div className="absolute right-0 top-full z-30 mt-1 w-32 rounded-lg border border-border bg-popover p-1 shadow-lg">
                <button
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
                </button>
                <button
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
                </button>
                <button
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
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex h-full items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab("policy")}
              className={underlineTabClass(activeTab === "policy")}
            >
              AI 权限
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("audit")}
              className={underlineTabClass(activeTab === "audit")}
            >
              审计
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("drivers")}
              className={underlineTabClass(activeTab === "drivers")}
            >
              驱动
            </button>
          </div>
        )}
      </div>

      {/* 主体：左侧连接与对象树 + 右侧核心内容 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen ? (
          <aside className="flex w-56 shrink-0 flex-col border-r border-border/70 bg-muted/20 text-xs">
            {/* 连接列表头 */}
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-border/60 px-3">
              <span className="font-medium text-muted-foreground">
                连接 ({connections.length})
              </span>
              <button
                type="button"
                data-testid="db-new-connection-btn"
                onClick={() => {
                  setEditingConn(null);
                  setConnDialogOpen(true);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border/80 bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
              >
                <Plus className="size-3" />
                新建
              </button>
            </div>

            {/* 连接列表 */}
            <div className="max-h-52 space-y-1 overflow-y-auto border-b border-border/60 px-2.5 py-2">
              {connectionsLoading && connections.length === 0 ? (
                <div className="flex items-center justify-center gap-1.5 py-4 text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  加载中...
                </div>
              ) : connectionsError ? (
                <div className="p-2 text-destructive">{connectionsError}</div>
              ) : connections.length === 0 ? (
                <div className="p-3 text-center text-muted-foreground">
                  还没有数据库连接，点击上方「新建」开始
                </div>
              ) : (
                connections.map((conn) => {
                  const active = conn.id === activeConnectionId;
                  const envMeta = ENVIRONMENT_META[conn.environment];
                  return (
                    <div
                      key={conn.id}
                      className={`group flex items-center gap-1.5 rounded-md px-2 py-1.5 ${
                        active
                          ? "bg-primary/12 text-foreground"
                          : "hover:bg-accent/60 text-foreground"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveConnectionId(conn.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <span
                          className={`size-2 shrink-0 rounded-full ${envMeta.dotClass}`}
                          title={envMeta.label}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">
                            {conn.name}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {DATABASE_ENGINE_META[conn.engine].shortLabel} ·{" "}
                            {conn.host}:{conn.port}
                          </div>
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center opacity-0 group-hover:opacity-100">
                        <button
                          type="button"
                          title="编辑连接"
                          onClick={() => {
                            setEditingConn(conn);
                            setConnDialogOpen(true);
                          }}
                          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <Edit3 className="size-3" />
                        </button>
                        <button
                          type="button"
                          title="删除连接"
                          onClick={() => void handleDeleteConnection(conn)}
                          className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* 对象浏览树（仅 SQL 引擎显示） */}
            {activeConnection && activeConnection.engine !== "redis" ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="space-y-1.5 border-b border-border/60 px-2.5 py-2">
                  <div className="flex items-center justify-between pl-0.5">
                    <span className="font-medium text-muted-foreground">
                      数据表 / 视图 ({filteredTables.length})
                    </span>
                    <button
                      type="button"
                      disabled={schemaLoading}
                      onClick={() =>
                        void loadSchema(
                          activeConnection,
                          selectedSchemaFilter || undefined,
                        )
                      }
                      title="刷新结构"
                      className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <RefreshCw
                        className={`size-3 ${schemaLoading ? "animate-spin" : ""}`}
                      />
                    </button>
                  </div>

                  {(activeSchema?.schemas.length ?? 0) > 1 ? (
                    <Select
                      value={
                        selectedSchemaFilter ||
                        activeSchema?.currentSchema ||
                        ""
                      }
                      onValueChange={(nextSchema) => {
                        setSelectedSchemaFilter(nextSchema);
                        void loadSchema(activeConnection, nextSchema);
                      }}
                    >
                      <SelectTrigger
                        aria-label="切换 Schema"
                        className="h-7 w-full rounded-md border-border/80 bg-background px-2.5 py-0 text-xs leading-none"
                      >
                        <SelectValue className="truncate" />
                      </SelectTrigger>
                      <SelectContent className="z-[130]">
                        {activeSchema?.schemas.map((s) => (
                          <SelectItem
                            key={s}
                            value={s}
                            className="py-1 text-xs"
                          >
                            Schema: {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}

                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="搜索表名..."
                      className="h-7 w-full rounded-md border border-border/80 bg-background pr-2.5 pl-7 text-xs outline-none focus:border-foreground/40"
                    />
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                  {schemaError ? (
                    <div className="rounded border border-destructive/30 bg-destructive/10 p-2 text-[11px] text-destructive">
                      {schemaError}
                    </div>
                  ) : schemaLoading && !activeSchema ? (
                    <div className="flex items-center justify-center gap-1.5 py-6 text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      读取元数据...
                    </div>
                  ) : filteredTables.length === 0 ? (
                    <div className="py-6 text-center text-muted-foreground">
                      暂无匹配的数据表
                    </div>
                  ) : (
                    filteredTables.map((t) => {
                      const isSel =
                        selectedTable?.schema === t.schema &&
                        selectedTable?.table === t.name;
                      return (
                        <div
                          key={`${t.schema}.${t.name}`}
                          className={`group flex items-center gap-1 rounded px-2 py-1 ${
                            isSel
                              ? "bg-primary/15 text-primary font-medium"
                              : "text-foreground hover:bg-accent/60"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              selectTable(t.schema, t.name, "table")
                            }
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <Table2 className="size-3 shrink-0 opacity-70" />
                            <span className="truncate font-mono">{t.name}</span>
                          </button>
                          <button
                            type="button"
                            title="查看表结构与 DDL"
                            onClick={() =>
                              selectTable(t.schema, t.name, "schema")
                            }
                            className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100"
                          >
                            <Columns3 className="size-3" />
                          </button>
                          <button
                            type="button"
                            title="在 SQL 编辑器中生成 SELECT"
                            onClick={() => {
                              const full = t.schema
                                ? `${t.schema}.${t.name}`
                                : t.name;
                              addSqlTab(
                                `SELECT * FROM ${full} LIMIT 50;`,
                                t.name,
                              );
                            }}
                            className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100"
                          >
                            <Code2 className="size-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-4 text-center text-muted-foreground">
                {activeConnection
                  ? "请在右侧使用 Redis 键值浏览器"
                  : "新建或选择一个数据库连接"}
              </div>
            )}
          </aside>
        ) : null}

        {/* 右侧主区内容 */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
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
                <h3 className="text-base font-semibold">
                  多数据库工作台（6 大引擎）
                </h3>
                <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                  支持达梦
                  DM8、MySQL、Oracle、人大金仓、PostgreSQL、Redis。可视化浏览编辑数据、运行
                  SQL / Dry-Run 试跑，并按连接精细授权 AI 操作数据库。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingConn(null);
                  setConnDialogOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="size-4" />
                新建第一个数据库连接
              </button>
            </div>
          ) : activeTab === "policy" ? (
            <PolicyEditorPanel
              connection={activeConnection}
              onUpdated={() => void loadConnections()}
            />
          ) : isRedis ? (
            <RedisBrowserPanel connection={activeConnection} />
          ) : activeTab === "table" ? (
            <DataGridPanel
              mode="table"
              connectionId={activeConnection.id}
              {...(selectedTable?.schema
                ? { schema: selectedTable.schema }
                : {})}
              {...(selectedTable?.table ? { table: selectedTable.table } : {})}
              {...(tableDetail ? { tableColumns: tableDetail.columns } : {})}
            />
          ) : activeTab === "schema" ? (
            <div className="h-full overflow-y-auto p-4 text-xs">
              {!selectedTable ? (
                <div className="flex h-full items-center justify-center text-muted-foreground">
                  请从左侧对象树选择一张表查看列定义、索引、外键与 DDL
                </div>
              ) : tableDetailLoading ? (
                <div className="flex h-full items-center justify-center gap-2 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                  加载表结构...
                </div>
              ) : tableDetailError ? (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-destructive">
                  {tableDetailError}
                </div>
              ) : tableDetail ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-mono text-sm font-semibold">
                      {tableDetail.schema
                        ? `${tableDetail.schema}.${tableDetail.table}`
                        : tableDetail.table}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveTab("table")}
                      className="rounded border border-border px-2.5 py-1 hover:bg-accent"
                    >
                      查看表数据
                    </button>
                  </div>

                  {/* 列定义 */}
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full border-collapse text-left">
                      <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                        <tr className="border-b border-border">
                          <th className="px-3 py-2">列名</th>
                          <th className="px-3 py-2">数据类型</th>
                          <th className="px-3 py-2">可空</th>
                          <th className="px-3 py-2">默认值</th>
                          <th className="px-3 py-2">注释</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border font-mono text-[11px]">
                        {tableDetail.columns.map((col) => (
                          <tr key={col.name}>
                            <td className="px-3 py-1.5 font-medium">
                              {col.name}
                              {col.isPrimaryKey ? (
                                <span className="ml-1.5 rounded bg-amber-500/15 px-1 text-[10px] text-amber-600 dark:text-amber-400">
                                  PK
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-1.5 text-muted-foreground">
                              {col.dataType}
                            </td>
                            <td className="px-3 py-1.5">
                              {col.nullable ? "YES" : "NO"}
                            </td>
                            <td className="px-3 py-1.5 text-muted-foreground">
                              {col.defaultValue ?? "-"}
                            </td>
                            <td className="px-3 py-1.5 font-sans text-muted-foreground">
                              {col.comment ?? "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* 索引 */}
                  {tableDetail.indexes.length > 0 ? (
                    <div className="space-y-1.5">
                      <h4 className="font-semibold text-muted-foreground">
                        索引 ({tableDetail.indexes.length})
                      </h4>
                      <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full border-collapse text-left">
                          <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                            <tr className="border-b border-border">
                              <th className="px-3 py-1.5">索引名</th>
                              <th className="px-3 py-1.5">列</th>
                              <th className="px-3 py-1.5">属性</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border font-mono text-[11px]">
                            {tableDetail.indexes.map((idx) => (
                              <tr key={idx.name}>
                                <td className="px-3 py-1.5">{idx.name}</td>
                                <td className="px-3 py-1.5">
                                  {idx.columns.join(", ")}
                                </td>
                                <td className="px-3 py-1.5">
                                  {idx.primary
                                    ? "PRIMARY"
                                    : idx.unique
                                      ? "UNIQUE"
                                      : "INDEX"}
                                  {idx.method ? ` (${idx.method})` : ""}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : null}

                  {/* DDL */}
                  {tableDetail.ddl ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <h4 className="font-semibold text-muted-foreground">
                          建表 DDL
                        </h4>
                        <button
                          type="button"
                          onClick={() =>
                            void navigator.clipboard?.writeText(
                              tableDetail.ddl ?? "",
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 hover:bg-accent"
                        >
                          <Copy className="size-3" />
                          复制 DDL
                        </button>
                      </div>
                      <pre className="overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-[11px] whitespace-pre-wrap">
                        {tableDetail.ddl}
                      </pre>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            /* SQL 查询多标签页（标签与运行动作合并为单行，编辑器贴边平铺） */
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 text-xs">
                <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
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
                        <button
                          type="button"
                          onClick={() => setActiveSqlTabId(tab.id)}
                          className="max-w-[120px] truncate"
                        >
                          {tab.title}
                        </button>
                        <button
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
                        </button>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => addSqlTab()}
                    title="新建查询标签"
                    aria-label="新建查询标签"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid="db-dry-run-sql-btn"
                    disabled={activeSqlTab.running || !activeSqlTab.sql.trim()}
                    onClick={() =>
                      void runSql(activeSqlTab.sql, { dryRun: true })
                    }
                    title="在事务内试跑并自动 ROLLBACK，预览结果但不落盘"
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    <FlaskConical className="size-3.5" />
                    <span>试跑</span>
                  </button>
                  <button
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
                  </button>
                  <button
                    type="button"
                    disabled={!activeSqlTab.sql.trim()}
                    onClick={() => void handleSaveCurrentQuery()}
                    title="收藏当前 SQL"
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    <Bookmark className="size-3.5" />
                    <span className="hidden sm:inline">收藏</span>
                  </button>
                  {savedQueries.length > 0 ? (
                    <div ref={savedMenuRef} className="relative">
                      <button
                        type="button"
                        onClick={() => setShowSavedMenu((v) => !v)}
                        className="inline-flex h-7 items-center rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        已收藏 ({savedQueries.length})
                      </button>
                      {showSavedMenu ? (
                        <div className="absolute right-0 top-full z-30 mt-1 w-64 rounded-lg border border-border bg-popover p-1 shadow-lg">
                          {savedQueries.map((q) => (
                            <div
                              key={q.id}
                              className="flex items-center justify-between gap-1 rounded px-2 py-1 hover:bg-accent"
                            >
                              <button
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
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void databaseApi
                                    .deleteSavedQuery(q.id)
                                    .then(() =>
                                      setSavedQueries((prev) =>
                                        prev.filter((item) => item.id !== q.id),
                                      ),
                                    );
                                }}
                                className="text-muted-foreground hover:text-destructive"
                              >
                                <Trash2 className="size-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {activeSqlTab.running ? (
                    <button
                      type="button"
                      data-testid="db-cancel-sql-btn"
                      onClick={cancelActiveSql}
                      title="取消当前正在执行的 SQL"
                      className="ml-1 inline-flex h-7 items-center gap-1 rounded-md bg-destructive px-3 font-medium text-destructive-foreground transition-colors hover:bg-destructive/90"
                    >
                      <Square className="size-3 fill-current" />
                      停止
                    </button>
                  ) : (
                    <button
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
                    </button>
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
        description="保存后可随时在当前连接的「已收藏」菜单中一键载入。"
        initialValue={activeSqlTab.title}
        placeholder="输入查询名称，例如：近 7 日订单汇总"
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
            ? `确认删除「${pendingDeleteConn.name}」吗？该操作仅移除连接配置与本地凭据，不会删除远端数据库，历史审计记录也会保留。`
            : ""
        }
        confirmLabel="删除连接"
        onCancel={() => setPendingDeleteConn(null)}
        onConfirm={confirmDeleteConnection}
      />
    </div>
  );
}
