import { randomUUID } from "node:crypto";
import {
  DATABASE_ENGINES,
  type DatabaseAuditListQuery,
  type DatabaseAuditListResponse,
  type DatabaseConnectionCreateRequest,
  type DatabaseConnectionDeleteResponse,
  type DatabaseConnectionSummary,
  type DatabaseConnectionTestRequest,
  type DatabaseConnectionTestResponse,
  type DatabaseConnectionUpdateRequest,
  type DatabaseDriverInstallRequest,
  type DatabaseDriverStatusResponse,
  type DatabaseEngine,
  type DatabaseObjectDefinitionQuery,
  type DatabaseObjectDefinitionResponse,
  type DatabaseObjectsQuery,
  type DatabaseObjectsResponse,
  type DatabasePolicyUpdateRequest,
  type DatabaseQueryExecuteRequest,
  type DatabaseQueryExecuteResponse,
  type DatabaseRedisKeyDetailResponse,
  type DatabaseRedisKeyGetQuery,
  type DatabaseRedisKeyMutateRequest,
  type DatabaseRedisKeyMutateResponse,
  type DatabaseRedisScanRequest,
  type DatabaseRedisScanResponse,
  type DatabaseSavedQuery,
  type DatabaseSavedQueryCreateRequest,
  type DatabaseSchemaOverviewQuery,
  type DatabaseSchemaOverviewResponse,
  type DatabaseStagedMutationRequest,
  type DatabaseStagedMutationResponse,
  type DatabaseStatusResponse,
  type DatabaseTableDataRequest,
  type DatabaseTableDetailQuery,
  type DatabaseTableDetailResponse,
  databaseEngineOptionsSchema,
  databaseSshConfigInputSchema,
  databaseSslConfigInputSchema,
} from "@kenfutwork/shared";
import type { PersistenceService } from "../persistence/types.js";
import {
  createDatabaseConnectionStore,
  type DatabaseConnectionStore,
  normalizePolicy,
  toConnectionSummary,
} from "./connection-store.js";
import {
  createDatabaseDriverManager,
  type DatabaseDriverManager,
} from "./driver-manager.js";
import { sanitizeDatabaseErrorMessage } from "./drivers/common.js";
import { createDamengDriver } from "./drivers/dameng-driver.js";
import { createJdbcBridgeDriver } from "./drivers/jdbc-bridge.js";
import {
  createMysqlDriver,
  disposeMysqlPools,
} from "./drivers/mysql-driver.js";
import { createOracleDriver } from "./drivers/oracle-driver.js";
import { createPgFamilyDriver, disposePgPools } from "./drivers/pg-driver.js";
import {
  createRedisDriver,
  disposeRedisClients,
} from "./drivers/redis-driver.js";
import {
  checkAgentSchemaTableScope,
  classifyDatabaseStatement,
  evaluateDatabasePolicy,
  maskSensitiveRowsForAgent,
} from "./policy-guard.js";
import { disposeAllSshTunnels, openSshTunnel } from "./ssh-tunnel.js";
import {
  DATABASE_BUNDLE_ID,
  DATABASE_PANEL_ID,
  type DatabaseConnectionRecord,
  type DatabaseDriver,
  type DatabaseDriverConnectTarget,
  type DatabaseExecutionContext,
  type DatabaseService,
  DatabaseServiceError,
} from "./types.js";

export interface PluginsUiLister {
  listUiEntries?(): Array<{ id: string; pluginId: string }>;
}

export function isDatabaseBundleLoaded(
  plugins: PluginsUiLister | undefined,
): boolean {
  const entries = plugins?.listUiEntries?.() ?? [];
  return entries.some(
    (entry) =>
      entry.id === DATABASE_PANEL_ID &&
      (entry.pluginId === DATABASE_BUNDLE_ID ||
        entry.pluginId.endsWith(`__${DATABASE_BUNDLE_ID}`)),
  );
}

export interface CreateDatabaseServiceOptions {
  persistence?: PersistenceService;
  dataDir: string;
  /** 随包或显式解析出的 JDK 根目录（优先供 JDBC 桥使用）。 */
  javaHome?: string;
  tryGetPlugins?: () => PluginsUiLister | undefined;
  /** 测试注入驱动替身（生产使用内置 6 库真实驱动）。 */
  drivers?: Partial<Record<DatabaseEngine, DatabaseDriver>>;
  driverManager?: DatabaseDriverManager;
  store?: DatabaseConnectionStore;
}

