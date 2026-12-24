import { z } from "zod";

/**
 * 数据库插件跨端契约（DEC-27）：
 * - 支持达梦 DM8、MySQL、Oracle、人大金仓、PostgreSQL、Redis 六类数据库；
 * - 定义连接配置（敏感字段仅入参写、出参永不回显明文）、连接级 AI 权限 9 细类 × 三态模型、
 *   SQL/Redis 查询与暂存编辑、按需驱动状态及审计流水契约。
 */

export const DATABASE_ENGINES = [
  "postgresql",
  "mysql",
  "oracle",
  "kingbase",
  "dameng",
  "redis",
] as const;

export const databaseEngineSchema = z.enum(DATABASE_ENGINES);
export type DatabaseEngine = z.infer<typeof databaseEngineSchema>;

export const DATABASE_ENGINE_META: Record<
  DatabaseEngine,
  {
    label: string;
    shortLabel: string;
    kind: "sql" | "redis";
    defaultPort: number;
    defaultUser: string;
    requiresExternalDriverByDefault: boolean;
  }
> = {
  postgresql: {
    label: "PostgreSQL",
    shortLabel: "PG",
    kind: "sql",
    defaultPort: 5432,
    defaultUser: "postgres",
    requiresExternalDriverByDefault: false,
  },
  mysql: {
    label: "MySQL",
    shortLabel: "MySQL",
    kind: "sql",
    defaultPort: 3306,
    defaultUser: "root",
    requiresExternalDriverByDefault: false,
  },
  oracle: {
    label: "Oracle",
    shortLabel: "Oracle",
    kind: "sql",
    defaultPort: 1521,
    defaultUser: "system",
    requiresExternalDriverByDefault: false,
  },
  kingbase: {
    label: "人大金仓 KingbaseES",
    shortLabel: "人大",
    kind: "sql",
    defaultPort: 54321,
    defaultUser: "system",
    requiresExternalDriverByDefault: false,
  },
  dameng: {
    label: "达梦 DM8",
    shortLabel: "达梦",
    kind: "sql",
    defaultPort: 5236,
    defaultUser: "SYSDBA",
    requiresExternalDriverByDefault: true,
  },
  redis: {
    label: "Redis",
    shortLabel: "Redis",
    kind: "redis",
    defaultPort: 6379,
    defaultUser: "",
    requiresExternalDriverByDefault: false,
  },
};

export const DATABASE_ENVIRONMENTS = [
  "production",
  "staging",
  "testing",
  "development",
] as const;

export const databaseEnvironmentSchema = z.enum(DATABASE_ENVIRONMENTS);
export type DatabaseEnvironment = z.infer<typeof databaseEnvironmentSchema>;

export const DATABASE_OPERATION_CATEGORIES = [
  "META_READ",
  "DATA_READ",
  "DATA_WRITE_SAFE",
  "DATA_DELETE",
  "SCHEMA_CREATE",
  "SCHEMA_DESTRUCTIVE",
  "ACCESS_CONTROL",
  "TX_CONTROL",
  "PROC_AND_ADMIN",
] as const;

export const databaseOperationCategorySchema = z.enum(
  DATABASE_OPERATION_CATEGORIES,
);
export type DatabaseOperationCategory = z.infer<
  typeof databaseOperationCategorySchema
>;

export const DATABASE_HIGH_RISK_CATEGORIES: ReadonlySet<DatabaseOperationCategory> =
  new Set([
    "DATA_DELETE",
    "SCHEMA_DESTRUCTIVE",
    "ACCESS_CONTROL",
    "PROC_AND_ADMIN",
  ]);

export const DATABASE_PERMISSION_ACTIONS = ["allow", "ask", "deny"] as const;
export const databasePermissionActionSchema = z.enum(
  DATABASE_PERMISSION_ACTIONS,
);
export type DatabasePermissionAction = z.infer<
  typeof databasePermissionActionSchema
>;

export const DATABASE_POLICY_PRESETS = [
  "production_readonly",
  "controlled_readwrite",
  "dev_open",
  "custom",
] as const;

export const databasePolicyPresetSchema = z.enum(DATABASE_POLICY_PRESETS);
export type DatabasePolicyPreset = z.infer<typeof databasePolicyPresetSchema>;

