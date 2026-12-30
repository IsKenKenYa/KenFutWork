"use client";

import type {
  DatabaseConnectionSummary,
  DatabaseRedisKeyDetailResponse,
  DatabaseRedisKeyEntry,
} from "@kenfutwork/shared";
import { OptionSelect } from "@kenfutwork/ui";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DatabaseActionDialog,
  DatabaseDialogPortal,
} from "./DatabaseActionDialog";
import { databaseApi } from "./database-api";

export interface RedisBrowserPanelProps {
  connection: DatabaseConnectionSummary;
  selectedDb?: number;
  onDbChange?: (db: number) => void;
}

interface TreeNode {
  name: string;
  fullPath: string;
  children: Map<string, TreeNode>;
  entry?: DatabaseRedisKeyEntry;
}

function buildKeyTree(
  keys: readonly DatabaseRedisKeyEntry[],
  separator: string,
): TreeNode {
  const root: TreeNode = { name: "", fullPath: "", children: new Map() };
  const sep = separator || ":";
  for (const entry of keys) {
    const parts = entry.key.split(sep).filter(Boolean);
    if (parts.length <= 1) {
      root.children.set(`__leaf:${entry.key}`, {
        name: entry.key,
        fullPath: entry.key,
        children: new Map(),
        entry,
      });
      continue;
    }
    let current = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      acc = acc ? `${acc}${sep}${part}` : part;
      const isLast = i === parts.length - 1;
      const nodeKey = isLast ? `__leaf:${entry.key}` : `__dir:${acc}`;
      let next = current.children.get(nodeKey);
      if (!next) {
        next = {
          name: isLast ? entry.key : part,
          fullPath: acc,
          children: new Map(),
          ...(isLast ? { entry } : {}),
        };
        current.children.set(nodeKey, next);
      }
      current = next;
    }
  }
  return root;
}

const TYPE_BADGE: Record<string, string> = {
  string: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  hash: "bg-purple-500/15 text-purple-600 dark:text-purple-400",
  list: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  set: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  zset: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
  stream: "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400",
};

