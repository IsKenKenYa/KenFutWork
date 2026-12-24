import type {
  DatabaseAuditListQuery,
  DatabaseAuditListResponse,
  DatabaseConnectionCreateRequest,
  DatabaseConnectionDeleteResponse,
  DatabaseConnectionSummary,
  DatabaseConnectionTestRequest,
  DatabaseConnectionTestResponse,
  DatabaseConnectionUpdateRequest,
  DatabaseDriverInstallRequest,
  DatabaseDriverOpenDirRequest,
  DatabaseDriverOpenDirResponse,
  DatabaseDriverPickJarResponse,
  DatabaseDriverStatusResponse,
  DatabaseEngine,
  DatabaseEngineOptions,
  DatabaseEnvironment,
  DatabaseObjectDefinitionQuery,
  DatabaseObjectDefinitionResponse,
  DatabaseObjectSummary,
  DatabaseObjectsQuery,
  DatabaseObjectsResponse,
  DatabaseOperationCategory,
  DatabasePermissionPolicy,
  DatabasePolicyUpdateRequest,
  DatabaseQueryExecuteRequest,
  DatabaseQueryExecuteResponse,
  DatabaseRedisKeyDetailResponse,
  DatabaseRedisKeyGetQuery,
  DatabaseRedisKeyMutateRequest,
  DatabaseRedisKeyMutateResponse,
  DatabaseRedisScanRequest,
  DatabaseRedisScanResponse,
  DatabaseSavedQuery,
  DatabaseSavedQueryCreateRequest,
  DatabaseSchemaOverviewQuery,
  DatabaseSchemaOverviewResponse,
  DatabaseSshConfigInput,
  DatabaseSslConfigInput,
  DatabaseStagedMutationRequest,
  DatabaseStagedMutationResponse,
  DatabaseStatusResponse,
  DatabaseTableDataRequest,
  DatabaseTableDetailQuery,
  DatabaseTableDetailResponse,
} from "@kenfutwork/shared";

/** 自带市场 bundle 名称（与 `plugins/database/package.json` 一致）。 */
export const DATABASE_BUNDLE_ID = "kenfutwork-database";
/** 侧边栏入口面板 ID（同步安装态门控锚点）。 */
export const DATABASE_PANEL_ID = "database-sidebar";

export type DatabaseErrorCode =
  | "invalid_input"
  | "not_found"
  | "forbidden"
  | "approval_required"
  | "service_unavailable"
  | "application_error";

export class DatabaseServiceError extends Error {
  readonly code: DatabaseErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: DatabaseErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DatabaseServiceError";
    this.code = code;
    if (details) this.details = details;
  }
}