export const databaseCategoryRulesSchema = z.object({
  META_READ: databasePermissionActionSchema,
  DATA_READ: databasePermissionActionSchema,
  DATA_WRITE_SAFE: databasePermissionActionSchema,
  DATA_DELETE: databasePermissionActionSchema,
  SCHEMA_CREATE: databasePermissionActionSchema,
  SCHEMA_DESTRUCTIVE: databasePermissionActionSchema,
  ACCESS_CONTROL: databasePermissionActionSchema,
  TX_CONTROL: databasePermissionActionSchema,
  PROC_AND_ADMIN: databasePermissionActionSchema,
});
export type DatabaseCategoryRules = z.infer<typeof databaseCategoryRulesSchema>;

export const DEFAULT_SENSITIVE_COLUMN_PATTERNS = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "api_key",
  "apikey",
  "private_key",
  "access_key",
  "salt",
  "id_card",
  "idcard",
  "ssn",
  "credit_card",
] as const;

export function buildDatabaseCategoryRulesForPreset(
  preset: Exclude<DatabasePolicyPreset, "custom">,
): DatabaseCategoryRules {
  if (preset === "production_readonly") {
    return {
      META_READ: "allow",
      DATA_READ: "allow",
      DATA_WRITE_SAFE: "deny",
      DATA_DELETE: "deny",
      SCHEMA_CREATE: "deny",
      SCHEMA_DESTRUCTIVE: "deny",
      ACCESS_CONTROL: "deny",
      TX_CONTROL: "deny",
      PROC_AND_ADMIN: "deny",
    };
  }
  if (preset === "controlled_readwrite") {
    return {
      META_READ: "allow",
      DATA_READ: "allow",
      DATA_WRITE_SAFE: "ask",
      DATA_DELETE: "ask",
      SCHEMA_CREATE: "ask",
      SCHEMA_DESTRUCTIVE: "deny",
      ACCESS_CONTROL: "deny",
      TX_CONTROL: "deny",
      PROC_AND_ADMIN: "deny",
    };
  }
  return {
    META_READ: "allow",
    DATA_READ: "allow",
    DATA_WRITE_SAFE: "allow",
    DATA_DELETE: "ask",
    SCHEMA_CREATE: "allow",
    SCHEMA_DESTRUCTIVE: "ask",
    ACCESS_CONTROL: "deny",
    TX_CONTROL: "deny",
    PROC_AND_ADMIN: "deny",
  };
}

export const databasePermissionPolicySchema = z.object({
  preset: databasePolicyPresetSchema.default("production_readonly"),
  aiVisible: z.boolean().default(true),
  rules: databaseCategoryRulesSchema.default(() =>
    buildDatabaseCategoryRulesForPreset("production_readonly"),
  ),
  /** DB-5：自动化/无人值守任务（Goal/定时）默认只读；显式开启白名单才允许写库。 */
  automationAllowWrite: z.boolean().default(false),
  /** DB-6：返给 AI 的结果集默认掩码常见敏感列（GUI 查看原值）。 */
  maskSensitiveColumns: z.boolean().default(true),
  sensitiveColumnPatterns: z
    .array(z.string().trim().min(1).max(120))
    .max(64)
    .default(() => [...DEFAULT_SENSITIVE_COLUMN_PATTERNS]),
  maxRows: z.number().int().min(1).max(2000).default(200),
  maxResultBytes: z.number().int().min(4096).max(1_048_576).default(65_536),
  queryTimeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
  allowedSchemas: z
    .array(z.string().trim().min(1).max(128))
    .max(128)
    .default([]),
  deniedSchemas: z
    .array(z.string().trim().min(1).max(128))
    .max(128)
    .default([]),
  allowedTables: z
    .array(z.string().trim().min(1).max(256))
    .max(256)
    .default([]),
  deniedTables: z.array(z.string().trim().min(1).max(256)).max(256).default([]),
  redisAllowedKeyPrefixes: z
    .array(z.string().trim().min(1).max(256))
    .max(128)
    .default([]),
  redisDeniedKeyPrefixes: z
    .array(z.string().trim().min(1).max(256))
    .max(128)
    .default([]),
});
export type DatabasePermissionPolicy = z.infer<
  typeof databasePermissionPolicySchema
