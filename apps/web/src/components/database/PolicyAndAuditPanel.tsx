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
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Loader2,
  RefreshCw,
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
    examples: "查表与列结构、SHOW、DESCRIBE、EXPLAIN、Redis INFO / TTL / SCAN",
  },
  DATA_READ: {
    title: "数据只读",
    examples: "SELECT、Redis GET / HGETALL",
  },
  DATA_WRITE_SAFE: {
    title: "受控写入",
    examples: "INSERT、带 WHERE 的 UPDATE、Redis SET / HSET / EXPIRE",
  },
  DATA_DELETE: {
    title: "数据删除",
    examples: "DELETE、Redis DEL / UNLINK",
    note: "高危",
  },
  SCHEMA_CREATE: {
    title: "新增结构",
    examples: "CREATE TABLE / INDEX / VIEW、ALTER ADD COLUMN",
  },
  SCHEMA_DESTRUCTIVE: {
    title: "破坏性结构变更",
    examples: "DROP、TRUNCATE、ALTER DROP / RENAME、Redis FLUSHDB",
    note: "高危",
  },
  ACCESS_CONTROL: {
    title: "权限与账号",
    examples: "GRANT、REVOKE、CREATE / ALTER USER、Redis ACL",
    note: "高危",
  },
  TX_CONTROL: {
    title: "事务控制",
    examples: "BEGIN、COMMIT、ROLLBACK、SAVEPOINT",
  },
  PROC_AND_ADMIN: {
    title: "管理与未知语句",
    examples: "CALL / EXEC、COPY、SET GLOBAL、Redis KEYS * / EVAL 及未识别语句",
    note: "高危",
  },
};

export function getDatabaseCategoryLabel(
  category: DatabaseOperationCategory,
): string {
  return CATEGORY_INFO[category]?.title ?? category;
}

const PRESET_CARDS: Array<{
  id: Exclude<DatabasePolicyPreset, "custom">;
  title: string;
  desc: string;
  badge: string;
}> = [
  {
    id: "production_readonly",
    title: "生产只读",
    desc: "仅可查询表结构与数据，禁止写入与变更",
    badge: "推荐",
  },
  {
    id: "controlled_readwrite",
    title: "受控读写",
    desc: "查询自动放行，写入与建表需确认",
    badge: "日常开发",
  },
  {
    id: "dev_open",
    title: "开发放开",
    desc: "读写与建表放行，删除与改表需确认",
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
      "bg-background text-emerald-700 shadow-xs dark:text-emerald-300",
  },
  ask: {
    label: "询问",
    activeClass: "bg-background text-amber-700 shadow-xs dark:text-amber-300",
  },
  deny: {
    label: "禁止",
    activeClass: "bg-background text-destructive shadow-xs",
  },
};

