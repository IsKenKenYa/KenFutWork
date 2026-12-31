"use client";

import {
  DATABASE_ENGINE_META,
  DATABASE_ENGINES,
  type DatabaseConnectionCreateRequest,
  type DatabaseConnectionSummary,
  type DatabaseConnectionTestResponse,
  type DatabaseConnectionUpdateRequest,
  type DatabaseEngine,
  type DatabaseEnvironment,
} from "@kenfutwork/shared";
import { CheckboxInput, Input, OptionSelect } from "@kenfutwork/ui";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Link2,
  Loader2,
  Shield,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DatabaseDialogPortal } from "./DatabaseActionDialog";
import { databaseApi, parseConnectionUri } from "./database-api";

export const ENVIRONMENT_META: Record<
  DatabaseEnvironment,
  { label: string; dotClass: string; badgeClass: string }
> = {
  production: {
    label: "生产",
    dotClass: "bg-red-500",
    badgeClass:
      "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
  },
  staging: {
    label: "预发",
    dotClass: "bg-amber-500",
    badgeClass:
      "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  },
  testing: {
    label: "测试",
    dotClass: "bg-blue-500",
    badgeClass:
      "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400",
  },
  development: {
    label: "开发",
    dotClass: "bg-emerald-500",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  },
};

const ENGINE_BUTTON_LABEL: Record<DatabaseEngine, string> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  oracle: "Oracle",
  kingbase: "人大金仓",
  dameng: "达梦 DM8",
  redis: "Redis",
};

const ENVIRONMENT_DISPLAY_ORDER: readonly DatabaseEnvironment[] = [
  "development",
  "testing",
  "staging",
  "production",
];

const FIELD_INPUT_CLASS =
  "h-9 w-full rounded-lg border border-border/80 bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-foreground/50";

export interface ConnectionFormDialogProps {
  open: boolean;
  editing: DatabaseConnectionSummary | null;
  onClose: () => void;
  onSaved: (connection: DatabaseConnectionSummary) => void;
}