>;

export function createDefaultDatabasePolicy(
  preset: Exclude<DatabasePolicyPreset, "custom"> = "production_readonly",
): DatabasePermissionPolicy {
  return databasePermissionPolicySchema.parse({
    preset,
    rules: buildDatabaseCategoryRulesForPreset(preset),
  });
}

export const databaseSslConfigInputSchema = z.object({
  enabled: z.boolean().default(false),
  rejectUnauthorized: z.boolean().default(false),
  ca: z.string().max(65_536).optional(),
  cert: z.string().max(65_536).optional(),
  key: z.string().max(65_536).optional(),
});
export type DatabaseSslConfigInput = z.infer<
  typeof databaseSslConfigInputSchema
>;

export const databaseSslConfigSummarySchema = z.object({
  enabled: z.boolean(),
  rejectUnauthorized: z.boolean(),
  hasCa: z.boolean(),
  hasCert: z.boolean(),
  hasKey: z.boolean(),
});
export type DatabaseSslConfigSummary = z.infer<
  typeof databaseSslConfigSummarySchema
>;

export const databaseSshConfigInputSchema = z.object({
  enabled: z.boolean().default(false),
  host: z.string().trim().max(255).default(""),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().trim().max(128).default(""),
  authType: z.enum(["password", "privateKey"]).default("password"),
  password: z.string().max(4096).optional(),
  privateKey: z.string().max(65_536).optional(),
  passphrase: z.string().max(4096).optional(),
});
export type DatabaseSshConfigInput = z.infer<
  typeof databaseSshConfigInputSchema
>;

export const databaseSshConfigSummarySchema = z.object({
  enabled: z.boolean(),
  host: z.string(),
  port: z.number().int(),
  username: z.string(),
  authType: z.enum(["password", "privateKey"]),
  hasPassword: z.boolean(),
  hasPrivateKey: z.boolean(),
  hasPassphrase: z.boolean(),
});
export type DatabaseSshConfigSummary = z.infer<
  typeof databaseSshConfigSummarySchema
>;

export const databaseEngineOptionsSchema = z.object({
  oracleServiceName: z.string().trim().max(256).optional(),
  oracleSid: z.string().trim().max(256).optional(),
  oracleThickLibDir: z.string().trim().max(1024).optional(),
  kingbaseMode: z.enum(["auto", "pg", "oracle", "mysql"]).default("auto"),
  damengSchema: z.string().trim().max(128).optional(),
  damengCaseSensitive: z
    .enum(["auto", "sensitive", "insensitive"])
    .default("auto"),
  redisDb: z.number().int().min(0).max(255).default(0),
  redisKeySeparator: z.string().min(1).max(8).default(":"),
  redisClusterNodes: z
    .array(z.string().trim().min(1).max(256))
    .max(32)
    .default([]),
  redisSentinelName: z.string().trim().max(128).optional(),
  driverMode: z.enum(["native", "external", "jdbc"]).default("native"),
  jdbcJarPath: z.string().trim().max(1024).optional(),
  jdbcDriverClass: z.string().trim().max(256).optional(),
  jdbcUrlOverride: z.string().trim().max(2048).optional(),
});
export type DatabaseEngineOptions = z.infer<typeof databaseEngineOptionsSchema>;

export const databaseConnectionCreateRequestSchema = z.object({
  name: z.string().trim().min(1, "连接名称不能为空").max(120),
  engine: databaseEngineSchema,
  environment: databaseEnvironmentSchema.default("development"),
  host: z.string().trim().min(1, "主机地址不能为空").max(255),
  port: z.number().int().min(1).max(65535),
  database: z.string().trim().max(255).default(""),
  schema: z.string().trim().max(255).default(""),
  username: z.string().trim().max(255).default(""),
  password: z.string().max(4096).optional(),
  ssl: databaseSslConfigInputSchema.optional(),
  ssh: databaseSshConfigInputSchema.optional(),
  options: databaseEngineOptionsSchema.partial().optional(),
  policy: databasePermissionPolicySchema.partial().optional(),
  notes: z.string().max(2000).default(""),
});
export type DatabaseConnectionCreateRequest = z.infer<
  typeof databaseConnectionCreateRequestSchema
