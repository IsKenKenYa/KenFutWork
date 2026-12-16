"use client";

import {
  buildDatabaseCategoryRulesForPreset,
  DATABASE_HIGH_RISK_CATEGORIES,
  DATABASE_OPERATION_CATEGORIES,
  type DatabaseAuditLogEntry,
  type DatabaseConnectionSummary,
  type DatabaseDriverStatusResponse,
  type DatabaseOperationCategory,
  type DatabasePermissionAction,
  type DatabasePermissionPolicy,
  type DatabasePolicyPreset,
} from "@kenfutwork/shared";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  EyeOff,
  HardDrive,
  Loader2,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  User,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { databaseApi } from "./database-api";

const CATEGORY_INFO: Record<
  DatabaseOperationCategory,
  { title: string; examples: string; note?: string }
> = {
  META_READ: {
    title: "元数据只读",
    examples:
      "查表/列/索引、SHOW、DESCRIBE、EXPLAIN（不含 ANALYZE）、Redis INFO/TTL/SCAN",
  },
  DATA_READ: {
    title: "数据只读",
    examples:
      "SELECT（只读，不含 SELECT INTO / FOR UPDATE / 写 CTE）、Redis GET/HGETALL",
  },
  DATA_WRITE_SAFE: {
    title: "受控写入",
    examples: "INSERT、带 WHERE 的 UPDATE、Redis SET/HSET/RPUSH/EXPIRE",
  },
  DATA_DELETE: {
    title: "数据删除",
    examples: "DELETE（无 WHERE 强警告）、Redis DEL/UNLINK",
    note: "高危",
  },
  SCHEMA_CREATE: {
    title: "结构变更（非破坏）",
    examples: "CREATE TABLE / INDEX / VIEW、ALTER ADD COLUMN",
  },
  SCHEMA_DESTRUCTIVE: {
    title: "破坏性结构变更",
    examples: "DROP、TRUNCATE、ALTER DROP/RENAME、Redis FLUSHDB/FLUSHALL",
    note: "高危",
  },
  ACCESS_CONTROL: {
    title: "权限与账号（DCL）",
    examples: "GRANT、REVOKE、CREATE/ALTER USER、Redis ACL",
    note: "高危",
  },
  TX_CONTROL: {
    title: "事务控制（TCL）",
    examples:
      "原始 BEGIN / COMMIT / ROLLBACK / SAVEPOINT（推荐由宿主 Dry-Run 自动托管）",
  },
  PROC_AND_ADMIN: {
    title: "存储过程 / 管理 / 未知语句",
    examples:
      "CALL/EXEC、COPY/LOAD DATA、SET GLOBAL、Redis KEYS */EVAL/CONFIG 及无法识别 SQL（Fail-Closed）",
    note: "高危",
  },
};

const PRESET_CARDS: Array<{
  id: Exclude<DatabasePolicyPreset, "custom">;
  title: string;
  desc: string;
  badge: string;
}> = [
  {
    id: "production_readonly",
    title: "生产只读（推荐默认）",
    desc: "AI 仅可查表结构与 SELECT；一切写入、删除、改表、管理命令一律禁止",
    badge: "最安全",
  },
  {
    id: "controlled_readwrite",
    title: "受控读写",
    desc: "查询自动放行；INSERT / UPDATE / DELETE / CREATE 每次弹窗向你确认；删表与管理禁止",
    badge: "日常开发",
  },
  {
    id: "dev_open",
    title: "开发放开",
    desc: "日常读写与建表放行；删除数据与删表仍须弹窗确认；账号权限与管理命令默认禁止",
    badge: "本地测试",
  },
];

const ACTION_LABEL: Record<
  DatabasePermissionAction,
  { label: string; activeClass: string }
> = {
  allow: {
    label: "允许",
    activeClass:
      "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  ask: {
    label: "每次问我",
    activeClass:
      "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  deny: {
    label: "禁止",
    activeClass: "border-destructive/40 bg-destructive/15 text-destructive",
  },
};

