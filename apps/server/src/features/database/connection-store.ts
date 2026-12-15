import { randomUUID } from "node:crypto";
import {
  buildDatabaseCategoryRulesForPreset,
  type DatabaseAuditListQuery,
  type DatabaseAuditLogEntry,
  type DatabaseConnectionCreateRequest,
  type DatabaseConnectionSummary,
  type DatabaseConnectionUpdateRequest,
  type DatabaseEngine,
  type DatabaseEnvironment,
  type DatabaseOperationCategory,
  type DatabasePermissionPolicy,
  type DatabasePolicyUpdateRequest,
  type DatabaseSavedQuery,
  type DatabaseSavedQueryCreateRequest,
  databaseEngineOptionsSchema,
  databasePermissionPolicySchema,
  databaseSshConfigInputSchema,
  databaseSslConfigInputSchema,
} from "@kenfutwork/shared";
import type { PersistenceService } from "../persistence/types.js";
import {
  type DatabaseConnectionRecord,
  DatabaseServiceError,
} from "./types.js";

/**
 * 数据库连接、策略、收藏查询与审计流水仓储：
 * - 严格按 `instance_id` 隔离（FORM-9）；
 * - 任何对外摘要一律通过 `toConnectionSummary` 脱敏，绝不回传数据库密码或 SSH 私钥（DEC-7）；
 * - 若运行在无持久化最小测试装配下自动使用进程内 Map 兜底，不阻断测试与冒烟。
 */

export function normalizePolicy(
  raw: Record<string, unknown> | undefined,
): DatabasePermissionPolicy {
  const presetCandidate = raw?.preset;
  const preset =
    presetCandidate === "production_readonly" ||
    presetCandidate === "controlled_readwrite" ||
    presetCandidate === "dev_open" ||
    presetCandidate === "custom"
      ? presetCandidate
      : "production_readonly";
  const baseRules =
    preset === "custom"
      ? buildDatabaseCategoryRulesForPreset("production_readonly")
      : buildDatabaseCategoryRulesForPreset(preset);
  const rawRules =
    raw?.rules && typeof raw.rules === "object"
      ? (raw.rules as Record<string, unknown>)
      : {};
  return databasePermissionPolicySchema.parse({
    ...raw,
    preset,
    rules: {
      ...baseRules,
      ...rawRules,
    },
  });
}