>;

export const databaseConnectionUpdateRequestSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  engine: databaseEngineSchema.optional(),
  environment: databaseEnvironmentSchema.optional(),
  host: z.string().trim().min(1).max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  database: z.string().trim().max(255).optional(),
  schema: z.string().trim().max(255).optional(),
  username: z.string().trim().max(255).optional(),
  /** 省略表示保留原密码；传空字符串表示清空密码。 */
  password: z.string().max(4096).optional(),
  ssl: databaseSslConfigInputSchema.optional(),
  ssh: databaseSshConfigInputSchema.optional(),
  options: databaseEngineOptionsSchema.partial().optional(),
  policy: databasePermissionPolicySchema.partial().optional(),
  notes: z.string().max(2000).optional(),
});
export type DatabaseConnectionUpdateRequest = z.infer<
  typeof databaseConnectionUpdateRequestSchema
>;

export const databaseConnectionSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  engine: databaseEngineSchema,
  environment: databaseEnvironmentSchema,
  host: z.string(),
  port: z.number().int(),
  database: z.string(),
  schema: z.string(),
  username: z.string(),
  hasPassword: z.boolean(),
  ssl: databaseSslConfigSummarySchema,
  ssh: databaseSshConfigSummarySchema,
  options: databaseEngineOptionsSchema,
  policy: databasePermissionPolicySchema,
  notes: z.string(),
  lastTestedAt: z.string().nullable(),
  lastServerVersion: z.string().nullable(),
  lastDetectedMode: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DatabaseConnectionSummary = z.infer<
  typeof databaseConnectionSummarySchema
>;

export const databaseConnectionListResponseSchema = z.object({
  connections: z.array(databaseConnectionSummarySchema),
});
export type DatabaseConnectionListResponse = z.infer<
  typeof databaseConnectionListResponseSchema
>;

export const databaseConnectionResponseSchema = z.object({
  connection: databaseConnectionSummarySchema,
});
export type DatabaseConnectionResponse = z.infer<
  typeof databaseConnectionResponseSchema
>;

export const databaseConnectionDeleteResponseSchema = z.object({
  deleted: z.boolean(),
  id: z.string().uuid(),
});
export type DatabaseConnectionDeleteResponse = z.infer<
  typeof databaseConnectionDeleteResponseSchema
>;

export const databasePolicyUpdateRequestSchema = databasePermissionPolicySchema;
export type DatabasePolicyUpdateRequest = z.infer<
  typeof databasePolicyUpdateRequestSchema
>;

export const databaseConnectionTestRequestSchema = z.union([
  z.object({
    connectionId: z.string().uuid(),
  }),
  z.object({
    draft: databaseConnectionCreateRequestSchema,
    existingConnectionId: z.string().uuid().optional(),
  }),
]);
export type DatabaseConnectionTestRequest = z.infer<
  typeof databaseConnectionTestRequestSchema
>;

export const databaseConnectionTestResponseSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  serverVersion: z.string().nullable(),
  detectedMode: z.string().nullable(),
  caseSensitive: z.boolean().nullable(),
  charset: z.string().nullable(),
  driverUsed: z.string().nullable(),
  message: z.string(),
  guidance: z.string().nullable(),
});
export type DatabaseConnectionTestResponse = z.infer<
  typeof databaseConnectionTestResponseSchema
>;

export const databaseColumnInfoSchema = z.object({
  name: z.string(),
  dataType: z.string(),
  nullable: z.boolean(),
  defaultValue: z.string().nullable(),
  isPrimaryKey: z.boolean(),
  comment: z.string().nullable(),
  maxLength: z.number().int().nullable().optional(),
});
export type DatabaseColumnInfo = z.infer<typeof databaseColumnInfoSchema>;

export const databaseIndexInfoSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  unique: z.boolean(),
  primary: z.boolean(),
  method: z.string().nullable(),
});
export type DatabaseIndexInfo = z.infer<typeof databaseIndexInfoSchema>;

export const databaseForeignKeyInfoSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  referencedSchema: z.string().nullable(),
  referencedTable: z.string(),
  referencedColumns: z.array(z.string()),
  onDelete: z.string().nullable().optional(),
});
export type DatabaseForeignKeyInfo = z.infer<
  typeof databaseForeignKeyInfoSchema
