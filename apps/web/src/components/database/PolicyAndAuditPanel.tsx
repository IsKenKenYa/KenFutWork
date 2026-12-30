"use client";

import {
  buildDatabaseCategoryRulesForPreset,
  DATABASE_ENGINE_META,
  DATABASE_HIGH_RISK_CATEGORIES,
  DATABASE_OPERATION_CATEGORIES,
  type DatabaseAuditLogEntry,
  type DatabaseConnectionSummary,
  type DatabaseDriverItem,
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
  Copy,
  FolderOpen,
  Loader2,
  RefreshCw,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
              仅限 AI 对话 · 不影响手动 SQL
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            {savedNotice ? (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                <Check className="size-3.5" />
                {savedNotice}
              </span>
            ) : null}
            <Button
              bare
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              保存
            </Button>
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
                <Button
                  bare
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
                </Button>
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
                <p className="mt-0.5 text-xs text-muted-foreground">默认只读</p>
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
                <div className="mt-2.5 flex items-center justify-between gap-4 border-t border-border/50 pt-2.5">
                  <label
                    htmlFor="policy-sensitive-patterns"
                    className="text-xs text-muted-foreground"
                  >
                    敏感字段关键词
                  </label>
                  <input
                    id="policy-sensitive-patterns"
                    type="text"
                    aria-label="敏感字段关键词"
                    value={sensitivePatternsText}
                    onChange={(e) => setSensitivePatternsText(e.target.value)}
                    placeholder="password, secret, token, api_key, id_card..."
                    className="h-8 w-64 shrink-0 rounded-lg border border-border/80 bg-muted/20 px-2.5 font-mono text-[11px] text-foreground outline-none focus:border-foreground/40 focus:bg-background"
                  />
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* 操作权限（默认折叠，自定义模式自动展开） */}
        <section className="overflow-hidden rounded-xl border border-border/80 bg-background">
          <Button
            bare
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
          </Button>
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
                          <Button
                            bare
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
                          </Button>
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
          <Button
            bare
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
          </Button>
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
                逗号分隔 · 留空不限 · 禁止优先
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
  const [selectedEntry, setSelectedEntry] =
    useState<DatabaseAuditLogEntry | null>(null);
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
        label: "拦截",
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
              拦截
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
        <Button
          bare
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="ml-auto -mr-1.5 inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
          刷新
        </Button>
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
          <table className="w-full min-w-[840px] border-collapse text-center">
            <thead className="sticky top-0 bg-muted/90 text-[11px] text-muted-foreground backdrop-blur-sm">
              <tr className="border-b border-border/70">
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap first:pl-3.5">
                  时间
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  执行者
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  连接
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  操作分类
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  状态
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  耗时
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  影响
                </th>
                <th className="w-full px-3 py-2 text-center font-medium whitespace-nowrap">
                  语句
                </th>
                <th className="px-3 py-2 text-center font-medium whitespace-nowrap last:pr-3.5">
                  操作
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {entries.map((item) => (
                <tr key={item.id} className="hover:bg-accent/40">
                  <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums first:pl-3.5">
                    {new Date(item.createdAt).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className="inline-flex w-[40px] items-center justify-between leading-none text-foreground/85">
                      <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
                        {item.actorKind === "agent" ? (
                          <Bot className="size-3.5" strokeWidth={1.65} />
                        ) : (
                          <User className="size-3.5" strokeWidth={1.65} />
                        )}
                      </span>
                      {/* 文字框固定为两个汉字的宽度；AI 两个字母之间的间隙 4.01px（原 5.35px 的 75%），图标与字母的间隙为 6px（人工为 4px）；I 用同色矢量画成上下带横杠的字形，高 8.6px（12px Geist 大写字母高度），底边按基线对齐，上下与 A 的墨迹齐平。 */}
                      {item.actorKind === "agent" ? (
                        <span className="inline-flex w-[22px] items-baseline gap-[4.01px] pl-[2px] text-[12px] leading-none">
                          <span>A</span>
                          <span className="inline-flex h-[8.6px] w-[4.78px] shrink-0 items-center">
                            <svg
                              viewBox="0 0 5 9"
                              className="h-full w-full fill-current"
                              aria-hidden="true"
                            >
                              <rect x="0" y="0" width="5" height="1.15" />
                              <rect
                                x="1.85"
                                y="1.15"
                                width="1.3"
                                height="6.7"
                              />
                              <rect x="0" y="7.85" width="5" height="1.15" />
                            </svg>
                            <span className="sr-only">I</span>
                          </span>
                        </span>
                      ) : (
                        <span className="w-[22px] text-[11px] leading-none">
                          人工
                        </span>
                      )}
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
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
                    {item.affectedRows !== null
                      ? `${item.affectedRows} 行`
                      : "—"}
                  </td>
                  <td className="max-w-0 px-3 py-2 text-left">
                    <div
                      className="truncate font-mono text-[11px]"
                      title={
                        item.errorMessage
                          ? `${item.statementText}\n${item.errorMessage}`
                          : item.statementText
                      }
                    >
                      {item.statementText}
                    </div>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap last:pr-3.5">
                    <Button
                      bare
                      type="button"
                      onClick={() => setSelectedEntry(item)}
                      className="inline-flex h-6 items-center rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      详情
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selectedEntry ? (
        <AuditDetailDialog
          entry={selectedEntry}
          badge={statusBadge(selectedEntry.status)}
          onClose={() => setSelectedEntry(null)}
        />
      ) : null}
    </div>
  );
}

const POLICY_DECISION_LABEL: Record<
  DatabaseAuditLogEntry["policyDecision"],
  string
> = {
  allow: "自动放行",
  approved: "人工审批",
  denied: "已拦截",
};

const ENV_LABEL: Record<DatabaseAuditLogEntry["environment"], string> = {
  production: "生产",
  staging: "预发",
  testing: "测试",
  development: "开发",
};

/** 执行语句与执行日志共用的内容块样式，日志区不随成功或失败变色。 */
const AUDIT_BLOCK_CLASS =
  "overflow-auto rounded-xl border border-border/70 bg-muted/20 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground [scrollbar-gutter:stable]";

function AuditCopyButton({
  copied,
  onCopy,
}: {
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <Button
      bare
      type="button"
      onClick={onCopy}
      className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {copied ? (
        <Check className="size-3 text-emerald-600" />
      ) : (
        <Copy className="size-3" />
      )}
      {copied ? "已复制" : "复制"}
    </Button>
  );
}

function AuditDetailDialog({
  entry,
  badge,
  onClose,
}: {
  entry: DatabaseAuditLogEntry;
  badge: { label: string; className: string };
  onClose: () => void;
}) {
  const [copiedKey, setCopiedKey] = useState<"sql" | "log" | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const copyText = (key: "sql" | "log", text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  const traceIds = [
    { label: "记录 ID", value: entry.id },
    ...(entry.connectionId
      ? [{ label: "连接 ID", value: entry.connectionId }]
      : []),
    ...(entry.sessionId ? [{ label: "会话 ID", value: entry.sessionId }] : []),
    ...(entry.taskId ? [{ label: "任务 ID", value: entry.taskId }] : []),
    ...(entry.toolCallId
      ? [{ label: "工具调用 ID", value: entry.toolCallId }]
      : []),
  ];

  // 成功与失败都保留一条日志：有错误原因时记录原因，否则按状态给出说明
  const logSummary = entry.errorMessage
    ? entry.errorMessage
    : entry.status === "dry_run"
      ? "试跑完成，事务已自动回滚，未修改数据。"
      : entry.status === "blocked"
        ? "已由权限策略拦截，未发送到数据库执行。"
        : "执行成功。";

  return (
    <DatabaseDialogPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="审计详情"
        data-testid="database-audit-detail-dialog"
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border/80 bg-background shadow-2xl">
          <div className="flex items-start justify-between gap-3 border-b border-border/70 px-5 py-3.5">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  审计详情
                </h3>
                <span
                  className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium ${badge.className}`}
                >
                  {badge.label}
                </span>
              </div>
              <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {new Date(entry.createdAt).toLocaleString()}
              </p>
            </div>
            <Button
              bare
              type="button"
              onClick={onClose}
              aria-label="关闭审计详情"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-4" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4 pr-3 pl-5 text-xs [scrollbar-gutter:stable]">
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-border/70 bg-muted/20 p-3.5 sm:grid-cols-4">
              <div>
                <div className="text-[11px] text-muted-foreground">执行者</div>
                <div className="mt-0.5 font-medium text-foreground">
                  {entry.actorKind === "agent" ? "AI" : "人工"}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">连接</div>
                <div
                  className="mt-0.5 truncate font-medium text-foreground"
                  title={entry.connectionName}
                >
                  {entry.connectionName}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">引擎</div>
                <div className="mt-0.5 font-medium text-foreground">
                  {DATABASE_ENGINE_META[entry.engine]?.shortLabel ??
                    entry.engine}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">环境</div>
                <div className="mt-0.5 font-medium text-foreground">
                  {ENV_LABEL[entry.environment] ?? entry.environment}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">
                  操作分类
                </div>
                <div
                  className="mt-0.5 font-medium text-foreground"
                  title={entry.category}
                >
                  {CATEGORY_INFO[entry.category]?.title ?? entry.category}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">
                  策略判定
                </div>
                <div className="mt-0.5 font-medium text-foreground">
                  {POLICY_DECISION_LABEL[entry.policyDecision] ??
                    entry.policyDecision}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">耗时</div>
                <div className="mt-0.5 font-mono font-medium text-foreground tabular-nums">
                  {entry.durationMs} ms
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">
                  影响行数
                </div>
                <div className="mt-0.5 font-mono font-medium text-foreground tabular-nums">
                  {entry.affectedRows !== null
                    ? `${entry.affectedRows} 行`
                    : "—"}
                </div>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-medium text-foreground">执行语句</span>
                <AuditCopyButton
                  copied={copiedKey === "sql"}
                  onCopy={() => copyText("sql", entry.statementText)}
                />
              </div>
              <pre
                data-testid="database-audit-sql"
                className={`max-h-56 ${AUDIT_BLOCK_CLASS}`}
              >
                {entry.statementText}
              </pre>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-medium text-foreground">执行日志</span>
                <AuditCopyButton
                  copied={copiedKey === "log"}
                  onCopy={() => copyText("log", logSummary)}
                />
              </div>
              <pre
                data-testid="database-audit-log"
                className={`max-h-40 ${AUDIT_BLOCK_CLASS}`}
              >
                {logSummary}
              </pre>
            </div>

            <div className="space-y-1.5 rounded-xl border border-border/60 bg-background p-3">
              <div className="text-[11px] font-medium text-muted-foreground">
                关联标识
              </div>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {traceIds.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center gap-2 text-[11px]"
                  >
                    <span className="shrink-0 text-muted-foreground">
                      {row.label}
                    </span>
                    <code className="min-w-0 truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                      {row.value}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </DatabaseDialogPortal>
  );
}

type PendingDriverRemove =
  | {
      kind: "driver";
      id: "dameng" | "kingbase-external";
      title: string;
      linked: boolean;
    }
  | {
      kind: "jar";
      path: string;
      name: string;
    };

export function DriverManagerPanel() {
  const [status, setStatus] = useState<DatabaseDriverStatusResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const [removingDriverId, setRemovingDriverId] = useState<string | null>(null);
  const [removingJar, setRemovingJar] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] =
    useState<PendingDriverRemove | null>(null);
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
      if (localPath) {
        setLocalPaths((prev) => ({ ...prev, [id]: "" }));
      }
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

  const handleCancelRemove = useCallback(() => {
    setPendingRemove(null);
  }, []);

  const handleConfirmRemove = async () => {
    if (!pendingRemove) return;
    const target = pendingRemove;
    setError(null);
    setNotice(null);
    if (target.kind === "jar") {
      setRemovingJar(target.path);
      try {
        const res = await databaseApi.removeJdbcJar(target.path);
        setStatus(res);
        setPendingRemove(null);
        setNotice("已移除 JDBC 驱动绑定（未删除原文件）");
      } finally {
        setRemovingJar(null);
      }
      return;
    }
    setRemovingDriverId(target.id);
    try {
      const res = await databaseApi.uninstallDriver(target.id);
      setStatus(res);
      setPendingRemove(null);
      setNotice(
        target.linked
          ? `已移除 ${target.title} 绑定（未删除原文件）`
          : `已卸载 ${target.title}`,
      );
    } finally {
      setRemovingDriverId(null);
    }
  };

  const handleOpenDir = async () => {
    setError(null);
    try {
      await databaseApi.openDriverDirectory("root");
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法打开目录");
    }
  };

  const builtins = status?.builtins ?? [];
  // JDBC 桥接仅为 Java 运行环境，不计入「已安装驱动」；真正可用的 JDBC 驱动由下方 jdbcJars 呈现
  const installedExtras = (status?.drivers ?? []).filter(
    (d): d is DatabaseDriverItem & { id: "dameng" | "kingbase-external" } =>
      d.installed && d.id !== "jdbc-bridge",
  );
  const jdbcJars = status?.jdbcJars ?? [];
  const readyJdbcJarCount = jdbcJars.filter((jar) => jar.exists).length;
  const installedCount =
    builtins.length + installedExtras.length + jdbcJars.length;

  return (
    <div className="h-full overflow-y-auto py-4 pl-5 pr-3 text-xs [scrollbar-gutter:stable]">
      <div className="w-full space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-foreground">
              驱动管理
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              内置与按需驱动 · JDBC JAR
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              bare
              type="button"
              onClick={() => void handleOpenDir()}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label="打开驱动目录"
              title="打开驱动目录"
            >
              <FolderOpen className="size-3.5" />
            </Button>
            <Button
              bare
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
            </Button>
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

        {/* 已安装驱动列表（含内置、外置与 JDBC JAR） */}
        {installedCount > 0 ? (
          <section>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <span>已安装驱动</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">
                {installedCount}
              </span>
            </div>
            <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-background">
              {builtins.map((item) => (
                <div
                  key={`builtin-${item.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-foreground">
                      {item.name}
                    </span>
                    <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      内置
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {item.packageName}
                      {item.version ? ` ${item.version}` : ""}
                    </span>
                  </div>
                  <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
                    {item.engines}
                  </span>
                </div>
              ))}
              {installedExtras.map((item) => {
                const isLinked = item.installSource === "linked";
                const removeLabel = isLinked ? "移除" : "卸载";
                const isRemoving = removingDriverId === item.id;
                return (
                  <div
                    key={`extra-${item.id}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-foreground">
                        {item.title}
                      </span>
                      <span className="shrink-0 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                        外置
                      </span>
                      {item.version ? (
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                          {item.id === "dameng"
                            ? `dmdb ${item.version}`
                            : item.version}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        {isLinked ? "已绑定" : "已就绪"}
                      </span>
                      <Button
                        bare
                        type="button"
                        disabled={isRemoving || installingId !== null}
                        onClick={() =>
                          setPendingRemove({
                            kind: "driver",
                            id: item.id,
                            title: item.title,
                            linked: isLinked,
                          })
                        }
                        aria-label={`${removeLabel} ${item.title}`}
                        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                      >
                        {isRemoving ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Trash2 className="size-3" />
                        )}
                        {removeLabel}
                      </Button>
                    </div>
                  </div>
                );
              })}
              {jdbcJars.map((jar) => (
                <div
                  key={`jar-${jar.path}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div
                    className="flex min-w-0 items-center gap-2"
                    title={jar.path}
                  >
                    <span className="truncate font-mono font-medium text-foreground">
                      {jar.name}
                    </span>
                    <span className="shrink-0 rounded-md bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                      JDBC
                    </span>
                    {!jar.exists ? (
                      <span className="shrink-0 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        文件缺失
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {jar.exists ? "已绑定" : "路径失效"}
                    </span>
                    {jar.source === "registered" ? (
                      <Button
                        bare
                        type="button"
                        disabled={removingJar === jar.path}
                        onClick={() =>
                          setPendingRemove({
                            kind: "jar",
                            path: jar.path,
                            name: jar.name,
                          })
                        }
                        aria-label={`移除 ${jar.name}`}
                        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                      >
                        {removingJar === jar.path ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Trash2 className="size-3" />
                        )}
                        移除
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* 扩展驱动安装与配置 */}
        <section>
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            安装与配置
          </div>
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

              const badge = isJdbc
                ? driver.installed
                  ? readyJdbcJarCount > 0
                    ? {
                        label: `已就绪 · ${readyJdbcJarCount} 个 JAR`,
                        tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
                      }
                    : {
                        label: "待绑定 JAR",
                        tone: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                      }
                  : {
                      label: driver.version || "未安装",
                      tone: driver.version
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : "bg-muted text-muted-foreground",
                    }
                : {
                    label: driver.installed
                      ? `${driver.installSource === "linked" ? "已绑定" : "已就绪"}${driver.version ? ` ${driver.version}` : ""}`
                      : driver.version || "未安装",
                    tone: driver.installed
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : driver.version
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : "bg-muted text-muted-foreground",
                  };

              return (
                <div key={driver.id} className="space-y-2.5 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-foreground">
                        {driver.title}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium ${badge.tone}`}
                      >
                        {badge.label}
                      </span>
                      {isJdbc && driver.installed && driver.version ? (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          运行环境 {driver.version}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {driver.guidance}
                  </p>

                  {isJdbc && !driver.installed ? (
                    <div>
                      <Button
                        bare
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
                      </Button>
                      {showJdbcHelp ? (
                        <div className="mt-2 space-y-1.5 rounded-lg bg-muted/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
                          <p>
                            {driver.javaAvailable
                              ? "当前仅检测到 JRE（缺少 javac）"
                              : "未检测到 Java 环境"}
                            {" · "}请安装 JDK 11+ 并配置 JAVA_HOME 或 PATH
                            {" · "}
                            点击「重新检测」
                          </p>
                          <p>
                            或放置 <code>JdbcBridgeRunner.class</code> 至{" "}
                            <code>jdbc-bridge</code> 目录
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
                    <Button
                      bare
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
                    </Button>
                    <Button
                      bare
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => void handleInstall(driver.id)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                    >
                      {installingId === driver.id ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : null}
                      {actionLabel}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
      <DatabaseActionDialog
        open={pendingRemove !== null}
        mode="confirm"
        danger
        title={
          pendingRemove?.kind === "driver"
            ? `${pendingRemove.linked ? "移除" : "卸载"} ${pendingRemove.title}`
            : pendingRemove?.kind === "jar"
              ? `移除 ${pendingRemove.name}`
              : ""
        }
        description={
          pendingRemove?.kind === "driver"
            ? pendingRemove.linked
              ? `仅解除 ${pendingRemove.title} 的路径绑定 · 不会删除磁盘上的原始驱动文件`
              : `删除应用驱动目录中已安装的 ${pendingRemove.title} · 连接配置保留`
            : pendingRemove?.kind === "jar"
              ? "仅解除该 JDBC JAR 的绑定记录，不会删除磁盘上的原始 JAR 文件。"
              : ""
        }
        confirmLabel={
          pendingRemove?.kind === "driver" && !pendingRemove.linked
            ? "确认卸载"
            : "确认移除"
        }
        cancelLabel="取消"
        onCancel={handleCancelRemove}
        onConfirm={handleConfirmRemove}
      />
    </div>
  );
}
