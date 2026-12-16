import type {
  DatabaseColumnInfo,
  DatabaseConnectionTestResponse,
  DatabaseForeignKeyInfo,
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
 * Oracle 驱动适配器（`oracledb` 26.x Thin Mode，Apache-2.0 OR UPL-1.0）：
 * - 默认 Thin Mode 100% 纯 JS，免装 Oracle Instant Client（支持 Oracle 12.1–23ai）；
 * - 若连接配置了 `oracleThickLibDir`（用于 Oracle 11g 等旧版），自动按需初始化 Thick Mode；
 * - 物理只读使用 `SET TRANSACTION READ ONLY`，Dry-Run 在 `autoCommit: false` 下执行后强制 `rollback()`。
 */

let thickInitialized = false;

function buildOracleConnectString(target: DatabaseDriverConnectTarget): string {
  const conn = target.connection;
  const sid = conn.options.oracleSid?.trim();
  const serviceName =
    conn.options.oracleServiceName?.trim() ||
    conn.database.trim() ||
    "FREEPDB1";
  if (sid) {
    return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${target.effectiveHost})(PORT=${target.effectivePort}))(CONNECT_DATA=(SID=${sid})))`;
  }
  return `${target.effectiveHost}:${target.effectivePort}/${serviceName}`;
}

async function withOracleConnection<T>(
  target: DatabaseDriverConnectTarget,
  timeoutMs: number,
  fn: (
    conn: import("oracledb").OracleConnection,
    oracledb: import("oracledb").OracleDbModule,
  ) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const mod = await import("oracledb");
  const oracledb = (mod.default ?? mod) as import("oracledb").OracleDbModule;
  const cfg = target.connection;

  if (cfg.options.oracleThickLibDir?.trim() && !thickInitialized) {
    oracledb.initOracleClient({ libDir: cfg.options.oracleThickLibDir.trim() });
    thickInitialized = true;
  }

  const connection = await oracledb.getConnection({
    user: cfg.username || "system",
    password: cfg.password,
    connectString: buildOracleConnectString(target),
    connectTimeout: Math.max(1, Math.ceil(timeoutMs / 1000)),
  });
  connection.callTimeout = timeoutMs;

  let abortListener: (() => void) | undefined;
  if (signal) {
    abortListener = () => {
      void connection.breakExecution().catch(() => undefined);
    };
    if (signal.aborted) {
      await connection.close().catch(() => undefined);
      throw new DatabaseServiceError("application_error", "查询已被取消。");
    }
    signal.addEventListener("abort", abortListener, { once: true });
  }

  try {
    return await fn(connection, oracledb);
  } finally {
    if (signal && abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
    await connection.close().catch(() => undefined);
  }
}

export function createOracleDriver(): DatabaseDriver {
  return {
    engine: "oracle",

    async testConnection(
      target,
      timeoutMs,
    ): Promise<DatabaseConnectionTestResponse> {
      const started = Date.now();
      try {
        const info = await withOracleConnection(
          target,
          timeoutMs,
          async (conn, oracledb) => {
            const res = await conn.execute<Record<string, unknown>>(
              "SELECT BANNER FROM V$VERSION WHERE ROWNUM = 1",
              [],
              { outFormat: oracledb.OUT_FORMAT_OBJECT },
            );
            const banner = String(
              res.rows?.[0]?.BANNER ??
                conn.oracleServerVersionString ??
                "Oracle",
            );
            const charsetRes = await conn.execute<Record<string, unknown>>(
              "SELECT VALUE FROM NLS_DATABASE_PARAMETERS WHERE PARAMETER = 'NLS_CHARACTERSET'",
              [],
              { outFormat: oracledb.OUT_FORMAT_OBJECT },
            );
            const charset = charsetRes.rows?.[0]?.VALUE
              ? String(charsetRes.rows[0].VALUE)
              : null;
            return { banner, charset, thin: oracledb.thin };
          },
        );
        return {
          ok: true,
          latencyMs: Date.now() - started,
          serverVersion: info.banner,
          detectedMode: info.thin ? "thin" : "thick",
          caseSensitive: true,
          charset: info.charset,
          driverUsed: info.thin
            ? "oracledb (Thin Pure JS)"
            : "oracledb (Thick)",
          message: "Oracle 连接成功",
          guidance: null,
        };
      } catch (error) {
        const message = sanitizeDatabaseErrorMessage(error);
        const guidance = /NJS-138|11\.2|not supported in Thin mode/iu.test(
          message,
        )
          ? "当前 Oracle 版本或认证方式超出 Thin Mode 支持范围（常见于 Oracle 11g），可在连接高级设置中填写本机 Oracle Instant Client 目录切换 Thick Mode，或改用可选 JDBC 桥。"
          : null;
        return {
          ok: false,
          latencyMs: Date.now() - started,
          serverVersion: null,
          detectedMode: null,
          caseSensitive: null,
          charset: null,
          driverUsed: "oracledb",
          message,
          guidance,
        };
      }
    },

    async inspectSchema(
      target,
      query: DatabaseSchemaOverviewQuery,
      timeoutMs,
    ): Promise<DatabaseSchemaOverviewResponse> {
      return withOracleConnection(target, timeoutMs, async (conn, oracledb) => {
        const opts = { outFormat: oracledb.OUT_FORMAT_OBJECT };
        const curRes = await conn.execute<Record<string, unknown>>(
          "SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS CURRENT_SCHEMA, SYS_CONTEXT('USERENV', 'DB_NAME') AS DB_NAME FROM DUAL",
          [],
          opts,
        );
        const currentDb = String(
          curRes.rows?.[0]?.DB_NAME ??
            target.connection.options.oracleServiceName ??
            target.connection.database ??
            "ORCL",
        );
        const currentSchema =
          query.schema?.trim().toUpperCase() ||
          target.connection.schema.trim().toUpperCase() ||
          String(
            curRes.rows?.[0]?.CURRENT_SCHEMA ??
              target.connection.username.toUpperCase(),
          );

        const ownerRes = await conn.execute<Record<string, unknown>>(
          "SELECT USERNAME FROM ALL_USERS ORDER BY USERNAME",
          [],
          opts,
        );
        const schemas = (ownerRes.rows ?? []).map((r) => String(r.USERNAME));

        const binds: Record<string, unknown> = { owner: currentSchema };
        let searchClause = "";
        if (query.search?.trim()) {
          binds.q = `%${query.search.trim().toUpperCase()}%`;
          searchClause = " AND UPPER(t.TABLE_NAME) LIKE :q";
        }

        const tableRes = await conn.execute<Record<string, unknown>>(
          `SELECT t.OWNER, t.TABLE_NAME, 'table' AS KIND, t.NUM_ROWS, c.COMMENTS
               FROM ALL_TABLES t
               LEFT JOIN ALL_TAB_COMMENTS c
                 ON c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME
              WHERE t.OWNER = :owner${searchClause}
             UNION ALL
             SELECT v.OWNER, v.VIEW_NAME AS TABLE_NAME, 'view' AS KIND, NULL AS NUM_ROWS, c.COMMENTS
               FROM ALL_VIEWS v
               LEFT JOIN ALL_TAB_COMMENTS c
                 ON c.OWNER = v.OWNER AND c.TABLE_NAME = v.VIEW_NAME
              WHERE v.OWNER = :owner${searchClause.replace(/t\.TABLE_NAME/gu, "v.VIEW_NAME")}
              ORDER BY TABLE_NAME
              FETCH FIRST 500 ROWS ONLY`,
          binds,
          opts,
        );

        const tables: DatabaseTableSummary[] = (tableRes.rows ?? []).map(
          (row) => ({
            schema: String(row.OWNER),
            name: String(row.TABLE_NAME),
            kind: row.KIND === "view" ? "view" : "table",
            estimatedRows:
              row.NUM_ROWS === null || row.NUM_ROWS === undefined
                ? null
                : Number(row.NUM_ROWS),
            comment: row.COMMENTS ? String(row.COMMENTS) : null,
          }),
        );

        return {
          engine: "oracle",
          currentDatabase: currentDb,
          currentSchema,
          databases: [currentDb],
          schemas,
          tables,
        };
      });
    },

    async inspectTableDetail(
      target,
      query: DatabaseTableDetailQuery,
      timeoutMs,
    ): Promise<DatabaseTableDetailResponse> {
      const schema = (
        query.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username
      ).toUpperCase();
      return withOracleConnection(target, timeoutMs, async (conn, oracledb) => {
        const opts = { outFormat: oracledb.OUT_FORMAT_OBJECT };
        const pkRes = await conn.execute<Record<string, unknown>>(
          `SELECT cols.COLUMN_NAME
               FROM ALL_CONSTRAINTS cons
               JOIN ALL_CONS_COLUMNS cols
                 ON cons.OWNER = cols.OWNER AND cons.CONSTRAINT_NAME = cols.CONSTRAINT_NAME
              WHERE cons.CONSTRAINT_TYPE = 'P'
                AND cons.OWNER = :owner
                AND cons.TABLE_NAME = :tbl`,
          { owner: schema, tbl: query.table },
          opts,
        );
        const pkSet = new Set(
          (pkRes.rows ?? []).map((r) => String(r.COLUMN_NAME)),
        );

        const colRes = await conn.execute<Record<string, unknown>>(
          `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.DATA_LENGTH, c.DATA_PRECISION, c.DATA_SCALE,
                    c.NULLABLE, c.DATA_DEFAULT, cc.COMMENTS
               FROM ALL_TAB_COLUMNS c
               LEFT JOIN ALL_COL_COMMENTS cc
                 ON cc.OWNER = c.OWNER AND cc.TABLE_NAME = c.TABLE_NAME AND cc.COLUMN_NAME = c.COLUMN_NAME
              WHERE c.OWNER = :owner AND c.TABLE_NAME = :tbl
              ORDER BY c.COLUMN_ID`,
          { owner: schema, tbl: query.table },
          opts,
        );
        const columns: DatabaseColumnInfo[] = (colRes.rows ?? []).map((row) => {
          const name = String(row.COLUMN_NAME);
          const baseType = String(row.DATA_TYPE);
          const len =
            row.DATA_LENGTH !== null && row.DATA_LENGTH !== undefined
              ? Number(row.DATA_LENGTH)
              : null;
          return {
            name,
            dataType:
              len && /CHAR/iu.test(baseType) ? `${baseType}(${len})` : baseType,
            nullable: String(row.NULLABLE) === "Y",
            defaultValue:
              row.DATA_DEFAULT !== null && row.DATA_DEFAULT !== undefined
                ? String(row.DATA_DEFAULT).trim()
                : null,
            isPrimaryKey: pkSet.has(name),
            comment: row.COMMENTS ? String(row.COMMENTS) : null,
            maxLength: len,
          };
        });

        const idxRes = await conn.execute<Record<string, unknown>>(
          `SELECT i.INDEX_NAME, i.UNIQUENESS, i.INDEX_TYPE, ic.COLUMN_NAME
               FROM ALL_INDEXES i
               JOIN ALL_IND_COLUMNS ic
                 ON i.OWNER = ic.INDEX_OWNER AND i.INDEX_NAME = ic.INDEX_NAME
              WHERE i.TABLE_OWNER = :owner AND i.TABLE_NAME = :tbl
              ORDER BY i.INDEX_NAME, ic.COLUMN_POSITION`,
          { owner: schema, tbl: query.table },
          opts,
        );
        const idxMap = new Map<string, DatabaseIndexInfo>();
        for (const row of idxRes.rows ?? []) {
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
          const cmtRes = await conn.execute<Record<string, unknown>>(
            "SELECT COMMENTS FROM ALL_TAB_COMMENTS WHERE OWNER = :owner AND TABLE_NAME = :tbl",
            { owner: schema, tbl: query.table },
            opts,
          );
          tableComment = cmtRes.rows?.[0]?.COMMENTS
            ? String(cmtRes.rows[0].COMMENTS)
            : null;
        } catch {
          tableComment = null;
        }

        const foreignKeys: DatabaseForeignKeyInfo[] = [];
        let ddl: string | null = null;
        try {
          const ddlRes = await conn.execute<Record<string, unknown>>(
            "SELECT DBMS_METADATA.GET_DDL('TABLE', :tbl, :owner) AS DDL FROM DUAL",
            { tbl: query.table, owner: schema },
            {
              ...opts,
              fetchInfo: { DDL: { type: oracledb.STRING } },
            },
          );
          ddl = ddlRes.rows?.[0]?.DDL ? String(ddlRes.rows[0].DDL) : null;
        } catch {
          ddl = null;
        }

        return {
          schema,
          table: query.table,
          tableComment,
          columns,
          indexes: [...idxMap.values()],
          foreignKeys,
          ddl,
        };
      });
    },

    async listObjects(
      target,
      query: DatabaseObjectsQuery,
      timeoutMs,
    ): Promise<DatabaseObjectSummary[]> {
      const schema = (
        query.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username
      ).toUpperCase();
      return withOracleConnection(target, timeoutMs, async (conn, oracledb) => {
        const opts = { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows: 500 };
        switch (query.kind) {
          case "index": {
            const res = await conn.execute<Record<string, unknown>>(
              `SELECT INDEX_NAME, TABLE_NAME, UNIQUENESS, INDEX_TYPE
                 FROM ALL_INDEXES
                WHERE OWNER = :owner
                ORDER BY INDEX_NAME`,
              { owner: schema },
              opts,
            );
            return (res.rows ?? []).map((row) => ({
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
            const res = await conn.execute<Record<string, unknown>>(
              `SELECT OBJECT_NAME, STATUS
                 FROM ALL_OBJECTS
                WHERE OWNER = :owner AND OBJECT_TYPE = :objType
                ORDER BY OBJECT_NAME`,
              { owner: schema, objType },
              opts,
            );
            return (res.rows ?? []).map((row) => ({
              kind: query.kind,
              schema,
              name: String(row.OBJECT_NAME),
              tableName: null,
              detail: row.STATUS ? String(row.STATUS) : null,
            }));
          }
          case "sequence": {
            const res = await conn.execute<Record<string, unknown>>(
              `SELECT SEQUENCE_NAME, LAST_NUMBER
                 FROM ALL_SEQUENCES
                WHERE SEQUENCE_OWNER = :owner
                ORDER BY SEQUENCE_NAME`,
              { owner: schema },
              opts,
            );
            return (res.rows ?? []).map((row) => ({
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
            const res = await conn.execute<Record<string, unknown>>(
              `SELECT TRIGGER_NAME, TABLE_NAME, TRIGGER_TYPE, TRIGGERING_EVENT
                 FROM ALL_TRIGGERS
                WHERE OWNER = :owner
                ORDER BY TRIGGER_NAME`,
              { owner: schema },
              opts,
            );
            return (res.rows ?? []).map((row) => ({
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
            const res = await conn.execute<Record<string, unknown>>(
              `SELECT TYPE_NAME, TYPECODE
                 FROM ALL_TYPES
                WHERE OWNER = :owner
                ORDER BY TYPE_NAME`,
              { owner: schema },
              opts,
            );
            return (res.rows ?? []).map((row) => ({
              kind: "data_type",
              schema,
              name: String(row.TYPE_NAME),
              tableName: null,
              detail: row.TYPECODE ? String(row.TYPECODE) : null,
            }));
          }
          case "tablespace": {
            try {
              const res = await conn.execute<Record<string, unknown>>(
                "SELECT TABLESPACE_NAME, STATUS FROM USER_TABLESPACES ORDER BY TABLESPACE_NAME",
                {},
                opts,
              );
              return (res.rows ?? []).map((row) => ({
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
      });
    },

    async readTableData(target, request: DatabaseTableDataRequest, timeoutMs) {
      const schema = (
        request.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username
      ).toUpperCase();
      const qualified = qualifyTable("oracle", schema, request.table);
      const { whereSql, params } = buildParameterizedWhere(
        "oracle",
        request.filters,
        1,
      );
      const binds: Record<string, unknown> = {};
      params.forEach((val, idx) => {
        binds[`p${idx + 1}`] = val;
      });
      const orderSql = request.orderBy?.trim()
        ? `ORDER BY ${quoteIdentifier("oracle", request.orderBy.trim())} ${request.orderDir === "desc" ? "DESC" : "ASC"}`
        : "";
      const offset = (request.page - 1) * request.pageSize;

      return withOracleConnection(target, timeoutMs, async (conn, oracledb) => {
        const countRes = await conn.execute<Record<string, unknown>>(
          `SELECT COUNT(*) AS CNT FROM ${qualified} ${whereSql}`,
          binds,
          { outFormat: oracledb.OUT_FORMAT_OBJECT },
        );
        const totalCount = Number(countRes.rows?.[0]?.CNT ?? 0);
        const dataRes = await conn.execute<Record<string, unknown>>(
          `SELECT * FROM ${qualified} ${whereSql} ${orderSql} OFFSET :off ROWS FETCH NEXT :lim ROWS ONLY`,
          { ...binds, off: offset, lim: request.pageSize },
          { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows: request.pageSize },
        );
        const columns = (dataRes.metaData ?? []).map((meta) => ({
          name: meta.name,
          dataType: meta.dbTypeName ?? null,
        }));
        const normalized = normalizeRowsWithLimits(
          (dataRes.rows ?? []) as Record<string, unknown>[],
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
      return withOracleConnection(
        target,
        input.timeoutMs,
        async (conn, oracledb) => {
          if (input.schema?.trim()) {
            await conn.execute(
              `ALTER SESSION SET CURRENT_SCHEMA = ${quoteIdentifier("oracle", input.schema.trim().toUpperCase())}`,
            );
          }

          let dryRunRolledBack = false;
          if (input.enforceReadOnly) {
            await conn.execute("SET TRANSACTION READ ONLY");
          }

          const cleanSql = input.sql.replace(/;\s*$/u, "");
          try {
            const res = await conn.execute<Record<string, unknown>>(
              cleanSql,
              [],
              {
                outFormat: oracledb.OUT_FORMAT_OBJECT,
                autoCommit: false,
                maxRows: input.maxRows + 1,
              },
            );

            if (input.dryRun) {
              await conn.rollback();
              dryRunRolledBack = true;
            } else if (!input.enforceReadOnly) {
              await conn.commit();
            } else {
              await conn.rollback().catch(() => undefined);
            }

            const columns = (res.metaData ?? []).map((meta) => ({
              name: meta.name,
              dataType: meta.dbTypeName ?? null,
            }));
            const rawRows = (res.rows ?? []) as Record<string, unknown>[];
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
        input.signal,
      );
    },

    async applyStagedMutations(
      target,
      request: DatabaseStagedMutationRequest,
      timeoutMs,
    ) {
      const schema = (
        request.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username
      ).toUpperCase();
      const compiled = compileStagedMutations(
        "oracle",
        schema,
        request.table,
        request.changes,
      );
      const statements = compiled.map((item) => item.previewSql);
      if (request.previewOnly) {
        return { statements, affectedRows: 0 };
      }
      const affectedRows = await withOracleConnection(
        target,
        timeoutMs,
        async (conn) => {
          let total = 0;
          try {
            for (const item of compiled) {
              const binds: Record<string, unknown> = {};
              item.params.forEach((v, idx) => {
                binds[`p${idx + 1}`] = v;
              });
              const res = await conn.execute(item.sql, binds, {
                autoCommit: false,
              });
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
