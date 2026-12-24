import type {
  DatabaseColumnInfo,
  DatabaseConnectionTestResponse,
  DatabaseForeignKeyInfo,
  DatabaseIndexInfo,
  DatabaseObjectDefinitionQuery,
  DatabaseObjectDefinitionResponse,
  DatabaseObjectSummary,
  DatabaseObjectsQuery,
  DatabaseSchemaOverviewQuery,
  DatabaseSchemaOverviewResponse,
  DatabaseStagedMutationRequest,
  DatabaseTableDataRequest,
  DatabaseTableDetailQuery,
  DatabaseTableDetailResponse,
  DatabaseTableSummary,
} from "@kenfutwork/shared";
import {
  createIdleResourceCache,
  DEFAULT_IDLE_RESOURCE_MS,
  hashResourceKey,
} from "../pool-cache.js";
import {
  type DatabaseDriver,
  type DatabaseDriverConnectTarget,
  type DatabaseDriverExecuteResult,
  DatabaseServiceError,
} from "../types.js";
import {
  buildParameterizedWhere,
  compileStagedMutations,
  normalizeRowsWithLimits,
  qualifyTable,
  quoteIdentifier,
  sanitizeDatabaseErrorMessage,
} from "./common.js";

/**
 * MySQL（含 MariaDB / TiDB）驱动适配器：
 * - 动态懒加载 `mysql2/promise`（MIT，纯 JS）；
 * - 显式强制 `multipleStatements: false` 防拼接注入；
 * - 物理只读通过 `START TRANSACTION READ ONLY` 强制兜底，Dry-Run 通过 `BEGIN ... ROLLBACK` 回滚。
 */

const mysqlPoolCache = createIdleResourceCache<import("mysql2/promise").Pool>({
  idleMs: DEFAULT_IDLE_RESOURCE_MS,
  onDispose: (pool) => pool.end(),
});

export async function disposeMysqlPools(): Promise<void> {
  await mysqlPoolCache.disposeAll();
}

async function withMysqlConnection<T>(
  target: DatabaseDriverConnectTarget,
  timeoutMs: number,
  databaseOverride: string | undefined,
  fn: (conn: import("mysql2/promise").PoolConnection) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new DatabaseServiceError("application_error", "查询已被取消。");
  }
  const cfg = target.connection;
  const ssl = cfg.ssl.enabled
    ? {
        rejectUnauthorized: cfg.ssl.rejectUnauthorized,
        ...(cfg.ssl.ca ? { ca: cfg.ssl.ca } : {}),
        ...(cfg.ssl.cert ? { cert: cfg.ssl.cert } : {}),
        ...(cfg.ssl.key ? { key: cfg.ssl.key } : {}),
      }
    : undefined;

  const database = databaseOverride?.trim() || cfg.database.trim() || undefined;
  const user = cfg.username || "root";
  const poolKey = hashResourceKey({
    host: target.effectiveHost,
    port: target.effectivePort,
    user,
    password: cfg.password,
    database: database ?? "",
    ssl: cfg.ssl,
  });

  const lease = await mysqlPoolCache.acquire(poolKey, async () => {
    const mysql = await import("mysql2/promise");
    return mysql.createPool({
      host: target.effectiveHost,
      port: target.effectivePort,
      user,
      password: cfg.password,
      ...(database ? { database } : {}),
      connectionLimit: 4,
      idleTimeout: DEFAULT_IDLE_RESOURCE_MS,
      connectTimeout: timeoutMs,
      multipleStatements: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
      ...(ssl ? { ssl } : {}),
    });
  });

  const pool = lease.value;
  let connection: import("mysql2/promise").PoolConnection;
  try {
    connection = await pool.getConnection();
  } catch (error) {
    lease.invalidate();
    lease.release();
    throw error;
  }

  let destroyed = false;
  let aborted = false;
  let abortListener: (() => void) | undefined;
  if (signal) {
    abortListener = () => {
      aborted = true;
      const threadId = connection.threadId;
      if (typeof threadId === "number" && threadId > 0) {
        // 另取连接发送 KILL QUERY，真正终止 MySQL 服务端慢查询
        void pool.query("KILL QUERY ?", [threadId]).catch(() => undefined);
      }
      destroyed = true;
      connection.destroy();
    };
    if (signal.aborted) {
      connection.release();
      lease.release();
      throw new DatabaseServiceError("application_error", "查询已被取消。");
    }
    signal.addEventListener("abort", abortListener, { once: true });
  }
  try {
    return await fn(connection);
  } catch (error) {
    if (aborted || signal?.aborted) {
      throw new DatabaseServiceError("application_error", "查询已被取消。");
    }
    throw error;
  } finally {
    if (signal && abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
    if (!destroyed) {
      connection.release();
    }
    lease.release();
  }
}