export function RedisBrowserPanel({
  connection,
  selectedDb,
  onDbChange,
}: RedisBrowserPanelProps) {
  const [dbIndex, setDbIndex] = useState(
    selectedDb ?? connection.options.redisDb ?? 0,
  );
  const [pattern, setPattern] = useState("*");
  const [keys, setKeys] = useState<DatabaseRedisKeyEntry[]>([]);
  const [dbSize, setDbSize] = useState(0);
  const [cursor, setCursor] = useState("0");
  const [done, setDone] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<DatabaseRedisKeyDetailResponse | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [editValueText, setEditValueText] = useState("");
  const [prettyJson, setPrettyJson] = useState(false);
  const [ttlInput, setTtlInput] = useState("");
  const [renameInput, setRenameInput] = useState("");
  const [mutating, setMutating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // 新建 Key / 删除确认弹窗
  const [showCreate, setShowCreate] = useState(false);
  const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyType, setNewKeyType] = useState<
    "string" | "hash" | "list" | "set" | "zset"
  >("string");
  const [newKeyValue, setNewKeyValue] = useState("");
  const [newKeyTtl, setNewKeyTtl] = useState("");

  // 命令控制台
  const [showConsole, setShowConsole] = useState(true);
  const [cmdInput, setCmdInput] = useState("PING");
  const [cmdRunning, setCmdRunning] = useState(false);
  const [cmdOutput, setCmdOutput] = useState<string | null>(null);

  const runScan = useCallback(
    async (append: boolean, startCursor = "0") => {
      setScanning(true);
      setScanError(null);
      try {
        const res = await databaseApi.redisScan(connection.id, {
          db: dbIndex,
          pattern: pattern.trim() || "*",
          cursor: startCursor,
          count: 100,
        });
        setDbSize(res.dbSize);
        setCursor(res.cursor);
        setDone(res.done);
        setKeys((prev) => {
          if (!append) return res.keys;
          const existing = new Set(prev.map((k) => k.key));
          return [...prev, ...res.keys.filter((k) => !existing.has(k.key))];
        });
      } catch (err) {
        setScanError(err instanceof Error ? err.message : "SCAN 扫描失败");
      } finally {
        setScanning(false);
      }
    },
    [connection.id, dbIndex, pattern],
  );

  useEffect(() => {
    setDbIndex(selectedDb ?? connection.options.redisDb ?? 0);
  }, [connection.id, connection.options.redisDb, selectedDb]);

  useEffect(() => {
    setSelectedKey(null);
    setDetail(null);
    void runScan(false, "0");
  }, [runScan]);

  const loadKeyDetail = useCallback(
    async (key: string) => {
      setSelectedKey(key);
      setDetailLoading(true);
      setNotice(null);
      try {
        const res = await databaseApi.redisGetKey(connection.id, {
          db: dbIndex,
          key,
        });
        setDetail(res);
        setTtlInput(String(res.ttl));
        setRenameInput(res.key);
        if (res.type === "string") {
          setEditValueText(
            typeof res.value === "string"
              ? res.value
              : JSON.stringify(res.value ?? ""),
          );
        } else {
          setEditValueText(JSON.stringify(res.value, null, 2));
        }
      } catch (err) {
        setScanError(err instanceof Error ? err.message : "读取 Key 详情失败");
      } finally {
        setDetailLoading(false);
      }
    },
    [connection.id, dbIndex],
  );

  const keyTree = useMemo(
    () => buildKeyTree(keys, connection.options.redisKeySeparator || ":"),
    [keys, connection.options.redisKeySeparator],
  );

  const handleSaveValue = async () => {
    if (!detail) return;
    setMutating(true);
    setNotice(null);
    try {
      let parsedValue: unknown = editValueText;
      if (detail.type !== "string") {
        parsedValue = JSON.parse(editValueText);
      }
      const res = await databaseApi.redisMutateKey(connection.id, {
        db: dbIndex,
        action: "set",
        key: detail.key,
        type: detail.type as "string" | "hash" | "list" | "set" | "zset",
        value: parsedValue,
      });
      setNotice(res.message);
      await loadKeyDetail(detail.key);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "保存 Key 值失败");
    } finally {
      setMutating(false);
    }
  };

  const handleUpdateTtl = async () => {
    if (!detail) return;
    const ttlSeconds = Number.parseInt(ttlInput, 10);
    if (!Number.isFinite(ttlSeconds) || ttlSeconds < -1) return;
    setMutating(true);
    try {
      const res = await databaseApi.redisMutateKey(connection.id, {
        db: dbIndex,
        action: "ttl",
        key: detail.key,
        ttlSeconds,
      });
      setNotice(res.message);
      await loadKeyDetail(detail.key);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "设置 TTL 失败");
    } finally {
      setMutating(false);
    }
  };

  const handleRenameKey = async () => {
    if (!detail || !renameInput.trim() || renameInput.trim() === detail.key) {
      return;
    }
    setMutating(true);
    try {
      const nextKey = renameInput.trim();
      const res = await databaseApi.redisMutateKey(connection.id, {
        db: dbIndex,
        action: "rename",
        key: detail.key,
        newKey: nextKey,
      });
      setNotice(res.message);
      await runScan(false, "0");
      await loadKeyDetail(nextKey);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "重命名失败");
    } finally {
      setMutating(false);
    }
  };

  const handleDeleteKey = () => {
    if (!detail) return;
    setPendingDeleteKey(detail.key);
  };

  const confirmDeleteKey = async () => {
    if (!pendingDeleteKey) return;
    const keyToDelete = pendingDeleteKey;
    setPendingDeleteKey(null);
    setMutating(true);
    try {
      await databaseApi.redisMutateKey(connection.id, {
        db: dbIndex,
        action: "delete",
        key: keyToDelete,
      });
      setDetail(null);
      setSelectedKey(null);
      setNotice(`已删除 Key：${keyToDelete}`);
      await runScan(false, "0");
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setMutating(false);
    }
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return;
    setMutating(true);
    try {
      let parsed: unknown = newKeyValue;
      if (newKeyType !== "string") {
        parsed = JSON.parse(
          newKeyValue || (newKeyType === "hash" ? "{}" : "[]"),
        );
      }
      const ttl = newKeyTtl.trim() ? Number.parseInt(newKeyTtl, 10) : undefined;
      await databaseApi.redisMutateKey(connection.id, {
        db: dbIndex,
        action: "set",
        key: newKeyName.trim(),
        type: newKeyType,
        value: parsed,
        ...(ttl !== undefined && Number.isFinite(ttl)
          ? { ttlSeconds: ttl }
          : {}),
      });
      const createdName = newKeyName.trim();
      setShowCreate(false);
      setNewKeyName("");
      setNewKeyValue("");
      setNewKeyTtl("");
      await runScan(false, "0");
      await loadKeyDetail(createdName);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "新建 Key 失败");
    } finally {
      setMutating(false);
    }
  };

  const handleRunCommand = async () => {
    if (!cmdInput.trim()) return;
    setCmdRunning(true);
    try {
      const res = await databaseApi.executeQuery(connection.id, {
        sql: cmdInput.trim(),
        database: String(dbIndex),
        dryRun: false,
        readOnly: false,
      });
      const payload =
        res.rawValue !== undefined
          ? typeof res.rawValue === "string"
            ? res.rawValue
            : JSON.stringify(res.rawValue, null, 2)
          : JSON.stringify(res.rows, null, 2);
      setCmdOutput(
        `[${res.classification.category} · ${res.durationMs} ms]\n${payload}`,
      );
    } catch (err) {
      setCmdOutput(`错误：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCmdRunning(false);
    }
  };

  const renderTree = (node: TreeNode, depth = 0) => {
    const entries = [...node.children.values()].sort((a, b) => {
      const aDir = !a.entry;
      const bDir = !b.entry;
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return entries.map((child) => {
      if (child.entry) {
        const active = selectedKey === child.entry.key;
        return (
          <Button
            bare
            key={child.entry.key}
            type="button"
            onClick={() => void loadKeyDetail(child.entry!.key)}
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs ${
              active
                ? "bg-primary/15 text-primary font-medium"
                : "text-foreground hover:bg-accent"
            }`}
          >
            <KeyRound className="size-3 shrink-0 opacity-60" />
            <span className="min-w-0 flex-1 truncate font-mono">
              {child.entry.key}
            </span>
            <span
              className={`shrink-0 rounded px-1 py-0.5 text-[10px] ${
                TYPE_BADGE[child.entry.type] ?? "bg-muted text-muted-foreground"
              }`}
            >
              {child.entry.type}
            </span>
          </Button>
        );
      }

      const expanded = expandedDirs.has(child.fullPath);
      return (
        <div key={child.fullPath}>
          <Button
            bare
            type="button"
            onClick={() =>
              setExpandedDirs((prev) => {
                const next = new Set(prev);
                if (next.has(child.fullPath)) next.delete(child.fullPath);
                else next.add(child.fullPath);
                return next;
              })
            }
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            className="flex w-full items-center gap-1 rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {expanded ? (
              <ChevronDown className="size-3 shrink-0" />
            ) : (
              <ChevronRight className="size-3 shrink-0" />
            )}
            <Folder className="size-3 shrink-0 text-amber-500" />
            <span className="truncate font-mono">{child.name}</span>
          </Button>
          {expanded ? renderTree(child, depth + 1) : null}
        </div>
      );
    });
  };

  const displayedStringValue = useMemo(() => {
    if (!prettyJson || detail?.type !== "string") return editValueText;
    try {
      return JSON.stringify(JSON.parse(editValueText), null, 2);
    } catch {
      return editValueText;
    }
  }, [prettyJson, detail?.type, editValueText]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* 顶栏 */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-border/60 bg-muted/30 px-3.5 py-1 text-xs">
        <Select
          value={String(dbIndex)}
          onValueChange={(val) => {
            const next = Number(val);
            setDbIndex(next);
            onDbChange?.(next);
          }}
        >
          <SelectTrigger
            aria-label="选择 Redis 逻辑库"
            className="h-7 min-w-[72px] rounded-md border-border/80 bg-background px-2 py-0 font-mono text-xs leading-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="z-[130]">
            {Array.from({ length: 16 }, (_, i) => (
              <SelectItem
                key={i}
                value={String(i)}
                className="py-1 font-mono text-xs"
              >
                db{i}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-[160px] max-w-xs flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runScan(false, "0");
            }}
            placeholder="筛选 Key（如 user:*）"
            className="h-7 w-full rounded-md border border-border/80 bg-background pr-2.5 pl-8 font-mono text-xs outline-none focus:border-foreground/40"
          />
        </div>
        <Button
          bare
          type="button"
          disabled={scanning}
          onClick={() => void runScan(false, "0")}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-border/80 bg-background px-2.5 hover:bg-accent"
        >
          <RefreshCw className={`size-3 ${scanning ? "animate-spin" : ""}`} />
          扫描
        </Button>
        <Button
          bare
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="size-3" />
          新建 Key
        </Button>
        <span className="ml-auto text-muted-foreground">
          已加载 {keys.length} / 约 {dbSize} 个
        </span>
      </div>

      {scanError ? (
        <div className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          {scanError}
        </div>
      ) : null}
      {notice ? (
        <div className="border-b border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      {/* 主分割区：左 Key 树 + 右 Value 编辑器 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧 Key 树 */}
        <div className="flex w-64 shrink-0 flex-col border-r border-border">
          <div className="min-h-0 flex-1 overflow-y-auto py-1.5 pr-0.5 pl-1.5 [scrollbar-gutter:stable]">
            {keys.length === 0 ? (
              <div className="p-4 text-center text-xs text-muted-foreground">
                {scanning ? "扫描中..." : "当前模式未匹配到 Key"}
              </div>
            ) : (
              renderTree(keyTree)
            )}
          </div>
          {!done ? (
            <Button
              bare
              type="button"
              disabled={scanning}
              onClick={() => void runScan(true, cursor)}
              className="border-t border-border bg-muted/40 py-1.5 text-xs font-medium text-primary hover:bg-accent"
            >
              {scanning ? "加载中..." : `加载更多（cursor=${cursor}）`}
            </Button>
          ) : null}
        </div>

        {/* 右侧详情与编辑 */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {detailLoading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              加载 Key 详情...
            </div>
          ) : !detail ? (
            <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
              请从左侧选择一个 Key 查看或编辑
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col p-3 text-xs">
              <div className="mb-2 flex flex-wrap items-center gap-2 border-b border-border pb-2">
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] uppercase ${
                    TYPE_BADGE[detail.type] ?? "bg-muted"
                  }`}
                >
                  {detail.type}
                </span>
                <input
                  type="text"
                  value={renameInput}
                  onChange={(e) => setRenameInput(e.target.value)}
                  className="min-w-[160px] flex-1 rounded border border-border bg-background px-2 py-1 font-mono text-xs"
                />
                {renameInput.trim() !== detail.key ? (
                  <Button
                    bare
                    type="button"
                    disabled={mutating}
                    onClick={() => void handleRenameKey()}
                    className="rounded border border-border px-2 py-1 hover:bg-accent"
                  >
                    重命名
                  </Button>
                ) : null}
                <div className="flex items-center gap-1">
                  <Clock className="size-3.5 text-muted-foreground" />
                  <input
                    type="number"
                    value={ttlInput}
                    onChange={(e) => setTtlInput(e.target.value)}
                    className="w-20 rounded border border-border bg-background px-1.5 py-1 font-mono"
                    title="过期秒数（-1 永不过期）"
                  />
                  <Button
                    bare
                    type="button"
                    disabled={mutating}
                    onClick={() => void handleUpdateTtl()}
                    className="rounded border border-border px-2 py-1 hover:bg-accent"
                  >
                    设 TTL
                  </Button>
                </div>
                <Button
                  bare
                  type="button"
                  disabled={mutating}
                  onClick={() => void handleDeleteKey()}
                  className="inline-flex items-center gap-1 rounded border border-destructive/40 px-2 py-1 text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="size-3" />
                  删除
                </Button>
              </div>

              <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  元素/字节规模：{detail.size ?? "-"}
                  {detail.truncated ? "（已截断展示前 200 项）" : ""}
                </span>
                <div className="flex items-center gap-2">
                  {detail.type === "string" ? (
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={prettyJson}
                        onChange={(e) => setPrettyJson(e.target.checked)}
                      />
                      JSON 格式化预览
                    </label>
                  ) : null}
                  {detail.type !== "stream" ? (
                    <Button
                      bare
                      type="button"
                      disabled={mutating}
                      onClick={() => void handleSaveValue()}
                      className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                      <Save className="size-3" />
                      保存修改
                    </Button>
                  ) : null}
                </div>
              </div>

              <textarea
                value={displayedStringValue}
                readOnly={detail.type === "stream" || prettyJson}
                onChange={(e) => setEditValueText(e.target.value)}
                className="min-h-0 flex-1 resize-none rounded-md border border-border bg-muted/20 p-2.5 font-mono text-xs outline-none [scrollbar-gutter:stable] focus:border-primary"
              />
            </div>
          )}

          {/* 底部 Redis 命令控制台 */}
          <div className="border-t border-border bg-muted/20">
            <Button
              bare
              type="button"
              onClick={() => setShowConsole((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span className="flex items-center gap-1.5">
                <Terminal className="size-3.5" />
                Redis 命令控制台
              </span>
              {showConsole ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
            </Button>
            {showConsole ? (
              <div className="space-y-2 border-t border-border p-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={cmdInput}
                    onChange={(e) => setCmdInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleRunCommand();
                    }}
                    placeholder="Redis 命令（如 GET mykey）"
                    className="flex-1 rounded border border-border bg-background px-2.5 py-1 font-mono text-xs"
                  />
                  <Button
                    bare
                    type="button"
                    disabled={cmdRunning}
                    onClick={() => void handleRunCommand()}
                    className="inline-flex items-center gap-1 rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  >
                    <Play className="size-3" />
                    执行
                  </Button>
                </div>
                {cmdOutput ? (
                  <pre className="max-h-28 overflow-auto rounded border border-border bg-background p-2 font-mono text-[11px] whitespace-pre-wrap [scrollbar-gutter:stable]">
                    {cmdOutput}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* 新建 Key 弹窗 */}
      {showCreate ? (
        <DatabaseDialogPortal>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="新建 Redis Key"
            className="fixed inset-0 z-[115] flex items-center justify-center bg-black/50 p-4"
          >
            <div className="w-full max-w-md rounded-xl border border-border bg-background p-4 shadow-2xl text-xs">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  新建 Redis Key（db{dbIndex}）
                </h3>
                <Button
                  bare
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded p-1 text-muted-foreground hover:bg-accent"
                >
                  <X className="size-4" />
                </Button>
              </div>
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="Key 名称（如 session:demo:1）"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
                <div className="grid grid-cols-2 gap-2">
                  <OptionSelect
                    value={newKeyType}
                    onValueChange={(value) =>
                      setNewKeyType(
                        value as "string" | "hash" | "list" | "set" | "zset",
                      )
                    }
                    aria-label="Redis Key 类型"
                    options={[
                      { value: "string", label: "string" },
                      { value: "hash", label: "hash (JSON 对象)" },
                      { value: "list", label: "list (JSON 数组)" },
                      { value: "set", label: "set (JSON 数组)" },
                      { value: "zset", label: "zset (member/score 数组)" },
                    ]}
                    className="rounded border border-border bg-background px-2 py-1.5"
                  />
                  <input
                    type="number"
                    value={newKeyTtl}
                    onChange={(e) => setNewKeyTtl(e.target.value)}
                    placeholder="TTL 秒（留空永不过期）"
                    className="rounded border border-border bg-background px-2 py-1.5 font-mono"
                  />
                </div>
                <textarea
                  rows={4}
                  value={newKeyValue}
                  onChange={(e) => setNewKeyValue(e.target.value)}
                  placeholder={
                    newKeyType === "string"
                      ? "输入字符串值..."
                      : newKeyType === "hash"
                        ? '{"field1": "value1"}'
                        : newKeyType === "zset"
                          ? '[{"member": "a", "score": 1}]'
                          : '["item1", "item2"]'
                  }
                  className="w-full rounded border border-border bg-background p-2 font-mono"
                />
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  bare
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded border border-border px-3 py-1 hover:bg-accent"
                >
                  取消
                </Button>
                <Button
                  bare
                  type="button"
                  disabled={mutating || !newKeyName.trim()}
                  onClick={() => void handleCreateKey()}
                  className="rounded bg-primary px-3 py-1 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  创建
                </Button>
              </div>
            </div>
          </div>
        </DatabaseDialogPortal>
      ) : null}

      <DatabaseActionDialog
        open={pendingDeleteKey !== null}
        mode="confirm"
        danger
        title="删除 Redis Key"
        description={
          pendingDeleteKey
            ? `确认从 db${dbIndex} 删除「${pendingDeleteKey}」吗？删除后无法恢复。`
            : ""
        }
        confirmLabel="删除"
        onCancel={() => setPendingDeleteKey(null)}
        onConfirm={confirmDeleteKey}
      />
    </div>
  );
}
