"use client";

import type {
  DatabaseConnectionSummary,
  DatabaseObjectDefinitionKind,
  DatabaseObjectDefinitionResponse,
} from "@kenfutwork/shared";
import {
  Braces,
  Check,
  Copy,
  FileCode2,
  FunctionSquare,
  Hash,
  ListTree,
  Loader2,
  type LucideIcon,
  Pencil,
  Play,
  RefreshCw,
  Shapes,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { databaseApi } from "./database-api";
import type { DatabaseSelectedObject } from "./database-store";
import { SqlCodeEditor } from "./SqlCodeEditor";

const KIND_META: Record<
  DatabaseObjectDefinitionKind,
  { label: string; icon: LucideIcon; detailLabel: string }
> = {
  index: { label: "索引", icon: ListTree, detailLabel: "定义" },
  procedure: { label: "存储过程", icon: Braces, detailLabel: "参数" },
  function: { label: "函数", icon: FunctionSquare, detailLabel: "参数" },
  sequence: { label: "序列", icon: Hash, detailLabel: "类型" },
  trigger: { label: "触发器", icon: Zap, detailLabel: "时机" },
  data_type: { label: "数据类型", icon: Shapes, detailLabel: "类别" },
};

export interface ObjectDefinitionPanelProps {
  connection: DatabaseConnectionSummary;
  target: DatabaseSelectedObject | null;
  /** 递增时把焦点移到编辑器（对象菜单「编辑」）。 */
  editRequestSeq?: number;
  /** 从菜单「编辑」打开时直接进入编辑态。 */
  startEditing?: boolean;
  onOpenInSql: (sql: string, title: string) => void;
}

export function ObjectDefinitionPanel({
  connection,
  target,
  editRequestSeq = 0,
  startEditing = false,
  onOpenInSql,
}: ObjectDefinitionPanelProps) {
  const [data, setData] = useState<DatabaseObjectDefinitionResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [definitionText, setDefinitionText] = useState("");
  const [saving, setSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [focusSeq, setFocusSeq] = useState(0);
  const [notice, setNotice] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const requestSeqRef = useRef(0);

  const loadDefinition = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    if (!target) {
      setData(null);
      setDefinitionText("");
      setError(null);
      setNotice(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const result = await databaseApi.getObjectDefinition(connection.id, {
        schema: target.schema,
        kind: target.kind,
        name: target.name,
        ...(target.tableName ? { tableName: target.tableName } : {}),
      });
      if (requestSeqRef.current !== seq) return;
      setData(result);
      setDefinitionText(result.definition ?? "");
    } catch (cause) {
      if (requestSeqRef.current !== seq) return;
      setData(null);
      setDefinitionText("");
      setError(cause instanceof Error ? cause.message : "读取对象定义失败");
    } finally {
      if (requestSeqRef.current === seq) setLoading(false);
    }
  }, [connection.id, target]);

  const targetKey = target
    ? `${target.schema}:${target.kind}:${target.name}:${target.tableName ?? ""}`
    : "";

  useEffect(() => {
    void loadDefinition();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadDefinition]);

  useEffect(() => {
    setIsEditing(false);
    setNotice(null);
  }, [targetKey]);

  useEffect(() => {
    if (!startEditing) return;
    setIsEditing(true);
    setFocusSeq((value) => value + 1);
  }, [startEditing, editRequestSeq]);

  if (!target) {
    return (
      <div
        data-testid="database-object-definition-panel"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
      >
        <FileCode2 className="size-8 opacity-50" />
        <span>从左侧选择对象</span>
      </div>
    );
  }

  const meta = KIND_META[target.kind];
  const KindIcon = meta.icon;
  const qualified = `${target.schema}.${target.name}`;

  const copyDefinition = async () => {
    if (!data?.definition) return;
    await navigator.clipboard?.writeText(definitionText || data.definition);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const startEditingObject = () => {
    setIsEditing(true);
    setFocusSeq((value) => value + 1);
  };

  const cancelEditing = () => {
    setDefinitionText(data?.definition ?? "");
    setIsEditing(false);
    setNotice(null);
  };

  const runDefinition = async (sqlOverride?: string) => {
    const sql = (sqlOverride ?? definitionText).trim();
    if (!sql || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      await databaseApi.executeQuery(connection.id, {
        sql,
        schema: target.schema,
        dryRun: false,
        readOnly: false,
      });
      setIsEditing(false);
      await loadDefinition();
      setNotice({ kind: "success", text: "已执行" });
    } catch (cause) {
      setNotice({
        kind: "error",
        text: cause instanceof Error ? cause.message : "执行失败",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="database-object-definition-panel"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 px-3 text-xs">
        <KindIcon className="size-3.5 shrink-0 text-amber-600/80 dark:text-amber-400/80" />
        <span className="shrink-0 font-medium">{meta.label}</span>
        <span className="min-w-0 truncate font-mono text-muted-foreground">
          {qualified}
        </span>
        <span className="grow" />
        <button
          type="button"
          data-testid="database-object-definition-refresh"
          aria-label="刷新对象定义"
          title="刷新"
          onClick={() => {
            setIsEditing(false);
            void loadDefinition();
          }}
          className="inline-flex size-7 items-center justify-center rounded-md text-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
        <button
          type="button"
          data-testid="database-object-definition-copy"
          onClick={() => void copyDefinition()}
          disabled={!data?.definition}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-foreground/80 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          {copied ? (
            <Check className="size-3.5" />
          ) : (
            <Copy className="size-3.5" />
          )}
          {copied ? "已复制" : "复制"}
        </button>
        <button
          type="button"
          data-testid="database-object-definition-open-sql"
          onClick={() => {
            if (definitionText.trim()) {
              onOpenInSql(definitionText, `${meta.label} ${target.name}`);
            }
          }}
          disabled={!data?.definition}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-foreground/80 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <FileCode2 className="size-3.5" />在 SQL 中打开
        </button>
        {isEditing ? (
          <>
            <button
              type="button"
              data-testid="database-object-definition-cancel"
              onClick={cancelEditing}
              disabled={saving}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-foreground/80 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <X className="size-3.5" />
              取消
            </button>
            <button
              type="button"
              data-testid="database-object-definition-run"
              onClick={() => void runDefinition()}
              disabled={
                !data?.definition ||
                saving ||
                definitionText.trim().length === 0
              }
              className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-3 font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Play className="size-3.5" />
              )}
              {saving ? "执行中" : "执行"}
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="database-object-definition-edit"
            onClick={startEditingObject}
            disabled={!data?.definition}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-3 font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
          >
            <Pencil className="size-3.5" />
            编辑
          </button>
        )}
      </div>

      {target.tableName || target.detail ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border/40 px-3 py-1.5 text-[11px] text-muted-foreground">
          {target.tableName ? (
            <span className="min-w-0">
              所属表{" "}
              <span className="font-mono text-foreground/80">
                {target.tableName}
              </span>
            </span>
          ) : null}
          {target.detail ? (
            <span className="min-w-0 truncate">
              {meta.detailLabel}{" "}
              <span className="font-mono text-foreground/80">
                {target.detail}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div
          data-testid="database-object-definition-notice"
          role="status"
          className={`shrink-0 border-b px-3 py-1.5 text-[11px] ${
            notice.kind === "error"
              ? "border-destructive/30 bg-destructive/10 text-destructive"
              : "border-border/40 bg-muted/20 text-muted-foreground"
          }`}
        >
          {notice.text}
        </div>
      ) : null}

      {loading && !data ? (
        <div className="flex flex-1 items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          读取定义...
        </div>
      ) : error ? (
        <div className="m-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : data?.definition ? (
        <div
          data-testid="database-object-definition-editor"
          className="min-h-0 flex-1 overflow-hidden"
        >
          <SqlCodeEditor
            value={definitionText}
            onChange={setDefinitionText}
            engine={connection.engine}
            placeholder="编辑对象定义 SQL"
            readOnly={!isEditing}
            {...(isEditing
              ? {
                  onRun: (text: string) => {
                    void runDefinition(text);
                  },
                }
              : {})}
            focusRequest={focusSeq}
          />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted-foreground">
          {data?.note ?? "该对象暂无可显示的定义"}
        </div>
      )}
    </div>
  );
}
