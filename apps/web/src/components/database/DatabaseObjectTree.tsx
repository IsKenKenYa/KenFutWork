"use client";

import {
  DATABASE_ENGINE_META,
  type DatabaseConnectionSummary,
  type DatabaseObjectKind,
  type DatabaseObjectSummary,
  type DatabaseSchemaOverviewResponse,
  type DatabaseTableSummary,
} from "@kenfutwork/shared";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Code2,
  Columns3,
  Copy,
  Database,
  Edit3,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  FunctionSquare,
  HardDrive,
  Hash,
  KeyRound,
  Link2,
  ListTree,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Shapes,
  Table2,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ENVIRONMENT_META } from "./ConnectionFormDialog";
import { DatabaseDialogPortal } from "./DatabaseActionDialog";
import { databaseApi } from "./database-api";
import {
  objectsCacheKey,
  schemaCacheKey,
  tableDetailCacheKey,
  treeConnKey,
  treeFolderKey,
  treeSchemaKey,
  treeSchemasGroupKey,
  treeTableKey,
  treeTableSubKey,
  treeTablespacesKey,
  useDatabaseWorkbenchStore,
} from "./database-store";
import { type DatabaseDroppableKind, qualifySqlName } from "./ddl-builder";

export interface DatabaseObjectTreeProps {
  connections: DatabaseConnectionSummary[];
  loading: boolean;
  error: string | null;
  activeConnectionId: string | null;
  selectedTable: { schema: string; table: string } | null;
  onNewConnection: () => void;
  onEditConnection: (conn: DatabaseConnectionSummary) => void;
  onDeleteConnection: (conn: DatabaseConnectionSummary) => void;
  onTestConnection: (conn: DatabaseConnectionSummary) => void;
  onSelectConnection: (connId: string) => void;
  onOpenTable: (
    conn: DatabaseConnectionSummary,
    schema: string,
    table: string,
    tab: "table" | "schema",
  ) => void;
  onOpenObject: (
    conn: DatabaseConnectionSummary,
    schema: string,
    object: DatabaseObjectSummary,
    mode?: "edit",
  ) => void;
  onCreateTable: (conn: DatabaseConnectionSummary, schema: string) => void;
  onRenameTable: (
    conn: DatabaseConnectionSummary,
    schema: string,
    table: string,
  ) => void;
  onTruncateTable: (
    conn: DatabaseConnectionSummary,
    schema: string,
    table: string,
  ) => void;
  onDropObject: (
    conn: DatabaseConnectionSummary,
    schema: string,
    name: string,
    kind: DatabaseDroppableKind,
    tableName?: string | null,
  ) => void;
  onNewQuery: (
    conn: DatabaseConnectionSummary,
    initialSql?: string,
    title?: string,
  ) => void;
  onSelectRedisDb: (conn: DatabaseConnectionSummary, db: number) => void;
  onRefreshAll: () => void;
  onCollapseSidebar?: () => void;
}

type ContextMenuItem =
  | {
      type: "item";
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      onSelect: () => void;
    }
  | { type: "separator" };

interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

const EXTENDED_FOLDERS: ReadonlyArray<{
  kind: Exclude<DatabaseObjectKind, "tablespace">;
  label: string;
  hideForMysql?: boolean;
  icon: typeof ListTree;
}> = [
  { kind: "index", label: "索引", icon: ListTree },
  { kind: "procedure", label: "存储过程", icon: Braces },
  { kind: "function", label: "函数", icon: FunctionSquare },
  { kind: "sequence", label: "序列", hideForMysql: true, icon: Hash },
  { kind: "trigger", label: "触发器", icon: Zap },
  { kind: "data_type", label: "数据类型", hideForMysql: true, icon: Shapes },
];

const SYSTEM_SCHEMA_SET = new Set([
  "information_schema",
  "pg_catalog",
  "performance_schema",
  "mysql",
  "sys",
  "sys_catalog",
  "ctisys",
  "sysauditor",
  "syssso",
  "sysjob",
]);

function isSystemSchema(name: string): boolean {
  const low = name.toLowerCase();
  return SYSTEM_SCHEMA_SET.has(low) || low.startsWith("pg_");
}

function sortSchemas(
  schemas: readonly string[],
  currentSchema: string,
): string[] {
  const unique = [...new Set(schemas.filter(Boolean))];
  if (currentSchema && !unique.includes(currentSchema)) {
    unique.unshift(currentSchema);
  }
  return unique.sort((a, b) => {
    if (a === currentSchema) return -1;
    if (b === currentSchema) return 1;
    const sysA = isSystemSchema(a);
    const sysB = isSystemSchema(b);
    if (sysA !== sysB) return sysA ? 1 : -1;
    return a.localeCompare(b);
  });
}

function connectionSubtitle(conn: DatabaseConnectionSummary): string {
  const override = conn.options.jdbcUrlOverride?.trim();
  if (override) return override;
  return `${conn.host}:${conn.port}`;
}

function buildSelectTopSql(
  conn: DatabaseConnectionSummary,
  schema: string,
  name: string,
): string {
  const target = qualifySqlName(conn.engine, schema, name);
  if (conn.engine === "oracle") {
    return `SELECT * FROM ${target} FETCH FIRST 50 ROWS ONLY;`;
  }
  return `SELECT * FROM ${target} LIMIT 50;`;
}

function TreeChevron({
  expanded,
  loading,
}: {
  expanded: boolean;
  loading?: boolean;
}) {
  return (
    <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
      {loading ? (
        <Loader2 className="size-3 animate-spin" />
      ) : expanded ? (
        <ChevronDown className="size-3" />
      ) : (
        <ChevronRight className="size-3" />
      )}
    </span>
  );
}

const REDIS_DBS = Array.from({ length: 16 }, (_, i) => i);