>;

export const databaseTableSummarySchema = z.object({
  schema: z.string(),
  name: z.string(),
  kind: z.enum(["table", "view", "materialized_view"]),
  estimatedRows: z.number().nullable(),
  comment: z.string().nullable(),
});
export type DatabaseTableSummary = z.infer<typeof databaseTableSummarySchema>;

export const databaseSchemaOverviewQuerySchema = z.object({
  database: z.string().trim().max(255).optional(),
  schema: z.string().trim().max(255).optional(),
  search: z.string().trim().max(255).optional(),
});
export type DatabaseSchemaOverviewQuery = z.infer<
  typeof databaseSchemaOverviewQuerySchema
>;

export const databaseSchemaOverviewResponseSchema = z.object({
  engine: databaseEngineSchema,
  currentDatabase: z.string(),
  currentSchema: z.string(),
  databases: z.array(z.string()),
  schemas: z.array(z.string()),
  tables: z.array(databaseTableSummarySchema),
});
export type DatabaseSchemaOverviewResponse = z.infer<
  typeof databaseSchemaOverviewResponseSchema
>;

export const databaseTableDetailQuerySchema = z.object({
  schema: z.string().trim().max(255).optional(),
  table: z.string().trim().min(1).max(255),
});
export type DatabaseTableDetailQuery = z.infer<
  typeof databaseTableDetailQuerySchema
>;

export const databaseTableDetailResponseSchema = z.object({
  schema: z.string(),
  table: z.string(),
  tableComment: z.string().nullable().optional(),
  columns: z.array(databaseColumnInfoSchema),
  indexes: z.array(databaseIndexInfoSchema),
  foreignKeys: z.array(databaseForeignKeyInfoSchema),
  ddl: z.string().nullable(),
});
export type DatabaseTableDetailResponse = z.infer<
  typeof databaseTableDetailResponseSchema
>;

export const databaseObjectKindSchema = z.enum([
  "index",
  "procedure",
  "function",
  "sequence",
  "trigger",
  "data_type",
  "tablespace",
]);
export type DatabaseObjectKind = z.infer<typeof databaseObjectKindSchema>;

export const databaseObjectSummarySchema = z.object({
  kind: databaseObjectKindSchema,
  schema: z.string().nullable(),
  name: z.string(),
  detail: z.string().nullable(),
  tableName: z.string().nullable(),
});
export type DatabaseObjectSummary = z.infer<typeof databaseObjectSummarySchema>;

export const databaseObjectsQuerySchema = z.object({
  schema: z.string().trim().max(255).optional(),
  kind: databaseObjectKindSchema,
});
export type DatabaseObjectsQuery = z.infer<typeof databaseObjectsQuerySchema>;

export const databaseObjectsResponseSchema = z.object({
  objects: z.array(databaseObjectSummarySchema),
});
export type DatabaseObjectsResponse = z.infer<
  typeof databaseObjectsResponseSchema
>;

/** 支持读取定义的扩展对象类型（表空间没有可展示的定义，不在此列）。 */
export const databaseObjectDefinitionKindSchema = z.enum([
  "index",
  "procedure",
  "function",
  "sequence",
  "trigger",
  "data_type",
]);
export type DatabaseObjectDefinitionKind = z.infer<
  typeof databaseObjectDefinitionKindSchema
>;

export const databaseObjectDefinitionQuerySchema = z.object({
  schema: z.string().trim().max(255).optional(),
  kind: databaseObjectDefinitionKindSchema,
  name: z.string().trim().min(1).max(255),
  /** 同名索引或触发器可能属于不同的表，带上表名才能定位到具体对象。 */
  tableName: z.string().trim().max(255).optional(),
});
export type DatabaseObjectDefinitionQuery = z.infer<
  typeof databaseObjectDefinitionQuerySchema
>;

export const databaseObjectDefinitionResponseSchema = z.object({
  kind: databaseObjectDefinitionKindSchema,
  schema: z.string().nullable(),
  name: z.string(),
  tableName: z.string().nullable(),
  /** 定义语言，例如 sql / plpgsql；读不到定义时为 null。 */
  language: z.string().nullable(),
  /** 对象的 CREATE 语句或源码；当前引擎或对象类型不支持读取时为 null。 */
  definition: z.string().nullable(),
  /** 读不到定义时给用户看的原因。 */
  note: z.string().nullable(),
});
export type DatabaseObjectDefinitionResponse = z.infer<
  typeof databaseObjectDefinitionResponseSchema
