import { createRequire } from "node:module";
import type {
  DatabaseColumnInfo,
  DatabaseConnectionTestResponse,
  DatabaseIndexInfo,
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
import type { DatabaseDriverManager } from "../driver-manager.js";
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
 * 达梦 DM8 驱动适配器（运行时按需外部加载官方 `dmdb`，DEC-27 / DB-3）：
 * - 不在主仓静态依赖 `dmdb`（规避其 npm 包缺 SPDX `license` 字段的分发合规风险）；
 * - 首次连接前从 `<dataDir>/drivers/dameng/`（或用户指定的本地路径）动态加载 `dmdb`；
 * - 建连自动探测 `SF_GET_CASE_SENSITIVE_FLAG()` 获取实例大小写敏感配置，兼容 `ALL_*` 系统视图与
 *   `SET TRANSACTION READ ONLY` 物理只读保护。
 */

interface DmdbConnectionLike {
  execute(
    sql: string,
    bindParams?: unknown[],
    options?: Record<string, unknown>,
  ): Promise<{
    rows?: unknown[];
    metaData?: Array<{ name: string }>;
    rowsAffected?: number;
  }>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
}

interface DmdbModuleLike {
  OUT_FORMAT_OBJECT?: number;
  getConnection(config: Record<string, unknown>): Promise<DmdbConnectionLike>;
}

async function loadDmdbModule(
  driverManager: DatabaseDriverManager,
): Promise<DmdbModuleLike> {
  const resolved = await driverManager.resolveDamengModule();
  if (!resolved) {
    throw new DatabaseServiceError(
      "service_unavailable",
      "尚未安装达梦 DM8 驱动（dmdb）。请打开「数据库工作台 → 驱动管理」点击一键安装（拉取约 850 KB 官方纯 JS 驱动到本机数据目录），或指定本地已下载的 dmdb / JDBC 桥路径。",
    );
  }
  const req = createRequire(import.meta.url);
  return req(resolved) as DmdbModuleLike;
}

async function withDamengConnection<T>(
  driverManager: DatabaseDriverManager,
  target: DatabaseDriverConnectTarget,
  timeoutMs: number,
  fn: (conn: DmdbConnectionLike, dmdb: DmdbModuleLike) => Promise<T>,
): Promise<T> {
  const dmdb = await loadDmdbModule(driverManager);
  const cfg = target.connection;
  const user = encodeURIComponent(cfg.username || "SYSDBA");
  const pass = encodeURIComponent(cfg.password || "");
  const connectString = `dm://${user}:${pass}@${target.effectiveHost}:${target.effectivePort}?autoCommit=false&loginTimeout=${Math.max(1, Math.ceil(timeoutMs / 1000))}`;
  const conn = await dmdb.getConnection({ connectString });
  try {
    return await fn(conn, dmdb);
  } finally {
    await conn.close().catch(() => undefined);
  }
}

function rowsToObjects(
  rawRows: unknown[] | undefined,
  metaData: Array<{ name: string }> | undefined,
): Record<string, unknown>[] {
  if (!Array.isArray(rawRows)) return [];
  return rawRows.map((row) => {
    if (row && typeof row === "object" && !Array.isArray(row)) {
      return row as Record<string, unknown>;
    }
    if (Array.isArray(row) && metaData) {
      const obj: Record<string, unknown> = {};
      metaData.forEach((m, i) => {
        obj[m.name] = row[i];
      });
      return obj;
    }
    return { value: row };
  });
}

export function createDamengDriver(
  driverManager: DatabaseDriverManager,
): DatabaseDriver {
  return {
    engine: "dameng",

    async testConnection(
      target,
      timeoutMs,
    ): Promise<DatabaseConnectionTestResponse> {
      const started = Date.now();
      try {
        const info = await withDamengConnection(
          driverManager,
          target,
          timeoutMs,
          async (conn, dmdb) => {
            const opts = dmdb.OUT_FORMAT_OBJECT
              ? { outFormat: dmdb.OUT_FORMAT_OBJECT }
              : {};
            const verRes = await conn.execute(
              "SELECT ID_CODE() AS VER, SF_GET_CASE_SENSITIVE_FLAG() AS CASE_SENS, UNICODE() AS UNI",
              [],
              opts,
            );
            const first = rowsToObjects(verRes.rows, verRes.metaData)[0] ?? {};
            return {
              serverVersion: String(first.VER ?? "Dameng DM8"),
              caseSensitive: Number(first.CASE_SENS ?? 1) === 1,
              charset: Number(first.UNI ?? 1) === 1 ? "UTF-8" : "GB18030",
            };
          },
        );
        return {
          ok: true,
          latencyMs: Date.now() - started,
          serverVersion: info.serverVersion,
          detectedMode: info.caseSensitive
            ? "case-sensitive"
            : "case-insensitive",
          caseSensitive: info.caseSensitive,
          charset: info.charset,
          driverUsed: "dmdb (external pure JS)",
          message: `达梦 DM8 连接成功（大小写${info.caseSensitive ? "敏感" : "不敏感"}）`,
          guidance: null,
        };
      } catch (error) {
        const message = sanitizeDatabaseErrorMessage(error);
        const notInstalled =
          error instanceof DatabaseServiceError &&
          error.code === "service_unavailable";
        return {
          ok: false,
          latencyMs: Date.now() - started,
          serverVersion: null,
          detectedMode: null,
          caseSensitive: null,
          charset: null,
          driverUsed: "dmdb",
          message,
          guidance: notInstalled
            ? "点击「驱动管理 → 安装达梦驱动」一键拉取官方 dmdb，或在高级设置中切换为「JDBC 桥」并填写 DmJdbcDriver18.jar 路径。"
            : null,
        };
      }
    },

    async inspectSchema(
      target,
      query: DatabaseSchemaOverviewQuery,
      timeoutMs,
    ): Promise<DatabaseSchemaOverviewResponse> {
      return withDamengConnection(
        driverManager,
        target,
        timeoutMs,
        async (conn, dmdb) => {
          const opts = dmdb.OUT_FORMAT_OBJECT
            ? { outFormat: dmdb.OUT_FORMAT_OBJECT }
            : {};
          const curRes = await conn.execute(
            "SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS CUR_SCHEMA FROM DUAL",
            [],
            opts,
          );
          const curRow = rowsToObjects(curRes.rows, curRes.metaData)[0] ?? {};
          const currentSchema =
            query.schema?.trim() ||
            target.connection.options.damengSchema?.trim() ||
            target.connection.schema.trim() ||
            String(curRow.CUR_SCHEMA ?? target.connection.username ?? "SYSDBA");

          const schemaRes = await conn.execute(
            "SELECT DISTINCT OBJECT_NAME AS SCHEMA_NAME FROM ALL_OBJECTS WHERE OBJECT_TYPE = 'SCH' ORDER BY OBJECT_NAME",
            [],
            opts,
          );
          const schemas = rowsToObjects(schemaRes.rows, schemaRes.metaData).map(
            (r) => String(r.SCHEMA_NAME),
          );

          const params: unknown[] = [currentSchema];
          let searchSql = "";
          if (query.search?.trim()) {
            params.push(`%${query.search.trim().toUpperCase()}%`);
            searchSql = " AND UPPER(t.TABLE_NAME) LIKE ?";
          }
          const tableRes = await conn.execute(
            `SELECT t.OWNER, t.TABLE_NAME, 'table' AS KIND, t.NUM_ROWS, c.COMMENTS
               FROM ALL_TABLES t
               LEFT JOIN ALL_TAB_COMMENTS c
                 ON c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME
              WHERE t.OWNER = ?${searchSql}
              ORDER BY t.TABLE_NAME
              LIMIT 500`,
            params,
            opts,
          );
          const tables: DatabaseTableSummary[] = rowsToObjects(
            tableRes.rows,
            tableRes.metaData,
          ).map((row) => ({
            schema: String(row.OWNER),
            name: String(row.TABLE_NAME),
            kind: row.KIND === "view" ? "view" : "table",
            estimatedRows:
              row.NUM_ROWS === null || row.NUM_ROWS === undefined
                ? null
                : Number(row.NUM_ROWS),
            comment: row.COMMENTS ? String(row.COMMENTS) : null,
          }));

          return {
            engine: "dameng",
            currentDatabase: target.connection.database || currentSchema,
            currentSchema,
            databases: [target.connection.database || currentSchema],
            schemas,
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
      const schema =
        query.schema?.trim() ||
        target.connection.options.damengSchema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username ||
        "SYSDBA";
      return withDamengConnection(
        driverManager,
        target,
        timeoutMs,
        async (conn, dmdb) => {
          const opts = dmdb.OUT_FORMAT_OBJECT
            ? { outFormat: dmdb.OUT_FORMAT_OBJECT }
            : {};
          const pkRes = await conn.execute(
            `SELECT cols.COLUMN_NAME
               FROM ALL_CONSTRAINTS cons
               JOIN ALL_CONS_COLUMNS cols
                 ON cons.OWNER = cols.OWNER AND cons.CONSTRAINT_NAME = cols.CONSTRAINT_NAME
              WHERE cons.CONSTRAINT_TYPE = 'P' AND cons.OWNER = ? AND cons.TABLE_NAME = ?`,
            [schema, query.table],
            opts,
          );
          const pkSet = new Set(
            rowsToObjects(pkRes.rows, pkRes.metaData).map((r) =>
              String(r.COLUMN_NAME),
            ),
          );

          const colRes = await conn.execute(
            `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.DATA_LENGTH, c.NULLABLE, c.DATA_DEFAULT, cc.COMMENTS
               FROM ALL_TAB_COLUMNS c
               LEFT JOIN ALL_COL_COMMENTS cc
                 ON cc.OWNER = c.OWNER AND cc.TABLE_NAME = c.TABLE_NAME AND cc.COLUMN_NAME = c.COLUMN_NAME
              WHERE c.OWNER = ? AND c.TABLE_NAME = ?
              ORDER BY c.COLUMN_ID`,
            [schema, query.table],
            opts,
          );
          const columns: DatabaseColumnInfo[] = rowsToObjects(
            colRes.rows,
            colRes.metaData,
          ).map((row) => {
            const name = String(row.COLUMN_NAME);
            const len =
              row.DATA_LENGTH !== null && row.DATA_LENGTH !== undefined
                ? Number(row.DATA_LENGTH)
                : null;
            return {
              name,
              dataType: String(row.DATA_TYPE),
              nullable: String(row.NULLABLE) === "Y",
              defaultValue:
                row.DATA_DEFAULT !== null && row.DATA_DEFAULT !== undefined
                  ? String(row.DATA_DEFAULT)
                  : null,
              isPrimaryKey: pkSet.has(name),
              comment: row.COMMENTS ? String(row.COMMENTS) : null,
              maxLength: len,
            };
          });

          const idxRes = await conn.execute(
            `SELECT i.INDEX_NAME, i.UNIQUENESS, i.INDEX_TYPE, ic.COLUMN_NAME
               FROM ALL_INDEXES i
               JOIN ALL_IND_COLUMNS ic
                 ON i.OWNER = ic.INDEX_OWNER AND i.INDEX_NAME = ic.INDEX_NAME
              WHERE i.TABLE_OWNER = ? AND i.TABLE_NAME = ?
              ORDER BY i.INDEX_NAME, ic.COLUMN_POSITION`,
            [schema, query.table],
            opts,
          );
          const idxMap = new Map<string, DatabaseIndexInfo>();
          for (const row of rowsToObjects(idxRes.rows, idxRes.metaData)) {
            const idxName = String(row.INDEX_NAME);
            const colName = String(row.COLUMN_NAME);
            const existing = idxMap.get(idxName);
            if (existing) existing.columns.push(colName);
            else {
              idxMap.set(idxName, {
                name: idxName,
                columns: [colName],
                unique: String(row.UNIQUENESS) === "UNIQUE",
                primary: false,
                method: row.INDEX_TYPE ? String(row.INDEX_TYPE) : null,
              });
            }
          }

          let tableComment: string | null = null;
          try {
            const cmtRes = await conn.execute(
              "SELECT COMMENTS FROM ALL_TAB_COMMENTS WHERE OWNER = ? AND TABLE_NAME = ?",
              [schema, query.table],
              opts,
            );
            const first = rowsToObjects(cmtRes.rows, cmtRes.metaData)[0];
            tableComment = first?.COMMENTS ? String(first.COMMENTS) : null;
          } catch {
            tableComment = null;
          }

          let ddl: string | null = null;
          try {
            const ddlRes = await conn.execute(
              "SELECT DBMS_METADATA.GET_DDL('TABLE', ?, ?) AS DDL FROM DUAL",
              [query.table, schema],
              opts,
            );
            const first = rowsToObjects(ddlRes.rows, ddlRes.metaData)[0];
            ddl = first?.DDL ? String(first.DDL) : null;
          } catch {
            ddl = null;
          }

          return {
            schema,
            table: query.table,
            tableComment,
            columns,
            indexes: [...idxMap.values()],
            foreignKeys: [],
            ddl,
          };
        },
      );
    },

    async listObjects(
      target,
      query: DatabaseObjectsQuery,
      timeoutMs,
    ): Promise<DatabaseObjectSummary[]> {
      const schema =
        query.schema?.trim() ||
        target.connection.options.damengSchema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username ||
        "SYSDBA";
      return withDamengConnection(
        driverManager,
        target,
        timeoutMs,
        async (conn, dmdb) => {
          const opts = dmdb.OUT_FORMAT_OBJECT
            ? { outFormat: dmdb.OUT_FORMAT_OBJECT }
            : {};
          switch (query.kind) {
            case "index": {
              const res = await conn.execute(
                `SELECT INDEX_NAME, TABLE_NAME, UNIQUENESS, INDEX_TYPE
                   FROM ALL_INDEXES
                  WHERE OWNER = ?
                  ORDER BY INDEX_NAME
                  LIMIT 500`,
                [schema],
                opts,
              );
              return rowsToObjects(res.rows, res.metaData).map((row) => ({
                kind: "index",
                schema,
                name: String(row.INDEX_NAME),
                tableName: row.TABLE_NAME ? String(row.TABLE_NAME) : null,
                detail:
                  [
                    row.UNIQUENESS === "UNIQUE" ? "UNIQUE" : null,
                    row.INDEX_TYPE ? String(row.INDEX_TYPE) : null,
                  ]
                    .filter(Boolean)
                    .join(" ") || null,
              }));
            }
            case "procedure":
            case "function": {
              const objType =
                query.kind === "procedure" ? "PROCEDURE" : "FUNCTION";
              const res = await conn.execute(
                `SELECT OBJECT_NAME, STATUS
                   FROM ALL_OBJECTS
                  WHERE OWNER = ? AND OBJECT_TYPE = ?
                  ORDER BY OBJECT_NAME
                  LIMIT 500`,
                [schema, objType],
                opts,
              );
              return rowsToObjects(res.rows, res.metaData).map((row) => ({
                kind: query.kind,
                schema,
                name: String(row.OBJECT_NAME),
                tableName: null,
                detail: row.STATUS ? String(row.STATUS) : null,
              }));
            }
            case "sequence": {
              const res = await conn.execute(
                `SELECT SEQUENCE_NAME, LAST_NUMBER
                   FROM ALL_SEQUENCES
                  WHERE SEQUENCE_OWNER = ?
                  ORDER BY SEQUENCE_NAME
                  LIMIT 500`,
                [schema],
                opts,
              );
              return rowsToObjects(res.rows, res.metaData).map((row) => ({
                kind: "sequence",
                schema,
                name: String(row.SEQUENCE_NAME),
                tableName: null,
                detail:
                  row.LAST_NUMBER !== null && row.LAST_NUMBER !== undefined
                    ? String(row.LAST_NUMBER)
                    : null,
              }));
            }
            case "trigger": {
              const res = await conn.execute(
                `SELECT TRIGGER_NAME, TABLE_NAME, TRIGGER_TYPE, TRIGGERING_EVENT
                   FROM ALL_TRIGGERS
                  WHERE OWNER = ?
                  ORDER BY TRIGGER_NAME
                  LIMIT 500`,
                [schema],
                opts,
              );
              return rowsToObjects(res.rows, res.metaData).map((row) => ({
                kind: "trigger",
                schema,
                name: String(row.TRIGGER_NAME),
                tableName: row.TABLE_NAME ? String(row.TABLE_NAME) : null,
                detail:
                  [row.TRIGGER_TYPE, row.TRIGGERING_EVENT]
                    .filter(Boolean)
                    .map(String)
                    .join(" ") || null,
              }));
            }
            case "data_type": {
              const res = await conn.execute(
                `SELECT TYPE_NAME, TYPECODE
                   FROM ALL_TYPES
                  WHERE OWNER = ?
                  ORDER BY TYPE_NAME
                  LIMIT 500`,
                [schema],
                opts,
              );
              return rowsToObjects(res.rows, res.metaData).map((row) => ({
                kind: "data_type",
                schema,
                name: String(row.TYPE_NAME),
                tableName: null,
                detail: row.TYPECODE ? String(row.TYPECODE) : null,
              }));
            }
            case "tablespace": {
              try {
                const res = await conn.execute(
                  "SELECT TABLESPACE_NAME, STATUS FROM USER_TABLESPACES ORDER BY TABLESPACE_NAME LIMIT 200",
                  [],
                  opts,
                );
                return rowsToObjects(res.rows, res.metaData).map((row) => ({
                  kind: "tablespace",
                  schema: null,
                  name: String(row.TABLESPACE_NAME),
                  tableName: null,
                  detail: row.STATUS ? String(row.STATUS) : null,
                }));
              } catch {
                return [];
              }
            }
          }
        },
      );
    },

    async readTableData(target, request: DatabaseTableDataRequest, timeoutMs) {
      const schema =
        request.schema?.trim() ||
        target.connection.options.damengSchema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username ||
        "SYSDBA";
      const qualified = qualifyTable("dameng", schema, request.table);
      const { whereSql, params } = buildParameterizedWhere(
        "dameng",
        request.filters,
        1,
      );
      const orderSql = request.orderBy?.trim()
        ? `ORDER BY ${quoteIdentifier("dameng", request.orderBy.trim())} ${request.orderDir === "desc" ? "DESC" : "ASC"}`
        : "";
      const offset = (request.page - 1) * request.pageSize;

      return withDamengConnection(
        driverManager,
        target,
        timeoutMs,
        async (conn, dmdb) => {
          const opts = dmdb.OUT_FORMAT_OBJECT
            ? { outFormat: dmdb.OUT_FORMAT_OBJECT }
            : {};
          const countRes = await conn.execute(
            `SELECT COUNT(*) AS CNT FROM ${qualified} ${whereSql}`,
            params,
            opts,
          );
          const countObj = rowsToObjects(countRes.rows, countRes.metaData)[0];
          const totalCount = Number(countObj?.CNT ?? 0);

          const dataRes = await conn.execute(
            `SELECT * FROM ${qualified} ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
            [...params, request.pageSize, offset],
            opts,
          );
          const columns = (dataRes.metaData ?? []).map((m) => ({
            name: m.name,
            dataType: null,
          }));
          const rawRows = rowsToObjects(dataRes.rows, dataRes.metaData);
          const normalized = normalizeRowsWithLimits(
            rawRows,
            request.pageSize,
            2_000_000,
          );
          return {
            columns,
            rows: normalized.rows,
            totalCount: Number.isFinite(totalCount) ? totalCount : null,
          };
        },
      );
    },

    async executeStatement(
      target,
      input,
    ): Promise<DatabaseDriverExecuteResult> {
      return withDamengConnection(
        driverManager,
        target,
        input.timeoutMs,
        async (conn, dmdb) => {
          if (input.schema?.trim()) {
            await conn.execute(
              `SET SCHEMA ${quoteIdentifier("dameng", input.schema.trim())}`,
            );
          }
          let dryRunRolledBack = false;
          if (input.enforceReadOnly) {
            await conn.execute("SET TRANSACTION READ ONLY");
          }
          const opts = dmdb.OUT_FORMAT_OBJECT
            ? { outFormat: dmdb.OUT_FORMAT_OBJECT }
            : {};
          try {
            const res = await conn.execute(
              input.sql.replace(/;\s*$/u, ""),
              [],
              opts,
            );
            if (input.dryRun) {
              await conn.rollback();
              dryRunRolledBack = true;
            } else if (!input.enforceReadOnly) {
              await conn.commit();
            } else {
              await conn.rollback().catch(() => undefined);
            }
            const columns = (res.metaData ?? []).map((m) => ({
              name: m.name,
              dataType: null,
            }));
            const rawRows = rowsToObjects(res.rows, res.metaData);
            const { rows, truncated, truncatedReason } =
              normalizeRowsWithLimits(
                rawRows,
                input.maxRows,
                target.connection.policy.maxResultBytes,
              );
            return {
              columns,
              rows,
              affectedRows:
                typeof res.rowsAffected === "number" ? res.rowsAffected : null,
              truncated,
              truncatedReason,
              dryRunRolledBack,
            };
          } catch (error) {
            await conn.rollback().catch(() => undefined);
            throw error;
          }
        },
      );
    },

    async applyStagedMutations(
      target,
      request: DatabaseStagedMutationRequest,
      timeoutMs,
    ) {
      const schema =
        request.schema?.trim() ||
        target.connection.options.damengSchema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username ||
        "SYSDBA";
      const compiled = compileStagedMutations(
        "dameng",
        schema,
        request.table,
        request.changes,
      );
      const statements = compiled.map((item) => item.previewSql);
      if (request.previewOnly) {
        return { statements, affectedRows: 0 };
      }
      const affectedRows = await withDamengConnection(
        driverManager,
        target,
        timeoutMs,
        async (conn) => {
          let total = 0;
          try {
            for (const item of compiled) {
              const res = await conn.execute(item.sql, item.params);
              total +=
                typeof res.rowsAffected === "number" ? res.rowsAffected : 0;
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
