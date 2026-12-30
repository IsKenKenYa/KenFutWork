"use client";

import type {
  DatabaseColumnInfo,
  DatabaseQueryExecuteResponse,
  DatabaseStagedRowChange,
  DatabaseTableFilter,
} from "@kenfutwork/shared";
import { OptionSelect } from "@kenfutwork/ui";
import {
  type ColumnDef,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  Eraser,
  Eye,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
import {
  DatabaseDialogPortal,
  type ToolbarOverflowItem,
  ToolbarOverflowMenu,
  useElementWidth,
} from "./DatabaseActionDialog";
import { databaseApi } from "./database-api";
import { getDatabaseCategoryLabel } from "./PolicyAndAuditPanel";

export interface DataGridPanelProps {
  mode: "query" | "table";
  connectionId?: string;
  schema?: string;
  table?: string;
  /** 表结构元数据（用于识别主键以支持暂存编辑）。 */
  tableColumns?: readonly DatabaseColumnInfo[];
  /** query 模式下直接展示的结果集。 */
  queryResult?: DatabaseQueryExecuteResponse | null;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

function formatCellValue(val: unknown): { text: string; isNull: boolean } {
  if (val === null || val === undefined) {
    return { text: "NULL", isNull: true };
  }
  if (typeof val === "object") {
    try {
      return { text: JSON.stringify(val), isNull: false };
    } catch {
      return { text: String(val), isNull: false };
    }
  }
  return { text: String(val), isNull: false };
}

function parseInputCellValue(raw: string): unknown {
  if (raw === "NULL" || raw === "null") return null;
  return raw;
}

function escapeCsvField(val: unknown): string {
  if (val === null || val === undefined) return "";
  const str = typeof val === "object" ? JSON.stringify(val) : String(val);
  if (/[",\r\n]/u.test(str)) {
    return `"${str.replace(/"/gu, '""')}"`;
  }
  return str;
}

function escapeSqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  const str = typeof val === "object" ? JSON.stringify(val) : String(val);
  return `'${str.replace(/'/gu, "''")}'`;
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface StagedInsertRow {
  tempId: string;
  values: Record<string, unknown>;
}

export function DataGridPanel({
  mode,
  connectionId,
  schema,
  table,
  tableColumns,
  queryResult,
  loading: externalLoading = false,
  error: externalError = null,
  onRefresh,
}: DataGridPanelProps) {
  // table 模式内部状态
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [orderBy, setOrderBy] = useState<string | undefined>(undefined);
  const [orderDir, setOrderDir] = useState<"asc" | "desc">("asc");
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOp, setFilterOp] =
    useState<DatabaseTableFilter["operator"]>("contains");
  const [filterValue, setFilterValue] = useState("");
  const [appliedFilters, setAppliedFilters] = useState<DatabaseTableFilter[]>(
    [],
  );
  const [tableResult, setTableResult] =
    useState<DatabaseQueryExecuteResponse | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);

  // 暂存编辑状态（仅 table 模式且表有主键时可用）
  const [stagedInserts, setStagedInserts] = useState<StagedInsertRow[]>([]);
  const [stagedUpdates, setStagedUpdates] = useState<
    Record<number, Record<string, unknown>>
  >({});
  const [stagedDeletes, setStagedDeletes] = useState<Set<number>>(new Set());
  const [editingCell, setEditingCell] = useState<{
    rowKey: string;
    col: string;
    draft: string;
  } | null>(null);
  const editingCellRef = useRef(editingCell);
  editingCellRef.current = editingCell;
  const [selectedCell, setSelectedCell] = useState<{
    rowKey: string;
    col: string | null;
  } | null>(null);
  const [previewSqls, setPreviewSqls] = useState<string[] | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);

  // 单元格详情抽屉
  const [inspectCell, setInspectCell] = useState<{
    column: string;
    value: unknown;
  } | null>(null);
  const [copiedCell, setCopiedCell] = useState(false);

  const primaryKeyColumns = useMemo(
    () => (tableColumns ?? []).filter((c) => c.isPrimaryKey).map((c) => c.name),
    [tableColumns],
  );
  const canEdit = mode === "table" && primaryKeyColumns.length > 0;

  const clearStaged = useCallback(() => {
    setStagedInserts([]);
    setStagedUpdates({});
    setStagedDeletes(new Set());
    setEditingCell(null);
    setSelectedCell(null);
    setPreviewSqls(null);
  }, []);

  const fetchTablePage = useCallback(async () => {
    if (mode !== "table" || !connectionId || !table) return;
    setTableLoading(true);
    setTableError(null);
    try {
      const res = await databaseApi.readTableData(connectionId, {
        ...(schema ? { schema } : {}),
        table,
        page,
        pageSize,
        ...(orderBy ? { orderBy } : {}),
        orderDir,
        filters: appliedFilters,
      });
      setTableResult(res);
      clearStaged();
    } catch (err) {
      setTableError(err instanceof Error ? err.message : "读取表数据失败");
    } finally {
      setTableLoading(false);
    }
  }, [
    mode,
    connectionId,
    schema,
    table,
    page,
    pageSize,
    orderBy,
    orderDir,
    appliedFilters,
    clearStaged,
  ]);

  // 切表时重置分页与过滤
  useEffect(() => {
    if (mode !== "table") return;
    setPage(1);
    setOrderBy(undefined);
    setOrderDir("asc");
    setAppliedFilters([]);
    setFilterColumn("");
    setFilterValue("");
    setCommitMessage(null);
    clearStaged();
  }, [mode, connectionId, schema, table, clearStaged]);

  useEffect(() => {
    void fetchTablePage();
  }, [fetchTablePage]);

  const activeResult = mode === "table" ? tableResult : (queryResult ?? null);
  const isLoading = mode === "table" ? tableLoading : externalLoading;
  const activeError = mode === "table" ? tableError : externalError;

  const resultColumns = useMemo(
    () => activeResult?.columns ?? [],
    [activeResult],
  );
  const resultRows = useMemo(() => activeResult?.rows ?? [], [activeResult]);

  // 自动选择第一列作为默认过滤列
  useEffect(() => {
    if (!filterColumn && resultColumns.length > 0) {
      setFilterColumn(resultColumns[0]!.name);
    }
  }, [filterColumn, resultColumns]);

  const stagedChangeList = useMemo<DatabaseStagedRowChange[]>(() => {
    const list: DatabaseStagedRowChange[] = [];
    for (const ins of stagedInserts) {
      list.push({ kind: "insert", values: ins.values });
    }
    for (const [idxStr, changes] of Object.entries(stagedUpdates)) {
      const idx = Number(idxStr);
      if (stagedDeletes.has(idx)) continue;
      const orig = resultRows[idx];
      if (!orig || Object.keys(changes).length === 0) continue;
      const match: Record<string, unknown> = {};
      for (const pk of primaryKeyColumns) {
        match[pk] = orig[pk];
      }
      list.push({ kind: "update", match, changes });
    }
    for (const idx of stagedDeletes) {
      const orig = resultRows[idx];
      if (!orig) continue;
      const match: Record<string, unknown> = {};
      for (const pk of primaryKeyColumns) {
        match[pk] = orig[pk];
      }
      list.push({ kind: "delete", match });
    }
    return list;
  }, [
    stagedInserts,
    stagedUpdates,
    stagedDeletes,
    resultRows,
    primaryKeyColumns,
  ]);

  const handleCommitStaged = async (previewOnly: boolean) => {
    if (!connectionId || !table || stagedChangeList.length === 0) return;
    setCommitting(true);
    setTableError(null);
    setCommitMessage(null);
    try {
      const res = await databaseApi.applyStagedMutations(connectionId, {
        ...(schema ? { schema } : {}),
        table,
        changes: stagedChangeList,
        previewOnly,
      });
      if (previewOnly) {
        setPreviewSqls(res.statements);
      } else {
        setPreviewSqls(null);
        setCommitMessage(
          `已提交 ${res.statements.length} 条 · 影响 ${res.affectedRows} 行 · ${res.durationMs} ms`,
        );
        await fetchTablePage();
      }
    } catch (err) {
      setTableError(err instanceof Error ? err.message : "提交变更失败");
    } finally {
      setCommitting(false);
    }
  };

  const handleAddInsertRow = () => {
    const initial: Record<string, unknown> = {};
    for (const col of resultColumns) {
      initial[col.name] = null;
    }
    const tempId = `ins-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setStagedInserts((prev) => [{ tempId, values: initial }, ...prev]);
    setSelectedCell({
      rowKey: `ins:${tempId}`,
      col: resultColumns[0]?.name ?? null,
    });
  };

  const applyCellValue = useCallback(
    (rowKey: string, col: string, nextValue: unknown) => {
      if (rowKey.startsWith("ins:")) {
        const tempId = rowKey.slice(4);
        setStagedInserts((prev) =>
          prev.map((item) =>
            item.tempId === tempId
              ? { ...item, values: { ...item.values, [col]: nextValue } }
              : item,
          ),
        );
        return;
      }
      const idx = Number(rowKey.slice(4));
      const orig = resultRows[idx];
      setStagedUpdates((prev) => {
        const nextRow = { ...(prev[idx] ?? {}) };
        if (
          orig &&
          formatCellValue(orig[col]).text === formatCellValue(nextValue).text &&
          (orig[col] === null) === (nextValue === null)
        ) {
          delete nextRow[col];
        } else {
          nextRow[col] = nextValue;
        }
        const next = { ...prev };
        if (Object.keys(nextRow).length === 0) {
          delete next[idx];
        } else {
          next[idx] = nextRow;
        }
        return next;
      });
    },
    [resultRows],
  );

  const commitInlineEdit = useCallback(() => {
    const current = editingCellRef.current;
    if (!current) return;
    editingCellRef.current = null;
    applyCellValue(
      current.rowKey,
      current.col,
      parseInputCellValue(current.draft),
    );
    setEditingCell(null);
  }, [applyCellValue]);

  const selectCellStable = useCallback((rowKey: string, col: string | null) => {
    setSelectedCell((prev) =>
      prev?.rowKey === rowKey && prev?.col === col ? prev : { rowKey, col },
    );
  }, []);

  // 捕获阶段处理 Esc：优先关闭 SQL 预览弹窗 / 单元格详情抽屉 / 正在编辑的单元格，避免误关外层工作台弹窗
  useLayoutEffect(() => {
    if (!previewSqls && !inspectCell) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (previewSqls) {
        if (!committing) setPreviewSqls(null);
        return;
      }
      if (inspectCell) {
        setInspectCell(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [previewSqls, inspectCell, committing]);

  const handleDuplicateSelectedRow = () => {
    if (!canEdit || !selectedCell) return;
    const { rowKey } = selectedCell;
    let source: Record<string, unknown> | null = null;
    if (rowKey.startsWith("ins:")) {
      const tempId = rowKey.slice(4);
      source = stagedInserts.find((x) => x.tempId === tempId)?.values ?? null;
    } else {
      const idx = Number(rowKey.slice(4));
      const orig = resultRows[idx];
      if (orig) {
        source = { ...orig, ...(stagedUpdates[idx] ?? {}) };
      }
    }
    if (!source) return;
    const cloned: Record<string, unknown> = {};
    for (const col of resultColumns) {
      // 主键列置空以避免提交时触发主键冲突
      cloned[col.name] = primaryKeyColumns.includes(col.name)
        ? null
        : (source[col.name] ?? null);
    }
    const tempId = `ins-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setStagedInserts((prev) => [{ tempId, values: cloned }, ...prev]);
    setSelectedCell({
      rowKey: `ins:${tempId}`,
      col: primaryKeyColumns[0] ?? resultColumns[0]?.name ?? null,
    });
  };

  const handleSetSelectedCellNull = () => {
    if (!canEdit) return;
    const target = editingCell ?? selectedCell;
    if (!target || !target.col) return;
    applyCellValue(target.rowKey, target.col, null);
    if (editingCell) setEditingCell(null);
  };

  const handleDeleteSelectedRow = () => {
    if (!canEdit || !selectedCell) return;
    const { rowKey } = selectedCell;
    if (rowKey.startsWith("ins:")) {
      const tempId = rowKey.slice(4);
      setStagedInserts((prev) => prev.filter((x) => x.tempId !== tempId));
      setSelectedCell(null);
      return;
    }
    const idx = Number(rowKey.slice(4));
    if (!Number.isFinite(idx)) return;
    setStagedDeletes((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleExport = (kind: "csv" | "json" | "sql") => {
    const baseName = table ? `${table}_export` : "query_result";
    if (kind === "json") {
      downloadTextFile(
        `${baseName}.json`,
        JSON.stringify(resultRows, null, 2),
        "application/json;charset=utf-8",
      );
      return;
    }
    if (kind === "csv") {
      const header = resultColumns.map((c) => escapeCsvField(c.name)).join(",");
      const lines = resultRows.map((row) =>
        resultColumns.map((c) => escapeCsvField(row[c.name])).join(","),
      );
      downloadTextFile(
        `${baseName}.csv`,
        `\uFEFF${[header, ...lines].join("\r\n")}`,
        "text/csv;charset=utf-8",
      );
      return;
    }
    const targetName =
      schema && table ? `${schema}.${table}` : (table ?? "target_table");
    const colList = resultColumns.map((c) => `"${c.name}"`).join(", ");
    const stmts = resultRows.map((row) => {
      const vals = resultColumns
        .map((c) => escapeSqlLiteral(row[c.name]))
        .join(", ");
      return `INSERT INTO ${targetName} (${colList}) VALUES (${vals});`;
    });
    downloadTextFile(
      `${baseName}.sql`,
      stmts.join("\n"),
      "text/sql;charset=utf-8",
    );
  };

  // 构建合并行数据（暂存新增行置顶 + 当前页行）
  type GridRowItem =
    | { kind: "insert"; tempId: string; data: Record<string, unknown> }
    | { kind: "existing"; index: number; data: Record<string, unknown> };

  const gridRows = useMemo<GridRowItem[]>(
    () => [
      ...stagedInserts.map((ins) => ({
        kind: "insert" as const,
        tempId: ins.tempId,
        data: ins.values,
      })),
      ...resultRows.map((row, index) => ({
        kind: "existing" as const,
        index,
        data: row,
      })),
    ],
    [stagedInserts, resultRows],
  );

  // 列定义保持稳定引用（不依赖 editingCell / selectedCell / staged*），
  // 避免 flexRender 在首次点击或每次按键时重建组件身份导致 DOM 卸载、打断双击与输入框焦点。
  const columns = useMemo<ColumnDef<GridRowItem>[]>(() => {
    const defs: ColumnDef<GridRowItem>[] = [
      {
        id: "__row_actions",
        header: () => null,
        size: canEdit ? 64 : 44,
        cell: () => null,
      },
    ];

    for (const col of resultColumns) {
      defs.push({
        id: col.name,
        accessorFn: (item) => item.data[col.name],
        size: 165,
        header: () => null,
        cell: () => null,
      });
    }

    return defs;
  }, [resultColumns, canEdit]);

  const tableInstance = useReactTable({
    data: gridRows,
    columns,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
    defaultColumn: {
      minSize: 72,
      maxSize: 640,
    },
    getCoreRowModel: getCoreRowModel(),
  });

  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const [toolbarRef, measuredToolbarWidth] = useElementWidth();
  const toolbarWidth = measuredToolbarWidth ?? Number.POSITIVE_INFINITY;
  const tableRowsModel = tableInstance.getRowModel().rows;
  const rowVirtualizer = useVirtualizer({
    count: tableRowsModel.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 32,
    overscan: 12,
    initialRect: { width: 960, height: 400 },
  });

  const totalCount = activeResult?.totalCount ?? null;
  const totalPages =
    totalCount !== null ? Math.max(1, Math.ceil(totalCount / pageSize)) : null;

  const showToolbar =
    mode === "table" ||
    activeResult !== null ||
    isLoading ||
    activeError !== null;

  const hasExport = resultRows.length > 0;
  const hasFilterValueInput =
    filterOp !== "is_null" && filterOp !== "is_not_null";
  const filterExtra =
    (appliedFilters.length > 0 ? 40 : 0) - (hasFilterValueInput ? 0 : 96);
  const showExportInline =
    hasExport &&
    (mode === "table"
      ? toolbarWidth >= (canEdit ? 870 : 590) + filterExtra
      : toolbarWidth >= 460);
  const showSecondaryEditInline =
    mode === "table" &&
    canEdit &&
    toolbarWidth >= (hasExport ? 785 : 755) + filterExtra;
  const showAddInline =
    mode === "table" && canEdit && toolbarWidth >= 490 + filterExtra;
  const showReadonlyBadgeInline =
    mode === "table" && !canEdit && toolbarWidth >= 520 + filterExtra;

  const toolbarOverflowItems: ToolbarOverflowItem[] = [];
  if (mode === "table" && canEdit) {
    if (!showAddInline) {
      toolbarOverflowItems.push({
        type: "item",
        id: "add-row",
        label: "新增行",
        icon: <Plus className="size-3.5" />,
        onSelect: handleAddInsertRow,
      });
    }
    if (!showSecondaryEditInline) {
      toolbarOverflowItems.push(
        {
          type: "item",
          id: "dup-row",
          label: "复制行",
          icon: <CopyPlus className="size-3.5" />,
          disabled: !selectedCell,
          onSelect: handleDuplicateSelectedRow,
        },
        {
          type: "item",
          id: "set-null",
          label: "设为 NULL",
          icon: <Eraser className="size-3.5" />,
          disabled: !(editingCell?.col || selectedCell?.col),
          onSelect: handleSetSelectedCellNull,
        },
        {
          type: "item",
          id: "del-row",
          label: "删除行",
          icon: <Trash2 className="size-3.5" />,
          disabled: !selectedCell,
          danger: true,
          onSelect: handleDeleteSelectedRow,
        },
        {
          type: "item",
          id: "undo-all",
          label: "撤销",
          icon: <RotateCcw className="size-3.5" />,
          disabled: stagedChangeList.length === 0,
          onSelect: clearStaged,
        },
      );
    }
  }
  if (hasExport && !showExportInline) {
    if (toolbarOverflowItems.length > 0) {
      toolbarOverflowItems.push({ type: "separator", id: "sep-export" });
    }
    toolbarOverflowItems.push(
      {
        type: "item",
        id: "export-csv",
        label: "导出 CSV",
        icon: <Download className="size-3.5" />,
        onSelect: () => handleExport("csv"),
      },
      {
        type: "item",
        id: "export-json",
        label: "导出 JSON",
        icon: <Download className="size-3.5" />,
        onSelect: () => handleExport("json"),
      },
      {
        type: "item",
        id: "export-sql",
        label: "导出 SQL",
        icon: <Download className="size-3.5" />,
        onSelect: () => handleExport("sql"),
      },
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* 顶部工具条：始终保持单行 40px 与左侧「连接」齐平，空间不足时折叠进「···」菜单 */}
      {showToolbar ? (
        <div
          ref={toolbarRef}
          data-testid="database-grid-toolbar"
          className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-1.5 overflow-hidden border-b border-border/60 px-3 text-xs"
        >
          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5">
            {mode === "table" ? (
              <>
                <div className="flex min-w-0 items-center gap-1">
                  <Filter className="size-3.5 shrink-0 text-muted-foreground" />
                  <Select
                    value={filterColumn}
                    onValueChange={(val) => setFilterColumn(val)}
                  >
                    <SelectTrigger
                      aria-label="筛选列"
                      className="h-7 min-w-[68px] max-w-[104px] shrink-0 rounded-md border-border/80 bg-background px-2 py-0 text-xs leading-none"
                    >
                      <SelectValue placeholder="选择列" />
                    </SelectTrigger>
                    <SelectContent className="z-[130]">
                      {resultColumns.map((c) => (
                        <SelectItem
                          key={c.name}
                          value={c.name}
                          className="py-1 text-xs"
                        >
                          {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={filterOp}
                    onValueChange={(val) =>
                      setFilterOp(val as DatabaseTableFilter["operator"])
                    }
                  >
                    <SelectTrigger
                      aria-label="筛选条件"
                      className="h-7 min-w-[60px] rounded-md border-border/80 bg-background px-2 py-0 text-xs leading-none"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-[130]">
                      <SelectItem value="contains" className="py-1 text-xs">
                        包含
                      </SelectItem>
                      <SelectItem value="eq" className="py-1 text-xs">
                        =
                      </SelectItem>
                      <SelectItem value="neq" className="py-1 text-xs">
                        !=
                      </SelectItem>
                      <SelectItem value="gt" className="py-1 text-xs">
                        &gt;
                      </SelectItem>
                      <SelectItem value="gte" className="py-1 text-xs">
                        &gt;=
                      </SelectItem>
                      <SelectItem value="lt" className="py-1 text-xs">
                        &lt;
                      </SelectItem>
                      <SelectItem value="lte" className="py-1 text-xs">
                        &lt;=
                      </SelectItem>
                      <SelectItem value="is_null" className="py-1 text-xs">
                        IS NULL
                      </SelectItem>
                      <SelectItem value="is_not_null" className="py-1 text-xs">
                        IS NOT NULL
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  {filterOp !== "is_null" && filterOp !== "is_not_null" ? (
                    <input
                      type="text"
                      value={filterValue}
                      onChange={(e) => setFilterValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && filterColumn) {
                          setPage(1);
                          setAppliedFilters([
                            {
                              column: filterColumn,
                              operator: filterOp,
                              value: filterValue,
                            },
                          ]);
                        }
                      }}
                      placeholder="过滤值..."
                      className="h-7 w-24 min-w-[56px] shrink rounded-md border border-border/80 bg-background px-2 text-xs outline-none focus:border-foreground/40"
                    />
                  ) : null}
                  <Button
                    bare
                    type="button"
                    onClick={() => {
                      if (!filterColumn) return;
                      setPage(1);
                      setAppliedFilters([
                        {
                          column: filterColumn,
                          operator: filterOp,
                          ...(filterOp !== "is_null" &&
                          filterOp !== "is_not_null"
                            ? { value: filterValue }
                            : {}),
                        },
                      ]);
                    }}
                    className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/80 bg-background px-2 hover:bg-accent"
                  >
                    筛选
                  </Button>
                  {appliedFilters.length > 0 ? (
                    <Button
                      bare
                      type="button"
                      onClick={() => {
                        setPage(1);
                        setAppliedFilters([]);
                        setFilterValue("");
                      }}
                      className="rounded px-1.5 py-1 text-muted-foreground hover:text-foreground"
                    >
                      清空
                    </Button>
                  ) : null}
                </div>

                {canEdit && (showAddInline || showSecondaryEditInline) ? (
                  <div className="flex shrink-0 items-center gap-1 border-l border-border/60 pl-1.5">
                    {showAddInline ? (
                      <Button
                        bare
                        type="button"
                        onClick={handleAddInsertRow}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 whitespace-nowrap hover:bg-accent"
                      >
                        <Plus className="size-3" />
                        新增行
                      </Button>
                    ) : null}
                    {showSecondaryEditInline ? (
                      <>
                        <Button
                          bare
                          type="button"
                          disabled={!selectedCell}
                          onClick={handleDuplicateSelectedRow}
                          title="复制当前选中行（主键将置空）"
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 whitespace-nowrap hover:bg-accent disabled:opacity-40"
                        >
                          <CopyPlus className="size-3" />
                          复制行
                        </Button>
                        <Button
                          bare
                          type="button"
                          disabled={!(editingCell?.col || selectedCell?.col)}
                          onMouseDown={(e) => {
                            // 防止先触发单元格输入框 onBlur 清空 editingCell
                            e.preventDefault();
                          }}
                          onClick={handleSetSelectedCellNull}
                          title="将当前单元格设为 NULL"
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 whitespace-nowrap hover:bg-accent disabled:opacity-40"
                        >
                          <Eraser className="size-3" />
                          设为 NULL
                        </Button>
                        <Button
                          bare
                          type="button"
                          disabled={!selectedCell}
                          onClick={handleDeleteSelectedRow}
                          title="删除或撤销删除当前选中行"
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 whitespace-nowrap hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                        >
                          <Trash2 className="size-3" />
                          删除行
                        </Button>
                        <Button
                          bare
                          type="button"
                          disabled={stagedChangeList.length === 0}
                          onClick={clearStaged}
                          title="撤销全部未提交修改"
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 whitespace-nowrap hover:bg-accent disabled:opacity-40"
                        >
                          <RotateCcw className="size-3" />
                          撤销
                        </Button>
                      </>
                    ) : null}
                  </div>
                ) : !canEdit && showReadonlyBadgeInline ? (
                  <span
                    title="无主键 · 仅只读浏览"
                    className="inline-flex h-6 shrink-0 items-center rounded-md border border-border/70 bg-muted/50 px-2 text-[11px] whitespace-nowrap text-muted-foreground"
                  >
                    无主键 · 只读
                  </span>
                ) : null}
              </>
            ) : activeResult ? (
              <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden whitespace-nowrap text-muted-foreground">
                <span>
                  {activeResult.rowCount} 行
                  {activeResult.affectedRows !== null
                    ? ` · 影响 ${activeResult.affectedRows} 行`
                    : ""}
                </span>
                <span>· {activeResult.durationMs} ms</span>
                <span
                  title={activeResult.classification.category}
                  className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                >
                  {getDatabaseCategoryLabel(
                    activeResult.classification.category,
                  )}
                </span>
                {activeResult.dryRun ? (
                  <span className="rounded border border-blue-500/30 bg-blue-500/10 px-1.5 py-0.5 text-[11px] text-blue-600 dark:text-blue-400">
                    试跑 · 已回滚
                  </span>
                ) : null}
                {activeResult.truncated ? (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                    已截断：{activeResult.truncatedReason ?? "超过上限"}
                  </span>
                ) : null}
              </div>
            ) : (
              <span className="text-muted-foreground">
                {isLoading ? "执行中..." : ""}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {showExportInline ? (
              <div className="flex items-center gap-0.5">
                <Button
                  bare
                  type="button"
                  onClick={() => handleExport("csv")}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Download className="size-3" />
                  CSV
                </Button>
                <Button
                  bare
                  type="button"
                  onClick={() => handleExport("json")}
                  className="inline-flex h-7 items-center rounded-md px-1.5 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  JSON
                </Button>
                <Button
                  bare
                  type="button"
                  onClick={() => handleExport("sql")}
                  className="inline-flex h-7 items-center rounded-md px-1.5 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  SQL
                </Button>
              </div>
            ) : null}
            <ToolbarOverflowMenu items={toolbarOverflowItems} />
            <Button
              bare
              type="button"
              disabled={isLoading}
              onClick={() => {
                if (mode === "table") void fetchTablePage();
                else onRefresh?.();
              }}
              aria-label="刷新数据"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw
                className={`size-3.5 ${isLoading ? "animate-spin" : ""}`}
              />
            </Button>
          </div>
        </div>
      ) : null}

      {/* 警告 / 报错 / 成功提示 */}
      {activeResult && activeResult.warnings.length > 0 ? (
        <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
          {activeResult.warnings.join("；")}
        </div>
      ) : null}
      {commitMessage ? (
        <div className="border-b border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300">
          {commitMessage}
        </div>
      ) : null}
      {activeError ? (
        <div className="border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {activeError}
        </div>
      ) : null}

      {/* 虚拟滚动表格主体 */}
      <div
        ref={scrollParentRef}
        className="relative min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]"
      >
        {isLoading && !activeResult ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            加载数据中...
          </div>
        ) : resultColumns.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
            {activeResult
              ? activeResult.affectedRows !== null
                ? `执行完成 · 影响 ${activeResult.affectedRows} 行 · ${activeResult.durationMs} ms`
                : "查询成功，无返回行"
              : mode === "table"
                ? "从左侧选择一张表查看数据"
                : "运行后在此查看结果"}
          </div>
        ) : (
          <div
            style={{
              width: `${tableInstance.getTotalSize()}px`,
              minWidth: "100%",
            }}
          >
            {/* 表头（支持拖拽右侧边线调整列宽） */}
            <div className="sticky top-0 z-10 flex border-b border-border/70 bg-muted/85 backdrop-blur-sm">
              {tableInstance.getFlatHeaders().map((header) => {
                const colMeta =
                  header.id === "__row_actions"
                    ? null
                    : resultColumns.find((c) => c.name === header.id);
                const isPk =
                  header.id !== "__row_actions" &&
                  primaryKeyColumns.includes(header.id);
                return (
                  <div
                    key={header.id}
                    style={{
                      width: header.getSize(),
                      minWidth: header.getSize(),
                    }}
                    className="relative shrink-0 border-r border-border/60 px-2 py-1.5 text-xs select-none"
                  >
                    {header.id === "__row_actions" ? (
                      <span className="text-[11px] text-muted-foreground">
                        #
                      </span>
                    ) : (
                      <Button
                        bare
                        type="button"
                        disabled={mode !== "table"}
                        onClick={() => {
                          if (mode !== "table") return;
                          if (orderBy === header.id) {
                            setOrderDir((d) => (d === "asc" ? "desc" : "asc"));
                          } else {
                            setOrderBy(header.id);
                            setOrderDir("asc");
                          }
                        }}
                        className="flex w-full items-center gap-1 text-left font-medium text-foreground disabled:cursor-default"
                      >
                        {isPk ? (
                          <span className="rounded bg-amber-500/15 px-1 text-[9px] text-amber-600 dark:text-amber-400">
                            PK
                          </span>
                        ) : null}
                        <span
                          className="truncate"
                          title={`${header.id} (${colMeta?.dataType ?? ""})`}
                        >
                          {header.id}
                        </span>
                        {mode === "table" && orderBy === header.id ? (
                          orderDir === "asc" ? (
                            <ArrowUp className="size-3 shrink-0 text-primary" />
                          ) : (
                            <ArrowDown className="size-3 shrink-0 text-primary" />
                          )
                        ) : null}
                      </Button>
                    )}
                    {header.id !== "__row_actions" &&
                    header.column.getCanResize() ? (
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`调整列 ${header.id} 宽度`}
                        onDoubleClick={() => header.column.resetSize()}
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        className={`absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize touch-none transition-colors hover:bg-primary/40 ${
                          header.column.getIsResizing() ? "bg-primary/60" : ""
                        }`}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>

            {/* 虚拟行 */}
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const row = tableRowsModel[vRow.index]!;
                const item = row.original;
                const rowKey =
                  item.kind === "insert"
                    ? `ins:${item.tempId}`
                    : `row:${item.index}`;
                const isRowSelected = selectedCell?.rowKey === rowKey;
                const isRowDeleted =
                  item.kind === "existing" && stagedDeletes.has(item.index);
                const stagedRow =
                  item.kind === "existing"
                    ? stagedUpdates[item.index]
                    : undefined;
                return (
                  <div
                    key={rowKey}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`flex border-b border-border/60 hover:bg-accent/40 ${
                      item.kind === "insert"
                        ? "bg-emerald-500/10"
                        : isRowDeleted
                          ? "bg-destructive/10"
                          : isRowSelected
                            ? "bg-primary/5"
                            : vRow.index % 2 === 1
                              ? "bg-muted/15"
                              : ""
                    }`}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const colId = cell.column.id;
                      const size = cell.column.getSize();
                      if (colId === "__row_actions") {
                        return (
                          <div
                            key={colId}
                            style={{ width: size, minWidth: size }}
                            onClick={() => {
                              if (mode === "table") {
                                selectCellStable(rowKey, null);
                              }
                            }}
                            className="flex shrink-0 items-center overflow-hidden border-r border-border/50 px-1.5"
                          >
                            {item.kind === "insert" ? (
                              <div className="flex items-center gap-1">
                                <span className="rounded bg-emerald-500/15 px-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                  新
                                </span>
                                <Button
                                  bare
                                  type="button"
                                  title="移除待新增行"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setStagedInserts((prev) =>
                                      prev.filter(
                                        (x) => x.tempId !== item.tempId,
                                      ),
                                    );
                                  }}
                                  className="text-muted-foreground hover:text-destructive"
                                >
                                  <X className="size-3" />
                                </Button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                <span>
                                  {(page - 1) * pageSize + item.index + 1}
                                </span>
                                {canEdit ? (
                                  <Button
                                    bare
                                    type="button"
                                    title={
                                      isRowDeleted
                                        ? "撤销删除标记"
                                        : "标记删除该行"
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setStagedDeletes((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(item.index)) {
                                          next.delete(item.index);
                                        } else {
                                          next.add(item.index);
                                        }
                                        return next;
                                      });
                                    }}
                                    className={`rounded p-0.5 ${
                                      isRowDeleted
                                        ? "text-destructive"
                                        : "opacity-60 hover:text-destructive hover:opacity-100"
                                    }`}
                                  >
                                    <Trash2 className="size-3" />
                                  </Button>
                                ) : null}
                              </div>
                            )}
                          </div>
                        );
                      }

                      const hasStagedEdit =
                        stagedRow !== undefined &&
                        Object.hasOwn(stagedRow, colId);
                      const displayVal = hasStagedEdit
                        ? stagedRow[colId]
                        : item.data[colId];
                      const formatted = formatCellValue(displayVal);
                      const isEditing =
                        editingCell?.rowKey === rowKey &&
                        editingCell.col === colId;
                      const isSelectedCell =
                        selectedCell?.rowKey === rowKey &&
                        selectedCell.col === colId;
                      const startEditing = () => {
                        if (!canEdit || isRowDeleted) return;
                        selectCellStable(rowKey, colId);
                        const next = {
                          rowKey,
                          col: colId,
                          draft: formatted.isNull ? "NULL" : formatted.text,
                        };
                        editingCellRef.current = next;
                        setEditingCell(next);
                      };

                      return (
                        <div
                          key={colId}
                          style={{ width: size, minWidth: size }}
                          className="flex shrink-0 items-center overflow-hidden border-r border-border/50 px-1.5"
                        >
                          {isEditing ? (
                            <InlineCellEditor
                              columnName={colId}
                              value={editingCell.draft}
                              onChange={(draft) =>
                                setEditingCell((prev) => {
                                  if (!prev) return prev;
                                  const next = { ...prev, draft };
                                  editingCellRef.current = next;
                                  return next;
                                })
                              }
                              onCommit={commitInlineEdit}
                              onCancel={() => {
                                editingCellRef.current = null;
                                setEditingCell(null);
                              }}
                            />
                          ) : (
                            <div
                              tabIndex={canEdit && !isRowDeleted ? 0 : -1}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (mode === "table") {
                                  selectCellStable(rowKey, colId);
                                }
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                startEditing();
                              }}
                              onKeyDown={(e) => {
                                if (!canEdit || isRowDeleted) return;
                                if (e.key === "Enter" || e.key === "F2") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  startEditing();
                                }
                              }}
                              className={`group flex h-full w-full items-center justify-between gap-1 px-1 outline-none ${
                                canEdit ? "select-none" : ""
                              } ${
                                hasStagedEdit
                                  ? "bg-amber-500/15 text-amber-900 dark:text-amber-200"
                                  : ""
                              } ${
                                isSelectedCell && canEdit
                                  ? "ring-1 ring-inset ring-primary/50"
                                  : ""
                              } ${isRowDeleted ? "line-through opacity-50" : ""}`}
                            >
                              <span
                                className={`truncate font-mono text-xs ${
                                  formatted.isNull
                                    ? "italic text-muted-foreground"
                                    : ""
                                }`}
                                title={formatted.text}
                              >
                                {formatted.text}
                              </span>
                              <Button
                                bare
                                type="button"
                                aria-label={`查看列 ${colId} 完整值`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setInspectCell({
                                    column: colId,
                                    value: displayVal,
                                  });
                                  setCopiedCell(false);
                                }}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100"
                              >
                                <Eye className="size-3" />
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 底部待提交暂存变更条 */}
      {stagedChangeList.length > 0 ? (
        <div
          data-testid="database-staged-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
        >
          <span className="font-medium text-amber-800 dark:text-amber-300">
            待提交变更：新增 {stagedInserts.length} · 修改{" "}
            {Object.keys(stagedUpdates).length} · 删除 {stagedDeletes.size}
            （双击单元格可继续编辑）
          </span>
          <div className="flex items-center gap-2">
            <Button
              bare
              type="button"
              onClick={clearStaged}
              className="inline-flex items-center gap-1 rounded border border-border bg-background px-2.5 py-1 hover:bg-accent"
            >
              <RotateCcw className="size-3" />
              撤销全部
            </Button>
            <Button
              bare
              type="button"
              disabled={committing}
              onClick={() => void handleCommitStaged(true)}
              className="rounded border border-border bg-background px-2.5 py-1 hover:bg-accent disabled:opacity-50"
            >
              预览 SQL
            </Button>
            <Button
              bare
              type="button"
              disabled={committing}
              onClick={() => void handleCommitStaged(false)}
              className="inline-flex items-center gap-1 rounded bg-primary px-3 py-1 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {committing ? <Loader2 className="size-3 animate-spin" /> : null}
              提交更改
            </Button>
          </div>
        </div>
      ) : null}

      {/* 分页条（仅 table 模式） */}
      {mode === "table" ? (
        <div className="flex items-center justify-between border-t border-border bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
          <div>
            第 {page} 页{totalPages !== null ? ` / 共 ${totalPages} 页` : ""}
            {totalCount !== null ? `（共 ${totalCount} 行）` : ""}
            {canEdit ? " · 双击编辑" : ""}
          </div>
          <div className="flex items-center gap-2">
            <OptionSelect
              aria-label="每页行数"
              value={String(pageSize)}
              onValueChange={(value) => {
                setPage(1);
                setPageSize(Number(value));
              }}
              options={[
                { value: "25", label: "25 行/页" },
                { value: "50", label: "50 行/页" },
                { value: "100", label: "100 行/页" },
                { value: "200", label: "200 行/页" },
              ]}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
            />
            <Button
              bare
              type="button"
              disabled={page <= 1 || isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-border bg-background p-1 hover:bg-accent disabled:opacity-40"
              aria-label="上一页"
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <Button
              bare
              type="button"
              disabled={
                isLoading ||
                (totalPages !== null
                  ? page >= totalPages
                  : resultRows.length < pageSize)
              }
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-border bg-background p-1 hover:bg-accent disabled:opacity-40"
              aria-label="下一页"
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* SQL 预览弹窗 */}
      {previewSqls ? (
        <DatabaseDialogPortal>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="预览待提交 SQL"
            data-testid="database-grid-preview-dialog"
            className="fixed inset-0 z-[115] flex items-center justify-center bg-black/50 p-4"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !committing) {
                setPreviewSqls(null);
              }
            }}
          >
            <div className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl">
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">
                  预览 SQL（{previewSqls.length} 条）
                </h3>
                <Button
                  bare
                  type="button"
                  onClick={() => setPreviewSqls(null)}
                  className="rounded p-1 text-muted-foreground hover:bg-accent"
                >
                  <X className="size-4" />
                </Button>
              </div>
              <pre className="flex-1 overflow-auto bg-muted/30 p-4 font-mono text-xs whitespace-pre-wrap [scrollbar-gutter:stable]">
                {`BEGIN;\n${previewSqls.map((s) => s.replace(/;\s*$/u, "")).join(";\n")};\nCOMMIT;`}
              </pre>
              <div className="flex justify-end gap-2 border-t border-border px-4 py-2.5">
                <Button
                  bare
                  type="button"
                  onClick={() => setPreviewSqls(null)}
                  className="rounded border border-border px-3 py-1 text-xs hover:bg-accent"
                >
                  关闭
                </Button>
                <Button
                  bare
                  type="button"
                  disabled={committing}
                  onClick={() => void handleCommitStaged(false)}
                  className="rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                >
                  确认提交
                </Button>
              </div>
            </div>
          </div>
        </DatabaseDialogPortal>
      ) : null}

      {/* 单元格详情抽屉 */}
      {inspectCell ? (
        <DatabaseDialogPortal>
          <div
            role="dialog"
            aria-label="单元格详情"
            data-testid="database-grid-inspect-dialog"
            className="fixed inset-y-4 right-4 z-[110] flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="truncate font-mono text-xs font-semibold">
                {inspectCell.column}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  bare
                  type="button"
                  onClick={() => {
                    const text =
                      inspectCell.value === null ||
                      inspectCell.value === undefined
                        ? "NULL"
                        : typeof inspectCell.value === "object"
                          ? JSON.stringify(inspectCell.value, null, 2)
                          : String(inspectCell.value);
                    void navigator.clipboard?.writeText(text);
                    setCopiedCell(true);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-accent"
                >
                  {copiedCell ? (
                    <Check className="size-3 text-emerald-500" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                  {copiedCell ? "已复制" : "复制"}
                </Button>
                <Button
                  bare
                  type="button"
                  onClick={() => setInspectCell(null)}
                  className="rounded p-1 text-muted-foreground hover:bg-accent"
                >
                  <X className="size-4" />
                </Button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-4 font-mono text-xs whitespace-pre-wrap break-all [scrollbar-gutter:stable]">
              {inspectCell.value === null || inspectCell.value === undefined
                ? "NULL"
                : typeof inspectCell.value === "object"
                  ? JSON.stringify(inspectCell.value, null, 2)
                  : (() => {
                      const str = String(inspectCell.value);
                      try {
                        return JSON.stringify(JSON.parse(str), null, 2);
                      } catch {
                        return str;
                      }
                    })()}
            </pre>
          </div>
        </DatabaseDialogPortal>
      ) : null}
    </div>
  );
}

/** 独立单元格行内编辑器：仅在首次挂载时聚焦并全选，避免按键重渲染破坏焦点或触发误提交。 */
function InlineCellEditor({
  columnName,
  value,
  onChange,
  onCommit,
  onCancel,
}: {
  columnName: string;
  value: string;
  onChange: (next: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  return (
    <input
      ref={inputRef}
      type="text"
      aria-label={`编辑列 ${columnName}`}
      data-testid="database-cell-inline-input"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={onCommit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          onCommit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
      className="w-full rounded border border-primary bg-background px-1.5 py-0.5 font-mono text-xs text-foreground outline-none"
    />
  );
}