>;

export const databaseTableFilterSchema = z.object({
  column: z.string().trim().min(1).max(255),
  operator: z.enum([
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "is_null",
    "is_not_null",
  ]),
  value: z.string().max(4096).optional(),
});
export type DatabaseTableFilter = z.infer<typeof databaseTableFilterSchema>;

export const databaseTableDataRequestSchema = z.object({
  schema: z.string().trim().max(255).optional(),
  table: z.string().trim().min(1).max(255),
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.number().int().min(1).max(500).default(50),
  orderBy: z.string().trim().max(255).optional(),
  orderDir: z.enum(["asc", "desc"]).default("asc"),
  filters: z.array(databaseTableFilterSchema).max(20).default([]),
});
export type DatabaseTableDataRequest = z.infer<
  typeof databaseTableDataRequestSchema
>;

export const databaseResultColumnSchema = z.object({
  name: z.string(),
  dataType: z.string().nullable(),
});
export type DatabaseResultColumn = z.infer<typeof databaseResultColumnSchema>;

export const databaseClassificationSummarySchema = z.object({
  category: databaseOperationCategorySchema,
  riskLevel: z.enum(["low", "medium", "high", "critical"]),
  statementCount: z.number().int().nonnegative(),
  statements: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      category: databaseOperationCategorySchema,
      command: z.string(),
      reason: z.string(),
      warnings: z.array(z.string()),
    }),
  ),
  warnings: z.array(z.string()),
  failClosed: z.boolean(),
});
export type DatabaseClassificationSummary = z.infer<
  typeof databaseClassificationSummarySchema
>;

export const databaseQueryExecuteRequestSchema = z.object({
  sql: z.string().trim().min(1, "执行内容不能为空").max(200_000),
  database: z.string().trim().max(255).optional(),
  schema: z.string().trim().max(255).optional(),
  maxRows: z.number().int().min(1).max(5000).optional(),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
  dryRun: z.boolean().default(false),
  readOnly: z.boolean().default(false),
  /** Redis 命令模式可选结构化参数数组，优先级高于按空格拆分。 */
  redisArgs: z.array(z.string()).max(256).optional(),
});
export type DatabaseQueryExecuteRequest = z.infer<
  typeof databaseQueryExecuteRequestSchema
>;

export const databaseQueryExecuteResponseSchema = z.object({
  executionId: z.string(),
  columns: z.array(databaseResultColumnSchema),
  rows: z.array(z.record(z.string(), z.unknown())),
  rowCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative().nullable().optional(),
  affectedRows: z.number().int().nullable(),
  truncated: z.boolean(),
  truncatedReason: z.string().nullable(),
  durationMs: z.number().nonnegative(),
  dryRun: z.boolean(),
  dryRunRolledBack: z.boolean(),
  classification: databaseClassificationSummarySchema,
  warnings: z.array(z.string()),
  rawValue: z.unknown().optional(),
});
export type DatabaseQueryExecuteResponse = z.infer<
  typeof databaseQueryExecuteResponseSchema
>;

export const databaseStagedRowChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("insert"),
    values: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("update"),
    match: z.record(z.string(), z.unknown()),
    changes: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("delete"),
    match: z.record(z.string(), z.unknown()),
  }),
]);
export type DatabaseStagedRowChange = z.infer<
  typeof databaseStagedRowChangeSchema
>;

export const databaseStagedMutationRequestSchema = z.object({
  schema: z.string().trim().max(255).optional(),
  table: z.string().trim().min(1).max(255),
  changes: z.array(databaseStagedRowChangeSchema).min(1).max(200),
  previewOnly: z.boolean().default(false),
});
export type DatabaseStagedMutationRequest = z.infer<
  typeof databaseStagedMutationRequestSchema
>;

export const databaseStagedMutationResponseSchema = z.object({
  previewOnly: z.boolean(),
  statements: z.array(z.string()),
  affectedRows: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
});
export type DatabaseStagedMutationResponse = z.infer<
  typeof databaseStagedMutationResponseSchema
