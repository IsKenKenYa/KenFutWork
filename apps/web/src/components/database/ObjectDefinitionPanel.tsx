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
  Play,
  RefreshCw,
  Shapes,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { databaseApi } from "./database-api";
import type { DatabaseSelectedObject } from "./database-store";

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
  onOpenInSql: (sql: string, title: string) => void;
}

export function ObjectDefinitionPanel({
  connection,
  target,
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

  useEffect(() => {
    void loadDefinition();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadDefinition]);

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
  const dirty =
    Boolean(data?.definition) && definitionText !== data?.definition;

  const copyDefinition = async () => {
    if (!data?.definition) return;
    await navigator.clipboard?.writeText(definitionText || data.definition);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const runDefinition = async () => {
    const sql = definitionText.trim();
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
          onClick={() => void loadDefinition()}
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
        <button
          type="button"
          data-testid="database-object-definition-copy"
          onClick={() => void copyDefinition()}
          disabled={!data?.definition}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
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
          data-testid="database-object-definition-run"
          onClick={() => void runDefinition()}
          disabled={
            !data?.definition || saving || definitionText.trim().length === 0
          }
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 transition-colors disabled:opacity-40 ${
            dirty
              ? "text-primary hover:bg-primary/10"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          {saving ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Play className="size-3.5" />
          )}
          {saving ? "执行中" : "执行"}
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
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <FileCode2 className="size-3.5" />在 SQL 中打开
        </button>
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
        <textarea
          data-testid="database-object-definition-input"
          aria-label="对象定义"
          spellCheck={false}
          value={definitionText}
          onChange={(event) => setDefinitionText(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              void runDefinition();
            }
          }}
          className="min-h-0 flex-1 resize-none overflow-auto bg-transparent p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground/90 outline-none [scrollbar-gutter:stable]"
        />
      ) : (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted-foreground">
          {data?.note ?? "该对象暂无可显示的定义"}
        </div>
      )}
    </div>
  );
}
