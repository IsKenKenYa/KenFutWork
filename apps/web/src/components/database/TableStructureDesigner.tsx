"use client";

import type {
  DatabaseConnectionSummary,
  DatabaseTableDetailResponse,
} from "@kenfutwork/shared";
import {
  Check,
  Code2,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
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
import {
  buildAlterTableDdl,
  buildCreateTableDdl,
  createDraftFromDetail,
  createEmptyTableDraft,
  DIALECT_COMMON_TYPES,
  FOREIGN_KEY_DELETE_ACTIONS,
  nextDraftId,
  type TableColumnDraft,
  type TableDesignDraft,
  type TableForeignKeyDraft,
  type TableIndexDraft,
} from "./ddl-builder";

export interface TableStructureDesignerProps {
  connection: DatabaseConnectionSummary;
  mode: "create" | "edit";
  targetSchema: string;
  detail: DatabaseTableDetailResponse | null;
  loading: boolean;
  error: string | null;
  availableSchemas: string[];
  onStartCreateTable: (schema: string) => void;
  onCancelCreate: () => void;
  onOpenTableData: (schema: string, table: string) => void;
  onApplied: (result: {
    schema: string;
    table: string;
  }) => Promise<void> | void;
}

type DesignerSubTab = "columns" | "indexes" | "fks" | "ddl";

function normOpt(v: string | null | undefined): string {
  return (v ?? "").trim();
}

function isColumnModified(
  col: TableColumnDraft,
  orig: TableColumnDraft | undefined,
): boolean {
  if (!orig) return false;
  return (
    col.name.trim() !== orig.name.trim() ||
    col.dataType.trim() !== orig.dataType.trim() ||
    col.nullable !== orig.nullable ||
    normOpt(col.defaultValue) !== normOpt(orig.defaultValue) ||
    col.isPrimaryKey !== orig.isPrimaryKey ||
    normOpt(col.comment) !== normOpt(orig.comment)
  );
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function TableStructureDesigner({
  connection,
  mode,
  targetSchema,
  detail,
  loading,
  error,
  availableSchemas,
  onStartCreateTable,
  onCancelCreate,
  onOpenTableData,
  onApplied,
}: TableStructureDesignerProps) {
  const datalistId = useId();
  const [toolbarRef, measuredToolbarWidth] = useElementWidth();
  const toolbarWidth = measuredToolbarWidth ?? Number.POSITIVE_INFINITY;
  const [subTab, setSubTab] = useState<DesignerSubTab>("columns");
  const [draft, setDraft] = useState<TableDesignDraft | null>(null);
  const [rawIndexCols, setRawIndexCols] = useState<Record<string, string>>({});
  const [rawFkCols, setRawFkCols] = useState<Record<string, string>>({});
  const [rawFkRefCols, setRawFkRefCols] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedDdl, setCopiedDdl] = useState(false);

  // DDL 预览与执行弹窗
  const [previewOpen, setPreviewOpen] = useState(false);
  const [editableSql, setEditableSql] = useState("");
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);

  const originalDraft = useMemo(
    () => (mode === "edit" && detail ? createDraftFromDetail(detail) : null),
    [mode, detail],
  );

  useEffect(() => {
    setRawIndexCols({});
    setRawFkCols({});
    setRawFkRefCols({});
    setNotice(null);
    setExecuteError(null);
    setPreviewOpen(false);
    if (mode === "create") {
      setDraft(createEmptyTableDraft(connection.engine, targetSchema));
      setSubTab("columns");
    } else if (detail) {
      setDraft(createDraftFromDetail(detail));
    } else {
      setDraft(null);
    }
  }, [connection.engine, mode, targetSchema, detail]);

  useEffect(() => {
    if (!previewOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !executing) {
        event.stopPropagation();
        setPreviewOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [previewOpen, executing]);

  const origColMap = useMemo(() => {
    const map = new Map<string, TableColumnDraft>();
    for (const col of originalDraft?.columns ?? []) {
      map.set(col.name, col);
    }
    return map;
  }, [originalDraft]);

  const pendingStatements = useMemo(() => {
    if (!draft) return [];
    if (mode === "create") {
      return buildCreateTableDdl(connection.engine, draft);
    }
    if (!originalDraft) return [];
    return buildAlterTableDdl(connection.engine, originalDraft, draft);
  }, [connection.engine, draft, mode, originalDraft]);

  const validationError = useMemo(() => {
    if (!draft) return null;
    if (!draft.table.trim()) return "请输入表名";
    const activeCols = draft.columns.filter((c) => !c.deleted);
    if (activeCols.length === 0) return "至少需要保留一列";
    const seen = new Set<string>();
    for (const col of activeCols) {
      const name = col.name.trim();
      if (!name) return "存在未填写名称的列";
      if (!col.dataType.trim()) return `列「${name}」缺少数据类型`;
      const low = name.toLowerCase();
      if (seen.has(low)) return `列名重复：${name}`;
      seen.add(low);
    }
    return null;
  }, [draft]);

  const openPreviewModal = () => {
    if (pendingStatements.length === 0 || validationError) return;
    setEditableSql(pendingStatements.join("\n\n"));
    setExecuteError(null);
    setPreviewOpen(true);
  };

  const handleExecuteDdl = async () => {
    if (!draft || !editableSql.trim()) return;
    setExecuting(true);
    setExecuteError(null);
    try {
      await databaseApi.executeQuery(connection.id, {
        sql: editableSql.trim(),
        ...(draft.schema ? { schema: draft.schema } : {}),
        dryRun: false,
        readOnly: false,
      });
      setPreviewOpen(false);
      setNotice(mode === "create" ? "表已创建" : "表结构已更新");
      await onApplied({ schema: draft.schema, table: draft.table.trim() });
    } catch (err) {
      setExecuteError(err instanceof Error ? err.message : "执行 DDL 失败");
    } finally {
      setExecuting(false);
    }
  };

  const updateColumn = (id: string, patch: Partial<TableColumnDraft>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c) =>
              c.id === id ? { ...c, ...patch } : c,
            ),
          }
        : prev,
    );
  };

  const handleDeleteOrUndoColumn = (col: TableColumnDraft) => {
    setDraft((prev) => {
      if (!prev) return prev;
      if (!col.originalName) {
        return {
          ...prev,
          columns: prev.columns.filter((c) => c.id !== col.id),
        };
      }
      return {
        ...prev,
        columns: prev.columns.map((c) =>
          c.id === col.id ? { ...c, deleted: !c.deleted } : c,
        ),
      };
    });
  };

  const handleRestoreColumn = (col: TableColumnDraft) => {
    if (!col.originalName) return;
    const orig = origColMap.get(col.originalName);
    if (!orig) return;
    updateColumn(col.id, {
      name: orig.name,
      dataType: orig.dataType,
      nullable: orig.nullable,
      defaultValue: orig.defaultValue,
      isPrimaryKey: orig.isPrimaryKey,
      comment: orig.comment,
      deleted: false,
    });
  };

  const handleAddColumn = () => {
    const defaultType =
      connection.engine === "oracle"
        ? "VARCHAR2(255)"
        : connection.engine === "mysql" || connection.engine === "dameng"
          ? "VARCHAR(255)"
          : "text";
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            columns: [
              ...prev.columns,
              {
                id: nextDraftId("col"),
                originalName: null,
                name: "",
                dataType: defaultType,
                nullable: true,
                defaultValue: null,
                isPrimaryKey: false,
                comment: null,
              },
            ],
          }
        : prev,
    );
  };

  const updateIndex = (id: string, patch: Partial<TableIndexDraft>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            indexes: prev.indexes.map((idx) =>
              idx.id === id ? { ...idx, ...patch } : idx,
            ),
          }
        : prev,
    );
  };

  const handleAddIndex = () => {
    const baseName = draft?.table.trim() || "table";
    const id = nextDraftId("idx");
    const firstCol =
      draft?.columns.find((c) => !c.deleted && c.name.trim())?.name.trim() ??
      "";
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            indexes: [
              ...prev.indexes,
              {
                id,
                originalName: null,
                name: `idx_${baseName}_${prev.indexes.length + 1}`,
                columns: firstCol ? [firstCol] : [],
                unique: false,
              },
            ],
          }
        : prev,
    );
    setRawIndexCols((prev) => ({ ...prev, [id]: firstCol }));
  };

  const updateForeignKey = (
    id: string,
    patch: Partial<TableForeignKeyDraft>,
  ) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            foreignKeys: prev.foreignKeys.map((fk) =>
              fk.id === id ? { ...fk, ...patch } : fk,
            ),
          }
        : prev,
    );
  };

  const handleAddForeignKey = () => {
    const baseName = draft?.table.trim() || "table";
    const id = nextDraftId("fk");
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            foreignKeys: [
              ...prev.foreignKeys,
              {
                id,
                originalName: null,
                name: `fk_${baseName}_${prev.foreignKeys.length + 1}`,
                columns: [],
                referencedSchema: prev.schema || null,
                referencedTable: "",
                referencedColumns: ["id"],
                onDelete: "NO ACTION",
              },
            ],
          }
        : prev,
    );
    setRawFkCols((prev) => ({ ...prev, [id]: "" }));
    setRawFkRefCols((prev) => ({ ...prev, [id]: "id" }));
  };

  const handleDiscard = () => {
    if (mode === "create") {
      setDraft(createEmptyTableDraft(connection.engine, targetSchema));
    } else if (detail) {
      setDraft(createDraftFromDetail(detail));
    }
    setRawIndexCols({});
    setRawFkCols({});
    setRawFkRefCols({});
    setNotice(null);
  };

  const copyDdlText = async (text: string) => {
    await navigator.clipboard?.writeText(text);
    setCopiedDdl(true);
    window.setTimeout(() => setCopiedDdl(false), 1500);
  };

  if (mode === "edit" && loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        加载表结构...
      </div>
    );
  }

  if (mode === "edit" && error) {
    return (
      <div className="p-4 text-xs">
        <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-destructive">
          {error}
        </div>
      </div>
    );
  }

  if (!draft) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-xs text-muted-foreground">
        <span>从左侧选表编辑 · 或新建表</span>
        <Button
          bare
          type="button"
          onClick={() => onStartCreateTable(targetSchema)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 font-medium text-foreground hover:bg-accent"
        >
          <Plus className="size-3.5" />
          新建表
        </Button>
      </div>
    );
  }

  const activeColCount = draft.columns.filter((c) => !c.deleted).length;
  const activeIdxCount = draft.indexes.filter((i) => !i.deleted).length;
  const activeFkCount = draft.foreignKeys.filter((f) => !f.deleted).length;
  const canSave = pendingStatements.length > 0 && !validationError;
  const commonTypes = DIALECT_COMMON_TYPES[connection.engine] ?? [];

  const subTabBtnClass = (active: boolean) =>
    `relative -mb-px inline-flex h-full items-center gap-1.5 border-b-2 px-1 text-xs transition-colors ${
      active
        ? "border-foreground font-medium text-foreground"
        : "border-transparent text-muted-foreground hover:text-foreground"
    }`;

  const showCommentInput = toolbarWidth >= 560;
  const showAllDesignerActions = toolbarWidth >= 790;
  const showPrimarySecondaryActions = toolbarWidth >= 660;

  const designerOverflowItems: ToolbarOverflowItem[] = [];
  if (mode === "edit" && detail) {
    if (!showPrimarySecondaryActions) {
      designerOverflowItems.push({
        type: "item",
        id: "open-data",
        label: "查看表数据",
        icon: <Table2 className="size-3.5" />,
        onSelect: () => onOpenTableData(detail.schema, detail.table),
      });
    }
    if (!showAllDesignerActions) {
      designerOverflowItems.push(
        {
          type: "item",
          id: "create-table",
          label: "新建表",
          icon: <Plus className="size-3.5" />,
          onSelect: () => onStartCreateTable(detail.schema),
        },
        {
          type: "item",
          id: "discard",
          label: "丢弃更改",
          icon: <RotateCcw className="size-3.5" />,
          disabled: pendingStatements.length === 0,
          onSelect: handleDiscard,
        },
      );
    }
  } else if (mode === "create" && !showPrimarySecondaryActions) {
    designerOverflowItems.push({
      type: "item",
      id: "cancel-create",
      label: "取消",
      icon: <X className="size-3.5" />,
      onSelect: onCancelCreate,
    });
  }
  if (!showPrimarySecondaryActions) {
    designerOverflowItems.push({
      type: "item",
      id: "preview-sql",
      label: "预览 SQL",
      icon: <Code2 className="size-3.5" />,
      disabled: !canSave,
      onSelect: openPreviewModal,
    });
  }

  return (
    <div
      data-testid="table-structure-designer"
      className="flex h-full min-h-0 flex-col overflow-hidden text-xs"
    >
      {/* 顶部表名 / 注释 / 操作栏（始终单行 40px，与左侧搜索栏底线 0px 齐平，溢出收入「···」） */}
      <div
        ref={toolbarRef}
        data-testid="database-designer-toolbar"
        className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-2 overflow-hidden border-b border-border/60 px-3"
      >
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5">
          {mode === "create" && availableSchemas.length > 1 ? (
            <Select
              value={draft.schema}
              onValueChange={(val) =>
                setDraft((prev) => (prev ? { ...prev, schema: val } : prev))
              }
            >
              <SelectTrigger
                aria-label="目标模式"
                className="h-7 w-auto min-w-[80px] shrink-0 rounded-md border-border/80 bg-background px-2 py-0 font-mono text-xs leading-none"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-[130]">
                {availableSchemas.map((s) => (
                  <SelectItem
                    key={s}
                    value={s}
                    className="py-1 font-mono text-xs"
                  >
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : draft.schema ? (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {draft.schema}
            </span>
          ) : null}
          <input
            type="text"
            data-testid="designer-table-name-input"
            aria-label="表名"
            value={draft.table}
            onChange={(e) => {
              setNotice(null);
              setDraft((prev) =>
                prev ? { ...prev, table: e.target.value } : prev,
              );
            }}
            placeholder={mode === "create" ? "输入新表名..." : "表名"}
            className="h-7 w-44 min-w-[96px] shrink rounded-md border border-border/80 bg-background px-2 font-mono text-xs font-medium text-foreground outline-none focus:border-foreground/50"
          />
          {showCommentInput ? (
            <input
              type="text"
              data-testid="designer-table-comment-input"
              aria-label="表注释"
              value={draft.tableComment ?? ""}
              onChange={(e) => {
                setNotice(null);
                setDraft((prev) =>
                  prev ? { ...prev, tableComment: e.target.value } : prev,
                );
              }}
              placeholder="表注释（可选）"
              className="h-7 min-w-[80px] max-w-xs flex-1 rounded-md border border-border/80 bg-background px-2 text-xs text-foreground outline-none focus:border-foreground/50"
            />
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {mode === "edit" && detail ? (
            <>
              {showPrimarySecondaryActions ? (
                <Button
                  bare
                  type="button"
                  onClick={() => onOpenTableData(detail.schema, detail.table)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 whitespace-nowrap hover:bg-accent"
                >
                  <Table2 className="size-3" />
                  查看表数据
                </Button>
              ) : null}
              {showAllDesignerActions ? (
                <>
                  <Button
                    bare
                    type="button"
                    onClick={() => onStartCreateTable(detail.schema)}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 whitespace-nowrap hover:bg-accent"
                  >
                    <Plus className="size-3" />
                    新建表
                  </Button>
                  <Button
                    bare
                    type="button"
                    disabled={pendingStatements.length === 0}
                    onClick={handleDiscard}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 whitespace-nowrap hover:bg-accent disabled:opacity-40"
                  >
                    <RotateCcw className="size-3" />
                    丢弃更改
                  </Button>
                </>
              ) : null}
            </>
          ) : showPrimarySecondaryActions ? (
            <Button
              bare
              type="button"
              onClick={onCancelCreate}
              className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/80 bg-background px-2 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              取消
            </Button>
          ) : null}
          {showPrimarySecondaryActions ? (
            <Button
              bare
              type="button"
              disabled={!canSave}
              onClick={openPreviewModal}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 whitespace-nowrap hover:bg-accent disabled:opacity-40"
            >
              <Code2 className="size-3" />
              预览 SQL
            </Button>
          ) : null}
          <ToolbarOverflowMenu items={designerOverflowItems} />
          <Button
            bare
            type="button"
            data-testid="designer-save-btn"
            disabled={!canSave}
            title={validationError ?? undefined}
            onClick={openPreviewModal}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-primary px-3 font-medium whitespace-nowrap text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
          >
            <Save className="size-3" />
            {mode === "create" ? "创建表" : "保存更改"}
            {pendingStatements.length > 0 ? (
              <span className="rounded bg-primary-foreground/20 px-1 text-[10px]">
                {pendingStatements.length}
              </span>
            ) : null}
          </Button>
        </div>
      </div>

      {/* 子标签栏 */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/60 px-3">
        <div className="flex h-full items-center gap-4">
          <Button
            bare
            type="button"
            onClick={() => setSubTab("columns")}
            className={subTabBtnClass(subTab === "columns")}
          >
            列 ({activeColCount})
          </Button>
          <Button
            bare
            type="button"
            onClick={() => setSubTab("indexes")}
            className={subTabBtnClass(subTab === "indexes")}
          >
            索引 ({activeIdxCount})
          </Button>
          <Button
            bare
            type="button"
            onClick={() => setSubTab("fks")}
            className={subTabBtnClass(subTab === "fks")}
          >
            外键 ({activeFkCount})
          </Button>
          <Button
            bare
            type="button"
            onClick={() => setSubTab("ddl")}
            className={subTabBtnClass(subTab === "ddl")}
          >
            DDL
            {pendingStatements.length > 0 ? (
              <span className="size-1.5 rounded-full bg-amber-500" />
            ) : null}
          </Button>
        </div>
        {validationError ? (
          <span className="text-[11px] text-amber-600 dark:text-amber-400">
            {validationError}
          </span>
        ) : notice ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
            <Check className="size-3" />
            {notice}
          </span>
        ) : null}
      </div>

      {/* 主编辑区 */}
      <div className="min-h-0 flex-1 overflow-auto py-3 pr-2 pl-3 [scrollbar-gutter:stable]">
        <datalist id={datalistId}>
          {commonTypes.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>

        {subTab === "columns" ? (
          <div className="space-y-2.5">
            <div className="overflow-x-auto rounded-lg border border-border/80">
              <table className="w-full min-w-[700px] border-collapse text-left">
                <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                  <tr className="border-b border-border/80">
                    <th className="w-12 px-2 py-2 text-center">主键</th>
                    <th className="px-2.5 py-2">列名</th>
                    <th className="px-2.5 py-2">数据类型</th>
                    <th className="w-12 px-2 py-2 text-center">可空</th>
                    <th className="px-2.5 py-2">默认值</th>
                    <th className="px-2.5 py-2">注释</th>
                    <th className="w-16 px-2 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {draft.columns.map((col, index) => {
                    const isAdded = col.originalName === null;
                    const isDeleted = Boolean(col.deleted);
                    const isModified =
                      !isAdded &&
                      !isDeleted &&
                      isColumnModified(col, origColMap.get(col.originalName!));
                    return (
                      <tr
                        key={col.id}
                        className={
                          isDeleted
                            ? "bg-destructive/10 opacity-60"
                            : isAdded
                              ? "bg-emerald-500/10"
                              : isModified
                                ? "bg-amber-500/10"
                                : ""
                        }
                      >
                        <td className="px-2 py-1.5 text-center">
                          <Button
                            bare
                            type="button"
                            disabled={isDeleted}
                            aria-label={`列 ${col.name || index + 1} 主键`}
                            onClick={() =>
                              updateColumn(col.id, {
                                isPrimaryKey: !col.isPrimaryKey,
                                ...(!col.isPrimaryKey
                                  ? { nullable: false }
                                  : {}),
                              })
                            }
                            className={`inline-flex size-6 items-center justify-center rounded ${
                              col.isPrimaryKey
                                ? "bg-amber-500/20 text-amber-600 dark:text-amber-400"
                                : "text-muted-foreground/40 hover:bg-accent hover:text-muted-foreground"
                            }`}
                          >
                            <KeyRound className="size-3" />
                          </Button>
                        </td>
                        <td className="px-2 py-1">
                          <input
                            type="text"
                            disabled={isDeleted}
                            aria-label={`列名 ${index + 1}`}
                            value={col.name}
                            onChange={(e) =>
                              updateColumn(col.id, { name: e.target.value })
                            }
                            placeholder="column_name"
                            className={`h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background ${
                              isDeleted ? "line-through" : ""
                            }`}
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            type="text"
                            disabled={isDeleted}
                            list={datalistId}
                            aria-label={`数据类型 ${index + 1}`}
                            value={col.dataType}
                            onChange={(e) =>
                              updateColumn(col.id, { dataType: e.target.value })
                            }
                            placeholder="varchar(255)"
                            className={`h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background ${
                              isDeleted ? "line-through" : ""
                            }`}
                          />
                        </td>
                        <td className="px-2 py-1.5 text-center">
                          <input
                            type="checkbox"
                            disabled={isDeleted || col.isPrimaryKey}
                            aria-label={`列 ${col.name || index + 1} 可空`}
                            checked={col.nullable}
                            onChange={(e) =>
                              updateColumn(col.id, {
                                nullable: e.target.checked,
                              })
                            }
                            className="size-3.5 accent-primary"
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            type="text"
                            disabled={isDeleted}
                            aria-label={`默认值 ${index + 1}`}
                            value={col.defaultValue ?? ""}
                            onChange={(e) =>
                              updateColumn(col.id, {
                                defaultValue: e.target.value,
                              })
                            }
                            placeholder="NULL"
                            className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            type="text"
                            disabled={isDeleted}
                            aria-label={`列注释 ${index + 1}`}
                            value={col.comment ?? ""}
                            onChange={(e) =>
                              updateColumn(col.id, { comment: e.target.value })
                            }
                            placeholder="—"
                            className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                          />
                        </td>
                        <td className="px-2 py-1 text-right">
                          <div className="inline-flex items-center gap-0.5">
                            {isModified ? (
                              <Button
                                bare
                                type="button"
                                title="撤销修改"
                                aria-label={`撤销列 ${col.name} 修改`}
                                onClick={() => handleRestoreColumn(col)}
                                className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                              >
                                <RotateCcw className="size-3" />
                              </Button>
                            ) : null}
                            <Button
                              bare
                              type="button"
                              title={isDeleted ? "撤销删除" : "删除列"}
                              aria-label={
                                isDeleted
                                  ? `撤销删除列 ${col.name}`
                                  : `删除列 ${col.name || index + 1}`
                              }
                              onClick={() => handleDeleteOrUndoColumn(col)}
                              className={`inline-flex size-6 items-center justify-center rounded ${
                                isDeleted
                                  ? "text-foreground hover:bg-accent"
                                  : "text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              }`}
                            >
                              {isDeleted ? (
                                <RotateCcw className="size-3" />
                              ) : (
                                <Trash2 className="size-3" />
                              )}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Button
              bare
              type="button"
              data-testid="designer-add-column-btn"
              onClick={handleAddColumn}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border/80 bg-background px-2.5 text-xs hover:bg-accent"
            >
              <Plus className="size-3" />
              添加列
            </Button>
          </div>
        ) : subTab === "indexes" ? (
          <div className="space-y-2.5">
            <div className="overflow-x-auto rounded-lg border border-border/80">
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                  <tr className="border-b border-border/80">
                    <th className="px-2.5 py-2">索引名</th>
                    <th className="px-2.5 py-2">列（逗号分隔）</th>
                    <th className="w-20 px-2 py-2 text-center">唯一</th>
                    <th className="w-16 px-2 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {draft.indexes.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        暂无索引
                      </td>
                    </tr>
                  ) : (
                    draft.indexes.map((idx, i) => {
                      const isAdded = idx.originalName === null;
                      const isDeleted = Boolean(idx.deleted);
                      const isPrimary = Boolean(idx.primary);
                      const colsText =
                        rawIndexCols[idx.id] ?? idx.columns.join(", ");
                      return (
                        <tr
                          key={idx.id}
                          className={
                            isDeleted
                              ? "bg-destructive/10 opacity-60"
                              : isAdded
                                ? "bg-emerald-500/10"
                                : ""
                          }
                        >
                          <td className="px-2 py-1">
                            {isPrimary ? (
                              <div className="flex h-7 items-center gap-1.5 px-1.5 font-mono">
                                <span>{idx.name}</span>
                                <span className="rounded bg-amber-500/15 px-1 text-[10px] text-amber-600 dark:text-amber-400">
                                  主键
                                </span>
                              </div>
                            ) : (
                              <input
                                type="text"
                                disabled={isDeleted}
                                aria-label={`索引名 ${i + 1}`}
                                value={idx.name}
                                onChange={(e) =>
                                  updateIndex(idx.id, { name: e.target.value })
                                }
                                className={`h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background ${
                                  isDeleted ? "line-through" : ""
                                }`}
                              />
                            )}
                          </td>
                          <td className="px-2 py-1">
                            {isPrimary ? (
                              <span className="px-1.5 font-mono text-muted-foreground">
                                {idx.columns.join(", ")}
                              </span>
                            ) : (
                              <input
                                type="text"
                                disabled={isDeleted}
                                aria-label={`索引列 ${i + 1}`}
                                value={colsText}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setRawIndexCols((prev) => ({
                                    ...prev,
                                    [idx.id]: raw,
                                  }));
                                  updateIndex(idx.id, {
                                    columns: parseCommaList(raw),
                                  });
                                }}
                                placeholder="col1, col2"
                                className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                              />
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            <input
                              type="checkbox"
                              disabled={isPrimary || isDeleted}
                              aria-label={`索引 ${idx.name || i + 1} 唯一`}
                              checked={idx.unique}
                              onChange={(e) =>
                                updateIndex(idx.id, {
                                  unique: e.target.checked,
                                })
                              }
                              className="size-3.5 accent-primary"
                            />
                          </td>
                          <td className="px-2 py-1 text-right">
                            {isPrimary ? (
                              <span className="text-[10px] text-muted-foreground">
                                —
                              </span>
                            ) : (
                              <Button
                                bare
                                type="button"
                                title={isDeleted ? "撤销删除" : "删除索引"}
                                aria-label={
                                  isDeleted
                                    ? `撤销删除索引 ${idx.name}`
                                    : `删除索引 ${idx.name || i + 1}`
                                }
                                onClick={() =>
                                  setDraft((prev) => {
                                    if (!prev) return prev;
                                    if (!idx.originalName) {
                                      return {
                                        ...prev,
                                        indexes: prev.indexes.filter(
                                          (x) => x.id !== idx.id,
                                        ),
                                      };
                                    }
                                    return {
                                      ...prev,
                                      indexes: prev.indexes.map((x) =>
                                        x.id === idx.id
                                          ? { ...x, deleted: !x.deleted }
                                          : x,
                                      ),
                                    };
                                  })
                                }
                                className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              >
                                {isDeleted ? (
                                  <RotateCcw className="size-3" />
                                ) : (
                                  <Trash2 className="size-3" />
                                )}
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <Button
              bare
              type="button"
              data-testid="designer-add-index-btn"
              onClick={handleAddIndex}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border/80 bg-background px-2.5 text-xs hover:bg-accent"
            >
              <Plus className="size-3" />
              添加索引
            </Button>
          </div>
        ) : subTab === "fks" ? (
          <div className="space-y-2.5">
            <div className="overflow-x-auto rounded-lg border border-border/80">
              <table className="w-full min-w-[740px] border-collapse text-left">
                <thead className="bg-muted/50 text-[11px] text-muted-foreground">
                  <tr className="border-b border-border/80">
                    <th className="px-2.5 py-2">约束名</th>
                    <th className="px-2.5 py-2">本表列</th>
                    <th className="px-2.5 py-2">引用模式</th>
                    <th className="px-2.5 py-2">引用表</th>
                    <th className="px-2.5 py-2">引用列</th>
                    <th className="w-32 px-2.5 py-2">删除行为</th>
                    <th className="w-16 px-2 py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {draft.foreignKeys.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        暂无外键
                      </td>
                    </tr>
                  ) : (
                    draft.foreignKeys.map((fk, i) => {
                      const isAdded = fk.originalName === null;
                      const isDeleted = Boolean(fk.deleted);
                      const colsText =
                        rawFkCols[fk.id] ?? fk.columns.join(", ");
                      const refColsText =
                        rawFkRefCols[fk.id] ?? fk.referencedColumns.join(", ");
                      const deleteAction =
                        (fk.onDelete ?? "").trim().toUpperCase() || "NO ACTION";
                      return (
                        <tr
                          key={fk.id}
                          className={
                            isDeleted
                              ? "bg-destructive/10 opacity-60"
                              : isAdded
                                ? "bg-emerald-500/10"
                                : ""
                          }
                        >
                          <td className="px-2 py-1">
                            <input
                              type="text"
                              disabled={isDeleted}
                              aria-label={`外键名 ${i + 1}`}
                              value={fk.name}
                              onChange={(e) =>
                                updateForeignKey(fk.id, {
                                  name: e.target.value,
                                })
                              }
                              className={`h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background ${
                                isDeleted ? "line-through" : ""
                              }`}
                            />
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type="text"
                              disabled={isDeleted}
                              aria-label={`外键本表列 ${i + 1}`}
                              value={colsText}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setRawFkCols((prev) => ({
                                  ...prev,
                                  [fk.id]: raw,
                                }));
                                updateForeignKey(fk.id, {
                                  columns: parseCommaList(raw),
                                });
                              }}
                              placeholder="user_id"
                              className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type="text"
                              disabled={isDeleted}
                              aria-label={`外键引用模式 ${i + 1}`}
                              value={fk.referencedSchema ?? ""}
                              onChange={(e) =>
                                updateForeignKey(fk.id, {
                                  referencedSchema: e.target.value || null,
                                })
                              }
                              placeholder={draft.schema || "public"}
                              className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type="text"
                              disabled={isDeleted}
                              aria-label={`外键引用表 ${i + 1}`}
                              value={fk.referencedTable}
                              onChange={(e) =>
                                updateForeignKey(fk.id, {
                                  referencedTable: e.target.value,
                                })
                              }
                              placeholder="users"
                              className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type="text"
                              disabled={isDeleted}
                              aria-label={`外键引用列 ${i + 1}`}
                              value={refColsText}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setRawFkRefCols((prev) => ({
                                  ...prev,
                                  [fk.id]: raw,
                                }));
                                updateForeignKey(fk.id, {
                                  referencedColumns: parseCommaList(raw),
                                });
                              }}
                              placeholder="id"
                              className="h-7 w-full rounded border border-transparent bg-transparent px-1.5 font-mono text-xs outline-none hover:border-border/70 focus:border-foreground/50 focus:bg-background"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <Select
                              disabled={isDeleted}
                              value={deleteAction}
                              onValueChange={(val) =>
                                updateForeignKey(fk.id, { onDelete: val })
                              }
                            >
                              <SelectTrigger
                                aria-label={`外键删除行为 ${i + 1}`}
                                className="h-7 w-full rounded-md border-border/70 bg-background px-2 py-0 text-[11px] leading-none"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="z-[130]">
                                {FOREIGN_KEY_DELETE_ACTIONS.map((action) => (
                                  <SelectItem
                                    key={action}
                                    value={action}
                                    className="py-1 text-xs"
                                  >
                                    {action}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </td>
                          <td className="px-2 py-1 text-right">
                            <Button
                              bare
                              type="button"
                              title={isDeleted ? "撤销删除" : "删除外键"}
                              aria-label={
                                isDeleted
                                  ? `撤销删除外键 ${fk.name}`
                                  : `删除外键 ${fk.name || i + 1}`
                              }
                              onClick={() =>
                                setDraft((prev) => {
                                  if (!prev) return prev;
                                  if (!fk.originalName) {
                                    return {
                                      ...prev,
                                      foreignKeys: prev.foreignKeys.filter(
                                        (x) => x.id !== fk.id,
                                      ),
                                    };
                                  }
                                  return {
                                    ...prev,
                                    foreignKeys: prev.foreignKeys.map((x) =>
                                      x.id === fk.id
                                        ? { ...x, deleted: !x.deleted }
                                        : x,
                                    ),
                                  };
                                })
                              }
                              className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              {isDeleted ? (
                                <RotateCcw className="size-3" />
                              ) : (
                                <Trash2 className="size-3" />
                              )}
                            </Button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <Button
              bare
              type="button"
              data-testid="designer-add-fk-btn"
              onClick={handleAddForeignKey}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border/80 bg-background px-2.5 text-xs hover:bg-accent"
            >
              <Plus className="size-3" />
              添加外键
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {pendingStatements.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">
                    待执行 SQL ({pendingStatements.length})
                  </span>
                  <Button
                    bare
                    type="button"
                    onClick={() =>
                      void copyDdlText(pendingStatements.join("\n\n"))
                    }
                    className="inline-flex h-6 items-center gap-1 rounded border border-border/80 px-2 text-[11px] hover:bg-accent"
                  >
                    {copiedDdl ? (
                      <Check className="size-3" />
                    ) : (
                      <Copy className="size-3" />
                    )}
                    {copiedDdl ? "已复制" : "复制"}
                  </Button>
                </div>
                <pre className="overflow-auto rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 font-mono text-[11px] whitespace-pre-wrap [scrollbar-gutter:stable]">
                  {pendingStatements.join("\n\n")}
                </pre>
              </div>
            ) : null}

            {mode === "edit" && detail?.ddl ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-muted-foreground">
                    建表 DDL
                  </span>
                  {pendingStatements.length === 0 ? (
                    <Button
                      bare
                      type="button"
                      onClick={() => void copyDdlText(detail.ddl ?? "")}
                      className="inline-flex h-6 items-center gap-1 rounded border border-border/80 px-2 text-[11px] hover:bg-accent"
                    >
                      {copiedDdl ? (
                        <Check className="size-3" />
                      ) : (
                        <Copy className="size-3" />
                      )}
                      {copiedDdl ? "已复制" : "复制"}
                    </Button>
                  ) : null}
                </div>
                <pre className="overflow-auto rounded-lg border border-border/80 bg-muted/30 p-3 font-mono text-[11px] whitespace-pre-wrap [scrollbar-gutter:stable]">
                  {detail.ddl}
                </pre>
              </div>
            ) : pendingStatements.length === 0 ? (
              <div className="py-8 text-center text-muted-foreground">
                暂无待生成的 DDL 语句
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* 可编辑 DDL 预览与执行弹窗 */}
      {previewOpen ? (
        <DatabaseDialogPortal>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="预览并执行 SQL"
            data-testid="database-ddl-preview-dialog"
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !executing) {
                setPreviewOpen(false);
              }
            }}
          >
            <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border/80 bg-background shadow-2xl">
              <div className="flex items-center justify-between border-b border-border/70 px-5 py-3.5">
                <h3 className="text-sm font-semibold text-foreground">
                  {mode === "create" ? "预览建表 SQL" : "预览变更 SQL"}
                </h3>
                <Button
                  bare
                  type="button"
                  disabled={executing}
                  aria-label="关闭预览"
                  onClick={() => setPreviewOpen(false)}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                >
                  <X className="size-4" />
                </Button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-3 p-5 text-xs">
                <p className="text-muted-foreground">
                  执行前可修改 SQL · 提交至「{connection.name}」
                </p>
                <textarea
                  data-testid="designer-ddl-textarea"
                  aria-label="待执行 DDL"
                  value={editableSql}
                  onChange={(e) => setEditableSql(e.target.value)}
                  spellCheck={false}
                  rows={12}
                  className="min-h-[200px] w-full flex-1 resize-y rounded-lg border border-border/80 bg-muted/20 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-foreground/50 [scrollbar-gutter:stable]"
                />
                {executeError ? (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                    {executeError}
                  </div>
                ) : null}
              </div>
              <div className="flex items-center justify-between border-t border-border/70 px-5 py-3">
                <Button
                  bare
                  type="button"
                  disabled={executing}
                  onClick={() => {
                    setEditableSql(pendingStatements.join("\n\n"));
                    setExecuteError(null);
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                >
                  <RotateCcw className="size-3" />
                  重置
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    bare
                    type="button"
                    disabled={executing}
                    onClick={() => setPreviewOpen(false)}
                    className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    取消
                  </Button>
                  <Button
                    bare
                    type="button"
                    data-testid="designer-ddl-execute-btn"
                    disabled={executing || !editableSql.trim()}
                    onClick={() => void handleExecuteDdl()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
                  >
                    {executing ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : null}
                    确认执行
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </DatabaseDialogPortal>
      ) : null}
    </div>
  );
}