>;

export const databaseRedisScanRequestSchema = z.object({
  db: z.number().int().min(0).max(255).optional(),
  pattern: z.string().trim().min(1).max(256).default("*"),
  cursor: z.string().default("0"),
  count: z.number().int().min(10).max(500).default(100),
});
export type DatabaseRedisScanRequest = z.infer<
  typeof databaseRedisScanRequestSchema
>;

export const databaseRedisKeyEntrySchema = z.object({
  key: z.string(),
  type: z.string(),
  ttl: z.number().int(),
});
export type DatabaseRedisKeyEntry = z.infer<typeof databaseRedisKeyEntrySchema>;

export const databaseRedisScanResponseSchema = z.object({
  db: z.number().int(),
  dbSize: z.number().int().nonnegative(),
  cursor: z.string(),
  done: z.boolean(),
  keys: z.array(databaseRedisKeyEntrySchema),
});
export type DatabaseRedisScanResponse = z.infer<
  typeof databaseRedisScanResponseSchema
>;

export const databaseRedisKeyGetQuerySchema = z.object({
  db: z.coerce.number().int().min(0).max(255).optional(),
  key: z.string().min(1).max(4096),
  maxItems: z.coerce.number().int().min(1).max(500).default(200),
});
export type DatabaseRedisKeyGetQuery = z.infer<
  typeof databaseRedisKeyGetQuerySchema
>;

export const databaseRedisKeyDetailResponseSchema = z.object({
  db: z.number().int(),
  key: z.string(),
  type: z.string(),
  ttl: z.number().int(),
  size: z.number().int().nullable(),
  value: z.unknown(),
  truncated: z.boolean(),
});
export type DatabaseRedisKeyDetailResponse = z.infer<
  typeof databaseRedisKeyDetailResponseSchema
>;

export const databaseRedisKeyMutateRequestSchema = z.object({
  db: z.number().int().min(0).max(255).optional(),
  action: z.enum(["set", "delete", "ttl", "rename"]),
  key: z.string().min(1).max(4096),
  type: z.enum(["string", "hash", "list", "set", "zset"]).optional(),
  value: z.unknown().optional(),
  ttlSeconds: z.number().int().min(-1).max(315_360_000).optional(),
  newKey: z.string().min(1).max(4096).optional(),
});
export type DatabaseRedisKeyMutateRequest = z.infer<
  typeof databaseRedisKeyMutateRequestSchema
>;

export const databaseRedisKeyMutateResponseSchema = z.object({
  ok: z.boolean(),
  key: z.string(),
  message: z.string(),
});
export type DatabaseRedisKeyMutateResponse = z.infer<
  typeof databaseRedisKeyMutateResponseSchema
>;

export const databaseAuditLogEntrySchema = z.object({
  id: z.string().uuid(),
  connectionId: z.string().uuid().nullable(),
  connectionName: z.string(),
  engine: databaseEngineSchema,
  environment: databaseEnvironmentSchema,
  actorKind: z.enum(["human", "agent"]),
  sessionId: z.string().nullable(),
  taskId: z.string().nullable(),
  toolCallId: z.string().nullable(),
  category: databaseOperationCategorySchema,
  policyDecision: z.enum(["allow", "approved", "denied"]),
  statementText: z.string(),
  affectedRows: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  status: z.enum(["succeeded", "failed", "blocked", "dry_run"]),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
});
export type DatabaseAuditLogEntry = z.infer<typeof databaseAuditLogEntrySchema>;