export function toConnectionSummary(
  record: DatabaseConnectionRecord,
): DatabaseConnectionSummary {
  return {
    id: record.id,
    name: record.name,
    engine: record.engine,
    environment: record.environment,
    host: record.host,
    port: record.port,
    database: record.database,
    schema: record.schema,
    username: record.username,
    hasPassword: record.password.length > 0,
    ssl: {
      enabled: record.ssl.enabled,
      rejectUnauthorized: record.ssl.rejectUnauthorized,
      hasCa: Boolean(record.ssl.ca && record.ssl.ca.length > 0),
      hasCert: Boolean(record.ssl.cert && record.ssl.cert.length > 0),
      hasKey: Boolean(record.ssl.key && record.ssl.key.length > 0),
    },
    ssh: {
      enabled: record.ssh.enabled,
      host: record.ssh.host,
      port: record.ssh.port,
      username: record.ssh.username,
      authType: record.ssh.authType,
      hasPassword: Boolean(
        record.ssh.password && record.ssh.password.length > 0,
      ),
      hasPrivateKey: Boolean(
        record.ssh.privateKey && record.ssh.privateKey.length > 0,
      ),
      hasPassphrase: Boolean(
        record.ssh.passphrase && record.ssh.passphrase.length > 0,
      ),
    },
    options: record.options,
    policy: record.policy,
    notes: record.notes,
    lastTestedAt: record.lastTestedAt,
    lastServerVersion: record.lastServerVersion,
    lastDetectedMode: record.lastDetectedMode,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

interface RawConnectionRow extends Record<string, unknown> {
  id: string;
  instance_id: string;
  name: string;
  engine: DatabaseEngine;
  environment: DatabaseEnvironment;
  host: string;
  port: number;
  database_name: string;
  schema_name: string;
  username: string;
  password: string;
  ssl_config: unknown;
  ssh_config: unknown;
  engine_options: unknown;
  policy: unknown;
  notes: string;
  last_tested_at: Date | string | null;
  last_server_version: string | null;
  last_detected_mode: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawAuditRow extends Record<string, unknown> {
  id: string;
  connection_id: string | null;
  connection_name: string;
  engine: DatabaseEngine;
  environment: DatabaseEnvironment;
  actor_kind: "human" | "agent";
  session_id: string | null;
  task_id: string | null;
  tool_call_id: string | null;
  category: DatabaseOperationCategory;
  policy_decision: "allow" | "approved" | "denied";
  statement_text: string;
  affected_rows: number | null;
  duration_ms: number;
  status: "succeeded" | "failed" | "blocked" | "dry_run";
  error_message: string | null;
  created_at: Date | string;
}

interface RawSavedQueryRow extends Record<string, unknown> {
  id: string;
  connection_id: string | null;
  name: string;
  sql_text: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function isoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function rowToRecord(row: RawConnectionRow): DatabaseConnectionRecord {
  return {
    id: row.id,
    instanceId: row.instance_id,
    name: row.name,
    engine: row.engine,
    environment: row.environment,
    host: row.host,
    port: Number(row.port),
    database: row.database_name ?? "",
    schema: row.schema_name ?? "",
    username: row.username ?? "",
    password: row.password ?? "",
    ssl: databaseSslConfigInputSchema.parse(parseJsonObject(row.ssl_config)),
    ssh: databaseSshConfigInputSchema.parse(parseJsonObject(row.ssh_config)),
    options: databaseEngineOptionsSchema.parse(
      parseJsonObject(row.engine_options),
    ),
    policy: normalizePolicy(
      parseJsonObject(row.policy) as Partial<DatabasePermissionPolicy>,
    ),
    notes: row.notes ?? "",
    lastTestedAt: isoString(row.last_tested_at),
    lastServerVersion: row.last_server_version ?? null,
    lastDetectedMode: row.last_detected_mode ?? null,
    createdAt: isoString(row.created_at) ?? new Date().toISOString(),
    updatedAt: isoString(row.updated_at) ?? new Date().toISOString(),
  };
}

export interface AuditInsertInput {
  instanceId: string;
  connectionId: string | null;
  connectionName: string;
  engine: DatabaseEngine;
  environment: DatabaseEnvironment;
  actorKind: "human" | "agent";
  sessionId?: string;
  taskId?: string;
  toolCallId?: string;
  category: DatabaseOperationCategory;
  policyDecision: "allow" | "approved" | "denied";
  statementText: string;
  affectedRows: number | null;
  durationMs: number;
  status: "succeeded" | "failed" | "blocked" | "dry_run";
  errorMessage?: string | null;
}

export interface DatabaseConnectionStore {
  list(instanceId: string): Promise<DatabaseConnectionRecord[]>;
  get(
    instanceId: string,
    connectionId: string,
  ): Promise<DatabaseConnectionRecord | null>;
  create(
    instanceId: string,
    input: DatabaseConnectionCreateRequest,
  ): Promise<DatabaseConnectionRecord>;
  update(
    instanceId: string,
    connectionId: string,
    input: DatabaseConnectionUpdateRequest,
  ): Promise<DatabaseConnectionRecord>;
  updatePolicy(
    instanceId: string,
    connectionId: string,
    policy: DatabasePolicyUpdateRequest,
  ): Promise<DatabaseConnectionRecord>;
  recordTestResult(
    instanceId: string,
    connectionId: string,
    result: {
      serverVersion: string | null;
      detectedMode: string | null;
    },
  ): Promise<void>;
  delete(instanceId: string, connectionId: string): Promise<boolean>;
  appendAudit(input: AuditInsertInput): Promise<void>;
  listAudits(
    instanceId: string,
    query: DatabaseAuditListQuery,
  ): Promise<DatabaseAuditLogEntry[]>;
  listSavedQueries(
    instanceId: string,
    connectionId?: string,
  ): Promise<DatabaseSavedQuery[]>;
  createSavedQuery(
    instanceId: string,
    input: DatabaseSavedQueryCreateRequest,
  ): Promise<DatabaseSavedQuery>;
  deleteSavedQuery(instanceId: string, queryId: string): Promise<boolean>;
}

export function createDatabaseConnectionStore(
  persistence?: PersistenceService,
): DatabaseConnectionStore {
  if (!persistence) {
    return createMemoryDatabaseConnectionStore();
  }

  return {
    async list(instanceId) {
      const rows = await persistence.query<RawConnectionRow>(
        `SELECT id, instance_id, name, engine, environment, host, port,
                database_name, schema_name, username, password,
                ssl_config, ssh_config, engine_options, policy, notes,
                last_tested_at, last_server_version, last_detected_mode,
                created_at, updated_at
           FROM public.database_connections
          WHERE instance_id = $1
          ORDER BY created_at DESC`,
        [instanceId],
      );
      return rows.map(rowToRecord);
    },

    async get(instanceId, connectionId) {
      const rows = await persistence.query<RawConnectionRow>(
        `SELECT id, instance_id, name, engine, environment, host, port,
                database_name, schema_name, username, password,
                ssl_config, ssh_config, engine_options, policy, notes,
                last_tested_at, last_server_version, last_detected_mode,
                created_at, updated_at
           FROM public.database_connections
          WHERE instance_id = $1 AND id = $2
          LIMIT 1`,
        [instanceId, connectionId],
      );
      const row = rows[0];
      return row ? rowToRecord(row) : null;
    },

    async create(instanceId, input) {
      const ssl = databaseSslConfigInputSchema.parse(input.ssl ?? {});
      const ssh = databaseSshConfigInputSchema.parse(input.ssh ?? {});
      const options = databaseEngineOptionsSchema.parse(input.options ?? {});
      const policy = normalizePolicy(
        input.policy as Record<string, unknown> | undefined,
      );
      const rows = await persistence.query<RawConnectionRow>(
        `INSERT INTO public.database_connections (
           instance_id, name, engine, environment, host, port,
           database_name, schema_name, username, password,
           ssl_config, ssh_config, engine_options, policy, notes
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15
         )
         RETURNING id, instance_id, name, engine, environment, host, port,
                   database_name, schema_name, username, password,
                   ssl_config, ssh_config, engine_options, policy, notes,
                   last_tested_at, last_server_version, last_detected_mode,
                   created_at, updated_at`,
        [
          instanceId,
          input.name,
          input.engine,
          input.environment,
          input.host,
          input.port,
          input.database,
          input.schema,
          input.username,
          input.password ?? "",
          JSON.stringify(ssl),
          JSON.stringify(ssh),
          JSON.stringify(options),
          JSON.stringify(policy),
          input.notes,
        ],
      );
      const row = rows[0];
      if (!row) {
        throw new DatabaseServiceError(
          "application_error",
          "创建数据库连接失败。",
        );
      }
      return rowToRecord(row);
    },

    async update(instanceId, connectionId, input) {
      const existing = await this.get(instanceId, connectionId);
      if (!existing) {
        throw new DatabaseServiceError("not_found", "未找到指定数据库连接。");
      }
      const nextSsl = input.ssl
        ? databaseSslConfigInputSchema.parse({
            ...existing.ssl,
            ...input.ssl,
            ca: input.ssl.ca === undefined ? existing.ssl.ca : input.ssl.ca,
            cert:
              input.ssl.cert === undefined ? existing.ssl.cert : input.ssl.cert,
            key: input.ssl.key === undefined ? existing.ssl.key : input.ssl.key,
          })
        : existing.ssl;
      const nextSsh = input.ssh
        ? databaseSshConfigInputSchema.parse({
            ...existing.ssh,
            ...input.ssh,
            password:
              input.ssh.password === undefined
                ? existing.ssh.password
                : input.ssh.password,
            privateKey:
              input.ssh.privateKey === undefined
                ? existing.ssh.privateKey
                : input.ssh.privateKey,
            passphrase:
              input.ssh.passphrase === undefined
                ? existing.ssh.passphrase
                : input.ssh.passphrase,
          })
        : existing.ssh;
      const nextOptions = input.options
        ? databaseEngineOptionsSchema.parse({
            ...existing.options,
            ...input.options,
          })
        : existing.options;
      const nextPolicy = input.policy
        ? normalizePolicy({ ...existing.policy, ...input.policy })
        : existing.policy;

      const rows = await persistence.query<RawConnectionRow>(
        `UPDATE public.database_connections
            SET name = $3,
                engine = $4,
                environment = $5,
                host = $6,
                port = $7,
                database_name = $8,
                schema_name = $9,
                username = $10,
                password = $11,
                ssl_config = $12::jsonb,
                ssh_config = $13::jsonb,
                engine_options = $14::jsonb,
                policy = $15::jsonb,
                notes = $16
          WHERE instance_id = $1 AND id = $2
          RETURNING id, instance_id, name, engine, environment, host, port,
                    database_name, schema_name, username, password,
                    ssl_config, ssh_config, engine_options, policy, notes,
                    last_tested_at, last_server_version, last_detected_mode,
                    created_at, updated_at`,
        [
          instanceId,
          connectionId,
          input.name ?? existing.name,
          input.engine ?? existing.engine,
          input.environment ?? existing.environment,
          input.host ?? existing.host,
          input.port ?? existing.port,
          input.database ?? existing.database,
          input.schema ?? existing.schema,
          input.username ?? existing.username,
          input.password === undefined ? existing.password : input.password,
          JSON.stringify(nextSsl),
          JSON.stringify(nextSsh),
          JSON.stringify(nextOptions),
          JSON.stringify(nextPolicy),
          input.notes ?? existing.notes,
        ],
      );
      const row = rows[0];
      if (!row) {
        throw new DatabaseServiceError("not_found", "未找到指定数据库连接。");
      }
      return rowToRecord(row);
    },

    async updatePolicy(instanceId, connectionId, policy) {
      const normalized = normalizePolicy(policy as Record<string, unknown>);
      const rows = await persistence.query<RawConnectionRow>(
        `UPDATE public.database_connections
            SET policy = $3::jsonb
          WHERE instance_id = $1 AND id = $2
          RETURNING id, instance_id, name, engine, environment, host, port,
                    database_name, schema_name, username, password,
                    ssl_config, ssh_config, engine_options, policy, notes,
                    last_tested_at, last_server_version, last_detected_mode,
                    created_at, updated_at`,
        [instanceId, connectionId, JSON.stringify(normalized)],
      );
      const row = rows[0];
      if (!row) {
        throw new DatabaseServiceError("not_found", "未找到指定数据库连接。");
      }
      return rowToRecord(row);
    },

    async recordTestResult(instanceId, connectionId, result) {
      await persistence.execute(
        `UPDATE public.database_connections
            SET last_tested_at = now(),
                last_server_version = $3,
                last_detected_mode = $4
          WHERE instance_id = $1 AND id = $2`,
        [instanceId, connectionId, result.serverVersion, result.detectedMode],
      );
    },

    async delete(instanceId, connectionId) {
      const rows = await persistence.query<{ id: string }>(
        `DELETE FROM public.database_connections
          WHERE instance_id = $1 AND id = $2
          RETURNING id`,
        [instanceId, connectionId],
      );
      return rows.length > 0;
    },

    async appendAudit(input) {
      const safeStatement = input.statementText.slice(0, 8000);
      await persistence.execute(
        `INSERT INTO public.database_audit_logs (
           instance_id, connection_id, connection_name, engine, environment,
           actor_kind, session_id, task_id, tool_call_id,
           category, policy_decision, statement_text,
           affected_rows, duration_ms, status, error_message
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12,
           $13, $14, $15, $16
         )`,
        [
          input.instanceId,
          input.connectionId,
          input.connectionName,
          input.engine,
          input.environment,
          input.actorKind,
          input.sessionId ?? null,
          input.taskId ?? null,
          input.toolCallId ?? null,
          input.category,
          input.policyDecision,
          safeStatement,
          input.affectedRows,
          Math.max(0, Math.round(input.durationMs)),
          input.status,
          input.errorMessage ? input.errorMessage.slice(0, 1000) : null,
        ],
      );
    },

    async listAudits(instanceId, query) {
      const clauses = ["instance_id = $1"];
      const params: unknown[] = [instanceId];
      if (query.connectionId) {
        params.push(query.connectionId);
        clauses.push(`connection_id = $${params.length}`);
      }
      if (query.actorKind) {
        params.push(query.actorKind);
        clauses.push(`actor_kind = $${params.length}`);
      }
      if (query.status) {
        params.push(query.status);
        clauses.push(`status = $${params.length}`);
      }
      params.push(query.limit);
      const rows = await persistence.query<RawAuditRow>(
        `SELECT id, connection_id, connection_name, engine, environment,
                actor_kind, session_id, task_id, tool_call_id,
                category, policy_decision, statement_text,
                affected_rows, duration_ms, status, error_message, created_at
           FROM public.database_audit_logs
          WHERE ${clauses.join(" AND ")}
          ORDER BY created_at DESC
          LIMIT $${params.length}`,
        params,
      );
      return rows.map((row) => ({
        id: row.id,
        connectionId: row.connection_id,
        connectionName: row.connection_name,
        engine: row.engine,
        environment: row.environment,
        actorKind: row.actor_kind,
        sessionId: row.session_id,
        taskId: row.task_id,
        toolCallId: row.tool_call_id,
        category: row.category,
        policyDecision: row.policy_decision,
        statementText: row.statement_text,
        affectedRows: row.affected_rows,
        durationMs: Number(row.duration_ms),
        status: row.status,
        errorMessage: row.error_message,
        createdAt: isoString(row.created_at) ?? new Date().toISOString(),
      }));
    },

    async listSavedQueries(instanceId, connectionId) {
      const params: unknown[] = [instanceId];
      let where = "instance_id = $1";
      if (connectionId) {
        params.push(connectionId);
        where += ` AND (connection_id = $${params.length} OR connection_id IS NULL)`;
      }
      const rows = await persistence.query<RawSavedQueryRow>(
        `SELECT id, connection_id, name, sql_text, created_at, updated_at
           FROM public.database_saved_queries
          WHERE ${where}
          ORDER BY updated_at DESC
          LIMIT 200`,
        params,
      );
      return rows.map((row) => ({
        id: row.id,
        connectionId: row.connection_id,
        name: row.name,
        sql: row.sql_text,
        createdAt: isoString(row.created_at) ?? new Date().toISOString(),
        updatedAt: isoString(row.updated_at) ?? new Date().toISOString(),
      }));
    },

    async createSavedQuery(instanceId, input) {
      const rows = await persistence.query<RawSavedQueryRow>(
        `INSERT INTO public.database_saved_queries (instance_id, connection_id, name, sql_text)
         VALUES ($1, $2, $3, $4)
         RETURNING id, connection_id, name, sql_text, created_at, updated_at`,
        [instanceId, input.connectionId ?? null, input.name, input.sql],
      );
      const row = rows[0];
      if (!row) {
        throw new DatabaseServiceError(
          "application_error",
          "保存查询片段失败。",
        );
      }
      return {
        id: row.id,
        connectionId: row.connection_id,
        name: row.name,
        sql: row.sql_text,
        createdAt: isoString(row.created_at) ?? new Date().toISOString(),
        updatedAt: isoString(row.updated_at) ?? new Date().toISOString(),
      };
    },

    async deleteSavedQuery(instanceId, queryId) {
      const rows = await persistence.query<{ id: string }>(
        `DELETE FROM public.database_saved_queries
          WHERE instance_id = $1 AND id = $2
          RETURNING id`,
        [instanceId, queryId],
      );
      return rows.length > 0;
    },
  };
}

function createMemoryDatabaseConnectionStore(): DatabaseConnectionStore {
  const connections = new Map<string, DatabaseConnectionRecord>();
  const audits: Array<DatabaseAuditLogEntry & { instanceId: string }> = [];
  const savedQueries = new Map<
    string,
    DatabaseSavedQuery & { instanceId: string }
  >();

  return {
    async list(instanceId) {
      return [...connections.values()]
        .filter((item) => item.instanceId === instanceId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async get(instanceId, connectionId) {
      const item = connections.get(connectionId);
      return item && item.instanceId === instanceId ? item : null;
    },
    async create(instanceId, input) {
      const now = new Date().toISOString();
      const record: DatabaseConnectionRecord = {
        id: randomUUID(),
        instanceId,
        name: input.name,
        engine: input.engine,
        environment: input.environment,
        host: input.host,
        port: input.port,
        database: input.database,
        schema: input.schema,
        username: input.username,
        password: input.password ?? "",
        ssl: databaseSslConfigInputSchema.parse(input.ssl ?? {}),
        ssh: databaseSshConfigInputSchema.parse(input.ssh ?? {}),
        options: databaseEngineOptionsSchema.parse(input.options ?? {}),
        policy: normalizePolicy(
          input.policy as Record<string, unknown> | undefined,
        ),
        notes: input.notes,
        lastTestedAt: null,
        lastServerVersion: null,
        lastDetectedMode: null,
        createdAt: now,
        updatedAt: now,
      };
      connections.set(record.id, record);
      return record;
    },
    async update(instanceId, connectionId, input) {
      const existing = await this.get(instanceId, connectionId);
      if (!existing) {
        throw new DatabaseServiceError("not_found", "未找到指定数据库连接。");
      }
      const next: DatabaseConnectionRecord = {
        ...existing,
        name: input.name ?? existing.name,
        engine: input.engine ?? existing.engine,
        environment: input.environment ?? existing.environment,
        host: input.host ?? existing.host,
        port: input.port ?? existing.port,
        database: input.database ?? existing.database,
        schema: input.schema ?? existing.schema,
        username: input.username ?? existing.username,
        password:
          input.password === undefined ? existing.password : input.password,
        ssl: input.ssl
          ? databaseSslConfigInputSchema.parse({
              ...existing.ssl,
              ...input.ssl,
            })
          : existing.ssl,
        ssh: input.ssh
          ? databaseSshConfigInputSchema.parse({
              ...existing.ssh,
              ...input.ssh,
            })
          : existing.ssh,
        options: input.options
          ? databaseEngineOptionsSchema.parse({
              ...existing.options,
              ...input.options,
            })
          : existing.options,
        policy: input.policy
          ? normalizePolicy({ ...existing.policy, ...input.policy })
          : existing.policy,
        notes: input.notes ?? existing.notes,
        updatedAt: new Date().toISOString(),
      };
      connections.set(next.id, next);
      return next;
    },
    async updatePolicy(instanceId, connectionId, policy) {
      const existing = await this.get(instanceId, connectionId);
      if (!existing) {
        throw new DatabaseServiceError("not_found", "未找到指定数据库连接。");
      }
      const next: DatabaseConnectionRecord = {
        ...existing,
        policy: normalizePolicy(policy),
        updatedAt: new Date().toISOString(),
      };
      connections.set(next.id, next);
      return next;
    },
    async recordTestResult(instanceId, connectionId, result) {
      const existing = await this.get(instanceId, connectionId);
      if (!existing) return;
      existing.lastTestedAt = new Date().toISOString();
      existing.lastServerVersion = result.serverVersion;
      existing.lastDetectedMode = result.detectedMode;
    },
    async delete(instanceId, connectionId) {
      const existing = await this.get(instanceId, connectionId);
      if (!existing) return false;
      return connections.delete(connectionId);
    },
    async appendAudit(input) {
      audits.unshift({
        id: randomUUID(),
        instanceId: input.instanceId,
        connectionId: input.connectionId,
        connectionName: input.connectionName,
        engine: input.engine,
        environment: input.environment,
        actorKind: input.actorKind,
        sessionId: input.sessionId ?? null,
        taskId: input.taskId ?? null,
        toolCallId: input.toolCallId ?? null,
        category: input.category,
        policyDecision: input.policyDecision,
        statementText: input.statementText.slice(0, 8000),
        affectedRows: input.affectedRows,
        durationMs: Math.max(0, Math.round(input.durationMs)),
        status: input.status,
        errorMessage: input.errorMessage ?? null,
        createdAt: new Date().toISOString(),
      });
      if (audits.length > 500) audits.length = 500;
    },
    async listAudits(instanceId, query) {
      return audits
        .filter((entry) => {
          if (entry.instanceId !== instanceId) return false;
          if (query.connectionId && entry.connectionId !== query.connectionId) {
            return false;
          }
          if (query.actorKind && entry.actorKind !== query.actorKind) {
            return false;
          }
          if (query.status && entry.status !== query.status) return false;
          return true;
        })
        .slice(0, query.limit);
    },
    async listSavedQueries(instanceId, connectionId) {
      return [...savedQueries.values()]
        .filter(
          (item) =>
            item.instanceId === instanceId &&
            (!connectionId ||
              item.connectionId === connectionId ||
              item.connectionId === null),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async createSavedQuery(instanceId, input) {
      const now = new Date().toISOString();
      const entry = {
        id: randomUUID(),
        instanceId,
        connectionId: input.connectionId ?? null,
        name: input.name,
        sql: input.sql,
        createdAt: now,
        updatedAt: now,
      };
      savedQueries.set(entry.id, entry);
      return entry;
    },
    async deleteSavedQuery(instanceId, queryId) {
      const entry = savedQueries.get(queryId);
      if (!entry || entry.instanceId !== instanceId) return false;
      return savedQueries.delete(queryId);
    },
  };
}