function parseCsvList(text: string): string[] {
  return text
    .split(/[\n,，]/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface PolicyEditorPanelProps {
  connection: DatabaseConnectionSummary;
  onUpdated: (conn: DatabaseConnectionSummary) => void;
}

export function PolicyEditorPanel({
  connection,
  onUpdated,
}: PolicyEditorPanelProps) {
  const [policy, setPolicy] = useState<DatabasePermissionPolicy>(
    connection.policy,
  );
  const [allowedSchemasText, setAllowedSchemasText] = useState("");
  const [deniedSchemasText, setDeniedSchemasText] = useState("");
  const [allowedTablesText, setAllowedTablesText] = useState("");
  const [deniedTablesText, setDeniedTablesText] = useState("");
  const [redisAllowedText, setRedisAllowedText] = useState("");
  const [redisDeniedText, setRedisDeniedText] = useState("");
  const [sensitivePatternsText, setSensitivePatternsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPolicy(connection.policy);
    setAllowedSchemasText(connection.policy.allowedSchemas.join(", "));
    setDeniedSchemasText(connection.policy.deniedSchemas.join(", "));
    setAllowedTablesText(connection.policy.allowedTables.join(", "));
    setDeniedTablesText(connection.policy.deniedTables.join(", "));
    setRedisAllowedText(connection.policy.redisAllowedKeyPrefixes.join(", "));
    setRedisDeniedText(connection.policy.redisDeniedKeyPrefixes.join(", "));
    setSensitivePatternsText(
      connection.policy.sensitiveColumnPatterns.join(", "),
    );
    setSavedNotice(null);
    setError(null);
  }, [connection]);

  const applyPreset = (preset: Exclude<DatabasePolicyPreset, "custom">) => {
    setPolicy((prev) => ({
      ...prev,
      preset,
      rules: buildDatabaseCategoryRulesForPreset(preset),
    }));
    setSavedNotice(null);
  };

  const setRule = (
    cat: DatabaseOperationCategory,
    action: DatabasePermissionAction,
  ) => {
    setPolicy((prev) => ({
      ...prev,
      preset: "custom",
      rules: {
        ...prev.rules,
        [cat]: action,
      },
    }));
    setSavedNotice(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      const payload: DatabasePermissionPolicy = {
        ...policy,
        allowedSchemas: parseCsvList(allowedSchemasText),
        deniedSchemas: parseCsvList(deniedSchemasText),
        allowedTables: parseCsvList(allowedTablesText),
        deniedTables: parseCsvList(deniedTablesText),
        redisAllowedKeyPrefixes: parseCsvList(redisAllowedText),
        redisDeniedKeyPrefixes: parseCsvList(redisDeniedText),
        sensitiveColumnPatterns: parseCsvList(sensitivePatternsText),
      };
      const res = await databaseApi.updatePolicy(connection.id, payload);
      onUpdated(res.connection);
      setSavedNotice("AI 权限策略已保存并立即生效");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存策略失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 text-xs">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* 顶栏保存条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 p-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ShieldCheck className="size-4 text-primary" />
              连接级 AI 授权策略 — {connection.name}
            </h3>
            <p className="mt-0.5 text-muted-foreground">
              人工在可视化工作台执行 SQL 不受此策略拦截；所有 AI
              工具调用均经服务端 5 层防绕过防火墙与事务级只读保护校验。
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Save className="size-3.5" />
            )}
            保存策略
          </button>
        </div>

        {savedNotice ? (
          <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="size-4" />
            {savedNotice}
          </div>
        ) : null}
        {error ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
            {error}
          </div>
        ) : null}

        {/* 一键预设档位 */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-foreground">
              1. 一键环境预设
            </span>
            {policy.preset === "custom" ? (
              <span className="rounded bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                当前：自定义规则
              </span>
            ) : null}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {PRESET_CARDS.map((card) => {
              const active = policy.preset === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => applyPreset(card.id)}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    active
                      ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                      : "border-border bg-background hover:bg-accent/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {card.title}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {card.badge}
                    </span>
                  </div>
                  <p className="mt-1.5 leading-relaxed text-muted-foreground">
                    {card.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 关键安全护栏开关 */}
        <div className="space-y-2.5 rounded-lg border border-border p-3.5">
          <div className="font-semibold text-foreground">
            2. AI 可见性、无人值守护栏与敏感列脱敏
          </div>

          <label className="flex items-start justify-between gap-4 rounded-md border border-border/70 bg-muted/20 p-2.5">
            <div>
              <div className="font-medium text-foreground">
                允许 AI 在对话中看到并使用此连接
              </div>
              <div className="text-muted-foreground">
                关闭后该连接对 AI 完全隐藏，仅限你自己通过可视化工作台操作。
              </div>
            </div>
            <input
              type="checkbox"
              checked={policy.aiVisible}
              onChange={(e) =>
                setPolicy((p) => ({ ...p, aiVisible: e.target.checked }))
              }
              className="mt-1 size-4"
            />
          </label>

          <label className="flex items-start justify-between gap-4 rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5">
            <div>
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldAlert className="size-3.5 text-amber-600" />
                允许定时任务 / /goal 无人值守写入白名单（DB-5）
              </div>
              <div className="text-muted-foreground">
                默认关闭：无人值守自动化任务最高只能执行只读查询，防止半夜自动改坏库；仅在明确开启此白名单时才按上方细类策略放行。
              </div>
            </div>
            <input
              type="checkbox"
              checked={policy.automationAllowWrite}
              onChange={(e) =>
                setPolicy((p) => ({
                  ...p,
                  automationAllowWrite: e.target.checked,
                }))
              }
              className="mt-1 size-4"
            />
          </label>

          <div className="rounded-md border border-border/70 bg-muted/20 p-2.5">
            <label className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <EyeOff className="size-3.5 text-primary" />
                  AI 结果集敏感列自动掩码（DB-6）
                </div>
                <div className="text-muted-foreground">
                  默认开启：返给 AI 的查询结果中命中敏感列名的单元格替换为{" "}
                  <code className="rounded bg-muted px-1">[MASKED]</code>
                  （人工 GUI 仍可查看原值）。
                </div>
              </div>
              <input
                type="checkbox"
                checked={policy.maskSensitiveColumns}
                onChange={(e) =>
                  setPolicy((p) => ({
                    ...p,
                    maskSensitiveColumns: e.target.checked,
                  }))
                }
                className="mt-1 size-4"
              />
            </label>
            {policy.maskSensitiveColumns ? (
              <input
                type="text"
                value={sensitivePatternsText}
                onChange={(e) => setSensitivePatternsText(e.target.value)}
                placeholder="password, secret, token, api_key, id_card..."
                className="mt-2 w-full rounded border border-border bg-background px-2.5 py-1 font-mono text-[11px]"
              />
            ) : null}
          </div>
        </div>

        {/* 9 细类 × 3 态矩阵 */}
        <div className="rounded-lg border border-border">
          <div className="border-b border-border bg-muted/30 px-3.5 py-2.5 font-semibold text-foreground">
            3. 按操作风险细类授权（9 细类 × 允许 / 每次问我 / 禁止）
          </div>
          <div className="divide-y divide-border">
            {DATABASE_OPERATION_CATEGORIES.map((cat) => {
              const info = CATEGORY_INFO[cat];
              const isHighRisk = DATABASE_HIGH_RISK_CATEGORIES.has(cat);
              const current = policy.rules[cat];
              return (
                <div
                  key={cat}
                  className="flex flex-col justify-between gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">
                        {info.title}
                      </span>
                      <code className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                        {cat}
                      </code>
                      {isHighRisk ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                          <AlertTriangle className="size-2.5" />
                          高危
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {info.examples}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {(["allow", "ask", "deny"] as const).map((action) => {
                      const active = current === action;
                      return (
                        <button
                          key={action}
                          type="button"
                          data-testid={`policy-${cat}-${action}`}
                          onClick={() => setRule(cat, action)}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            active
                              ? ACTION_LABEL[action].activeClass
                              : "border-border bg-background text-muted-foreground hover:bg-accent"
                          }`}
                        >
                          {ACTION_LABEL[action].label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 作用域与限额 */}
        <div className="space-y-3 rounded-lg border border-border p-3.5">
          <div className="font-semibold text-foreground">
            4. 作用域白/黑名单与运行限额
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="policy-max-rows"
                className="mb-1 block text-muted-foreground"
              >
                AI 单次最大返回行数 (1–2000)
              </label>
              <input
                id="policy-max-rows"
                type="number"
                min={1}
                max={2000}
                value={policy.maxRows}
                onChange={(e) =>
                  setPolicy((p) => ({
                    ...p,
                    maxRows: Math.max(
                      1,
                      Math.min(2000, Number(e.target.value) || 200),
                    ),
                  }))
                }
                className="w-full rounded border border-border bg-background px-2.5 py-1.5"
              />
            </div>
            <div>
              <label
                htmlFor="policy-timeout"
                className="mb-1 block text-muted-foreground"
              >
                AI 单次查询超时 (ms)
              </label>
              <input
                id="policy-timeout"
                type="number"
                min={1000}
                max={120000}
                step={1000}
                value={policy.queryTimeoutMs}
                onChange={(e) =>
                  setPolicy((p) => ({
                    ...p,
                    queryTimeoutMs: Math.max(
                      1000,
                      Math.min(120000, Number(e.target.value) || 15000),
                    ),
                  }))
                }
                className="w-full rounded border border-border bg-background px-2.5 py-1.5"
              />
            </div>
            <div>
              <label
                htmlFor="policy-max-bytes"
                className="mb-1 block text-muted-foreground"
              >
                AI 结果最大字节数
              </label>
              <input
                id="policy-max-bytes"
                type="number"
                min={4096}
                max={1048576}
                step={4096}
                value={policy.maxResultBytes}
                onChange={(e) =>
                  setPolicy((p) => ({
                    ...p,
                    maxResultBytes: Math.max(
                      4096,
                      Math.min(1048576, Number(e.target.value) || 65536),
                    ),
                  }))
                }
                className="w-full rounded border border-border bg-background px-2.5 py-1.5"
              />
            </div>
          </div>

          {connection.engine === "redis" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="policy-redis-allow"
                  className="mb-1 block text-muted-foreground"
                >
                  允许的 Redis Key 前缀（逗号分隔，留空不限）
                </label>
                <input
                  id="policy-redis-allow"
                  type="text"
                  value={redisAllowedText}
                  onChange={(e) => setRedisAllowedText(e.target.value)}
                  placeholder="cache:, demo:"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor="policy-redis-deny"
                  className="mb-1 block text-muted-foreground"
                >
                  禁止的 Redis Key 前缀（优先于白名单）
                </label>
                <input
                  id="policy-redis-deny"
                  type="text"
                  value={redisDeniedText}
                  onChange={(e) => setRedisDeniedText(e.target.value)}
                  placeholder="session:, auth:"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="policy-schema-allow"
                  className="mb-1 block text-muted-foreground"
                >
                  允许访问的 Schema（逗号分隔）
                </label>
                <input
                  id="policy-schema-allow"
                  type="text"
                  value={allowedSchemasText}
                  onChange={(e) => setAllowedSchemasText(e.target.value)}
                  placeholder="public, app"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor="policy-schema-deny"
                  className="mb-1 block text-muted-foreground"
                >
                  禁止访问的 Schema
                </label>
                <input
                  id="policy-schema-deny"
                  type="text"
                  value={deniedSchemasText}
                  onChange={(e) => setDeniedSchemasText(e.target.value)}
                  placeholder="pg_catalog, sys"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor="policy-table-allow"
                  className="mb-1 block text-muted-foreground"
                >
                  允许访问的表（逗号分隔）
                </label>
                <input
                  id="policy-table-allow"
                  type="text"
                  value={allowedTablesText}
                  onChange={(e) => setAllowedTablesText(e.target.value)}
                  placeholder="orders, products"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor="policy-table-deny"
                  className="mb-1 block text-muted-foreground"
                >
                  禁止访问的表
                </label>
                <input
                  id="policy-table-deny"
                  type="text"
                  value={deniedTablesText}
                  onChange={(e) => setDeniedTablesText(e.target.value)}
                  placeholder="users_secrets, admin_tokens"
                  className="w-full rounded border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function AuditLogPanel({
  connectionId,
}: {
  connectionId: string | null;
}) {
  const [entries, setEntries] = useState<DatabaseAuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [actorFilter, setActorFilter] = useState<"" | "human" | "agent">("");
  const [statusFilter, setStatusFilter] = useState<
    "" | "succeeded" | "failed" | "blocked" | "dry_run"
  >("");
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await databaseApi.listAuditLogs({
        ...(onlyCurrent && connectionId ? { connectionId } : {}),
        ...(actorFilter ? { actorKind: actorFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: 100,
      });
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载审计流水失败");
    } finally {
      setLoading(false);
    }
  }, [onlyCurrent, connectionId, actorFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const statusBadge = (status: DatabaseAuditLogEntry["status"]) => {
    if (status === "succeeded")
      return {
        label: "成功",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    if (status === "dry_run")
      return {
        label: "试跑",
        className: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
      };
    if (status === "blocked")
      return {
        label: "已拦截",
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
      };
    return {
      label: "失败",
      className: "bg-destructive/15 text-destructive",
    };
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-xs">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-3.5 py-1">
        <Select
          value={actorFilter}
          onValueChange={(val) => setActorFilter(val as "" | "human" | "agent")}
        >
          <SelectTrigger
            aria-label="按执行者筛选"
            className="h-7 min-w-[104px] rounded-md border-border/80 bg-background px-2.5 py-0 text-xs leading-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="z-[130]">
            <SelectItem value="" className="py-1 text-xs">
              全部执行者
            </SelectItem>
            <SelectItem value="human" className="py-1 text-xs">
              人工（GUI）
            </SelectItem>
            <SelectItem value="agent" className="py-1 text-xs">
              AI Agent
            </SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={statusFilter}
          onValueChange={(val) =>
            setStatusFilter(
              val as "" | "succeeded" | "failed" | "blocked" | "dry_run",
            )
          }
        >
          <SelectTrigger
            aria-label="按状态筛选"
            className="h-7 min-w-[96px] rounded-md border-border/80 bg-background px-2.5 py-0 text-xs leading-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="z-[130]">
            <SelectItem value="" className="py-1 text-xs">
              全部状态
            </SelectItem>
            <SelectItem value="succeeded" className="py-1 text-xs">
              成功
            </SelectItem>
            <SelectItem value="dry_run" className="py-1 text-xs">
              试跑 (Dry-Run)
            </SelectItem>
            <SelectItem value="blocked" className="py-1 text-xs">
              已拦截
            </SelectItem>
            <SelectItem value="failed" className="py-1 text-xs">
              失败
            </SelectItem>
          </SelectContent>
        </Select>
        {connectionId ? (
          <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 px-1 text-muted-foreground select-none">
            <input
              type="checkbox"
              checked={onlyCurrent}
              onChange={(e) => setOnlyCurrent(e.target.checked)}
              className="m-0 size-3.5 shrink-0"
            />
            <span className="leading-none">仅看当前连接</span>
          </label>
        ) : null}
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="ml-auto -mr-1.5 inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
          刷新
        </button>
      </div>

      {error ? (
        <div className="border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        {entries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            {loading ? "加载中..." : "暂无数据库操作审计记录"}
          </div>
        ) : (
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead className="sticky top-0 bg-muted/90 text-[11px] text-muted-foreground backdrop-blur-sm">
              <tr className="border-b border-border/70">
                <th className="px-3 py-2 font-medium whitespace-nowrap first:pl-3.5">
                  时间
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  执行者
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  连接
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  操作分类
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  状态
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  耗时 / 影响
                </th>
                <th className="w-full px-3 py-2 font-medium whitespace-nowrap last:pr-3.5">
                  语句 / 详情
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {entries.map((item) => (
                <tr key={item.id} className="hover:bg-accent/40">
                  <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums first:pl-3.5">
                    {new Date(item.createdAt).toLocaleString()}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px]">
                      {item.actorKind === "agent" ? (
                        <Bot className="size-3 text-primary" />
                      ) : (
                        <User className="size-3 text-muted-foreground" />
                      )}
                      {item.actorKind === "agent" ? "AI" : "人工"}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-medium">
                    {item.connectionName}
                  </td>
                  <td
                    className="whitespace-nowrap px-3 py-2 text-[11px] text-foreground/90"
                    title={item.category}
                  >
                    {CATEGORY_INFO[item.category]?.title ?? item.category}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span
                      title={item.status}
                      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium ${statusBadge(item.status).className}`}
                    >
                      {statusBadge(item.status).label}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
                    {item.durationMs} ms
                    {item.affectedRows !== null
                      ? ` / ${item.affectedRows} 行`
                      : ""}
                  </td>
                  <td className="max-w-0 px-3 py-2 last:pr-3.5">
                    <div
                      className="truncate font-mono text-[11px]"
                      title={item.statementText}
                    >
                      {item.statementText}
                    </div>
                    {item.errorMessage ? (
                      <div className="mt-0.5 text-[11px] text-destructive">
                        {item.errorMessage}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function DriverManagerPanel() {
  const [status, setStatus] = useState<DatabaseDriverStatusResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [localPaths, setLocalPaths] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await databaseApi.getDrivers();
      setStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载驱动状态失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleInstall = async (
    id: "dameng" | "kingbase-external" | "jdbc-bridge",
  ) => {
    setInstallingId(id);
    setError(null);
    try {
      const localPath = localPaths[id]?.trim();
      const res = await databaseApi.installDriver({
        id,
        ...(localPath ? { localPath } : {}),
      });
      setStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "驱动安装失败");
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 text-xs">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <HardDrive className="size-4 text-primary" />
              按需扩展驱动管理（DB-3）
            </h3>
            <p className="mt-0.5 text-muted-foreground">
              PostgreSQL、MySQL、Oracle（Thin 模式）、人大金仓（PG 协议）与
              Redis 已内置纯 JS 驱动、按需懒加载；达梦 DM8 官方{" "}
              <code>dmdb</code> 与 JDBC
              桥在此按需安装到用户数据目录，不污染开源仓许可边界。
            </p>
            {status ? (
              <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                外置驱动目录：{status.driversDir}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="rounded border border-border bg-background p-1.5 hover:bg-accent"
            aria-label="刷新驱动状态"
          >
            <RefreshCw
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
            />
          </button>
        </div>

        {error ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
            {error}
          </div>
        ) : null}

        <div className="space-y-3">
          {(status?.drivers ?? []).map((driver) => (
            <div
              key={driver.id}
              className="rounded-lg border border-border bg-background p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    {driver.title}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      driver.installed
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : driver.version
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {driver.installed
                      ? `已就绪${driver.version ? ` (${driver.version})` : ""}`
                      : driver.version || "未安装"}
                  </span>
                </div>
              </div>
              <p className="mt-1.5 leading-relaxed text-muted-foreground">
                {driver.guidance}
              </p>
              {driver.path ? (
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                  路径：{driver.path}
                </p>
              ) : null}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={localPaths[driver.id] ?? ""}
                  onChange={(e) =>
                    setLocalPaths((prev) => ({
                      ...prev,
                      [driver.id]: e.target.value,
                    }))
                  }
                  placeholder={
                    driver.id === "jdbc-bridge"
                      ? "可选：导入驱动 JAR 文件绝对路径（如 DmJdbcDriver18.jar）"
                      : "可选：离线包路径（留空则在线通过 npm 安装）"
                  }
                  className="min-w-[220px] flex-1 rounded border border-border bg-background px-2.5 py-1 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={installingId !== null}
                  onClick={() => void handleInstall(driver.id)}
                  className="inline-flex items-center gap-1 rounded bg-primary px-3 py-1 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {installingId === driver.id ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Download className="size-3" />
                  )}
                  {driver.id === "jdbc-bridge"
                    ? "导入 JAR / 检测 JDK"
                    : driver.installed
                      ? "重新安装 / 覆盖"
                      : "一键安装"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