export function createDatabaseService(
  options: CreateDatabaseServiceOptions,
): DatabaseService {
  const store =
    options.store ?? createDatabaseConnectionStore(options.persistence);
  const driverManager =
    options.driverManager ??
    createDatabaseDriverManager(
      options.dataDir,
      options.javaHome ? { javaHome: options.javaHome } : undefined,
    );

  const builtInDrivers: Record<DatabaseEngine, DatabaseDriver> = {
    postgresql:
      options.drivers?.postgresql ?? createPgFamilyDriver("postgresql"),
    kingbase: options.drivers?.kingbase ?? createPgFamilyDriver("kingbase"),
    mysql: options.drivers?.mysql ?? createMysqlDriver(),
    oracle: options.drivers?.oracle ?? createOracleDriver(),
    dameng: options.drivers?.dameng ?? createDamengDriver(driverManager),
    redis: options.drivers?.redis ?? createRedisDriver(),
  };

  function resolveDriver(conn: DatabaseConnectionRecord): DatabaseDriver {
    if (conn.options.driverMode === "jdbc" && conn.engine !== "redis") {
      return createJdbcBridgeDriver(conn.engine, driverManager);
    }
    return builtInDrivers[conn.engine];
  }

  async function withEffectiveTarget<T>(
    connection: DatabaseConnectionRecord,
    timeoutMs: number,
    fn: (target: DatabaseDriverConnectTarget) => Promise<T>,
  ): Promise<T> {
    if (!connection.ssh.enabled) {
      return fn({
        connection,
        effectiveHost: connection.host,
        effectivePort: connection.port,
        driversDir: driverManager.driversDir,
      });
    }
    const tunnel = await openSshTunnel({
      ssh: connection.ssh,
      targetHost: connection.host,
      targetPort: connection.port,
      timeoutMs,
    });
    try {
      return await fn({
        connection,
        effectiveHost: tunnel.localHost,
        effectivePort: tunnel.localPort,
        driversDir: driverManager.driversDir,
      });
    } finally {
      await tunnel.close();
    }
  }

  async function requireConnection(
    instanceId: string,
    connectionId: string,
  ): Promise<DatabaseConnectionRecord> {
    const conn = await store.get(instanceId, connectionId);
    if (!conn) {
      throw new DatabaseServiceError("not_found", "未找到指定数据库连接。");
    }
    return conn;
  }

  async function safeAudit(
    entry: Parameters<DatabaseConnectionStore["appendAudit"]>[0],
  ): Promise<void> {
    try {
      await store.appendAudit(entry);
    } catch {
      // 审计失败不阻断主操作
    }
  }

  const service: DatabaseService = {
    async status(instanceId): Promise<DatabaseStatusResponse> {
      const list = await store.list(instanceId);
      return {
        installed: options.tryGetPlugins
          ? isDatabaseBundleLoaded(options.tryGetPlugins())
          : true,
        connectionCount: list.length,
        supportedEngines: [...DATABASE_ENGINES],
      };
    },

    async listConnections(instanceId): Promise<DatabaseConnectionSummary[]> {
      const records = await store.list(instanceId);
      return records.map(toConnectionSummary);
    },

    async getConnectionSummary(instanceId, connectionId) {
      const record = await store.get(instanceId, connectionId);
      return record ? toConnectionSummary(record) : null;
    },

    async createConnection(
      instanceId,
      input: DatabaseConnectionCreateRequest,
    ): Promise<DatabaseConnectionSummary> {
      const created = await store.create(instanceId, input);
      return toConnectionSummary(created);
    },

    async updateConnection(
      instanceId,
      connectionId,
      input: DatabaseConnectionUpdateRequest,
    ): Promise<DatabaseConnectionSummary> {
      const updated = await store.update(instanceId, connectionId, input);
      return toConnectionSummary(updated);
    },

    async updateConnectionPolicy(
      instanceId,
      connectionId,
      policy: DatabasePolicyUpdateRequest,
    ): Promise<DatabaseConnectionSummary> {
      const updated = await store.updatePolicy(
        instanceId,
        connectionId,
        policy,
      );
      return toConnectionSummary(updated);
    },

    async deleteConnection(
      instanceId,
      connectionId,
    ): Promise<DatabaseConnectionDeleteResponse> {
      const deleted = await store.delete(instanceId, connectionId);
      return { deleted, id: connectionId };
    },

    async testConnection(
      instanceId,
      request: DatabaseConnectionTestRequest,
    ): Promise<DatabaseConnectionTestResponse> {
      let record: DatabaseConnectionRecord;
      let persistMetaId: string | null = null;

      if ("connectionId" in request) {
        record = await requireConnection(instanceId, request.connectionId);
        persistMetaId = record.id;
      } else {
        const draft = request.draft;
        let existing: DatabaseConnectionRecord | null = null;
        if (request.existingConnectionId) {
          existing = await store.get(instanceId, request.existingConnectionId);
        }
        const now = new Date().toISOString();
        record = {
          id: existing?.id ?? randomUUID(),
          instanceId,
          name: draft.name,
          engine: draft.engine,
          environment: draft.environment,
          host: draft.host,
          port: draft.port,
          database: draft.database,
          schema: draft.schema,
          username: draft.username,
          password:
            draft.password === undefined
              ? (existing?.password ?? "")
              : draft.password,
          ssl: databaseSslConfigInputSchema.parse({
            ...(existing?.ssl ?? {}),
            ...(draft.ssl ?? {}),
          }),
          ssh: databaseSshConfigInputSchema.parse({
            ...(existing?.ssh ?? {}),
            ...(draft.ssh ?? {}),
            password:
              draft.ssh?.password === undefined
                ? existing?.ssh.password
                : draft.ssh.password,
            privateKey:
              draft.ssh?.privateKey === undefined
                ? existing?.ssh.privateKey
                : draft.ssh.privateKey,
            passphrase:
              draft.ssh?.passphrase === undefined
                ? existing?.ssh.passphrase
                : draft.ssh.passphrase,
          }),
          options: databaseEngineOptionsSchema.parse(draft.options ?? {}),
          policy: normalizePolicy(
            draft.policy as Record<string, unknown> | undefined,
          ),
          notes: draft.notes,
          lastTestedAt: null,
          lastServerVersion: null,
          lastDetectedMode: null,
          createdAt: now,
          updatedAt: now,
        };
      }

      const driver = resolveDriver(record);
      const result = await withEffectiveTarget(
        record,
        Math.min(record.policy.queryTimeoutMs, 15_000),
        (target) =>
          driver.testConnection(
            target,
            Math.min(record.policy.queryTimeoutMs, 15_000),
          ),
      );
      if (persistMetaId && result.ok) {
        await store
          .recordTestResult(instanceId, persistMetaId, {
            serverVersion: result.serverVersion,
            detectedMode: result.detectedMode,
          })
          .catch(() => undefined);
      }
      return result;
    },

    async inspectSchema(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      query: DatabaseSchemaOverviewQuery,
    ): Promise<DatabaseSchemaOverviewResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (ctx.actorKind === "agent") {
        if (!conn.policy.aiVisible) {
          throw new DatabaseServiceError(
            "forbidden",
            "该数据库连接已关闭 AI 访问权限。",
          );
        }
        if (conn.policy.rules.META_READ === "deny") {
          throw new DatabaseServiceError(
            "forbidden",
            "该数据库连接策略禁止 AI 读取元数据/表结构。",
          );
        }
        if (conn.policy.rules.META_READ === "ask" && !ctx.approvedByHuman) {
          throw new DatabaseServiceError(
            "approval_required",
            "该连接策略要求读取元数据/表结构前必须人工审批确认。",
          );
        }
        if (query.schema?.trim()) {
          const scopeErr = checkAgentSchemaTableScope(
            conn.policy,
            query.schema,
          );
          if (scopeErr) {
            throw new DatabaseServiceError("forbidden", scopeErr);
          }
        }
      }
      const driver = resolveDriver(conn);
      const overview = await withEffectiveTarget(
        conn,
        conn.policy.queryTimeoutMs,
        (target) =>
          driver.inspectSchema(target, query, conn.policy.queryTimeoutMs),
      );

      // AI 侧按连接允许/禁止列表过滤表和 Schema
      if (ctx.actorKind === "agent") {
        const denySchemas = new Set(
          conn.policy.deniedSchemas.map((s) => s.toLowerCase()),
        );
        const allowSchemas = new Set(
          conn.policy.allowedSchemas.map((s) => s.toLowerCase()),
        );
        const denyTables = new Set(
          conn.policy.deniedTables.map((t) => t.toLowerCase()),
        );
        const allowTables = new Set(
          conn.policy.allowedTables.map((t) => t.toLowerCase()),
        );

        overview.schemas = overview.schemas.filter((s) => {
          const low = s.toLowerCase();
          if (denySchemas.has(low)) return false;
          if (allowSchemas.size > 0 && !allowSchemas.has(low)) return false;
          return true;
        });
        overview.tables = overview.tables.filter((t) => {
          const lowSchema = t.schema.toLowerCase();
          const lowName = t.name.toLowerCase();
          const lowFull = `${lowSchema}.${lowName}`;
          if (denySchemas.has(lowSchema)) return false;
          if (denyTables.has(lowName) || denyTables.has(lowFull)) return false;
          if (allowSchemas.size > 0 && !allowSchemas.has(lowSchema))
            return false;
          if (
            allowTables.size > 0 &&
            !allowTables.has(lowName) &&
            !allowTables.has(lowFull)
          ) {
            return false;
          }
          return true;
        });
      }
      return overview;
    },

    async inspectTableDetail(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      query: DatabaseTableDetailQuery,
    ): Promise<DatabaseTableDetailResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (ctx.actorKind === "agent") {
        if (!conn.policy.aiVisible) {
          throw new DatabaseServiceError(
            "forbidden",
            "该数据库连接已关闭 AI 访问权限。",
          );
        }
        if (conn.policy.rules.META_READ === "deny") {
          throw new DatabaseServiceError(
            "forbidden",
            "该数据库连接策略禁止 AI 读取表结构。",
          );
        }
        if (conn.policy.rules.META_READ === "ask" && !ctx.approvedByHuman) {
          throw new DatabaseServiceError(
            "approval_required",
            "该连接策略要求读取表结构前必须人工审批确认。",
          );
        }
        const targetSchema =
          query.schema?.trim() || conn.schema.trim() || undefined;
        const scopeErr = checkAgentSchemaTableScope(
          conn.policy,
          targetSchema,
          query.table,
        );
        if (scopeErr) {
          throw new DatabaseServiceError("forbidden", scopeErr);
        }
      }
      const driver = resolveDriver(conn);
      return withEffectiveTarget(conn, conn.policy.queryTimeoutMs, (target) =>
        driver.inspectTableDetail(target, query, conn.policy.queryTimeoutMs),
      );
    },

    async listObjects(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      query: DatabaseObjectsQuery,
    ): Promise<DatabaseObjectsResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (ctx.actorKind === "agent") {
        if (!conn.policy.aiVisible || conn.policy.rules.META_READ === "deny") {
          throw new DatabaseServiceError(
            "forbidden",
            "该数据库连接策略禁止 AI 读取数据库对象。",
          );
        }
        const targetSchema = query.schema?.trim().toLowerCase();
        if (targetSchema) {
          const denySchemas = new Set(
            conn.policy.deniedSchemas.map((s) => s.toLowerCase()),
          );
          const allowSchemas = new Set(
            conn.policy.allowedSchemas.map((s) => s.toLowerCase()),
          );
          if (
            denySchemas.has(targetSchema) ||
            (allowSchemas.size > 0 && !allowSchemas.has(targetSchema))
          ) {
            return { objects: [] };
          }
        }
      }
      const driver = resolveDriver(conn);
      if (!driver.listObjects) {
        return { objects: [] };
      }
      const listObjects = driver.listObjects.bind(driver);
      const objects = await withEffectiveTarget(
        conn,
        conn.policy.queryTimeoutMs,
        (target) => listObjects(target, query, conn.policy.queryTimeoutMs),
      );
      return { objects };
    },

    async getObjectDefinition(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      query: DatabaseObjectDefinitionQuery,
    ): Promise<DatabaseObjectDefinitionResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (ctx.actorKind === "agent") {
        if (!conn.policy.aiVisible || conn.policy.rules.META_READ === "deny") {
          throw new DatabaseServiceError(
            "forbidden",
            "该数据库连接策略禁止 AI 读取数据库对象。",
          );
        }
        const targetSchema = query.schema?.trim().toLowerCase();
        if (targetSchema) {
          const denySchemas = new Set(
            conn.policy.deniedSchemas.map((s) => s.toLowerCase()),
          );
          const allowSchemas = new Set(
            conn.policy.allowedSchemas.map((s) => s.toLowerCase()),
          );
          if (
            denySchemas.has(targetSchema) ||
            (allowSchemas.size > 0 && !allowSchemas.has(targetSchema))
          ) {
            throw new DatabaseServiceError(
              "forbidden",
              "该模式不在当前数据库连接的可见范围内。",
            );
          }
        }
      }
      const driver = resolveDriver(conn);
      if (!driver.getObjectDefinition) {
        throw new DatabaseServiceError(
          "invalid_input",
          `当前数据库类型（${conn.engine}）暂不支持读取对象定义。`,
        );
      }
      const getObjectDefinition = driver.getObjectDefinition.bind(driver);
      return withEffectiveTarget(conn, conn.policy.queryTimeoutMs, (target) =>
        getObjectDefinition(target, query, conn.policy.queryTimeoutMs),
      );
    },

    async readTableData(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      request: DatabaseTableDataRequest,
    ): Promise<DatabaseQueryExecuteResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      const started = Date.now();
      const driver = resolveDriver(conn);
      const data = await withEffectiveTarget(
        conn,
        conn.policy.queryTimeoutMs,
        (target) =>
          driver.readTableData(target, request, conn.policy.queryTimeoutMs),
      );
      return {
        executionId: randomUUID(),
        columns: data.columns,
        rows: data.rows,
        rowCount: data.rows.length,
        totalCount: data.totalCount,
        affectedRows: null,
        truncated: false,
        truncatedReason: null,
        durationMs: Date.now() - started,
        dryRun: false,
        dryRunRolledBack: false,
        classification: {
          category: "DATA_READ",
          riskLevel: "low",
          statementCount: 1,
          statements: [
            {
              index: 0,
              category: "DATA_READ",
              command: "SELECT",
              reason: "工作台分页浏览表数据",
              warnings: [],
            },
          ],
          warnings: [],
          failClosed: false,
        },
        warnings: [],
      };
    },

    async preflightAgentOperation(input) {
      const conn = await requireConnection(
        input.instanceId,
        input.connectionId,
      );
      const parsed = await classifyDatabaseStatement({
        engine: conn.engine,
        sql: input.sql,
        ...(input.redisArgs ? { redisArgs: input.redisArgs } : {}),
      });
      const evaluation = evaluateDatabasePolicy({
        actorKind: "agent",
        engine: conn.engine,
        policy: conn.policy,
        classification: parsed.classification,
        sql: input.sql,
        ...(input.schema?.trim() ? { targetSchema: input.schema.trim() } : {}),
        ...(parsed.redisParsed ? { redisKeys: parsed.redisParsed.keys } : {}),
        ...(input.isAutomation !== undefined
          ? { isAutomation: input.isAutomation }
          : {}),
        ...(input.readOnlyTool !== undefined
          ? { readOnlyTool: input.readOnlyTool }
          : {}),
        ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
      });
      return {
        connection: toConnectionSummary(conn),
        classification: parsed.classification,
        action: evaluation.action,
        reason: evaluation.reason,
        allowForeverApproval: evaluation.allowForeverApproval,
      };
    },

    async preflightAgentMetadata(input) {
      const conn = await requireConnection(
        input.instanceId,
        input.connectionId,
      );
      const summary = toConnectionSummary(conn);
      if (!conn.policy.aiVisible) {
        return {
          connection: summary,
          action: "deny",
          reason: "该数据库连接已关闭 AI 访问权限。",
        };
      }
      if (conn.policy.rules.META_READ === "deny") {
        return {
          connection: summary,
          action: "deny",
          reason: "该数据库连接策略禁止 AI 读取元数据/表结构。",
        };
      }
      const checkSchema = input.table?.trim()
        ? input.schema?.trim() || conn.schema.trim() || undefined
        : input.schema?.trim() || undefined;
      if (checkSchema || input.table?.trim()) {
        const scopeErr = checkAgentSchemaTableScope(
          conn.policy,
          checkSchema,
          input.table,
        );
        if (scopeErr) {
          return { connection: summary, action: "deny", reason: scopeErr };
        }
      }
      if (conn.policy.rules.META_READ === "ask") {
        return {
          connection: summary,
          action: "ask",
          reason: "该连接策略要求读取元数据/表结构前必须人工审批确认。",
        };
      }
      return {
        connection: summary,
        action: "allow",
        reason: "命中该连接策略「允许：元数据与只读诊断」",
      };
    },

    async recordBlockedAgentAudit(input) {
      await safeAudit({
        instanceId: input.instanceId,
        connectionId: input.connection.id,
        connectionName: input.connection.name,
        engine: input.connection.engine,
        environment: input.connection.environment,
        actorKind: "agent",
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
        category: input.category,
        policyDecision: "denied",
        statementText: input.statementText,
        affectedRows: null,
        durationMs: 0,
        status: "blocked",
        errorMessage: input.reason,
      });
    },

    async executeQuery(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      request: DatabaseQueryExecuteRequest,
    ): Promise<DatabaseQueryExecuteResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      const started = Date.now();
      const executionId = randomUUID();

      const parsed = await classifyDatabaseStatement({
        engine: conn.engine,
        sql: request.sql,
        ...(request.redisArgs ? { redisArgs: request.redisArgs } : {}),
      });

      const evaluation = evaluateDatabasePolicy({
        actorKind: ctx.actorKind,
        engine: conn.engine,
        policy: conn.policy,
        classification: parsed.classification,
        sql: request.sql,
        ...(request.schema?.trim()
          ? { targetSchema: request.schema.trim() }
          : {}),
        ...(parsed.redisParsed ? { redisKeys: parsed.redisParsed.keys } : {}),
        ...(ctx.isAutomation !== undefined
          ? { isAutomation: ctx.isAutomation }
          : {}),
        readOnlyTool: ctx.readOnlyTool === true || request.readOnly === true,
        dryRun: request.dryRun === true,
      });

      if (evaluation.action === "deny") {
        await safeAudit({
          instanceId: ctx.instanceId,
          connectionId: conn.id,
          connectionName: conn.name,
          engine: conn.engine,
          environment: conn.environment,
          actorKind: ctx.actorKind,
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
          ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
          category: parsed.classification.category,
          policyDecision: "denied",
          statementText: request.sql,
          affectedRows: null,
          durationMs: Date.now() - started,
          status: "blocked",
          errorMessage: evaluation.reason,
        });
        throw new DatabaseServiceError("forbidden", evaluation.reason, {
          category: parsed.classification.category,
          warnings: parsed.classification.warnings,
        });
      }

      if (evaluation.action === "ask" && !ctx.approvedByHuman) {
        await safeAudit({
          instanceId: ctx.instanceId,
          connectionId: conn.id,
          connectionName: conn.name,
          engine: conn.engine,
          environment: conn.environment,
          actorKind: ctx.actorKind,
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
          ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
          category: parsed.classification.category,
          policyDecision: "denied",
          statementText: request.sql,
          affectedRows: null,
          durationMs: Date.now() - started,
          status: "blocked",
          errorMessage: evaluation.reason,
        });
        throw new DatabaseServiceError("approval_required", evaluation.reason, {
          category: parsed.classification.category,
          allowForeverApproval: evaluation.allowForeverApproval,
        });
      }

      const driver = resolveDriver(conn);
      const effectiveMaxRows = Math.min(
        request.maxRows ?? conn.policy.maxRows,
        ctx.actorKind === "agent" ? conn.policy.maxRows : 5000,
      );
      const effectiveTimeoutMs = Math.min(
        request.timeoutMs ?? conn.policy.queryTimeoutMs,
        120_000,
      );

      // 人类在工作台一次可能执行多条 SQL：逐条顺序执行，返回最后一条结果并累计影响行数
      const statementsToRun =
        conn.engine === "redis"
          ? [request.sql]
          : parsed.statements.length > 0
            ? parsed.statements
            : [request.sql];

      try {
        let lastResult: Awaited<
          ReturnType<DatabaseDriver["executeStatement"]>
        > = {
          columns: [],
          rows: [],
          affectedRows: 0,
          truncated: false,
          truncatedReason: null,
          dryRunRolledBack: false,
        };
        let totalAffected: number | null = null;

        await withEffectiveTarget(conn, effectiveTimeoutMs, async (target) => {
          for (const stmt of statementsToRun) {
            if (ctx.signal?.aborted) {
              throw new DatabaseServiceError(
                "application_error",
                "查询已被取消。",
              );
            }
            const res = await driver.executeStatement(target, {
              sql: stmt,
              ...(request.database ? { database: request.database } : {}),
              ...(request.schema ? { schema: request.schema } : {}),
              maxRows: effectiveMaxRows,
              timeoutMs: effectiveTimeoutMs,
              enforceReadOnly: evaluation.enforcePhysicalReadOnly,
              dryRun: request.dryRun === true,
              ...(parsed.redisParsed
                ? {
                    redisCommand: parsed.redisParsed.command,
                    redisArgs: parsed.redisParsed.args,
                  }
                : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            });
            lastResult = res;
            if (typeof res.affectedRows === "number") {
              totalAffected = (totalAffected ?? 0) + res.affectedRows;
            }
          }
        });

        const warnings = [...parsed.classification.warnings];
        let rows = lastResult.rows;
        if (ctx.actorKind === "agent" && rows.length > 0) {
          const masked = maskSensitiveRowsForAgent(rows, conn.policy);
          rows = masked.rows;
          if (masked.maskedColumns.length > 0) {
            warnings.push(
              `已自动对敏感列脱敏（${masked.maskedColumns.join(", ")}）`,
            );
          }
        }

        const durationMs = Date.now() - started;
        await safeAudit({
          instanceId: ctx.instanceId,
          connectionId: conn.id,
          connectionName: conn.name,
          engine: conn.engine,
          environment: conn.environment,
          actorKind: ctx.actorKind,
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
          ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
          category: parsed.classification.category,
          policyDecision:
            evaluation.action === "ask" && ctx.approvedByHuman
              ? "approved"
              : "allow",
          statementText: request.sql,
          affectedRows: totalAffected ?? lastResult.affectedRows,
          durationMs,
          status: request.dryRun ? "dry_run" : "succeeded",
        });

        return {
          executionId,
          columns: lastResult.columns,
          rows,
          rowCount: rows.length,
          affectedRows: totalAffected ?? lastResult.affectedRows,
          truncated: lastResult.truncated,
          truncatedReason: lastResult.truncatedReason,
          durationMs,
          dryRun: request.dryRun === true,
          dryRunRolledBack: lastResult.dryRunRolledBack,
          classification: parsed.classification,
          warnings,
          ...(lastResult.rawValue !== undefined
            ? { rawValue: lastResult.rawValue }
            : {}),
        };
      } catch (error) {
        const message = sanitizeDatabaseErrorMessage(error);
        await safeAudit({
          instanceId: ctx.instanceId,
          connectionId: conn.id,
          connectionName: conn.name,
          engine: conn.engine,
          environment: conn.environment,
          actorKind: ctx.actorKind,
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
          ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
          category: parsed.classification.category,
          policyDecision:
            evaluation.action === "ask" && ctx.approvedByHuman
              ? "approved"
              : "allow",
          statementText: request.sql,
          affectedRows: null,
          durationMs: Date.now() - started,
          status: "failed",
          errorMessage: message,
        });
        if (error instanceof DatabaseServiceError) throw error;
        throw new DatabaseServiceError("application_error", message);
      }
    },

    async applyStagedMutations(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      request: DatabaseStagedMutationRequest,
    ): Promise<DatabaseStagedMutationResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      const driver = resolveDriver(conn);
      const applyStaged = driver.applyStagedMutations;
      if (!applyStaged) {
        throw new DatabaseServiceError(
          "invalid_input",
          `当前数据库类型（${conn.engine}）暂不支持表格暂存编辑。`,
        );
      }
      const category = request.changes.some((c) => c.kind === "delete")
        ? "DATA_DELETE"
        : "DATA_WRITE_SAFE";
      const started = Date.now();
      try {
        const res = await withEffectiveTarget(
          conn,
          conn.policy.queryTimeoutMs,
          (target) => applyStaged(target, request, conn.policy.queryTimeoutMs),
        );
        const durationMs = Date.now() - started;
        if (!request.previewOnly) {
          await safeAudit({
            instanceId: ctx.instanceId,
            connectionId: conn.id,
            connectionName: conn.name,
            engine: conn.engine,
            environment: conn.environment,
            actorKind: ctx.actorKind,
            category,
            policyDecision: "allow",
            statementText: res.statements.join("\n"),
            affectedRows: res.affectedRows,
            durationMs,
            status: "succeeded",
          });
        }
        return {
          previewOnly: request.previewOnly,
          statements: res.statements,
          affectedRows: res.affectedRows,
          durationMs,
        };
      } catch (error) {
        // 提交失败同样留下审计；驱动没有返回语句，按请求描述本次尝试
        if (!request.previewOnly) {
          await safeAudit({
            instanceId: ctx.instanceId,
            connectionId: conn.id,
            connectionName: conn.name,
            engine: conn.engine,
            environment: conn.environment,
            actorKind: ctx.actorKind,
            category,
            policyDecision: "allow",
            statementText: `表格编辑 ${request.schema ? `${request.schema}.` : ""}${request.table}（${request.changes.length} 处改动）`,
            affectedRows: null,
            durationMs: Date.now() - started,
            status: "failed",
            errorMessage: sanitizeDatabaseErrorMessage(error),
          });
        }
        throw error;
      }
    },

    async redisScan(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      request: DatabaseRedisScanRequest,
    ): Promise<DatabaseRedisScanResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (conn.engine !== "redis") {
        throw new DatabaseServiceError(
          "invalid_input",
          "仅 Redis 连接支持键空间扫描。",
        );
      }
      const driver = resolveDriver(conn);
      const scanFn = driver.redisScan;
      if (!scanFn) {
        throw new DatabaseServiceError(
          "invalid_input",
          "当前驱动未实现 Redis SCAN 接口。",
        );
      }
      return withEffectiveTarget(conn, conn.policy.queryTimeoutMs, (target) =>
        scanFn(target, request, conn.policy.queryTimeoutMs),
      );
    },

    async redisGetKey(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      query: DatabaseRedisKeyGetQuery,
    ): Promise<DatabaseRedisKeyDetailResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (conn.engine !== "redis") {
        throw new DatabaseServiceError(
          "invalid_input",
          "仅 Redis 连接支持键详情查询。",
        );
      }
      const driver = resolveDriver(conn);
      const getKeyFn = driver.redisGetKey;
      if (!getKeyFn) {
        throw new DatabaseServiceError(
          "invalid_input",
          "当前驱动未实现 Redis 键详情接口。",
        );
      }
      return withEffectiveTarget(conn, conn.policy.queryTimeoutMs, (target) =>
        getKeyFn(target, query, conn.policy.queryTimeoutMs),
      );
    },

    async redisMutateKey(
      ctx: DatabaseExecutionContext,
      connectionId: string,
      request: DatabaseRedisKeyMutateRequest,
    ): Promise<DatabaseRedisKeyMutateResponse> {
      const conn = await requireConnection(ctx.instanceId, connectionId);
      if (conn.engine !== "redis") {
        throw new DatabaseServiceError(
          "invalid_input",
          "仅 Redis 连接支持键值编辑。",
        );
      }
      const started = Date.now();
      const driver = resolveDriver(conn);
      const mutateKeyFn = driver.redisMutateKey;
      if (!mutateKeyFn) {
        throw new DatabaseServiceError(
          "invalid_input",
          "当前驱动未实现 Redis 键值编辑接口。",
        );
      }
      const statementText = `REDIS ${request.action.toUpperCase()} ${request.key}`;
      const category =
        request.action === "delete" ? "DATA_DELETE" : "DATA_WRITE_SAFE";
      try {
        const res = await withEffectiveTarget(
          conn,
          conn.policy.queryTimeoutMs,
          (target) => mutateKeyFn(target, request, conn.policy.queryTimeoutMs),
        );
        await safeAudit({
          instanceId: ctx.instanceId,
          connectionId: conn.id,
          connectionName: conn.name,
          engine: conn.engine,
          environment: conn.environment,
          actorKind: ctx.actorKind,
          category,
          policyDecision: "allow",
          statementText,
          affectedRows: 1,
          durationMs: Date.now() - started,
          status: "succeeded",
        });
        return res;
      } catch (error) {
        // 编辑失败同样留下审计
        await safeAudit({
          instanceId: ctx.instanceId,
          connectionId: conn.id,
          connectionName: conn.name,
          engine: conn.engine,
          environment: conn.environment,
          actorKind: ctx.actorKind,
          category,
          policyDecision: "allow",
          statementText,
          affectedRows: null,
          durationMs: Date.now() - started,
          status: "failed",
          errorMessage: sanitizeDatabaseErrorMessage(error),
        });
        throw error;
      }
    },

    async listAuditLogs(
      instanceId: string,
      query: DatabaseAuditListQuery,
    ): Promise<DatabaseAuditListResponse> {
      const entries = await store.listAudits(instanceId, query);
      return { entries };
    },

    async listSavedQueries(
      instanceId: string,
      connectionId?: string,
    ): Promise<DatabaseSavedQuery[]> {
      return store.listSavedQueries(instanceId, connectionId);
    },

    async createSavedQuery(
      instanceId: string,
      input: DatabaseSavedQueryCreateRequest,
    ): Promise<DatabaseSavedQuery> {
      return store.createSavedQuery(instanceId, input);
    },

    async deleteSavedQuery(instanceId: string, queryId: string) {
      return store.deleteSavedQuery(instanceId, queryId);
    },

    async getDriverStatus(): Promise<DatabaseDriverStatusResponse> {
      return driverManager.getStatus();
    },

    async installDriver(
      request: DatabaseDriverInstallRequest,
    ): Promise<DatabaseDriverStatusResponse> {
      return driverManager.install(request);
    },

    async uninstallDriver(
      id: "dameng" | "kingbase-external",
    ): Promise<DatabaseDriverStatusResponse> {
      return driverManager.uninstall(id);
    },

    async removeJdbcJar(
      jarPath: string,
    ): Promise<DatabaseDriverStatusResponse> {
      return driverManager.removeJdbcJar(jarPath);
    },

    async openDriverDirectory(id) {
      return driverManager.openDirectory(id);
    },

    async pickDriverJarFile() {
      return driverManager.pickJarFile();
    },

    async dispose() {
      await Promise.all([
        disposePgPools(),
        disposeMysqlPools(),
        disposeRedisClients(),
        disposeAllSshTunnels(),
      ]);
    },
  };

  return service;
}