export const databaseAuditListQuerySchema = z.object({
  connectionId: z.string().uuid().optional(),
  actorKind: z.enum(["human", "agent"]).optional(),
  status: z.enum(["succeeded", "failed", "blocked", "dry_run"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type DatabaseAuditListQuery = z.infer<
  typeof databaseAuditListQuerySchema
>;

export const databaseAuditListResponseSchema = z.object({
  entries: z.array(databaseAuditLogEntrySchema),
});
export type DatabaseAuditListResponse = z.infer<
  typeof databaseAuditListResponseSchema
>;

export const databaseSavedQueryCreateRequestSchema = z.object({
  connectionId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(120),
  sql: z.string().trim().min(1).max(200_000),
});
export type DatabaseSavedQueryCreateRequest = z.infer<
  typeof databaseSavedQueryCreateRequestSchema
>;

export const databaseSavedQuerySchema = z.object({
  id: z.string().uuid(),
  connectionId: z.string().uuid().nullable(),
  name: z.string(),
  sql: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DatabaseSavedQuery = z.infer<typeof databaseSavedQuerySchema>;

export const databaseSavedQueryListResponseSchema = z.object({
  queries: z.array(databaseSavedQuerySchema),
});
export type DatabaseSavedQueryListResponse = z.infer<
  typeof databaseSavedQueryListResponseSchema
>;

export const databaseDriverItemSchema = z.object({
  id: z.enum(["dameng", "kingbase-external", "jdbc-bridge"]),
  title: z.string(),
  installed: z.boolean(),
  version: z.string().nullable(),
  path: z.string().nullable(),
  installSource: z.enum(["managed", "linked"]).optional(),
  javaAvailable: z.boolean().optional(),
  guidance: z.string(),
});
export type DatabaseDriverItem = z.infer<typeof databaseDriverItemSchema>;

export const databaseBuiltinDriverSchema = z.object({
  id: z.string(),
  name: z.string(),
  packageName: z.string(),
  version: z.string().nullable(),
  engines: z.string(),
});
export type DatabaseBuiltinDriver = z.infer<typeof databaseBuiltinDriverSchema>;

export const databaseJdbcJarItemSchema = z.object({
  name: z.string(),
  path: z.string(),
  source: z.enum(["registered", "directory"]),
  exists: z.boolean(),
});
export type DatabaseJdbcJarItem = z.infer<typeof databaseJdbcJarItemSchema>;

export const databaseDriverStatusResponseSchema = z.object({
  driversDir: z.string(),
  builtins: z.array(databaseBuiltinDriverSchema).default([]),
  drivers: z.array(databaseDriverItemSchema),
  jdbcJars: z.array(databaseJdbcJarItemSchema).default([]),
});
export type DatabaseDriverStatusResponse = z.infer<
  typeof databaseDriverStatusResponseSchema
>;

export const databaseDriverRemoveJarRequestSchema = z.object({
  path: z.string().trim().min(1).max(1024),
});
export type DatabaseDriverRemoveJarRequest = z.infer<
  typeof databaseDriverRemoveJarRequestSchema
>;

export const databaseDriverUninstallRequestSchema = z.object({
  id: z.enum(["dameng", "kingbase-external"]),
});
export type DatabaseDriverUninstallRequest = z.infer<
  typeof databaseDriverUninstallRequestSchema
>;

export const databaseDriverInstallRequestSchema = z.object({
  id: z.enum(["dameng", "kingbase-external", "jdbc-bridge"]),
  localPath: z.string().trim().max(1024).optional(),
  packageSpec: z.string().trim().max(256).optional(),
});
export type DatabaseDriverInstallRequest = z.infer<
  typeof databaseDriverInstallRequestSchema
>;

export const databaseDriverOpenDirRequestSchema = z.object({
  id: z
    .enum(["root", "dameng", "kingbase-external", "jdbc-bridge"])
    .default("root"),
});
export type DatabaseDriverOpenDirRequest = z.infer<
  typeof databaseDriverOpenDirRequestSchema
>;

export const databaseDriverOpenDirResponseSchema = z.object({
  opened: z.boolean(),
  path: z.string(),
});
export type DatabaseDriverOpenDirResponse = z.infer<
  typeof databaseDriverOpenDirResponseSchema
>;

export const databaseDriverPickJarResponseSchema = z.object({
  status: z.enum(["picked", "cancelled", "unavailable", "failed"]),
  path: z.string().optional(),
  reason: z.string().optional(),
});
export type DatabaseDriverPickJarResponse = z.infer<
  typeof databaseDriverPickJarResponseSchema
>;

export const databaseStatusResponseSchema = z.object({
  installed: z.boolean(),
  connectionCount: z.number().int().nonnegative(),
  supportedEngines: z.array(databaseEngineSchema),
});
export type DatabaseStatusResponse = z.infer<
  typeof databaseStatusResponseSchema
>;