export function ConnectionFormDialog({
  open,
  editing,
  onClose,
  onSaved,
}: ConnectionFormDialogProps) {
  const [showUriImport, setShowUriImport] = useState(false);
  const [uriText, setUriText] = useState("");
  const [uriError, setUriError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [engine, setEngine] = useState<DatabaseEngine>("postgresql");
  const [environment, setEnvironment] =
    useState<DatabaseEnvironment>("development");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("5432");
  const [database, setDatabase] = useState("");
  const [schema, setSchema] = useState("");
  const [username, setUsername] = useState("postgres");
  const [password, setPassword] = useState("");
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [notes, setNotes] = useState("");

  // 引擎专属参数
  const [oracleServiceName, setOracleServiceName] = useState("");
  const [oracleSid, setOracleSid] = useState("");
  const [oracleThickLibDir, setOracleThickLibDir] = useState("");
  const [kingbaseMode, setKingbaseMode] = useState<
    "auto" | "pg" | "oracle" | "mysql"
  >("auto");
  const [damengSchema, setDamengSchema] = useState("");
  const [damengCaseSensitive, setDamengCaseSensitive] = useState<
    "auto" | "sensitive" | "insensitive"
  >("auto");
  const [redisDb, setRedisDb] = useState("0");
  const [redisKeySeparator, setRedisKeySeparator] = useState(":");
  const [driverMode, setDriverMode] = useState<"native" | "external" | "jdbc">(
    "native",
  );
  const [jdbcJarPath, setJdbcJarPath] = useState("");
  const [jdbcDriverClass, setJdbcDriverClass] = useState("");
  const [jdbcUrlOverride, setJdbcUrlOverride] = useState("");

  // SSL / SSH
  const [showSsl, setShowSsl] = useState(false);
  const [sslEnabled, setSslEnabled] = useState(false);
  const [sslRejectUnauthorized, setSslRejectUnauthorized] = useState(false);
  const [sslCa, setSslCa] = useState("");

  const [showSsh, setShowSsh] = useState(false);
  const [sshEnabled, setSshEnabled] = useState(false);
  const [sshHost, setSshHost] = useState("");
  const [sshPort, setSshPort] = useState("22");
  const [sshUsername, setSshUsername] = useState("");
  const [sshAuthType, setSshAuthType] = useState<"password" | "privateKey">(
    "password",
  );
  const [sshPassword, setSshPassword] = useState("");
  const [sshPrivateKey, setSshPrivateKey] = useState("");
  const [sshPassphrase, setSshPassphrase] = useState("");

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] =
    useState<DatabaseConnectionTestResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setShowUriImport(false);
    setUriText("");
    setUriError(null);
    setTestResult(null);
    setError(null);
    if (editing) {
      setName(editing.name);
      setEngine(editing.engine);
      setEnvironment(editing.environment);
      setHost(editing.host);
      setPort(String(editing.port));
      setDatabase(editing.database);
      setSchema(editing.schema);
      setUsername(editing.username);
      setPassword("");
      setPasswordTouched(false);
      setNotes(editing.notes);
      setOracleServiceName(editing.options.oracleServiceName ?? "");
      setOracleSid(editing.options.oracleSid ?? "");
      setOracleThickLibDir(editing.options.oracleThickLibDir ?? "");
      setKingbaseMode(editing.options.kingbaseMode);
      setDamengSchema(editing.options.damengSchema ?? "");
      setDamengCaseSensitive(editing.options.damengCaseSensitive);
      setRedisDb(String(editing.options.redisDb));
      setRedisKeySeparator(editing.options.redisKeySeparator || ":");
      setDriverMode(editing.options.driverMode);
      setJdbcJarPath(editing.options.jdbcJarPath ?? "");
      setJdbcDriverClass(editing.options.jdbcDriverClass ?? "");
      setJdbcUrlOverride(editing.options.jdbcUrlOverride ?? "");
      setSslEnabled(editing.ssl.enabled);
      setSslRejectUnauthorized(editing.ssl.rejectUnauthorized);
      setSslCa("");
      setShowSsl(editing.ssl.enabled);
      setSshEnabled(editing.ssh.enabled);
      setSshHost(editing.ssh.host);
      setSshPort(String(editing.ssh.port));
      setSshUsername(editing.ssh.username);
      setSshAuthType(editing.ssh.authType);
      setSshPassword("");
      setSshPrivateKey("");
      setSshPassphrase("");
      setShowSsh(editing.ssh.enabled);
    } else {
      setName("");
      setEngine("postgresql");
      setEnvironment("development");
      setHost("127.0.0.1");
      setPort("5432");
      setDatabase("postgres");
      setSchema("");
      setUsername("postgres");
      setPassword("");
      setPasswordTouched(false);
      setNotes("");
      setOracleServiceName("");
      setOracleSid("");
      setOracleThickLibDir("");
      setKingbaseMode("auto");
      setDamengSchema("");
      setDamengCaseSensitive("auto");
      setRedisDb("0");
      setRedisKeySeparator(":");
      setDriverMode("native");
      setJdbcJarPath("");
      setJdbcDriverClass("");
      setJdbcUrlOverride("");
      setSslEnabled(false);
      setSslRejectUnauthorized(false);
      setSslCa("");
      setShowSsl(false);
      setSshEnabled(false);
      setSshHost("");
      setSshPort("22");
      setSshUsername("");
      setSshAuthType("password");
      setSshPassword("");
      setSshPrivateKey("");
      setSshPassphrase("");
      setShowSsh(false);
    }
  }, [open, editing]);

  if (!open) return null;

  const handleEngineSwitch = (next: DatabaseEngine) => {
    const prevMeta = DATABASE_ENGINE_META[engine];
    const nextMeta = DATABASE_ENGINE_META[next];
    setEngine(next);
    if (!port || port === String(prevMeta.defaultPort)) {
      setPort(String(nextMeta.defaultPort));
    }
    if (!username || username === prevMeta.defaultUser) {
      setUsername(nextMeta.defaultUser);
    }
    if (next === "dameng" && driverMode === "native") {
      setDriverMode("external");
    } else if (next !== "dameng" && driverMode === "external") {
      setDriverMode("native");
    }
    setTestResult(null);
  };

  const handleParseUri = () => {
    const parsed = parseConnectionUri(uriText);
    if (!parsed) {
      setUriError(
        "无法识别连接串，支持 postgres://、mysql://、redis://、oracle://、jdbc:dm://、jdbc:kingbase8://",
      );
      return;
    }
    setUriError(null);
    setEngine(parsed.engine);
    setHost(parsed.host);
    setPort(String(parsed.port));
    setDatabase(parsed.database);
    setUsername(parsed.username);
    if (parsed.password !== undefined) {
      setPassword(parsed.password);
      setPasswordTouched(true);
    }
    if (parsed.sslEnabled) {
      setSslEnabled(true);
      setShowSsl(true);
    }
    if (parsed.oracleServiceName) {
      setOracleServiceName(parsed.oracleServiceName);
    }
    if (parsed.redisDb !== undefined) {
      setRedisDb(String(parsed.redisDb));
    }
    if (!name.trim()) {
      setName(
        `${ENGINE_BUTTON_LABEL[parsed.engine]} · ${parsed.host}${parsed.database ? `/${parsed.database}` : ""}`,
      );
    }
    setShowUriImport(false);
  };

  const buildPayload = (): DatabaseConnectionCreateRequest => {
    const parsedPort =
      Number.parseInt(port, 10) || DATABASE_ENGINE_META[engine].defaultPort;
    const parsedRedisDb = Math.max(0, Number.parseInt(redisDb, 10) || 0);
    const parsedSshPort = Number.parseInt(sshPort, 10) || 22;

    const options: DatabaseConnectionCreateRequest["options"] = {
      kingbaseMode,
      damengCaseSensitive,
      redisDb: parsedRedisDb,
      redisKeySeparator: redisKeySeparator || ":",
      driverMode,
      ...(oracleServiceName.trim()
        ? { oracleServiceName: oracleServiceName.trim() }
        : {}),
      ...(oracleSid.trim() ? { oracleSid: oracleSid.trim() } : {}),
      ...(oracleThickLibDir.trim()
        ? { oracleThickLibDir: oracleThickLibDir.trim() }
        : {}),
      ...(damengSchema.trim() ? { damengSchema: damengSchema.trim() } : {}),
      ...(jdbcJarPath.trim() ? { jdbcJarPath: jdbcJarPath.trim() } : {}),
      ...(jdbcDriverClass.trim()
        ? { jdbcDriverClass: jdbcDriverClass.trim() }
        : {}),
      ...(jdbcUrlOverride.trim()
        ? { jdbcUrlOverride: jdbcUrlOverride.trim() }
        : {}),
    };

    return {
      name:
        name.trim() ||
        `${DATABASE_ENGINE_META[engine].shortLabel} · ${host.trim() || "127.0.0.1"}`,
      engine,
      environment,
      host: host.trim() || "127.0.0.1",
      port: parsedPort,
      database: database.trim(),
      schema: schema.trim(),
      username: username.trim(),
      ...(passwordTouched || !editing ? { password } : {}),
      ssl: {
        enabled: sslEnabled,
        rejectUnauthorized: sslRejectUnauthorized,
        ...(sslCa.trim() ? { ca: sslCa } : {}),
      },
      ssh: {
        enabled: sshEnabled,
        host: sshHost.trim(),
        port: parsedSshPort,
        username: sshUsername.trim(),
        authType: sshAuthType,
        ...(sshPassword ? { password: sshPassword } : {}),
        ...(sshPrivateKey ? { privateKey: sshPrivateKey } : {}),
        ...(sshPassphrase ? { passphrase: sshPassphrase } : {}),
      },
      options,
      notes: notes.trim(),
    };
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const draft = buildPayload();
      const res = await databaseApi.testConnection({
        draft,
        ...(editing ? { existingConnectionId: editing.id } : {}),
      });
      setTestResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "测试连接失败");
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写连接名称");
      return;
    }
    if (!host.trim()) {
      setError("请填写主机地址");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      const res = editing
        ? await databaseApi.updateConnection(
            editing.id,
            payload as DatabaseConnectionUpdateRequest,
          )
        : await databaseApi.createConnection(payload);
      onSaved(res.connection);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存连接失败");
    } finally {
      setSaving(false);
    }
  };

  const supportsJdbc =
    engine === "dameng" || engine === "kingbase" || engine === "oracle";

  return (
    <DatabaseDialogPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={editing ? "编辑数据库连接" : "新建数据库连接"}
        className="fixed inset-0 z-[105] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
      >
        <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border/80 bg-background shadow-2xl">
          {/* 头部 */}
          <div className="flex items-start justify-between border-b border-border/70 px-6 py-4">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-foreground">
                {editing ? "编辑数据库连接" : "新建数据库连接"}
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                默认只读 · 创建后可调整
              </p>
            </div>
            <Button
              bare
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-4" />
            </Button>
          </div>

          {/* 表单主体 */}
          <div className="flex-1 space-y-5 overflow-x-hidden overflow-y-auto py-5 pr-3.5 pl-6 text-sm [scrollbar-gutter:stable]">
            {/* 数据库类型选择 + 轻量「从连接串导入」切换 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground/80">
                  数据库类型
                </span>
                <Button
                  bare
                  type="button"
                  onClick={() => setShowUriImport((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <Link2 className="size-3" />
                  {showUriImport ? "收起连接串导入" : "从连接串导入"}
                </Button>
              </div>
              {showUriImport ? (
                <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/30 p-3">
                  <label
                    htmlFor="db-uri-input"
                    className="block text-[11px] text-muted-foreground"
                  >
                    粘贴连接串自动填表
                  </label>
                  <div className="flex gap-2">
                    <Input
                      unstyled
                      id="db-uri-input"
                      type="text"
                      value={uriText}
                      onChange={(e) => setUriText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleParseUri();
                      }}
                      placeholder="postgres://user:pass@127.0.0.1:5432/mydb 或 jdbc:dm://127.0.0.1:5236/SYSDBA"
                      className="h-8 flex-1 rounded-lg border border-border/80 bg-background px-2.5 text-xs text-foreground outline-none focus:border-foreground/50"
                    />
                    <Button
                      bare
                      type="button"
                      onClick={handleParseUri}
                      className="h-8 shrink-0 rounded-lg border border-border/80 bg-background px-3 text-xs font-medium text-foreground hover:bg-accent"
                    >
                      解析填充
                    </Button>
                  </div>
                  {uriError ? (
                    <p className="text-xs text-destructive">{uriError}</p>
                  ) : null}
                </div>
              ) : null}
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {DATABASE_ENGINES.map((item) => {
                  const active = engine === item;
                  return (
                    <Button
                      bare
                      key={item}
                      type="button"
                      onClick={() => handleEngineSwitch(item)}
                      className={`flex h-9 items-center justify-center rounded-lg border px-2 text-xs font-medium transition-colors ${
                        active
                          ? "border-foreground bg-foreground text-background"
                          : "border-border/80 bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                      }`}
                    >
                      <span className="truncate">
                        {ENGINE_BUTTON_LABEL[item]}
                      </span>
                    </Button>
                  );
                })}
              </div>
            </div>

            {/* 名称 + 等高单行环境分段条 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-7">
                <label
                  htmlFor="db-conn-name"
                  className="mb-1.5 block text-xs font-medium text-foreground/80"
                >
                  连接名称 *
                </label>
                <Input
                  unstyled
                  id="db-conn-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：本地业务 PG / 订单只读库"
                  className={FIELD_INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-5">
                <span className="mb-1.5 block text-xs font-medium text-foreground/80">
                  环境标记
                </span>
                <div className="grid h-9 grid-cols-4 rounded-lg border border-border/80 bg-muted/40 p-0.5">
                  {ENVIRONMENT_DISPLAY_ORDER.map((env) => {
                    const meta = ENVIRONMENT_META[env];
                    const active = environment === env;
                    return (
                      <Button
                        bare
                        key={env}
                        type="button"
                        onClick={() => setEnvironment(env)}
                        className={`inline-flex items-center justify-center gap-1 rounded-md text-xs transition-colors ${
                          active
                            ? "bg-background font-medium text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                        />
                        <span>{meta.label}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 主机 / 端口 / 库名 / Schema */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-6">
                <label
                  htmlFor="db-host"
                  className="mb-1.5 block text-xs font-medium text-foreground/80"
                >
                  主机地址 *
                </label>
                <Input
                  unstyled
                  id="db-host"
                  type="text"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="127.0.0.1"
                  className={FIELD_INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-2">
                <label
                  htmlFor="db-port"
                  className="mb-1.5 block text-xs font-medium text-foreground/80"
                >
                  端口 *
                </label>
                <Input
                  unstyled
                  id="db-port"
                  type="number"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className={FIELD_INPUT_CLASS}
                />
              </div>
              {engine === "redis" ? (
                <div className="sm:col-span-4">
                  <label
                    htmlFor="db-redis-db"
                    className="mb-1.5 block text-xs font-medium text-foreground/80"
                  >
                    逻辑库 (DB)
                  </label>
                  <Input
                    unstyled
                    id="db-redis-db"
                    type="number"
                    min={0}
                    max={255}
                    value={redisDb}
                    onChange={(e) => setRedisDb(e.target.value)}
                    className={FIELD_INPUT_CLASS}
                  />
                </div>
              ) : (
                <div className="sm:col-span-4">
                  <label
                    htmlFor="db-database"
                    className="mb-1.5 block text-xs font-medium text-foreground/80"
                  >
                    {engine === "oracle" ? "服务名 / 库" : "默认数据库"}
                  </label>
                  <Input
                    unstyled
                    id="db-database"
                    type="text"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder={engine === "oracle" ? "ORCLPDB1" : "postgres"}
                    className={FIELD_INPUT_CLASS}
                  />
                </div>
              )}
            </div>

            {/* 用户名 / 密码 / Schema */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="db-username"
                  className="mb-1.5 block text-xs font-medium text-foreground/80"
                >
                  用户名
                </label>
                <Input
                  unstyled
                  id="db-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={DATABASE_ENGINE_META[engine].defaultUser}
                  className={FIELD_INPUT_CLASS}
                />
              </div>
              <div>
                <label
                  htmlFor="db-password"
                  className="mb-1.5 block text-xs font-medium text-foreground/80"
                >
                  密码
                </label>
                <Input
                  unstyled
                  id="db-password"
                  type="password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setPasswordTouched(true);
                  }}
                  placeholder={
                    editing?.hasPassword ? "已保存（留空不变）" : "可留空"
                  }
                  className={FIELD_INPUT_CLASS}
                />
              </div>
              {engine === "redis" ? (
                <div>
                  <label
                    htmlFor="db-redis-sep"
                    className="mb-1.5 block text-xs font-medium text-foreground/80"
                  >
                    Key 树分隔符
                  </label>
                  <Input
                    unstyled
                    id="db-redis-sep"
                    type="text"
                    value={redisKeySeparator}
                    onChange={(e) => setRedisKeySeparator(e.target.value)}
                    placeholder=":"
                    className={FIELD_INPUT_CLASS}
                  />
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="db-schema"
                    className="mb-1.5 block text-xs font-medium text-foreground/80"
                  >
                    默认 Schema
                  </label>
                  <Input
                    unstyled
                    id="db-schema"
                    type="text"
                    value={schema}
                    onChange={(e) => setSchema(e.target.value)}
                    placeholder={engine === "postgresql" ? "public" : ""}
                    className={FIELD_INPUT_CLASS}
                  />
                </div>
              )}
            </div>

            {/* 引擎专属高级项 */}
            {engine === "oracle" ? (
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="oracle-service"
                    className="mb-1 block text-xs text-muted-foreground"
                  >
                    Service Name（推荐）
                  </label>
                  <Input
                    unstyled
                    id="oracle-service"
                    type="text"
                    value={oracleServiceName}
                    onChange={(e) => setOracleServiceName(e.target.value)}
                    placeholder="ORCLPDB1"
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="oracle-sid"
                    className="mb-1 block text-xs text-muted-foreground"
                  >
                    SID（备选）
                  </label>
                  <Input
                    unstyled
                    id="oracle-sid"
                    type="text"
                    value={oracleSid}
                    onChange={(e) => setOracleSid(e.target.value)}
                    placeholder="ORCL"
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="oracle-thick"
                    className="mb-1 block text-xs text-muted-foreground"
                  >
                    Instant Client 目录
                  </label>
                  <Input
                    unstyled
                    id="oracle-thick"
                    type="text"
                    value={oracleThickLibDir}
                    onChange={(e) => setOracleThickLibDir(e.target.value)}
                    placeholder="仅 Oracle 11g 需要"
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                  />
                </div>
              </div>
            ) : null}

            {engine === "kingbase" ? (
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="kb-mode"
                    className="mb-1 block text-xs text-muted-foreground"
                  >
                    人大金仓兼容模式
                  </label>
                  <OptionSelect
                    id="kb-mode"
                    value={kingbaseMode}
                    onValueChange={(value) =>
                      setKingbaseMode(
                        value as "auto" | "pg" | "oracle" | "mysql",
                      )
                    }
                    aria-label="人大金仓兼容模式"
                    options={[
                      { value: "auto", label: "自动探测" },
                      { value: "pg", label: "PG 模式" },
                      { value: "oracle", label: "Oracle 兼容" },
                      { value: "mysql", label: "MySQL 兼容" },
                    ]}
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="flex items-end text-xs text-muted-foreground">
                  普通连接内置 · 国密请切换 JDBC 桥接并选择 kingbase8.jar
                </div>
              </div>
            ) : null}

            {engine === "dameng" ? (
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="dm-schema"
                    className="mb-1 block text-xs text-muted-foreground"
                  >
                    默认 Schema
                  </label>
                  <Input
                    unstyled
                    id="dm-schema"
                    type="text"
                    value={damengSchema}
                    onChange={(e) => setDamengSchema(e.target.value)}
                    placeholder="留空同用户名（如 SYSDBA）"
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="dm-case"
                    className="mb-1 block text-xs text-muted-foreground"
                  >
                    标识符大小写敏感
                  </label>
                  <OptionSelect
                    id="dm-case"
                    value={damengCaseSensitive}
                    onValueChange={(value) =>
                      setDamengCaseSensitive(
                        value as "auto" | "sensitive" | "insensitive",
                      )
                    }
                    aria-label="标识符大小写敏感"
                    options={[
                      { value: "auto", label: "自动探测" },
                      { value: "sensitive", label: "区分大小写" },
                      { value: "insensitive", label: "不区分大小写" },
                    ]}
                    className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            ) : null}

            {supportsJdbc ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    连接方式
                  </span>
                  <div className="flex gap-1.5 text-xs">
                    <Button
                      bare
                      type="button"
                      onClick={() =>
                        setDriverMode(
                          engine === "dameng" ? "external" : "native",
                        )
                      }
                      className={`rounded border px-2 py-0.5 ${
                        driverMode !== "jdbc"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      {engine === "dameng" ? "官方驱动" : "内置驱动"}
                    </Button>
                    <Button
                      bare
                      type="button"
                      onClick={() => setDriverMode("jdbc")}
                      className={`rounded border px-2 py-0.5 ${
                        driverMode === "jdbc"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      JDBC 桥接
                    </Button>
                  </div>
                </div>
                {driverMode === "jdbc" ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center gap-1.5">
                      <Input
                        unstyled
                        type="text"
                        value={jdbcJarPath}
                        onChange={(e) => setJdbcJarPath(e.target.value)}
                        placeholder="JDBC JAR 文件路径"
                        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                      />
                      <Button
                        bare
                        type="button"
                        onClick={() => {
                          void databaseApi
                            .pickDriverJarFile()
                            .then((res) => {
                              if (res.status === "picked" && res.path) {
                                setJdbcJarPath(res.path);
                              }
                            })
                            .catch(() => {});
                        }}
                        className="shrink-0 rounded-md border border-border bg-background px-2 py-1 text-xs hover:bg-accent"
                      >
                        浏览
                      </Button>
                    </div>
                    <Input
                      unstyled
                      type="text"
                      value={jdbcDriverClass}
                      onChange={(e) => setJdbcDriverClass(e.target.value)}
                      placeholder="驱动类（留空自动识别）"
                      className="rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                    />
                    <Input
                      unstyled
                      type="text"
                      value={jdbcUrlOverride}
                      onChange={(e) => setJdbcUrlOverride(e.target.value)}
                      placeholder="自定义 JDBC URL"
                      className="sm:col-span-2 rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* 安全与隧道（合并为单一分隔卡片，对齐设置页分组风格） */}
            <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/70">
              <div>
                <Button
                  bare
                  type="button"
                  onClick={() => setShowSsl((v) => !v)}
                  className="flex h-10 w-full items-center justify-between px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
                >
                  <span className="flex items-center gap-2">
                    <Shield className="size-3.5 text-muted-foreground" />
                    SSL / TLS 加密
                    {sslEnabled ? (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                        已开启
                      </span>
                    ) : null}
                  </span>
                  {showSsl ? (
                    <ChevronDown className="size-3.5 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 text-muted-foreground" />
                  )}
                </Button>
                {showSsl ? (
                  <div className="space-y-2 border-t border-border/60 bg-muted/20 p-3.5 text-xs">
                    <label className="flex items-center gap-2">
                      <CheckboxInput
                        checked={sslEnabled}
                        onCheckedChange={setSslEnabled}
                      />
                      启用 SSL/TLS 连接
                    </label>
                    {sslEnabled ? (
                      <>
                        <label className="flex items-center gap-2">
                          <CheckboxInput
                            checked={sslRejectUnauthorized}
                            onCheckedChange={setSslRejectUnauthorized}
                          />
                          严格校验服务端证书 (rejectUnauthorized)
                        </label>
                        <textarea
                          rows={2}
                          value={sslCa}
                          onChange={(e) => setSslCa(e.target.value)}
                          placeholder="可选：粘贴 PEM CA 证书内容"
                          className="w-full rounded-lg border border-border/80 bg-background p-2 font-mono text-[11px]"
                        />
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div>
                <Button
                  bare
                  type="button"
                  onClick={() => setShowSsh((v) => !v)}
                  className="flex h-10 w-full items-center justify-between px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
                >
                  <span className="flex items-center gap-2">
                    <Terminal className="size-3.5 text-muted-foreground" />
                    SSH 跳板机隧道
                    {sshEnabled ? (
                      <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] text-blue-600 dark:text-blue-400">
                        已开启
                      </span>
                    ) : null}
                  </span>
                  {showSsh ? (
                    <ChevronDown className="size-3.5 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 text-muted-foreground" />
                  )}
                </Button>
                {showSsh ? (
                  <div className="space-y-2.5 border-t border-border/60 bg-muted/20 p-3.5 text-xs">
                    <label className="flex items-center gap-2">
                      <CheckboxInput
                        checked={sshEnabled}
                        onCheckedChange={setSshEnabled}
                      />
                      通过 SSH 跳板机转发连接目标数据库
                    </label>
                    {sshEnabled ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <Input
                          unstyled
                          type="text"
                          value={sshHost}
                          onChange={(e) => setSshHost(e.target.value)}
                          placeholder="跳板机主机"
                          className="h-8 rounded-lg border border-border/80 bg-background px-2.5"
                        />
                        <Input
                          unstyled
                          type="number"
                          value={sshPort}
                          onChange={(e) => setSshPort(e.target.value)}
                          placeholder="22"
                          className="h-8 rounded-lg border border-border/80 bg-background px-2.5"
                        />
                        <Input
                          unstyled
                          type="text"
                          value={sshUsername}
                          onChange={(e) => setSshUsername(e.target.value)}
                          placeholder="SSH 用户名"
                          className="h-8 rounded-lg border border-border/80 bg-background px-2.5"
                        />
                        <OptionSelect
                          value={sshAuthType}
                          onValueChange={(value) =>
                            setSshAuthType(value as "password" | "privateKey")
                          }
                          aria-label="SSH 认证方式"
                          options={[
                            { value: "password", label: "密码认证" },
                            { value: "privateKey", label: "私钥认证" },
                          ]}
                          className="h-8 rounded-lg border border-border/80 bg-background px-2.5"
                        />
                        {sshAuthType === "password" ? (
                          <Input
                            unstyled
                            type="password"
                            value={sshPassword}
                            onChange={(e) => setSshPassword(e.target.value)}
                            placeholder={
                              editing?.ssh.hasPassword
                                ? "已保存（留空不变）"
                                : "SSH 密码"
                            }
                            className="sm:col-span-2 h-8 rounded-lg border border-border/80 bg-background px-2.5"
                          />
                        ) : (
                          <>
                            <Input
                              unstyled
                              type="password"
                              value={sshPassphrase}
                              onChange={(e) => setSshPassphrase(e.target.value)}
                              placeholder="私钥口令"
                              className="sm:col-span-2 h-8 rounded-lg border border-border/80 bg-background px-2.5"
                            />
                            <textarea
                              rows={3}
                              value={sshPrivateKey}
                              onChange={(e) => setSshPrivateKey(e.target.value)}
                              placeholder={
                                editing?.ssh.hasPrivateKey
                                  ? "已保存私钥（留空保持不变）"
                                  : "粘贴 OpenSSH / PEM 私钥"
                              }
                              className="sm:col-span-3 rounded-lg border border-border/80 bg-background p-2 font-mono text-[11px]"
                            />
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            {/* 备注 */}
            <div>
              <label
                htmlFor="db-notes"
                className="mb-1.5 block text-xs font-medium text-foreground/80"
              >
                备注
              </label>
              <Input
                unstyled
                id="db-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="例如：报表库"
                className={FIELD_INPUT_CLASS}
              />
            </div>

            {/* 测试结果 */}
            {testResult ? (
              <div
                className={`rounded-lg border p-3 text-xs ${
                  testResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-destructive/30 bg-destructive/10 text-destructive"
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium">
                  {testResult.ok ? (
                    <CheckCircle2 className="size-4 shrink-0" />
                  ) : (
                    <AlertCircle className="size-4 shrink-0" />
                  )}
                  <span>{testResult.message}</span>
                  <span className="ml-auto opacity-80">
                    {testResult.latencyMs} ms
                  </span>
                </div>
                {testResult.serverVersion || testResult.detectedMode ? (
                  <div className="mt-1 opacity-90">
                    {testResult.serverVersion ? (
                      <div>版本：{testResult.serverVersion}</div>
                    ) : null}
                    {testResult.detectedMode ? (
                      <div>兼容模式：{testResult.detectedMode}</div>
                    ) : null}
                    {testResult.caseSensitive !== null ? (
                      <div>
                        大小写敏感：{testResult.caseSensitive ? "是" : "否"}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {testResult.guidance ? (
                  <p className="mt-1.5 text-[11px] opacity-90">
                    指引：{testResult.guidance}
                  </p>
                ) : null}
              </div>
            ) : null}

            {error ? (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            ) : null}
          </div>

          {/* 底部按钮 */}
          <div className="flex items-center justify-between border-t border-border/70 px-6 py-3.5">
            <Button
              bare
              type="button"
              disabled={testing || saving}
              onClick={handleTest}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border/80 bg-background px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              {testing ? <Loader2 className="size-3.5 animate-spin" /> : null}
              测试连接
            </Button>
            <div className="flex items-center gap-2">
              <Button
                bare
                type="button"
                onClick={onClose}
                className="inline-flex h-9 items-center rounded-lg px-3.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                取消
              </Button>
              <Button
                bare
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {editing ? "保存修改" : "创建连接"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </DatabaseDialogPortal>
  );
}