function ToggleSwitch({
  id,
  checked,
  label,
  onChange,
}: {
  id: string;
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 ${
        checked ? "bg-foreground" : "bg-muted-foreground/25"
      }`}
    >
      <span
        className={`block size-4 rounded-full bg-background shadow-xs transition-transform ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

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
  const [showRules, setShowRules] = useState(
    connection.policy.preset === "custom",
  );
  const [showAdvanced, setShowAdvanced] = useState(false);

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
    setShowRules(connection.policy.preset === "custom");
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
      setSavedNotice("已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存策略失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto py-4 pl-5 pr-3 text-xs [scrollbar-gutter:stable]">
      <div className="w-full space-y-5">
        {/* 顶部标题与保存 */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-foreground">
              AI 权限
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              仅限制 AI 对话操作，不影响手动执行 SQL
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            {savedNotice ? (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                <Check className="size-3.5" />
                {savedNotice}
              </span>
            ) : null}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              保存
            </button>
          </div>
        </div>

        {error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-destructive">
            {error}
          </div>
        ) : null}

        {/* 预设模式 */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              权限模式
            </span>
            {policy.preset === "custom" ? (
              <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                自定义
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
                  className={`rounded-xl border px-4 py-3.5 text-left transition-colors ${
                    active
                      ? "border-foreground bg-muted/40"
                      : "border-border/80 bg-background hover:bg-accent/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-foreground">
                      {card.title}
                    </span>
                    <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {card.badge}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                    {card.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* 基础保护 */}
        <section>
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            基础保护
          </div>
          <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-background">
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div>
                <label
                  htmlFor="policy-ai-visible"
                  className="cursor-pointer text-[13px] font-medium text-foreground"
                >
                  对 AI 可见
                </label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  关闭后 AI 看不到此连接
                </p>
              </div>
              <ToggleSwitch
                id="policy-ai-visible"
                label="对 AI 可见"
                checked={policy.aiVisible}
                onChange={(next) =>
                  setPolicy((p) => ({ ...p, aiVisible: next }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div>
                <label
                  htmlFor="policy-automation-write"
                  className="cursor-pointer text-[13px] font-medium text-foreground"
                >
                  定时任务允许写入
                </label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  默认仅只读，避免自动任务改坏数据
                </p>
              </div>
              <ToggleSwitch
                id="policy-automation-write"
                label="定时任务允许写入"
                checked={policy.automationAllowWrite}
                onChange={(next) =>
                  setPolicy((p) => ({ ...p, automationAllowWrite: next }))
                }
              />
            </div>

            <div className="px-4 py-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <label
                    htmlFor="policy-mask-sensitive"
                    className="cursor-pointer text-[13px] font-medium text-foreground"
                  >
                    隐藏敏感字段
                  </label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    返回给 AI 时自动替换为 [MASKED]
                  </p>
                </div>
                <ToggleSwitch
                  id="policy-mask-sensitive"
                  label="隐藏敏感字段"
                  checked={policy.maskSensitiveColumns}
                  onChange={(next) =>
                    setPolicy((p) => ({ ...p, maskSensitiveColumns: next }))
                  }
                />
              </div>
              {policy.maskSensitiveColumns ? (
                <input
                  type="text"
                  aria-label="敏感字段关键词"
                  value={sensitivePatternsText}
                  onChange={(e) => setSensitivePatternsText(e.target.value)}
                  placeholder="password, secret, token, api_key, id_card..."
                  className="mt-2.5 h-8 w-full rounded-lg border border-border/80 bg-muted/20 px-2.5 font-mono text-[11px] text-foreground outline-none focus:border-foreground/40 focus:bg-background"
                />
              ) : null}
            </div>
          </div>
        </section>

        {/* 操作权限（默认折叠，自定义模式自动展开） */}
        <section className="overflow-hidden rounded-xl border border-border/80 bg-background">
          <button
            type="button"
            data-testid="policy-toggle-rules"
            onClick={() => setShowRules((v) => !v)}
            className="flex h-11 w-full items-center justify-between px-4 text-left transition-colors hover:bg-accent/40"
          >
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-foreground">
                细项权限
              </span>
              {policy.preset === "custom" ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  已自定义
                </span>
              ) : null}
            </div>
            {showRules ? (
              <ChevronDown className="size-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 text-muted-foreground" />
            )}
          </button>
          {showRules ? (
            <div className="divide-y divide-border/70 border-t border-border/70">
              {DATABASE_OPERATION_CATEGORIES.map((cat) => {
                const info = CATEGORY_INFO[cat];
                const isHighRisk = DATABASE_HIGH_RISK_CATEGORIES.has(cat);
                const current = policy.rules[cat];
                return (
                  <div
                    key={cat}
                    className="flex flex-col justify-between gap-2 px-4 py-2.5 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 flex-1" title={cat}>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[13px] font-medium text-foreground">
                          {info.title}
                        </span>
                        {isHighRisk ? (
                          <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                            高危
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {info.examples}
                      </p>
                    </div>
                    <div className="inline-flex shrink-0 items-center rounded-lg bg-muted/70 p-0.5">
                      {(["allow", "ask", "deny"] as const).map((action) => {
                        const active = current === action;
                        return (
                          <button
                            key={action}
                            type="button"
                            data-testid={`policy-${cat}-${action}`}
                            onClick={() => setRule(cat, action)}
                            className={`h-6 rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                              active
                                ? ACTION_LABEL[action].activeClass
                                : "text-muted-foreground hover:text-foreground"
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
          ) : null}
        </section>

        {/* 高级限制（默认折叠） */}
        <section className="overflow-hidden rounded-xl border border-border/80 bg-background">
          <button
            type="button"
            data-testid="policy-toggle-advanced"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex h-11 w-full items-center justify-between px-4 text-left transition-colors hover:bg-accent/40"
          >
            <span className="text-[13px] font-medium text-foreground">
              高级限制
            </span>
            {showAdvanced ? (
              <ChevronDown className="size-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 text-muted-foreground" />
            )}
          </button>
          {showAdvanced ? (
            <div className="space-y-3 border-t border-border/70 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="policy-max-rows"
                    className="mb-1 block text-muted-foreground"
                  >
                    最大返回行数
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
                    className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 outline-none focus:border-foreground/40"
                  />
                </div>
                <div>
                  <label
                    htmlFor="policy-timeout"
                    className="mb-1 block text-muted-foreground"
                  >
                    查询超时（毫秒）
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
                    className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 outline-none focus:border-foreground/40"
                  />
                </div>
                <div>
                  <label
                    htmlFor="policy-max-bytes"
                    className="mb-1 block text-muted-foreground"
                  >
                    结果大小上限（字节）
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
                    className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 outline-none focus:border-foreground/40"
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
                      允许的 Key 前缀
                    </label>
                    <input
                      id="policy-redis-allow"
                      type="text"
                      value={redisAllowedText}
                      onChange={(e) => setRedisAllowedText(e.target.value)}
                      placeholder="cache:, demo:"
                      className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 font-mono outline-none focus:border-foreground/40"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="policy-redis-deny"
                      className="mb-1 block text-muted-foreground"
                    >
                      禁止的 Key 前缀
                    </label>
                    <input
                      id="policy-redis-deny"
                      type="text"
                      value={redisDeniedText}
                      onChange={(e) => setRedisDeniedText(e.target.value)}
                      placeholder="session:, auth:"
                      className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 font-mono outline-none focus:border-foreground/40"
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
                      允许访问的 Schema
                    </label>
                    <input
                      id="policy-schema-allow"
                      type="text"
                      value={allowedSchemasText}
                      onChange={(e) => setAllowedSchemasText(e.target.value)}
                      placeholder="public, app"
                      className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 font-mono outline-none focus:border-foreground/40"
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
                      className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 font-mono outline-none focus:border-foreground/40"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="policy-table-allow"
                      className="mb-1 block text-muted-foreground"
                    >
                      允许访问的表
                    </label>
                    <input
                      id="policy-table-allow"
                      type="text"
                      value={allowedTablesText}
                      onChange={(e) => setAllowedTablesText(e.target.value)}
                      placeholder="orders, products"
                      className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 font-mono outline-none focus:border-foreground/40"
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
                      className="h-8 w-full rounded-lg border border-border/80 bg-background px-2.5 font-mono outline-none focus:border-foreground/40"
                    />
                  </div>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                多个名称用逗号分隔，留空不限；禁止名单优先于允许名单。
              </p>
            </div>
          ) : null}
        </section>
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
              人工
            </SelectItem>
            <SelectItem value="agent" className="py-1 text-xs">
              AI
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
              试跑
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

      <div className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]">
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
  const [pickingId, setPickingId] = useState<string | null>(null);
  const [localPaths, setLocalPaths] = useState<Record<string, string>>({});
  const [showJdbcHelp, setShowJdbcHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
    setNotice(null);
    try {
      const localPath = localPaths[id]?.trim();
      const res = await databaseApi.installDriver({
        id,
        ...(localPath ? { localPath } : {}),
      });
      setStatus(res);
      if (id === "jdbc-bridge" && !localPath) {
        setNotice("已重新检测运行环境");
      } else {
        setNotice("操作完成");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setInstallingId(null);
    }
  };

  const handleBrowse = async (
    id: "dameng" | "kingbase-external" | "jdbc-bridge",
  ) => {
    setPickingId(id);
    setError(null);
    try {
      const res =
        id === "jdbc-bridge"
          ? await databaseApi.pickDriverJarFile()
          : await databaseApi.pickDirectory();
      if (res.status === "picked" && res.path) {
        setLocalPaths((prev) => ({ ...prev, [id]: res.path ?? "" }));
      } else if (res.status === "unavailable" || res.status === "failed") {
        setError(res.reason ?? "无法打开系统选择框，请手动输入路径。");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "打开选择框失败");
    } finally {
      setPickingId(null);
    }
  };

  const handleOpenDir = async (
    id: "root" | "dameng" | "kingbase-external" | "jdbc-bridge",
  ) => {
    setError(null);
    try {
      await databaseApi.openDriverDirectory(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法打开目录");
    }
  };

  return (
    <div className="h-full overflow-y-auto py-4 pl-5 pr-3 text-xs [scrollbar-gutter:stable]">
      <div className="w-full space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-foreground">
              驱动管理
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              PG、MySQL、Oracle、人大金仓（标准认证）与 Redis
              已内置，以下按需安装。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleOpenDir("root")}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              <FolderOpen className="size-3.5 text-muted-foreground" />
              打开目录
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
              aria-label="刷新驱动状态"
              title="刷新"
            >
              <RefreshCw
                className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </div>

        {notice ? (
          <div className="flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-emerald-700 dark:text-emerald-300">
            <Check className="size-3.5" />
            {notice}
          </div>
        ) : null}

        {error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2 text-destructive">
            {error}
          </div>
        ) : null}

        <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-background">
          {(status?.drivers ?? []).map((driver) => {
            const inputVal = (localPaths[driver.id] ?? "").trim();
            const isKingbase = driver.id === "kingbase-external";
            const isJdbc = driver.id === "jdbc-bridge";
            const actionDisabled =
              installingId !== null || (isKingbase && inputVal.length === 0);
            const actionLabel = isJdbc
              ? inputVal
                ? "绑定 JAR"
                : "重新检测"
              : isKingbase
                ? "绑定目录"
                : inputVal
                  ? "绑定目录"
                  : driver.installed
                    ? "重新安装"
                    : "一键安装";

            return (
              <div key={driver.id} className="space-y-2.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-foreground">
                      {driver.title}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                        driver.installed
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : driver.version
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {driver.installed
                        ? `已就绪${driver.version ? ` ${driver.version}` : ""}`
                        : driver.version || "未安装"}
                    </span>
                  </div>
                  {driver.installed && !isJdbc ? (
                    <button
                      type="button"
                      onClick={() => void handleOpenDir(driver.id)}
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <FolderOpen className="size-3" />
                      打开目录
                    </button>
                  ) : null}
                </div>

                <p className="text-xs leading-relaxed text-muted-foreground">
                  {driver.guidance}
                </p>

                {isJdbc && !driver.installed ? (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowJdbcHelp((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {showJdbcHelp ? (
                        <ChevronDown className="size-3" />
                      ) : (
                        <ChevronRight className="size-3" />
                      )}
                      如何启用
                    </button>
                    {showJdbcHelp ? (
                      <div className="mt-2 space-y-1.5 rounded-lg bg-muted/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
                        <p>
                          {driver.javaAvailable
                            ? "当前仅检测到精简版 Java 运行环境（JRE），缺少编译器（javac）。"
                            : "当前未检测到 Java 运行环境。"}
                          如需使用 JDBC 桥接，请安装完整 JDK 11+（推荐 JDK 17 或
                          21）并配置 JAVA_HOME 或加入
                          PATH，然后点击「重新检测」。
                        </p>
                        <p>
                          也可以将预编译的 <code>JdbcBridgeRunner.class</code>{" "}
                          放入桥接目录：
                          <button
                            type="button"
                            onClick={() => void handleOpenDir("jdbc-bridge")}
                            className="ml-1 inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2 hover:opacity-80"
                          >
                            打开桥接目录
                          </button>
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <input
                    type="text"
                    aria-label={`${driver.title}路径`}
                    value={localPaths[driver.id] ?? ""}
                    onChange={(e) =>
                      setLocalPaths((prev) => ({
                        ...prev,
                        [driver.id]: e.target.value,
                      }))
                    }
                    placeholder={
                      isJdbc
                        ? "选择 JDBC JAR 文件路径"
                        : isKingbase
                          ? "选择本地驱动目录"
                          : "离线目录路径（留空则在线安装）"
                    }
                    className="h-8 min-w-[200px] flex-1 rounded-lg border border-border/80 bg-background px-2.5 font-mono text-xs outline-none focus:border-foreground/40"
                  />
                  <button
                    type="button"
                    disabled={pickingId !== null}
                    onClick={() => void handleBrowse(driver.id)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/80 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
                  >
                    {pickingId === driver.id ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <FolderOpen className="size-3 text-muted-foreground" />
                    )}
                    浏览
                  </button>
                  <button
                    type="button"
                    disabled={actionDisabled}
                    onClick={() => void handleInstall(driver.id)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                  >
                    {installingId === driver.id ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : null}
                    {actionLabel}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