/** 服务端内部持有的完整连接记录（含敏感凭据，严禁直接对外序列化）。 */
export interface DatabaseConnectionRecord {
  id: string;
  instanceId: string;
  name: string;
  engine: DatabaseEngine;
  environment: DatabaseEnvironment;
  host: string;
  port: number;
  database: string;
  schema: string;
  username: string;
  password: string;
  ssl: DatabaseSslConfigInput;
  ssh: DatabaseSshConfigInput;
  options: DatabaseEngineOptions;
  policy: DatabasePermissionPolicy;
  notes: string;
  lastTestedAt: string | null;
  lastServerVersion: string | null;
  lastDetectedMode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseExecutionContext {
  instanceId: string;
  actorKind: "human" | "agent";
  sessionId?: string;
  taskId?: string;
  toolCallId?: string;
  isAutomation?: boolean;
  readOnlyTool?: boolean;
  /** 由宿主审批链或人类操作确认后放行，避免二次阻塞。 */
  approvedByHuman?: boolean;
  signal?: AbortSignal;
}

export interface DatabaseDriverConnectTarget {
  connection: DatabaseConnectionRecord;
  /** 若启用 SSH 隧道，由上层转发后的本机回环目标。 */
  effectiveHost: string;
  effectivePort: number;
  driversDir: string;
}

export interface DatabaseDriverExecuteResult {
  columns: Array<{ name: string; dataType: string | null }>;
  rows: Record<string, unknown>[];
  affectedRows: number | null;
  truncated: boolean;
  truncatedReason: string | null;
  dryRunRolledBack: boolean;
  rawValue?: unknown;
}

/**
 * 六库统一驱动接口（能力缝 Provider 契约）：
 * 每个引擎适配器负责连通性测试、元数据浏览、受控查询/执行（含物理只读与 Dry-Run 回滚）、
 * 表格分页读写与暂存变更事务提交。
 */
export interface DatabaseDriver {
  readonly engine: DatabaseEngine;
  testConnection(
    target: DatabaseDriverConnectTarget,
    timeoutMs: number,
  ): Promise<DatabaseConnectionTestResponse>;
  inspectSchema(
    target: DatabaseDriverConnectTarget,
    query: DatabaseSchemaOverviewQuery,
    timeoutMs: number,
  ): Promise<DatabaseSchemaOverviewResponse>;
  inspectTableDetail(
    target: DatabaseDriverConnectTarget,
    query: DatabaseTableDetailQuery,
    timeoutMs: number,
  ): Promise<DatabaseTableDetailResponse>;
  listObjects?(
    target: DatabaseDriverConnectTarget,
    query: DatabaseObjectsQuery,
    timeoutMs: number,
  ): Promise<DatabaseObjectSummary[]>;
  /** 读取扩展对象（索引/存储过程/函数/序列/触发器/类型）的 CREATE 语句或源码。 */
  getObjectDefinition?(
    target: DatabaseDriverConnectTarget,
    query: DatabaseObjectDefinitionQuery,
    timeoutMs: number,
  ): Promise<DatabaseObjectDefinitionResponse>;
  readTableData(
    target: DatabaseDriverConnectTarget,
    request: DatabaseTableDataRequest,
    timeoutMs: number,
  ): Promise<{
    columns: Array<{ name: string; dataType: string | null }>;
    rows: Record<string, unknown>[];
    totalCount: number | null;
  }>;
  executeStatement(
    target: DatabaseDriverConnectTarget,
    input: {
      sql: string;
      database?: string;
      schema?: string;
      maxRows: number;
      timeoutMs: number;
      enforceReadOnly: boolean;
      dryRun: boolean;
      redisCommand?: string;
      redisArgs?: string[];
      signal?: AbortSignal;
    },
  ): Promise<DatabaseDriverExecuteResult>;
  applyStagedMutations?(
    target: DatabaseDriverConnectTarget,
    request: DatabaseStagedMutationRequest,
    timeoutMs: number,
  ): Promise<{ statements: string[]; affectedRows: number }>;
  redisScan?(
    target: DatabaseDriverConnectTarget,
    request: DatabaseRedisScanRequest,
    timeoutMs: number,
  ): Promise<DatabaseRedisScanResponse>;
  redisGetKey?(
    target: DatabaseDriverConnectTarget,
    query: DatabaseRedisKeyGetQuery,
    timeoutMs: number,
  ): Promise<DatabaseRedisKeyDetailResponse>;
  redisMutateKey?(
    target: DatabaseDriverConnectTarget,
    request: DatabaseRedisKeyMutateRequest,
    timeoutMs: number,
  ): Promise<DatabaseRedisKeyMutateResponse>;
}

/**
 * 宿主内核数据库服务接口（Definition，对应《改造计划》§4.2 `database` key）。
 */
export interface DatabaseService {
  status(instanceId: string): Promise<DatabaseStatusResponse>;
  listConnections(instanceId: string): Promise<DatabaseConnectionSummary[]>;
  getConnectionSummary(
    instanceId: string,
    connectionId: string,
  ): Promise<DatabaseConnectionSummary | null>;
  createConnection(
    instanceId: string,
    input: DatabaseConnectionCreateRequest,
  ): Promise<DatabaseConnectionSummary>;
  updateConnection(
    instanceId: string,
    connectionId: string,
    input: DatabaseConnectionUpdateRequest,
  ): Promise<DatabaseConnectionSummary>;
  updateConnectionPolicy(
    instanceId: string,
    connectionId: string,
    policy: DatabasePolicyUpdateRequest,
  ): Promise<DatabaseConnectionSummary>;
  deleteConnection(
    instanceId: string,
    connectionId: string,
  ): Promise<DatabaseConnectionDeleteResponse>;
  testConnection(
    instanceId: string,
    request: DatabaseConnectionTestRequest,
  ): Promise<DatabaseConnectionTestResponse>;
  inspectSchema(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    query: DatabaseSchemaOverviewQuery,
  ): Promise<DatabaseSchemaOverviewResponse>;
  inspectTableDetail(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    query: DatabaseTableDetailQuery,
  ): Promise<DatabaseTableDetailResponse>;
  listObjects(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    query: DatabaseObjectsQuery,
  ): Promise<DatabaseObjectsResponse>;
  getObjectDefinition(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    query: DatabaseObjectDefinitionQuery,
  ): Promise<DatabaseObjectDefinitionResponse>;
  readTableData(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    request: DatabaseTableDataRequest,
  ): Promise<DatabaseQueryExecuteResponse>;
  executeQuery(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    request: DatabaseQueryExecuteRequest,
  ): Promise<DatabaseQueryExecuteResponse>;
  applyStagedMutations(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    request: DatabaseStagedMutationRequest,
  ): Promise<DatabaseStagedMutationResponse>;
  redisScan(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    request: DatabaseRedisScanRequest,
  ): Promise<DatabaseRedisScanResponse>;
  redisGetKey(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    query: DatabaseRedisKeyGetQuery,
  ): Promise<DatabaseRedisKeyDetailResponse>;
  redisMutateKey(
    ctx: DatabaseExecutionContext,
    connectionId: string,
    request: DatabaseRedisKeyMutateRequest,
  ): Promise<DatabaseRedisKeyMutateResponse>;
  /** 供 tool-pre-execute 权限闸门调用：解析语句并计算当前连接的裁决结论，不执行语句。 */
  preflightAgentOperation(input: {
    instanceId: string;
    connectionId: string;
    sql: string;
    schema?: string;
    redisArgs?: readonly string[];
    isAutomation?: boolean;
    readOnlyTool?: boolean;
    dryRun?: boolean;
  }): Promise<{
    connection: DatabaseConnectionSummary;
    classification: DatabaseQueryExecuteResponse["classification"];
    action: "allow" | "ask" | "deny";
    reason: string;
    allowForeverApproval: boolean;
  }>;
  /** 供 db_inspect_schema 前置审批闸门调用：校验 AI 元数据权限与 Schema/表范围。 */
  preflightAgentMetadata(input: {
    instanceId: string;
    connectionId: string;
    schema?: string;
    table?: string;
  }): Promise<{
    connection: DatabaseConnectionSummary;
    action: "allow" | "ask" | "deny";
    reason: string;
  }>;
  /** 记录被前置策略或用户审批拒绝拦下的 AI 数据库操作审计。 */
  recordBlockedAgentAudit(input: {
    instanceId: string;
    connection: DatabaseConnectionSummary;
    category: DatabaseOperationCategory;
    statementText: string;
    reason: string;
    sessionId?: string;
    taskId?: string;
    toolCallId?: string;
  }): Promise<void>;
  listAuditLogs(
    instanceId: string,
    query: DatabaseAuditListQuery,
  ): Promise<DatabaseAuditListResponse>;
  listSavedQueries(
    instanceId: string,
    connectionId?: string,
  ): Promise<DatabaseSavedQuery[]>;
  createSavedQuery(
    instanceId: string,
    input: DatabaseSavedQueryCreateRequest,
  ): Promise<DatabaseSavedQuery>;
  deleteSavedQuery(instanceId: string, queryId: string): Promise<boolean>;
  getDriverStatus(): Promise<DatabaseDriverStatusResponse>;
  installDriver(
    request: DatabaseDriverInstallRequest,
  ): Promise<DatabaseDriverStatusResponse>;
  uninstallDriver(
    id: "dameng" | "kingbase-external",
  ): Promise<DatabaseDriverStatusResponse>;
  removeJdbcJar(jarPath: string): Promise<DatabaseDriverStatusResponse>;
  openDriverDirectory(
    id: DatabaseDriverOpenDirRequest["id"],
  ): Promise<DatabaseDriverOpenDirResponse>;
  pickDriverJarFile(): Promise<DatabaseDriverPickJarResponse>;
  dispose(): Promise<void>;
}