export function DatabaseObjectTree({
  connections,
  loading,
  error,
  activeConnectionId,
  selectedTable,
  onNewConnection,
  onEditConnection,
  onDeleteConnection,
  onTestConnection,
  onSelectConnection,
  onOpenTable,
  onOpenObject,
  onCreateTable,
  onRenameTable,
  onTruncateTable,
  onDropObject,
  onNewQuery,
  onSelectRedisDb,
  onRefreshAll,
  onCollapseSidebar,
}: DatabaseObjectTreeProps) {
  const expandedTreeKeys = useDatabaseWorkbenchStore((s) => s.expandedTreeKeys);
  const schemaByConnection = useDatabaseWorkbenchStore(
    (s) => s.schemaByConnection,
  );
  const schemaOverviewCache = useDatabaseWorkbenchStore(
    (s) => s.schemaOverviewCache,
  );
  const tableDetailCache = useDatabaseWorkbenchStore((s) => s.tableDetailCache);
  const selectedObject = useDatabaseWorkbenchStore((s) => s.selectedObject);
  const objectsCache = useDatabaseWorkbenchStore((s) => s.objectsCache);
  const redisDbByConnection = useDatabaseWorkbenchStore(
    (s) => s.redisDbByConnection,
  );
  const toggleTreeKey = useDatabaseWorkbenchStore((s) => s.toggleTreeKey);
  const setTreeKeysExpanded = useDatabaseWorkbenchStore(
    (s) => s.setTreeKeysExpanded,
  );
  const collapseAllTreeKeys = useDatabaseWorkbenchStore(
    (s) => s.collapseAllTreeKeys,
  );
  const setSchemaOverviewForSchema = useDatabaseWorkbenchStore(
    (s) => s.setSchemaOverviewForSchema,
  );
  const setTableDetailCached = useDatabaseWorkbenchStore(
    (s) => s.setTableDetailCached,
  );
  const setObjectsCached = useDatabaseWorkbenchStore((s) => s.setObjectsCached);
  const invalidateConnectionCache = useDatabaseWorkbenchStore(
    (s) => s.invalidateConnectionCache,
  );

  const [searchQuery, setSearchQuery] = useState("");
  const [loadingKeys, setLoadingKeys] = useState<Record<string, boolean>>({});
  const [errorKeys, setErrorKeys] = useState<Record<string, string>>({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const inFlightRef = useRef(new Set<string>());
  const autoExpandedRef = useRef(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);

  const expandedSet = useMemo(
    () => new Set(expandedTreeKeys),
    [expandedTreeKeys],
  );
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const setKeyLoading = useCallback((key: string, busy: boolean) => {
    setLoadingKeys((prev) => {
      if (Boolean(prev[key]) === busy) return prev;
      if (!busy) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: true };
    });
  }, []);

  const setKeyError = useCallback((key: string, message: string | null) => {
    setErrorKeys((prev) => {
      if (message === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  }, []);

  const ensureSchemaOverview = useCallback(
    async (
      conn: DatabaseConnectionSummary,
      schemaName?: string,
      force = false,
    ): Promise<DatabaseSchemaOverviewResponse | null> => {
      if (conn.engine === "redis") return null;
      const cacheKey = schemaCacheKey(conn.id, schemaName);
      const state = useDatabaseWorkbenchStore.getState();
      const cached =
        state.schemaOverviewCache[cacheKey] ??
        (!schemaName ? state.schemaByConnection[conn.id] : undefined);
      if (cached && !force) return cached;
      const flightKey = `schema:${cacheKey}`;
      if (inFlightRef.current.has(flightKey)) return cached ?? null;
      inFlightRef.current.add(flightKey);
      setKeyLoading(flightKey, true);
      setKeyError(flightKey, null);
      try {
        const overview = await databaseApi.inspectSchema(conn.id, {
          ...(schemaName ? { schema: schemaName } : {}),
        });
        setSchemaOverviewForSchema(conn.id, schemaName, overview);
        return overview;
      } catch (err) {
        setKeyError(
          flightKey,
          err instanceof Error ? err.message : "读取元数据失败",
        );
        return null;
      } finally {
        inFlightRef.current.delete(flightKey);
        setKeyLoading(flightKey, false);
      }
    },
    [setKeyError, setKeyLoading, setSchemaOverviewForSchema],
  );

  const ensureTableDetail = useCallback(
    async (
      conn: DatabaseConnectionSummary,
      schema: string,
      table: string,
      force = false,
    ) => {
      const cacheKey = tableDetailCacheKey(conn.id, schema, table);
      const cached =
        useDatabaseWorkbenchStore.getState().tableDetailCache[cacheKey];
      if (cached && !force) return cached;
      const flightKey = `detail:${cacheKey}`;
      if (inFlightRef.current.has(flightKey)) return cached ?? null;
      inFlightRef.current.add(flightKey);
      setKeyLoading(flightKey, true);
      setKeyError(flightKey, null);
      try {
        const detail = await databaseApi.inspectTableDetail(conn.id, {
          schema,
          table,
        });
        setTableDetailCached(conn.id, schema, table, detail);
        return detail;
      } catch (err) {
        setKeyError(
          flightKey,
          err instanceof Error ? err.message : "读取表详情失败",
        );
        return null;
      } finally {
        inFlightRef.current.delete(flightKey);
        setKeyLoading(flightKey, false);
      }
    },
    [setKeyError, setKeyLoading, setTableDetailCached],
  );

  const ensureObjects = useCallback(
    async (
      conn: DatabaseConnectionSummary,
      schema: string,
      kind: DatabaseObjectKind,
      force = false,
    ): Promise<DatabaseObjectSummary[] | null> => {
      const cacheKey = objectsCacheKey(conn.id, schema, kind);
      const cached =
        useDatabaseWorkbenchStore.getState().objectsCache[cacheKey];
      if (cached && !force) return cached;
      const flightKey = `obj:${cacheKey}`;
      if (inFlightRef.current.has(flightKey)) return cached ?? null;
      inFlightRef.current.add(flightKey);
      setKeyLoading(flightKey, true);
      setKeyError(flightKey, null);
      try {
        const res = await databaseApi.listObjects(conn.id, {
          ...(schema ? { schema } : {}),
          kind,
        });
        if (!Array.isArray(res?.objects)) throw new Error("读取对象失败");
        setObjectsCached(conn.id, schema, kind, res.objects);
        return res.objects;
      } catch (err) {
        setKeyError(
          flightKey,
          err instanceof Error ? err.message : "读取对象失败",
        );
        return null;
      } finally {
        inFlightRef.current.delete(flightKey);
        setKeyLoading(flightKey, false);
      }
    },
    [setKeyError, setKeyLoading, setObjectsCached],
  );

  // 读到概览的 schema 自动补齐扩展对象目录（索引 / 存储过程 / 函数 / 序列 / 触发器 / 数据类型）：
  // 目录数量随概览一起出现、一起刷新，不必点进目录才加载。
  useEffect(() => {
    const cached = useDatabaseWorkbenchStore.getState().objectsCache;
    for (const conn of connections) {
      if (conn.engine === "redis") continue;
      const isMysql = conn.engine === "mysql";
      const rootOverview =
        schemaOverviewCache[schemaCacheKey(conn.id, undefined)] ??
        schemaByConnection[conn.id];
      if (!rootOverview) continue;
      const schemas =
        rootOverview.schemas.length > 0
          ? rootOverview.schemas
          : rootOverview.currentSchema
            ? [rootOverview.currentSchema]
            : [];
      for (const schema of schemas) {
        const overview =
          schemaOverviewCache[schemaCacheKey(conn.id, schema)] ??
          (rootOverview.currentSchema === schema ? rootOverview : undefined);
        if (!overview) continue;
        for (const folder of EXTENDED_FOLDERS) {
          if (isMysql && folder.hideForMysql) continue;
          const cacheKey = objectsCacheKey(conn.id, schema, folder.kind);
          if (cached[cacheKey] !== undefined) continue;
          void ensureObjects(conn, schema, folder.kind);
        }
      }
    }
  }, [connections, ensureObjects, schemaByConnection, schemaOverviewCache]);

  // 首次加载连接后仅自动展开当前活动连接及其默认模式的「表」目录，其余连接保持折叠不预请求
  useEffect(() => {
    if (autoExpandedRef.current || connections.length === 0) return;
    if (expandedTreeKeys.length > 0) {
      autoExpandedRef.current = true;
      return;
    }
    const target =
      connections.find((c) => c.id === activeConnectionId) ?? connections[0];
    if (!target) return;
    autoExpandedRef.current = true;
    if (target.engine === "redis") {
      setTreeKeysExpanded([treeConnKey(target.id)], true);
      return;
    }
    setTreeKeysExpanded(
      [treeConnKey(target.id), treeSchemasGroupKey(target.id)],
      true,
    );
    void ensureSchemaOverview(target).then((overview) => {
      if (!overview) return;
      const curSchema = overview.currentSchema || overview.schemas[0] || "";
      if (!curSchema) return;
      const currentExpanded =
        useDatabaseWorkbenchStore.getState().expandedTreeKeys;
      if (!currentExpanded.includes(treeConnKey(target.id))) return;
      setTreeKeysExpanded(
        [
          treeSchemaKey(target.id, curSchema),
          treeFolderKey(target.id, curSchema, "tables"),
        ],
        true,
      );
    });
  }, [
    activeConnectionId,
    connections,
    ensureSchemaOverview,
    expandedTreeKeys.length,
    setTreeKeysExpanded,
  ]);

  // 关闭右键菜单
  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      setContextMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setContextMenu(null);
      }
    };
    const onClose = () => setContextMenu(null);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onClose);
    const scroller = treeScrollRef.current;
    scroller?.addEventListener("scroll", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onClose);
      scroller?.removeEventListener("scroll", onClose);
    };
  }, [contextMenu]);

  const openContextMenu = useCallback(
    (x: number, y: number, items: ContextMenuItem[]) => {
      const estWidth = 176;
      const estHeight = items.reduce(
        (acc, item) => acc + (item.type === "separator" ? 9 : 30),
        12,
      );
      const maxX =
        typeof window !== "undefined" ? window.innerWidth - estWidth - 8 : x;
      const maxY =
        typeof window !== "undefined" ? window.innerHeight - estHeight - 8 : y;
      setContextMenu({
        x: Math.max(8, Math.min(x, maxX)),
        y: Math.max(8, Math.min(y, maxY)),
        items,
      });
    },
    [],
  );

  const openMenuAtButton = (
    event: ReactMouseEvent<HTMLButtonElement>,
    items: ContextMenuItem[],
  ) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    openContextMenu(rect.left, rect.bottom + 2, items);
  };

  const handleToggleConnection = (conn: DatabaseConnectionSummary) => {
    const key = treeConnKey(conn.id);
    const willOpen = !expandedSet.has(key);
    if (!willOpen) {
      toggleTreeKey(key);
      return;
    }
    if (conn.engine === "redis") {
      setTreeKeysExpanded([key], true);
      return;
    }
    setTreeKeysExpanded([key, treeSchemasGroupKey(conn.id)], true);
    void ensureSchemaOverview(conn).then((overview) => {
      if (!overview) return;
      const curSchema = overview.currentSchema || overview.schemas[0] || "";
      if (!curSchema) return;
      const currentExpanded =
        useDatabaseWorkbenchStore.getState().expandedTreeKeys;
      if (!currentExpanded.includes(key)) return;
      const hasAnySchemaOpen = overview.schemas.some((s) =>
        currentExpanded.includes(treeSchemaKey(conn.id, s)),
      );
      if (!hasAnySchemaOpen) {
        setTreeKeysExpanded(
          [
            treeSchemaKey(conn.id, curSchema),
            treeFolderKey(conn.id, curSchema, "tables"),
          ],
          true,
        );
      }
    });
  };

  const handleToggleSchema = (
    conn: DatabaseConnectionSummary,
    schema: string,
  ) => {
    const key = treeSchemaKey(conn.id, schema);
    const willOpen = !expandedSet.has(key);
    toggleTreeKey(key);
    if (willOpen) {
      void ensureSchemaOverview(conn, schema);
    }
  };

  const handleToggleTable = (
    conn: DatabaseConnectionSummary,
    schema: string,
    table: string,
  ) => {
    const key = treeTableKey(conn.id, schema, table);
    const willOpen = !expandedSet.has(key);
    toggleTreeKey(key);
    if (willOpen) {
      void ensureTableDetail(conn, schema, table);
    }
  };

  const handleToggleObjectsFolder = (
    conn: DatabaseConnectionSummary,
    schema: string,
    kind: DatabaseObjectKind,
    key: string,
  ) => {
    const willOpen = !expandedSet.has(key);
    toggleTreeKey(key);
    if (willOpen) {
      void ensureObjects(conn, schema, kind);
    }
  };

  const handleRefreshConnection = (conn: DatabaseConnectionSummary) => {
    invalidateConnectionCache(conn.id);
    if (conn.engine !== "redis") {
      void ensureSchemaOverview(conn, undefined, true);
    }
  };

  const handleRefreshSchema = (
    conn: DatabaseConnectionSummary,
    schema: string,
  ) => {
    invalidateConnectionCache(conn.id, schema);
    void ensureSchemaOverview(conn, schema, true);
  };

  const getRootOverview = (
    connId: string,
  ): DatabaseSchemaOverviewResponse | undefined =>
    schemaOverviewCache[schemaCacheKey(connId, undefined)] ??
    schemaByConnection[connId];

  const getSchemaOverview = (
    connId: string,
    schema: string,
  ): DatabaseSchemaOverviewResponse | undefined =>
    schemaOverviewCache[schemaCacheKey(connId, schema)] ??
    (schemaByConnection[connId]?.currentSchema === schema
      ? schemaByConnection[connId]
      : undefined);

  const matchesText = (value: string | null | undefined): boolean =>
    Boolean(value && value.toLowerCase().includes(normalizedQuery));

  const copyName = (text: string) => {
    void navigator.clipboard?.writeText(text);
  };

  const buildConnectionMenu = (
    conn: DatabaseConnectionSummary,
    defaultSchema: string,
  ): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    if (conn.engine !== "redis") {
      items.push(
        {
          type: "item",
          label: "新建查询",
          icon: <Code2 className="size-3.5" />,
          onSelect: () => onNewQuery(conn),
        },
        {
          type: "item",
          label: "新建表",
          icon: <Plus className="size-3.5" />,
          onSelect: () => onCreateTable(conn, defaultSchema),
        },
        { type: "separator" },
      );
    }
    items.push(
      {
        type: "item",
        label: "刷新",
        icon: <RefreshCw className="size-3.5" />,
        onSelect: () => handleRefreshConnection(conn),
      },
      {
        type: "item",
        label: "测试连接",
        icon: <PlugZap className="size-3.5" />,
        onSelect: () => onTestConnection(conn),
      },
      {
        type: "item",
        label: "编辑连接",
        icon: <Edit3 className="size-3.5" />,
        onSelect: () => onEditConnection(conn),
      },
      { type: "separator" },
      {
        type: "item",
        label: "删除连接",
        icon: <Trash2 className="size-3.5" />,
        danger: true,
        onSelect: () => onDeleteConnection(conn),
      },
    );
    return items;
  };

  const buildTableMenu = (
    conn: DatabaseConnectionSummary,
    schema: string,
    item: DatabaseTableSummary,
  ): ContextMenuItem[] => {
    const isTable = item.kind === "table";
    const items: ContextMenuItem[] = [
      {
        type: "item",
        label: "查看数据",
        icon: <Table2 className="size-3.5" />,
        onSelect: () => onOpenTable(conn, schema, item.name, "table"),
      },
      {
        type: "item",
        label: isTable ? "编辑表结构" : "查看结构",
        icon: <Columns3 className="size-3.5" />,
        onSelect: () => onOpenTable(conn, schema, item.name, "schema"),
      },
    ];
    if (isTable) {
      items.push({
        type: "item",
        label: "重命名",
        icon: <Pencil className="size-3.5" />,
        onSelect: () => onRenameTable(conn, schema, item.name),
      });
    }
    items.push(
      { type: "separator" },
      ...(isTable
        ? [
            {
              type: "item" as const,
              label: "新建表",
              icon: <Plus className="size-3.5" />,
              onSelect: () => onCreateTable(conn, schema),
            },
          ]
        : []),
      {
        type: "item",
        label: "新建查询",
        icon: <Code2 className="size-3.5" />,
        onSelect: () =>
          onNewQuery(
            conn,
            buildSelectTopSql(conn, schema, item.name),
            item.name,
          ),
      },
      {
        type: "item",
        label: "复制名称",
        icon: <Copy className="size-3.5" />,
        onSelect: () => copyName(item.name),
      },
      { type: "separator" },
    );
    if (isTable) {
      items.push({
        type: "item",
        label: "清空表",
        icon: <Trash2 className="size-3.5" />,
        danger: true,
        onSelect: () => onTruncateTable(conn, schema, item.name),
      });
    }
    items.push({
      type: "item",
      label: isTable ? "删除表" : "删除视图",
      icon: <Trash2 className="size-3.5" />,
      danger: true,
      onSelect: () => onDropObject(conn, schema, item.name, item.kind),
    });
    return items;
  };

  const renderConnectionNode = (conn: DatabaseConnectionSummary) => {
    const connKey = treeConnKey(conn.id);
    const isActiveConn = conn.id === activeConnectionId;
    const envMeta = ENVIRONMENT_META[conn.environment];
    const engineMeta = DATABASE_ENGINE_META[conn.engine];
    const subtitle = connectionSubtitle(conn);
    const isMysql = conn.engine === "mysql";
    const isRedis = conn.engine === "redis";

    const rootOverview = isRedis ? undefined : getRootOverview(conn.id);
    const rootFlightKey = `schema:${schemaCacheKey(conn.id, undefined)}`;
    const rootLoading = Boolean(loadingKeys[rootFlightKey]);
    const rootError = errorKeys[rootFlightKey] ?? null;

    const currentSchema =
      rootOverview?.currentSchema ||
      conn.schema.trim() ||
      (isMysql ? conn.database.trim() : "") ||
      (conn.engine === "postgresql" || conn.engine === "kingbase"
        ? "public"
        : conn.username || "");

    const sortedSchemas = rootOverview
      ? sortSchemas(rootOverview.schemas, currentSchema)
      : currentSchema
        ? [currentSchema]
        : [];

    // 搜索匹配计算（仅过滤已加载节点，绝不触发网络请求）
    const connSelfMatch =
      !isSearching ||
      matchesText(conn.name) ||
      matchesText(subtitle) ||
      matchesText(engineMeta.shortLabel);

    const tablespacesKey = treeTablespacesKey(conn.id);
    const cachedTablespaces =
      objectsCache[objectsCacheKey(conn.id, "", "tablespace")];
    const matchedTablespaces =
      isSearching && cachedTablespaces
        ? cachedTablespaces.filter(
            (o) => matchesText(o.name) || matchesText(o.detail),
          )
        : (cachedTablespaces ?? []);
    const tablespaceHasMatch = isSearching && matchedTablespaces.length > 0;

    let anySchemaMatch = false;
    const schemaMatchInfo = new Map<
      string,
      {
        schemaSelf: boolean;
        tables: DatabaseTableSummary[];
        views: DatabaseTableSummary[];
        objectsByKind: Map<string, DatabaseObjectSummary[]>;
        hasDescendantMatch: boolean;
      }
    >();

    if (!isRedis) {
      for (const schema of sortedSchemas) {
        const ov = getSchemaOverview(conn.id, schema);
        const rawTables = (ov?.tables ?? []).filter(
          (t) => t.kind === "table" && (!t.schema || t.schema === schema),
        );
        const rawViews = (ov?.tables ?? []).filter(
          (t) => t.kind !== "table" && (!t.schema || t.schema === schema),
        );
        const schemaSelf = isSearching && matchesText(schema);
        const filteredTables = isSearching
          ? rawTables.filter((t) => {
              if (matchesText(t.name) || matchesText(t.comment)) return true;
              const det =
                tableDetailCache[tableDetailCacheKey(conn.id, schema, t.name)];
              return Boolean(det?.columns.some((c) => matchesText(c.name)));
            })
          : rawTables;
        const filteredViews = isSearching
          ? rawViews.filter(
              (v) => matchesText(v.name) || matchesText(v.comment),
            )
          : rawViews;
        const objectsByKind = new Map<string, DatabaseObjectSummary[]>();
        let anyObjMatch = false;
        for (const folder of EXTENDED_FOLDERS) {
          if (isMysql && folder.hideForMysql) continue;
          const loaded =
            objectsCache[objectsCacheKey(conn.id, schema, folder.kind)];
          if (!loaded) continue;
          if (isSearching) {
            const matched = loaded.filter(
              (o) =>
                matchesText(o.name) ||
                matchesText(o.tableName) ||
                matchesText(o.detail),
            );
            objectsByKind.set(folder.kind, matched);
            if (matched.length > 0) anyObjMatch = true;
          } else {
            objectsByKind.set(folder.kind, loaded);
          }
        }
        const hasDescendantMatch =
          isSearching &&
          (filteredTables.length > 0 ||
            filteredViews.length > 0 ||
            anyObjMatch);
        if (schemaSelf || hasDescendantMatch) anySchemaMatch = true;
        schemaMatchInfo.set(schema, {
          schemaSelf,
          tables: isSearching && !schemaSelf ? filteredTables : rawTables,
          views: isSearching && !schemaSelf ? filteredViews : rawViews,
          objectsByKind,
          hasDescendantMatch,
        });
      }
    }

    const matchedRedisDbs = isRedis
      ? REDIS_DBS.filter((db) => !isSearching || matchesText(`db${db}`))
      : [];
    const redisHasMatch = isRedis && isSearching && matchedRedisDbs.length > 0;

    const connHasDescendantMatch =
      anySchemaMatch || tablespaceHasMatch || redisHasMatch;
    if (isSearching && !connSelfMatch && !connHasDescendantMatch) {
      return null;
    }

    const connExpanded = expandedSet.has(connKey) || connHasDescendantMatch;
    const connMenu = buildConnectionMenu(conn, currentSchema);
    const schemasGroupKey = treeSchemasGroupKey(conn.id);
    const schemasGroupExpanded =
      expandedSet.has(schemasGroupKey) || anySchemaMatch;

    return (
      <div key={conn.id} data-testid={`db-tree-conn-${conn.id}`}>
        <div
          onContextMenu={(e) => {
            e.preventDefault();
            onSelectConnection(conn.id);
            openContextMenu(e.clientX, e.clientY, connMenu);
          }}
          onDoubleClick={() => handleToggleConnection(conn)}
          className={`group flex h-[28px] items-center gap-0.5 rounded-md pr-1 pl-0.5 text-xs select-none ${
            isActiveConn && !selectedTable
              ? "bg-accent text-foreground"
              : "text-foreground hover:bg-accent/60"
          }`}
        >
          <Button
            bare
            type="button"
            aria-label={
              connExpanded ? `折叠连接 ${conn.name}` : `展开连接 ${conn.name}`
            }
            data-testid={`db-tree-toggle-conn-${conn.id}`}
            onClick={(e) => {
              e.stopPropagation();
              handleToggleConnection(conn);
            }}
            className="inline-flex size-3.5 shrink-0 items-center justify-center rounded hover:bg-accent"
          >
            <TreeChevron expanded={connExpanded} loading={rootLoading} />
          </Button>
          <Button
            bare
            type="button"
            onClick={() => onSelectConnection(conn.id)}
            className="flex min-w-0 flex-1 items-center gap-1 text-left"
          >
            <span
              className={`size-1.5 shrink-0 rounded-full ${envMeta.dotClass}`}
              title={envMeta.label}
            />
            <span className="shrink-0 rounded border border-border/70 bg-background/80 px-1 text-[9px] leading-[15px] font-semibold text-muted-foreground">
              {engineMeta.shortLabel}
            </span>
            <span className="max-w-[70%] shrink-0 truncate font-medium">
              {conn.name}
            </span>
            <span
              className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground/75"
              title={subtitle}
            >
              {subtitle}
            </span>
          </Button>
          <Button
            bare
            type="button"
            aria-label={`连接 ${conn.name} 更多操作`}
            onClick={(e) => {
              onSelectConnection(conn.id);
              openMenuAtButton(e, connMenu);
            }}
            className="inline-flex h-5 w-0 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:w-5 group-hover:opacity-100 focus:w-5 focus:opacity-100"
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </div>

        {connExpanded ? (
          <div className="space-y-px">
            {isRedis ? (
              (isSearching && !connSelfMatch ? matchedRedisDbs : REDIS_DBS).map(
                (db) => {
                  const activeDb =
                    redisDbByConnection[conn.id] ?? conn.options.redisDb ?? 0;
                  const isSel = isActiveConn && activeDb === db;
                  return (
                    <Button
                      bare
                      key={db}
                      type="button"
                      onClick={() => onSelectRedisDb(conn, db)}
                      style={{ paddingLeft: 16 }}
                      className={`flex h-[26px] w-full items-center gap-1.5 rounded-md pr-2 text-left text-xs ${
                        isSel
                          ? "bg-primary/12 font-medium text-primary"
                          : "text-foreground hover:bg-accent/60"
                      }`}
                    >
                      <Database className="size-3 shrink-0 opacity-70" />
                      <span className="font-mono">db{db}</span>
                    </Button>
                  );
                },
              )
            ) : rootError && !rootOverview ? (
              <div className="my-1 mr-1 ml-6 rounded border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
                <div>{rootError}</div>
                <Button
                  bare
                  type="button"
                  onClick={() =>
                    void ensureSchemaOverview(conn, undefined, true)
                  }
                  className="mt-1 underline hover:opacity-80"
                >
                  重试
                </Button>
              </div>
            ) : rootLoading && !rootOverview ? (
              <div
                style={{ paddingLeft: 16 }}
                className="flex h-[26px] items-center gap-1.5 text-[11px] text-muted-foreground"
              >
                <Loader2 className="size-3 animate-spin" />
                读取元数据...
              </div>
            ) : (
              <>
                {/* 模式 / 数据库分组 */}
                <Button
                  bare
                  type="button"
                  onClick={() => toggleTreeKey(schemasGroupKey)}
                  style={{ paddingLeft: 10 }}
                  className="flex h-[26px] w-full items-center gap-1 rounded-md pr-2 text-left text-xs text-foreground hover:bg-accent/60"
                >
                  <TreeChevron expanded={schemasGroupExpanded} />
                  {schemasGroupExpanded ? (
                    <FolderOpen className="size-3.5 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
                  ) : (
                    <Folder className="size-3.5 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
                  )}
                  <span className="truncate">
                    {isMysql ? "数据库" : "模式"}
                  </span>
                  {rootOverview ? (
                    <span className="text-[10px] text-muted-foreground">
                      ({sortedSchemas.length})
                    </span>
                  ) : null}
                </Button>

                {schemasGroupExpanded ? (
                  <div className="space-y-px">
                    {sortedSchemas.map((schema) => {
                      const info = schemaMatchInfo.get(schema);
                      if (
                        isSearching &&
                        !connSelfMatch &&
                        !info?.schemaSelf &&
                        !info?.hasDescendantMatch
                      ) {
                        return null;
                      }
                      const sKey = treeSchemaKey(conn.id, schema);
                      const sExpanded =
                        expandedSet.has(sKey) ||
                        Boolean(info?.hasDescendantMatch);
                      const sFlightKey = `schema:${schemaCacheKey(conn.id, schema)}`;
                      const sLoading = Boolean(loadingKeys[sFlightKey]);
                      const sError = errorKeys[sFlightKey] ?? null;
                      const sOverview = getSchemaOverview(conn.id, schema);
                      const tables = info?.tables ?? [];
                      const views = info?.views ?? [];
                      const isCurrent = schema === currentSchema;
                      const isSys = isSystemSchema(schema);

                      const tablesFolderKey = treeFolderKey(
                        conn.id,
                        schema,
                        "tables",
                      );
                      const viewsFolderKey = treeFolderKey(
                        conn.id,
                        schema,
                        "views",
                      );
                      const tablesExpanded =
                        expandedSet.has(tablesFolderKey) ||
                        (isSearching && !info?.schemaSelf && tables.length > 0);
                      const viewsExpanded =
                        expandedSet.has(viewsFolderKey) ||
                        (isSearching && !info?.schemaSelf && views.length > 0);

                      const schemaMenu: ContextMenuItem[] = [
                        {
                          type: "item",
                          label: "新建表",
                          icon: <Plus className="size-3.5" />,
                          onSelect: () => onCreateTable(conn, schema),
                        },
                        {
                          type: "item",
                          label: "新建查询",
                          icon: <Code2 className="size-3.5" />,
                          onSelect: () => onNewQuery(conn),
                        },
                        { type: "separator" },
                        {
                          type: "item",
                          label: "刷新",
                          icon: <RefreshCw className="size-3.5" />,
                          onSelect: () => handleRefreshSchema(conn, schema),
                        },
                        {
                          type: "item",
                          label: "复制名称",
                          icon: <Copy className="size-3.5" />,
                          onSelect: () => copyName(schema),
                        },
                      ];

                      return (
                        <div key={schema}>
                          <div
                            onContextMenu={(e) => {
                              e.preventDefault();
                              openContextMenu(e.clientX, e.clientY, schemaMenu);
                            }}
                            style={{ paddingLeft: 18 }}
                            className="group flex h-[26px] items-center gap-1 rounded-md pr-1 text-xs hover:bg-accent/60"
                          >
                            <Button
                              bare
                              type="button"
                              onClick={() => handleToggleSchema(conn, schema)}
                              className="flex min-w-0 flex-1 items-center gap-1 text-left"
                            >
                              <TreeChevron
                                expanded={sExpanded}
                                loading={sLoading}
                              />
                              <Database
                                className={`size-3 shrink-0 ${
                                  isCurrent
                                    ? "text-primary"
                                    : isSys
                                      ? "text-muted-foreground/50"
                                      : "text-muted-foreground"
                                }`}
                              />
                              <span
                                className={`truncate font-mono ${
                                  isCurrent
                                    ? "font-semibold text-foreground"
                                    : isSys
                                      ? "text-muted-foreground"
                                      : "text-foreground"
                                }`}
                              >
                                {schema}
                              </span>
                            </Button>
                            <Button
                              bare
                              type="button"
                              aria-label={`模式 ${schema} 更多操作`}
                              onClick={(e) => openMenuAtButton(e, schemaMenu)}
                              className="inline-flex h-5 w-0 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:w-5 group-hover:opacity-100 focus:w-5 focus:opacity-100"
                            >
                              <MoreHorizontal className="size-3" />
                            </Button>
                          </div>

                          {sExpanded ? (
                            <div className="space-y-px">
                              {sError && !sOverview ? (
                                <div className="my-0.5 mr-1 ml-11 rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                                  {sError}
                                </div>
                              ) : null}

                              {/* 表目录 */}
                              <div
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  openContextMenu(e.clientX, e.clientY, [
                                    {
                                      type: "item",
                                      label: "新建表",
                                      icon: <Plus className="size-3.5" />,
                                      onSelect: () =>
                                        onCreateTable(conn, schema),
                                    },
                                    {
                                      type: "item",
                                      label: "刷新",
                                      icon: <RefreshCw className="size-3.5" />,
                                      onSelect: () =>
                                        handleRefreshSchema(conn, schema),
                                    },
                                  ]);
                                }}
                                style={{ paddingLeft: 26 }}
                                className="group flex h-[25px] items-center gap-1 rounded-md pr-1 text-xs hover:bg-accent/60"
                              >
                                <Button
                                  bare
                                  type="button"
                                  onClick={() => {
                                    const opening =
                                      !expandedSet.has(tablesFolderKey);
                                    toggleTreeKey(tablesFolderKey);
                                    if (opening) {
                                      void ensureSchemaOverview(conn, schema);
                                    }
                                  }}
                                  className="flex min-w-0 flex-1 items-center gap-1 text-left"
                                >
                                  <TreeChevron
                                    expanded={tablesExpanded}
                                    loading={sLoading && !sOverview}
                                  />
                                  <Table2 className="size-3 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
                                  <span className="truncate">表</span>
                                  {sOverview ? (
                                    <span className="text-[10px] text-muted-foreground">
                                      ({tables.length})
                                    </span>
                                  ) : null}
                                </Button>
                                <Button
                                  bare
                                  type="button"
                                  title="新建表"
                                  aria-label={`在 ${schema} 中新建表`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onCreateTable(conn, schema);
                                  }}
                                  className="inline-flex h-5 w-0 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:w-5 group-hover:opacity-100 focus:w-5 focus:opacity-100"
                                >
                                  <Plus className="size-3" />
                                </Button>
                              </div>

                              {tablesExpanded ? (
                                <div className="space-y-px">
                                  {tables.length === 0 ? (
                                    <div
                                      style={{ paddingLeft: 46 }}
                                      className="py-1 text-[11px] text-muted-foreground/75"
                                    >
                                      {sLoading ? "加载中..." : "空"}
                                    </div>
                                  ) : (
                                    tables.map((t) => {
                                      const tKey = treeTableKey(
                                        conn.id,
                                        schema,
                                        t.name,
                                      );
                                      const tFlight = `detail:${tableDetailCacheKey(conn.id, schema, t.name)}`;
                                      const tLoading = Boolean(
                                        loadingKeys[tFlight],
                                      );
                                      const tDetail =
                                        tableDetailCache[
                                          tableDetailCacheKey(
                                            conn.id,
                                            schema,
                                            t.name,
                                          )
                                        ];
                                      const matchedCols =
                                        isSearching && tDetail
                                          ? tDetail.columns.filter((c) =>
                                              matchesText(c.name),
                                            )
                                          : [];
                                      const tExpanded =
                                        expandedSet.has(tKey) ||
                                        (isSearching &&
                                          !matchesText(t.name) &&
                                          matchedCols.length > 0);
                                      const isSel =
                                        isActiveConn &&
                                        selectedTable?.schema === schema &&
                                        selectedTable?.table === t.name;
                                      const tMenu = buildTableMenu(
                                        conn,
                                        schema,
                                        t,
                                      );

                                      const colsSubKey = treeTableSubKey(
                                        conn.id,
                                        schema,
                                        t.name,
                                        "columns",
                                      );
                                      const idxsSubKey = treeTableSubKey(
                                        conn.id,
                                        schema,
                                        t.name,
                                        "indexes",
                                      );
                                      const fksSubKey = treeTableSubKey(
                                        conn.id,
                                        schema,
                                        t.name,
                                        "fks",
                                      );
                                      const colsExpanded =
                                        expandedSet.has(colsSubKey) ||
                                        (isSearching &&
                                          !matchesText(t.name) &&
                                          matchedCols.length > 0);

                                      return (
                                        <div key={t.name}>
                                          <div
                                            onContextMenu={(e) => {
                                              e.preventDefault();
                                              openContextMenu(
                                                e.clientX,
                                                e.clientY,
                                                tMenu,
                                              );
                                            }}
                                            style={{ paddingLeft: 32 }}
                                            className={`group flex h-[25px] items-center gap-0.5 rounded-md pr-1 text-xs ${
                                              isSel
                                                ? "bg-primary/12 font-medium text-primary"
                                                : "text-foreground hover:bg-accent/60"
                                            }`}
                                          >
                                            <Button
                                              bare
                                              type="button"
                                              aria-label={
                                                tExpanded
                                                  ? `折叠表 ${t.name}`
                                                  : `展开表 ${t.name}`
                                              }
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleToggleTable(
                                                  conn,
                                                  schema,
                                                  t.name,
                                                );
                                              }}
                                              className="inline-flex size-3.5 shrink-0 items-center justify-center rounded hover:bg-accent"
                                            >
                                              <TreeChevron
                                                expanded={tExpanded}
                                                loading={tLoading}
                                              />
                                            </Button>
                                            <Button
                                              bare
                                              type="button"
                                              onClick={() =>
                                                onOpenTable(
                                                  conn,
                                                  schema,
                                                  t.name,
                                                  "table",
                                                )
                                              }
                                              title={
                                                t.comment
                                                  ? `${t.name} · ${t.comment}`
                                                  : t.name
                                              }
                                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                            >
                                              <Table2 className="size-3 shrink-0 opacity-70" />
                                              <span className="truncate font-mono">
                                                {t.name}
                                              </span>
                                            </Button>
                                            <Button
                                              bare
                                              type="button"
                                              aria-label={`表 ${t.name} 更多操作`}
                                              onClick={(e) =>
                                                openMenuAtButton(e, tMenu)
                                              }
                                              className="inline-flex h-5 w-0 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:w-5 group-hover:opacity-100 focus:w-5 focus:opacity-100"
                                            >
                                              <MoreHorizontal className="size-3" />
                                            </Button>
                                          </div>

                                          {tExpanded && tDetail ? (
                                            <div className="space-y-px">
                                              {/* 列 */}
                                              <Button
                                                bare
                                                type="button"
                                                onClick={() =>
                                                  toggleTreeKey(colsSubKey)
                                                }
                                                style={{ paddingLeft: 40 }}
                                                className="flex h-[24px] w-full items-center gap-1 rounded-md pr-2 text-left text-[11px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                                              >
                                                <TreeChevron
                                                  expanded={colsExpanded}
                                                />
                                                <Columns3 className="size-3 shrink-0" />
                                                <span>列</span>
                                                <span className="text-[10px]">
                                                  ({tDetail.columns.length})
                                                </span>
                                              </Button>
                                              {colsExpanded
                                                ? (isSearching &&
                                                  !matchesText(t.name) &&
                                                  matchedCols.length > 0
                                                    ? matchedCols
                                                    : tDetail.columns
                                                  ).map((col) => (
                                                    <div
                                                      key={col.name}
                                                      style={{
                                                        paddingLeft: 50,
                                                      }}
                                                      title={`${col.name} ${col.dataType}${col.comment ? ` · ${col.comment}` : ""}`}
                                                      className="flex h-[23px] items-center gap-1.5 rounded-md pr-2 text-[11px] text-foreground/90 hover:bg-accent/40"
                                                    >
                                                      {col.isPrimaryKey ? (
                                                        <KeyRound className="size-2.5 shrink-0 text-amber-600 dark:text-amber-400" />
                                                      ) : (
                                                        <span className="size-2.5 shrink-0" />
                                                      )}
                                                      <span className="truncate font-mono">
                                                        {col.name}
                                                      </span>
                                                      <span className="ml-auto shrink-0 truncate font-mono text-[10px] text-muted-foreground/80">
                                                        {col.dataType}
                                                      </span>
                                                    </div>
                                                  ))
                                                : null}

                                              {/* 索引 */}
                                              <Button
                                                bare
                                                type="button"
                                                onClick={() =>
                                                  toggleTreeKey(idxsSubKey)
                                                }
                                                style={{ paddingLeft: 40 }}
                                                className="flex h-[24px] w-full items-center gap-1 rounded-md pr-2 text-left text-[11px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                                              >
                                                <TreeChevron
                                                  expanded={expandedSet.has(
                                                    idxsSubKey,
                                                  )}
                                                />
                                                <ListTree className="size-3 shrink-0" />
                                                <span>索引</span>
                                                <span className="text-[10px]">
                                                  ({tDetail.indexes.length})
                                                </span>
                                              </Button>
                                              {expandedSet.has(idxsSubKey)
                                                ? tDetail.indexes.map((idx) => (
                                                    <div
                                                      key={idx.name}
                                                      style={{
                                                        paddingLeft: 50,
                                                      }}
                                                      title={`${idx.name} (${idx.columns.join(", ")})`}
                                                      className="flex h-[23px] items-center gap-1.5 rounded-md pr-2 text-[11px] text-foreground/90 hover:bg-accent/40"
                                                    >
                                                      <span className="truncate font-mono">
                                                        {idx.name}
                                                      </span>
                                                      <span className="ml-auto shrink-0 truncate font-mono text-[10px] text-muted-foreground/80">
                                                        {idx.columns.join(", ")}
                                                      </span>
                                                    </div>
                                                  ))
                                                : null}

                                              {/* 外键 */}
                                              <Button
                                                bare
                                                type="button"
                                                onClick={() =>
                                                  toggleTreeKey(fksSubKey)
                                                }
                                                style={{ paddingLeft: 40 }}
                                                className="flex h-[24px] w-full items-center gap-1 rounded-md pr-2 text-left text-[11px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                                              >
                                                <TreeChevron
                                                  expanded={expandedSet.has(
                                                    fksSubKey,
                                                  )}
                                                />
                                                <Link2 className="size-3 shrink-0" />
                                                <span>外键</span>
                                                <span className="text-[10px]">
                                                  ({tDetail.foreignKeys.length})
                                                </span>
                                              </Button>
                                              {expandedSet.has(fksSubKey)
                                                ? tDetail.foreignKeys.map(
                                                    (fk) => (
                                                      <div
                                                        key={fk.name}
                                                        style={{
                                                          paddingLeft: 50,
                                                        }}
                                                        title={`${fk.name} -> ${fk.referencedTable}(${fk.referencedColumns.join(", ")})`}
                                                        className="flex h-[23px] items-center gap-1.5 rounded-md pr-2 text-[11px] text-foreground/90 hover:bg-accent/40"
                                                      >
                                                        <span className="truncate font-mono">
                                                          {fk.name}
                                                        </span>
                                                        <span className="ml-auto shrink-0 truncate font-mono text-[10px] text-muted-foreground/80">
                                                          → {fk.referencedTable}
                                                        </span>
                                                      </div>
                                                    ),
                                                  )
                                                : null}
                                            </div>
                                          ) : null}
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              ) : null}

                              {/* 视图目录 */}
                              <Button
                                bare
                                type="button"
                                onClick={() => {
                                  const opening =
                                    !expandedSet.has(viewsFolderKey);
                                  toggleTreeKey(viewsFolderKey);
                                  if (opening) {
                                    void ensureSchemaOverview(conn, schema);
                                  }
                                }}
                                style={{ paddingLeft: 26 }}
                                className="flex h-[25px] w-full items-center gap-1 rounded-md pr-2 text-left text-xs hover:bg-accent/60"
                              >
                                <TreeChevron expanded={viewsExpanded} />
                                <Eye className="size-3 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
                                <span className="truncate">视图</span>
                                {sOverview ? (
                                  <span className="text-[10px] text-muted-foreground">
                                    ({views.length})
                                  </span>
                                ) : null}
                              </Button>

                              {viewsExpanded ? (
                                <div className="space-y-px">
                                  {views.length === 0 ? (
                                    <div
                                      style={{ paddingLeft: 46 }}
                                      className="py-1 text-[11px] text-muted-foreground/75"
                                    >
                                      空
                                    </div>
                                  ) : (
                                    views.map((v) => {
                                      const isSel =
                                        isActiveConn &&
                                        selectedTable?.schema === schema &&
                                        selectedTable?.table === v.name;
                                      const vMenu = buildTableMenu(
                                        conn,
                                        schema,
                                        v,
                                      );
                                      return (
                                        <div
                                          key={v.name}
                                          onContextMenu={(e) => {
                                            e.preventDefault();
                                            openContextMenu(
                                              e.clientX,
                                              e.clientY,
                                              vMenu,
                                            );
                                          }}
                                          style={{ paddingLeft: 38 }}
                                          className={`group flex h-[25px] items-center gap-1 rounded-md pr-1 text-xs ${
                                            isSel
                                              ? "bg-primary/12 font-medium text-primary"
                                              : "text-foreground hover:bg-accent/60"
                                          }`}
                                        >
                                          <Button
                                            bare
                                            type="button"
                                            onClick={() =>
                                              onOpenTable(
                                                conn,
                                                schema,
                                                v.name,
                                                "table",
                                              )
                                            }
                                            title={v.name}
                                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                          >
                                            <Eye className="size-3 shrink-0 opacity-70" />
                                            <span className="truncate font-mono">
                                              {v.name}
                                            </span>
                                          </Button>
                                          <Button
                                            bare
                                            type="button"
                                            aria-label={`视图 ${v.name} 更多操作`}
                                            onClick={(e) =>
                                              openMenuAtButton(e, vMenu)
                                            }
                                            className="inline-flex h-5 w-0 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:w-5 group-hover:opacity-100 focus:w-5 focus:opacity-100"
                                          >
                                            <MoreHorizontal className="size-3" />
                                          </Button>
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              ) : null}

                              {/* 扩展对象目录（按需懒加载） */}
                              {EXTENDED_FOLDERS.map((folder) => {
                                if (isMysql && folder.hideForMysql) return null;
                                const fKey = treeFolderKey(
                                  conn.id,
                                  schema,
                                  folder.kind,
                                );
                                const oCacheKey = objectsCacheKey(
                                  conn.id,
                                  schema,
                                  folder.kind,
                                );
                                const fFlight = `obj:${oCacheKey}`;
                                const fLoading = Boolean(loadingKeys[fFlight]);
                                const fError = errorKeys[fFlight] ?? null;
                                const loadedRaw = objectsCache[oCacheKey];
                                const items =
                                  info?.objectsByKind.get(folder.kind) ??
                                  loadedRaw ??
                                  [];
                                const fExpanded =
                                  expandedSet.has(fKey) ||
                                  (isSearching &&
                                    !info?.schemaSelf &&
                                    (info?.objectsByKind.get(folder.kind)
                                      ?.length ?? 0) > 0);
                                const Icon = folder.icon;

                                return (
                                  <div key={folder.kind}>
                                    <Button
                                      bare
                                      type="button"
                                      onContextMenu={(e) => {
                                        e.preventDefault();
                                        openContextMenu(e.clientX, e.clientY, [
                                          {
                                            type: "item",
                                            label: "刷新",
                                            icon: (
                                              <RefreshCw className="size-3.5" />
                                            ),
                                            onSelect: () => {
                                              setTreeKeysExpanded([fKey], true);
                                              void ensureObjects(
                                                conn,
                                                schema,
                                                folder.kind,
                                                true,
                                              );
                                            },
                                          },
                                        ]);
                                      }}
                                      onClick={() =>
                                        handleToggleObjectsFolder(
                                          conn,
                                          schema,
                                          folder.kind,
                                          fKey,
                                        )
                                      }
                                      style={{ paddingLeft: 26 }}
                                      className="flex h-[25px] w-full items-center gap-1 rounded-md pr-2 text-left text-xs hover:bg-accent/60"
                                    >
                                      <TreeChevron
                                        expanded={fExpanded}
                                        loading={fLoading}
                                      />
                                      <Icon className="size-3 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
                                      <span className="truncate">
                                        {folder.label}
                                      </span>
                                      {loadedRaw !== undefined ? (
                                        <span className="text-[10px] text-muted-foreground">
                                          ({items.length})
                                        </span>
                                      ) : null}
                                    </Button>
                                    {fExpanded ? (
                                      <div className="space-y-px">
                                        {fError ? (
                                          <div className="my-0.5 mr-1 ml-14 rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                                            {fError}
                                          </div>
                                        ) : fLoading &&
                                          loadedRaw === undefined ? (
                                          <div
                                            style={{ paddingLeft: 46 }}
                                            className="py-1 text-[11px] text-muted-foreground/75"
                                          >
                                            加载中...
                                          </div>
                                        ) : items.length === 0 ? (
                                          <div
                                            style={{ paddingLeft: 46 }}
                                            className="py-1 text-[11px] text-muted-foreground/75"
                                          >
                                            空
                                          </div>
                                        ) : (
                                          items.map((obj, idx) => {
                                            const isSelectedObject =
                                              activeConnectionId === conn.id &&
                                              selectedObject?.schema ===
                                                schema &&
                                              selectedObject.kind ===
                                                folder.kind &&
                                              selectedObject.name ===
                                                obj.name &&
                                              (selectedObject.tableName ??
                                                null) ===
                                                (obj.tableName ?? null);
                                            const objectMenu: ContextMenuItem[] =
                                              [
                                                {
                                                  type: "item",
                                                  label: "编辑",
                                                  icon: (
                                                    <Pencil className="size-3.5" />
                                                  ),
                                                  onSelect: () =>
                                                    onOpenObject(
                                                      conn,
                                                      schema,
                                                      obj,
                                                      "edit",
                                                    ),
                                                },
                                                {
                                                  type: "item",
                                                  label: "查看定义",
                                                  icon: (
                                                    <FileCode2 className="size-3.5" />
                                                  ),
                                                  onSelect: () =>
                                                    onOpenObject(
                                                      conn,
                                                      schema,
                                                      obj,
                                                    ),
                                                },
                                                {
                                                  type: "item",
                                                  label: "复制名称",
                                                  icon: (
                                                    <Copy className="size-3.5" />
                                                  ),
                                                  onSelect: () =>
                                                    copyName(obj.name),
                                                },
                                                {
                                                  type: "item",
                                                  label: "新建查询",
                                                  icon: (
                                                    <Code2 className="size-3.5" />
                                                  ),
                                                  onSelect: () =>
                                                    onNewQuery(
                                                      conn,
                                                      `-- ${obj.name}`,
                                                      obj.name,
                                                    ),
                                                },
                                                { type: "separator" },
                                                {
                                                  type: "item",
                                                  label: `删除${folder.label}`,
                                                  icon: (
                                                    <Trash2 className="size-3.5" />
                                                  ),
                                                  danger: true,
                                                  onSelect: () =>
                                                    onDropObject(
                                                      conn,
                                                      schema,
                                                      obj.name,
                                                      folder.kind,
                                                      obj.tableName,
                                                    ),
                                                },
                                              ];
                                            return (
                                              <div
                                                key={`${obj.name}-${obj.tableName ?? ""}-${obj.detail ?? ""}-${idx}`}
                                                onContextMenu={(e) => {
                                                  e.preventDefault();
                                                  openContextMenu(
                                                    e.clientX,
                                                    e.clientY,
                                                    objectMenu,
                                                  );
                                                }}
                                                style={{ paddingLeft: 38 }}
                                                title={[
                                                  obj.name,
                                                  obj.tableName
                                                    ? `表: ${obj.tableName}`
                                                    : null,
                                                  obj.detail,
                                                ]
                                                  .filter(Boolean)
                                                  .join(" · ")}
                                                className={`group flex h-[24px] items-center gap-1.5 rounded-md pr-1 text-[11px] ${
                                                  isSelectedObject
                                                    ? "bg-primary/15 font-medium text-primary ring-1 ring-primary/30 ring-inset"
                                                    : "text-foreground/90 hover:bg-accent/50"
                                                }`}
                                              >
                                                <Button
                                                  bare
                                                  type="button"
                                                  aria-current={
                                                    isSelectedObject
                                                      ? "true"
                                                      : undefined
                                                  }
                                                  onClick={() =>
                                                    onOpenObject(
                                                      conn,
                                                      schema,
                                                      obj,
                                                    )
                                                  }
                                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                                >
                                                  <Icon className="size-3 shrink-0 opacity-70" />
                                                  <span className="truncate font-mono">
                                                    {obj.name}
                                                  </span>
                                                  {obj.tableName ? (
                                                    <span className="ml-auto shrink-0 truncate text-[10px] text-muted-foreground/80">
                                                      {obj.tableName}
                                                    </span>
                                                  ) : obj.detail ? (
                                                    <span className="ml-auto shrink-0 max-w-[90px] truncate font-mono text-[10px] text-muted-foreground/75">
                                                      {obj.detail}
                                                    </span>
                                                  ) : null}
                                                </Button>
                                                <Button
                                                  bare
                                                  type="button"
                                                  aria-label={`${folder.label} ${obj.name} 更多操作`}
                                                  onClick={(e) =>
                                                    openMenuAtButton(
                                                      e,
                                                      objectMenu,
                                                    )
                                                  }
                                                  className="inline-flex h-5 w-0 shrink-0 items-center justify-center overflow-hidden rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:w-5 group-hover:opacity-100 focus:w-5 focus:opacity-100"
                                                >
                                                  <MoreHorizontal className="size-3" />
                                                </Button>
                                              </div>
                                            );
                                          })
                                        )}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {/* 表空间（连接根级） */}
                {(() => {
                  const tsCacheKey = objectsCacheKey(conn.id, "", "tablespace");
                  const tsFlight = `obj:${tsCacheKey}`;
                  const tsLoading = Boolean(loadingKeys[tsFlight]);
                  const tsExpanded =
                    expandedSet.has(tablespacesKey) || tablespaceHasMatch;
                  return (
                    <div>
                      <Button
                        bare
                        type="button"
                        onClick={() =>
                          handleToggleObjectsFolder(
                            conn,
                            "",
                            "tablespace",
                            tablespacesKey,
                          )
                        }
                        style={{ paddingLeft: 10 }}
                        className="flex h-[26px] w-full items-center gap-1 rounded-md pr-2 text-left text-xs text-foreground hover:bg-accent/60"
                      >
                        <TreeChevron
                          expanded={tsExpanded}
                          loading={tsLoading}
                        />
                        <HardDrive className="size-3 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
                        <span className="truncate">表空间</span>
                        {cachedTablespaces !== undefined ? (
                          <span className="text-[10px] text-muted-foreground">
                            ({matchedTablespaces.length})
                          </span>
                        ) : null}
                      </Button>
                      {tsExpanded ? (
                        <div className="space-y-px">
                          {tsLoading && cachedTablespaces === undefined ? (
                            <div
                              style={{ paddingLeft: 32 }}
                              className="py-1 text-[11px] text-muted-foreground/75"
                            >
                              加载中...
                            </div>
                          ) : matchedTablespaces.length === 0 ? (
                            <div
                              style={{ paddingLeft: 32 }}
                              className="py-1 text-[11px] text-muted-foreground/75"
                            >
                              空
                            </div>
                          ) : (
                            matchedTablespaces.map((ts) => (
                              <div
                                key={ts.name}
                                style={{ paddingLeft: 24 }}
                                title={
                                  ts.detail
                                    ? `${ts.name} · ${ts.detail}`
                                    : ts.name
                                }
                                className="flex h-[24px] items-center gap-1.5 rounded-md pr-2 text-[11px] text-foreground/90 hover:bg-accent/50"
                              >
                                <span className="truncate font-mono">
                                  {ts.name}
                                </span>
                                {ts.detail ? (
                                  <span className="ml-auto shrink-0 truncate text-[10px] text-muted-foreground/75">
                                    {ts.detail}
                                  </span>
                                ) : null}
                              </div>
                            ))
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const renderedConnections = connections
    .map(renderConnectionNode)
    .filter((node) => node !== null);

  return (
    <div
      data-testid="database-object-tree"
      className="flex h-full min-h-0 flex-col bg-muted/20 text-xs"
    >
      {/* 顶栏（与左侧主标题、导航标签共享 12px 左对齐线，与右侧工具栏保持 40px 齐平） */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-border/60 pr-1.5 pl-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-foreground">连接</span>
          {connections.length > 0 ? (
            <span className="text-[11px] text-muted-foreground">
              {connections.length}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            bare
            type="button"
            data-testid="db-new-connection-btn"
            title="新建连接"
            aria-label="新建连接"
            onClick={onNewConnection}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            bare
            type="button"
            title="全部折叠"
            aria-label="全部折叠"
            onClick={collapseAllTreeKeys}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronsDownUp className="size-3.5" />
          </Button>
          <Button
            bare
            type="button"
            title="刷新全部"
            aria-label="刷新全部"
            onClick={() => {
              for (const conn of connections) {
                invalidateConnectionCache(conn.id);
              }
              onRefreshAll();
              for (const conn of connections) {
                if (
                  conn.engine !== "redis" &&
                  expandedSet.has(treeConnKey(conn.id))
                ) {
                  void ensureSchemaOverview(conn, undefined, true);
                }
              }
            }}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RefreshCw
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
            />
          </Button>
          {onCollapseSidebar ? (
            <Button
              bare
              type="button"
              data-testid="db-sidebar-collapse-btn"
              title="收起侧栏"
              aria-label="收起侧栏"
              onClick={onCollapseSidebar}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <PanelLeftClose className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* 单一搜索栏（h-10 与右侧子工具栏底线 0px 齐平，跨所有已加载连接过滤） */}
      <div className="flex h-10 shrink-0 items-center border-b border-border/60 px-1.5">
        <div className="relative w-full">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索连接、表或对象..."
            aria-label="搜索连接、表或对象"
            className="h-7 w-full rounded-md border border-border/80 bg-background pr-6 pl-6.5 text-xs outline-none focus:border-foreground/40"
          />
          {searchQuery ? (
            <Button
              bare
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearchQuery("")}
              className="absolute top-1/2 right-1.5 inline-flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* 统一对象树滚动区 */}
      <div
        ref={treeScrollRef}
        className="min-h-0 flex-1 space-y-px overflow-y-auto py-1 pr-0 pl-1 [scrollbar-gutter:stable]"
      >
        {loading && connections.length === 0 ? (
          <div className="flex items-center justify-center gap-1.5 py-6 text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            加载中...
          </div>
        ) : error && connections.length === 0 ? (
          <div className="p-2 text-destructive">{error}</div>
        ) : connections.length === 0 ? (
          <div className="px-3 py-8 text-center text-muted-foreground">
            暂无连接 · 点上方「+」新建
          </div>
        ) : renderedConnections.length === 0 ? (
          <div className="px-3 py-6 text-center text-muted-foreground">
            没有匹配的连接或对象
          </div>
        ) : (
          renderedConnections
        )}
      </div>

      {/* 统一右键 / 更多操作菜单（Portal） */}
      {contextMenu ? (
        <DatabaseDialogPortal>
          <div
            ref={menuRef}
            role="menu"
            data-testid="database-tree-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="fixed z-[130] min-w-[164px] rounded-lg border border-border/80 bg-popover p-1 text-xs text-popover-foreground shadow-lg"
          >
            {contextMenu.items.map((item, idx) =>
              item.type === "separator" ? (
                <div key={`sep-${idx}`} className="my-1 h-px bg-border/70" />
              ) : (
                <button
                  key={`${item.label}-${idx}`}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    item.onSelect();
                  }}
                  className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left transition-colors ${
                    item.danger
                      ? "text-destructive hover:bg-destructive/10"
                      : "text-foreground hover:bg-accent"
                  }`}
                >
                  {item.icon ? (
                    <span className="shrink-0 opacity-80">{item.icon}</span>
                  ) : null}
                  <span>{item.label}</span>
                </button>
              ),
            )}
          </div>
        </DatabaseDialogPortal>
      ) : null}
    </div>
  );
}