export function createMysqlDriver(): DatabaseDriver {
  return {
    engine: "mysql",

    async testConnection(
      target,
      timeoutMs,
    ): Promise<DatabaseConnectionTestResponse> {
      const started = Date.now();
      try {
        const info = await withMysqlConnection(
          target,
          timeoutMs,
          undefined,
          async (conn) => {
            const [rows] = await conn.query(
              "SELECT VERSION() AS version, @@character_set_database AS charset",
            );
            const first = (
              rows as Array<{ version?: string; charset?: string }>
            )[0];
            return {
              serverVersion: first?.version ?? null,
              charset: first?.charset ?? null,
            };
          },
        );
        return {
          ok: true,
          latencyMs: Date.now() - started,
          serverVersion: info.serverVersion,
          detectedMode: "mysql",
          caseSensitive: null,
          charset: info.charset,
          driverUsed: "mysql2",
          message: "MySQL 连接成功",
          guidance: null,
        };
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          serverVersion: null,
          detectedMode: null,
          caseSensitive: null,
          charset: null,
          driverUsed: "mysql2",
          message: sanitizeDatabaseErrorMessage(error),
          guidance: null,
        };
      }
    },

    async inspectSchema(
      target,
      query: DatabaseSchemaOverviewQuery,
      timeoutMs,
    ): Promise<DatabaseSchemaOverviewResponse> {
      return withMysqlConnection(
        target,
        timeoutMs,
        query.database,
        async (conn) => {
          const [dbRows] = await conn.query("SHOW DATABASES");
          const allDbs = (dbRows as Array<Record<string, unknown>>)
            .map((row) => String(Object.values(row)[0] ?? ""))
            .filter(
              (db) =>
                db &&
                ![
                  "information_schema",
                  "performance_schema",
                  "mysql",
                  "sys",
                ].includes(db.toLowerCase()),
            );

          const [curRows] = await conn.query("SELECT DATABASE() AS db");
          const currentDatabase =
            query.schema?.trim() ||
            query.database?.trim() ||
            String(
              (curRows as Array<{ db?: string | null }>)[0]?.db ??
                target.connection.database ??
                allDbs[0] ??
                "",
            );

          const tableParams: unknown[] = [currentDatabase];
          let searchSql = "";
          if (query.search?.trim()) {
            tableParams.push(`%${query.search.trim().toLowerCase()}%`);
            searchSql = " AND LOWER(TABLE_NAME) LIKE ?";
          }
          const [tableRows] = await conn.query(
            `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT
               FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = ?${searchSql}
              ORDER BY TABLE_NAME
              LIMIT 500`,
            tableParams,
          );
          const tables: DatabaseTableSummary[] = (
            tableRows as Array<{
              TABLE_SCHEMA: string;
              TABLE_NAME: string;
              TABLE_TYPE: string;
              TABLE_ROWS: number | string | null;
              TABLE_COMMENT: string | null;
            }>
          ).map((row) => ({
            schema: row.TABLE_SCHEMA,
            name: row.TABLE_NAME,
            kind: row.TABLE_TYPE.toUpperCase().includes("VIEW")
              ? "view"
              : "table",
            estimatedRows:
              row.TABLE_ROWS === null || row.TABLE_ROWS === undefined
                ? null
                : Number(row.TABLE_ROWS),
            comment: row.TABLE_COMMENT || null,
          }));

          return {
            engine: "mysql",
            currentDatabase,
            currentSchema: currentDatabase,
            databases: allDbs,
            schemas: allDbs,
            tables,
          };
        },
      );
    },

    async inspectTableDetail(
      target,
      query: DatabaseTableDetailQuery,
      timeoutMs,
    ): Promise<DatabaseTableDetailResponse> {
      const schema = query.schema?.trim() || target.connection.database.trim();
      return withMysqlConnection(target, timeoutMs, schema, async (conn) => {
        const [colRows] = await conn.query(
          `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
                  COLUMN_KEY, COLUMN_COMMENT, CHARACTER_MAXIMUM_LENGTH
             FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
            ORDER BY ORDINAL_POSITION`,
          [schema, query.table],
        );
        const columns: DatabaseColumnInfo[] = (
          colRows as Array<{
            COLUMN_NAME: string;
            COLUMN_TYPE: string;
            IS_NULLABLE: string;
            COLUMN_DEFAULT: string | null;
            COLUMN_KEY: string;
            COLUMN_COMMENT: string;
            CHARACTER_MAXIMUM_LENGTH: number | null;
          }>
        ).map((row) => ({
          name: row.COLUMN_NAME,
          dataType: row.COLUMN_TYPE,
          nullable: row.IS_NULLABLE === "YES",
          defaultValue: row.COLUMN_DEFAULT,
          isPrimaryKey: row.COLUMN_KEY === "PRI",
          comment: row.COLUMN_COMMENT || null,
          maxLength: row.CHARACTER_MAXIMUM_LENGTH,
        }));

        const [idxRows] = await conn.query(
          `SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, INDEX_TYPE
             FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
            ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
          [schema, query.table],
        );
        const idxMap = new Map<string, DatabaseIndexInfo>();
        for (const row of idxRows as Array<{
          INDEX_NAME: string;
          NON_UNIQUE: number;
          COLUMN_NAME: string;
          INDEX_TYPE: string;
        }>) {
          const existing = idxMap.get(row.INDEX_NAME);
          if (existing) {
            existing.columns.push(row.COLUMN_NAME);
          } else {
            idxMap.set(row.INDEX_NAME, {
              name: row.INDEX_NAME,
              columns: [row.COLUMN_NAME],
              unique: Number(row.NON_UNIQUE) === 0,
              primary: row.INDEX_NAME === "PRIMARY",
              method: row.INDEX_TYPE || null,
            });
          }
        }

        const [fkRows] = await conn.query(
          `SELECT kcu.CONSTRAINT_NAME, kcu.COLUMN_NAME, kcu.REFERENCED_TABLE_SCHEMA,
                  kcu.REFERENCED_TABLE_NAME, kcu.REFERENCED_COLUMN_NAME,
                  rc.DELETE_RULE
             FROM information_schema.KEY_COLUMN_USAGE kcu
             LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
               ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
              AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
            WHERE kcu.TABLE_SCHEMA = ? AND kcu.TABLE_NAME = ?
              AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
            ORDER BY kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION`,
          [schema, query.table],
        );
        const fkMap = new Map<string, DatabaseForeignKeyInfo>();
        for (const row of fkRows as Array<{
          CONSTRAINT_NAME: string;
          COLUMN_NAME: string;
          REFERENCED_TABLE_SCHEMA: string;
          REFERENCED_TABLE_NAME: string;
          REFERENCED_COLUMN_NAME: string;
          DELETE_RULE?: string | null;
        }>) {
          const existing = fkMap.get(row.CONSTRAINT_NAME);
          if (existing) {
            existing.columns.push(row.COLUMN_NAME);
            existing.referencedColumns.push(row.REFERENCED_COLUMN_NAME);
          } else {
            fkMap.set(row.CONSTRAINT_NAME, {
              name: row.CONSTRAINT_NAME,
              columns: [row.COLUMN_NAME],
              referencedSchema: row.REFERENCED_TABLE_SCHEMA,
              referencedTable: row.REFERENCED_TABLE_NAME,
              referencedColumns: [row.REFERENCED_COLUMN_NAME],
              onDelete: row.DELETE_RULE ?? null,
            });
          }
        }

        const [tblRows] = await conn.query(
          `SELECT TABLE_COMMENT
             FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
            LIMIT 1`,
          [schema, query.table],
        );
        const tableComment =
          String(
            (tblRows as Array<{ TABLE_COMMENT?: string | null }>)[0]
              ?.TABLE_COMMENT ?? "",
          ) || null;

        let ddl: string | null = null;
        try {
          const [ddlRows] = await conn.query(
            `SHOW CREATE TABLE ${qualifyTable("mysql", schema, query.table)}`,
          );
          const first = (ddlRows as Array<Record<string, unknown>>)[0];
          if (first) {
            ddl =
              String(first["Create Table"] ?? first["Create View"] ?? "") ||
              null;
          }
        } catch {
          ddl = null;
        }

        return {
          schema,
          table: query.table,
          tableComment,
          columns,
          indexes: [...idxMap.values()],
          foreignKeys: [...fkMap.values()],
          ddl,
        };
      });
    },

    async listObjects(
      target,
      query: DatabaseObjectsQuery,
      timeoutMs,
    ): Promise<DatabaseObjectSummary[]> {
      const { kind } = query;
      if (kind === "sequence" || kind === "data_type") {
        return [];
      }
      const schema = query.schema?.trim() || target.connection.database.trim();
      return withMysqlConnection(target, timeoutMs, schema, async (conn) => {
        switch (kind) {
          case "index": {
            const [rows] = await conn.query(
              `SELECT DISTINCT INDEX_NAME, TABLE_NAME, NON_UNIQUE, INDEX_TYPE
                 FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = ?
                ORDER BY INDEX_NAME
                LIMIT 500`,
              [schema],
            );
            return (
              rows as Array<{
                INDEX_NAME: string;
                TABLE_NAME: string;
                NON_UNIQUE: number;
                INDEX_TYPE: string | null;
              }>
            ).map((row) => ({
              kind: "index",
              schema,
              name: row.INDEX_NAME,
              tableName: row.TABLE_NAME,
              detail:
                [
                  Number(row.NON_UNIQUE) === 0 ? "UNIQUE" : null,
                  row.INDEX_TYPE || null,
                ]
                  .filter(Boolean)
                  .join(" ") || null,
            }));
          }
          case "procedure":
          case "function": {
            const routineType =
              query.kind === "procedure" ? "PROCEDURE" : "FUNCTION";
            const [rows] = await conn.query(
              `SELECT ROUTINE_NAME, DTD_IDENTIFIER
                 FROM information_schema.ROUTINES
                WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = ?
                ORDER BY ROUTINE_NAME
                LIMIT 500`,
              [schema, routineType],
            );
            return (
              rows as Array<{
                ROUTINE_NAME: string;
                DTD_IDENTIFIER: string | null;
              }>
            ).map((row) => ({
              kind: query.kind,
              schema,
              name: row.ROUTINE_NAME,
              tableName: null,
              detail: row.DTD_IDENTIFIER || null,
            }));
          }
          case "trigger": {
            const [rows] = await conn.query(
              `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION
                 FROM information_schema.TRIGGERS
                WHERE TRIGGER_SCHEMA = ?
                ORDER BY TRIGGER_NAME
                LIMIT 500`,
              [schema],
            );
            return (
              rows as Array<{
                TRIGGER_NAME: string;
                EVENT_OBJECT_TABLE: string;
                ACTION_TIMING: string;
                EVENT_MANIPULATION: string;
              }>
            ).map((row) => ({
              kind: "trigger",
              schema,
              name: row.TRIGGER_NAME,
              tableName: row.EVENT_OBJECT_TABLE,
              detail: `${row.ACTION_TIMING} ${row.EVENT_MANIPULATION}`,
            }));
          }
          case "tablespace": {
            try {
              const [rows] = await conn.query(
                `SELECT TABLESPACE_NAME, ENGINE
                   FROM information_schema.TABLESPACES
                  ORDER BY TABLESPACE_NAME
                  LIMIT 200`,
              );
              return (
                rows as Array<{
                  TABLESPACE_NAME: string;
                  ENGINE: string | null;
                }>
              ).map((row) => ({
                kind: "tablespace",
                schema: null,
                name: row.TABLESPACE_NAME,
                tableName: null,
                detail: row.ENGINE || null,
              }));
            } catch {
              return [];
            }
          }
        }
      });
    },

    async getObjectDefinition(
      target,
      query: DatabaseObjectDefinitionQuery,
      timeoutMs,
    ): Promise<DatabaseObjectDefinitionResponse> {
      const schema = query.schema?.trim() || target.connection.database.trim();
      const base = {
        kind: query.kind,
        schema,
        name: query.name,
        tableName: query.tableName?.trim() || null,
      };
      if (query.kind === "sequence" || query.kind === "data_type") {
        return {
          ...base,
          language: null,
          definition: null,
          note: "MySQL 不支持该对象类型。",
        };
      }
      return withMysqlConnection(target, timeoutMs, schema, async (conn) => {
        switch (query.kind) {
          case "index": {
            const [rows] = await conn.query(
              `SELECT INDEX_NAME, TABLE_NAME, NON_UNIQUE, INDEX_TYPE,
                      SEQ_IN_INDEX, COLUMN_NAME, SUB_PART, EXPRESSION
                 FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = ? AND INDEX_NAME = ?
                  AND (? IS NULL OR TABLE_NAME = ?)
                ORDER BY TABLE_NAME, SEQ_IN_INDEX`,
              [schema, query.name, base.tableName, base.tableName],
            );
            const stats = rows as Array<{
              INDEX_NAME: string;
              TABLE_NAME: string;
              NON_UNIQUE: number;
              INDEX_TYPE: string | null;
              SEQ_IN_INDEX: number;
              COLUMN_NAME: string | null;
              SUB_PART: number | null;
              EXPRESSION: string | null;
            }>;
            const first = stats[0];
            if (!first) {
              return {
                ...base,
                language: null,
                definition: null,
                note: "未找到该索引。",
              };
            }
            const tableName = base.tableName ?? first.TABLE_NAME;
            const columns = stats
              .filter((row) => row.TABLE_NAME === tableName)
              .map((row) => {
                const target = row.EXPRESSION
                  ? `(${row.EXPRESSION})`
                  : `\`${row.COLUMN_NAME ?? ""}\``;
                return `${target}${row.SUB_PART ? `(${row.SUB_PART})` : ""}`;
              });
            const indexType = (first.INDEX_TYPE ?? "").toUpperCase();
            const kindPrefix =
              indexType === "FULLTEXT"
                ? "FULLTEXT "
                : indexType === "SPATIAL"
                  ? "SPATIAL "
                  : "";
            const unique =
              !kindPrefix && Number(first.NON_UNIQUE) === 0 ? "UNIQUE " : "";
            const using = ["BTREE", "HASH"].includes(indexType)
              ? ` USING ${indexType}`
              : "";
            return {
              ...base,
              tableName,
              language: "sql",
              definition: `CREATE ${kindPrefix}${unique}INDEX \`${query.name}\` ON \`${schema}\`.\`${tableName}\` (${columns.join(", ")})${using};`,
              note: null,
            };
          }
          case "procedure":
          case "function": {
            const routineType =
              query.kind === "procedure" ? "PROCEDURE" : "FUNCTION";
            const [rows] = await conn.query(`SHOW CREATE ${routineType} ??`, [
              query.name,
            ]);
            const row = (rows as Array<Record<string, unknown>>)[0];
            const definition =
              (row?.[
                query.kind === "procedure"
                  ? "Create Procedure"
                  : "Create Function"
              ] as string | undefined) ?? null;
            return {
              ...base,
              language: definition ? "sql" : null,
              definition,
              note: definition
                ? null
                : `未找到该${query.kind === "procedure" ? "存储过程" : "函数"}。`,
            };
          }
          case "trigger": {
            const [rows] = await conn.query("SHOW CREATE TRIGGER ??", [
              query.name,
            ]);
            const row = (rows as Array<Record<string, unknown>>)[0];
            const definition =
              (row?.["SQL Original Statement"] as string | undefined) ??
              (row?.["Create Trigger"] as string | undefined) ??
              null;
            return {
              ...base,
              language: definition ? "sql" : null,
              definition,
              note: definition ? null : "未找到该触发器。",
            };
          }
          default:
            return {
              ...base,
              language: null,
              definition: null,
              note: "MySQL 不支持该对象类型。",
            };
        }
      });
    },

    async readTableData(target, request: DatabaseTableDataRequest, timeoutMs) {
      const schema =
        request.schema?.trim() || target.connection.database.trim();
      const qualified = qualifyTable("mysql", schema, request.table);
      const { whereSql, params } = buildParameterizedWhere(
        "mysql",
        request.filters,
        1,
      );
      const orderSql = request.orderBy?.trim()
        ? `ORDER BY ${quoteIdentifier("mysql", request.orderBy.trim())} ${request.orderDir === "desc" ? "DESC" : "ASC"}`
        : "";
      const offset = (request.page - 1) * request.pageSize;

      return withMysqlConnection(target, timeoutMs, schema, async (conn) => {
        const [countRows] = await conn.query(
          `SELECT COUNT(*) AS cnt FROM ${qualified} ${whereSql}`,
          params,
        );
        const totalCount = Number(
          (countRows as Array<{ cnt?: number | string }>)[0]?.cnt ?? 0,
        );
        const [rowsRaw, fields] = await conn.query(
          `SELECT * FROM ${qualified} ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
          [...params, request.pageSize, offset],
        );
        const columns = Array.isArray(fields)
          ? fields.map((f) => ({
              name: f.name,
              dataType: String(f.type ?? ""),
            }))
          : [];
        const normalized = normalizeRowsWithLimits(
          Array.isArray(rowsRaw) ? (rowsRaw as Record<string, unknown>[]) : [],
          request.pageSize,
          2_000_000,
        );
        return {
          columns,
          rows: normalized.rows,
          totalCount: Number.isFinite(totalCount) ? totalCount : null,
        };
      });
    },

    async executeStatement(
      target,
      input,
    ): Promise<DatabaseDriverExecuteResult> {
      return withMysqlConnection(
        target,
        input.timeoutMs,
        input.database ?? input.schema,
        async (conn) => {
          let dryRunRolledBack = false;
          if (input.enforceReadOnly) {
            await conn.query("START TRANSACTION READ ONLY");
          } else if (input.dryRun) {
            await conn.beginTransaction();
          }

          try {
            const [result, fields] = await conn.query({
              sql: input.sql,
              timeout: input.timeoutMs,
            });
            if (input.dryRun) {
              await conn.rollback();
              dryRunRolledBack = true;
            } else if (input.enforceReadOnly) {
              await conn.commit();
            }

            if (Array.isArray(result)) {
              const columns = Array.isArray(fields)
                ? fields.map((f) => ({
                    name: f.name,
                    dataType: String(f.type ?? ""),
                  }))
                : [];
              const { rows, truncated, truncatedReason } =
                normalizeRowsWithLimits(
                  result as Record<string, unknown>[],
                  input.maxRows,
                  target.connection.policy.maxResultBytes,
                );
              return {
                columns,
                rows,
                affectedRows: null,
                truncated,
                truncatedReason,
                dryRunRolledBack,
              };
            }

            const header = result as { affectedRows?: number };
            return {
              columns: [],
              rows: [],
              affectedRows:
                typeof header.affectedRows === "number"
                  ? header.affectedRows
                  : null,
              truncated: false,
              truncatedReason: null,
              dryRunRolledBack,
            };
          } catch (error) {
            if (input.enforceReadOnly || input.dryRun) {
              await conn.rollback().catch(() => undefined);
            }
            throw error;
          }
        },
        input.signal,
      );
    },

    async applyStagedMutations(
      target,
      request: DatabaseStagedMutationRequest,
      timeoutMs,
    ) {
      const schema =
        request.schema?.trim() || target.connection.database.trim();
      const compiled = compileStagedMutations(
        "mysql",
        schema,
        request.table,
        request.changes,
      );
      const statements = compiled.map((item) => item.previewSql);
      if (request.previewOnly) {
        return { statements, affectedRows: 0 };
      }
      const affectedRows = await withMysqlConnection(
        target,
        timeoutMs,
        schema,
        async (conn) => {
          await conn.beginTransaction();
          try {
            let total = 0;
            for (const item of compiled) {
              const [res] = await conn.query(item.sql, item.params);
              const header = res as { affectedRows?: number };
              total +=
                typeof header.affectedRows === "number"
                  ? header.affectedRows
                  : 0;
            }
            await conn.commit();
            return total;
          } catch (error) {
            await conn.rollback().catch(() => undefined);
            throw error;
          }
        },
      );
      return { statements, affectedRows };
    },
  };
}
