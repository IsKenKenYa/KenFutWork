import type {
  DatabaseColumnInfo,
  DatabaseConnectionTestResponse,
  DatabaseEngine,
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
 * PostgreSQL & 人大金仓（KingbaseES V8/V9）共享驱动适配器：
 * - 复用仓库已有 `pg`（MIT，动态 `import("pg")`）；
 * - 人大金仓建连后自动探测 `SHOW database_mode`（区分 `pg` / `oracle` / `mysql` 兼容模式），
 *   系统目录查询优先兼容 `pg_catalog` / `sys_catalog`；
 * - 若金仓服务端开启国密 `scram-sm3` 握手导致 `pg` 认证不兼容，返回明确中文排障引导
 *   （支持调整 `sys_hba.conf` 或切换至按需外部驱动 / JDBC 桥）。
 */

type PgQueryableClient = import("pg").PoolClient | import("pg").Client;

const pgPoolCache = createIdleResourceCache<import("pg").Pool>({
  idleMs: DEFAULT_IDLE_RESOURCE_MS,
  onDispose: (pool) => pool.end(),
});

export async function disposePgPools(): Promise<void> {
  await pgPoolCache.disposeAll();
}

async function withPgClient<T>(
  target: DatabaseDriverConnectTarget,
  timeoutMs: number,
  databaseOverride: string | undefined,
  fn: (client: PgQueryableClient) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw new DatabaseServiceError("application_error", "查询已被取消。");
  }
  const conn = target.connection;
  const database =
    databaseOverride?.trim() ||
    conn.database.trim() ||
    (conn.engine === "kingbase" ? "test" : "postgres");
  const user =
    conn.username || (conn.engine === "kingbase" ? "system" : "postgres");
  const ssl = conn.ssl.enabled
    ? {
        rejectUnauthorized: conn.ssl.rejectUnauthorized,
        ...(conn.ssl.ca ? { ca: conn.ssl.ca } : {}),
        ...(conn.ssl.cert ? { cert: conn.ssl.cert } : {}),
        ...(conn.ssl.key ? { key: conn.ssl.key } : {}),
      }
    : undefined;

  const poolKey = hashResourceKey({
    engine: conn.engine,
    host: target.effectiveHost,
    port: target.effectivePort,
    database,
    user,
    password: conn.password,
    ssl: conn.ssl,
  });

  const lease = await pgPoolCache.acquire(poolKey, async (invalidate) => {
    const pgMod = await import("pg");
    const Pool = pgMod.Pool ?? pgMod.default?.Pool;
    const pool = new Pool({
      host: target.effectiveHost,
      port: target.effectivePort,
      database,
      user,
      password: conn.password,
      max: 4,
      idleTimeoutMillis: DEFAULT_IDLE_RESOURCE_MS,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
      statement_timeout: timeoutMs,
      ...(ssl ? { ssl } : {}),
    });
    pool.on("error", () => {
      invalidate();
    });
    return pool;
  });

  const pool = lease.value;
  let client: import("pg").PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    lease.invalidate();
    lease.release();
    throw error;
  }

  let discardClient = false;
  let aborted = false;
  let abortListener: (() => void) | undefined;
  if (signal) {
    abortListener = () => {
      aborted = true;
      discardClient = true;
      const pid = (client as unknown as { processID?: number | null })
        .processID;
      if (typeof pid === "number" && pid > 0) {
        // 通过连接池另取连接执行服务端真实取消，避免慢 SQL 在后台继续空跑
        void pool
          .query("SELECT pg_cancel_backend($1)", [pid])
          .catch(() => undefined);
      }
    };
    if (signal.aborted) {
      client.release(true);
      lease.release();
      throw new DatabaseServiceError("application_error", "查询已被取消。");
    }
    signal.addEventListener("abort", abortListener, { once: true });
  }
  try {
    return await fn(client);
  } catch (error) {
    discardClient = true;
    if (aborted || signal?.aborted) {
      throw new DatabaseServiceError("application_error", "查询已被取消。");
    }
    throw error;
  } finally {
    if (signal && abortListener) {
      signal.removeEventListener("abort", abortListener);
    }
    client.release(discardClient);
    lease.release();
  }
}

async function detectKingbaseMode(
  client: PgQueryableClient,
): Promise<string | null> {
  try {
    const res = await client.query<{ database_mode?: string }>(
      "SHOW database_mode",
    );
    const val = res.rows[0]?.database_mode;
    return typeof val === "string" && val.trim()
      ? val.trim().toLowerCase()
      : null;
  } catch {
    return null;
  }
}

function kingbaseGuidanceForError(
  engine: DatabaseEngine,
  message: string,
): string | null {
  if (engine !== "kingbase") return null;
  if (/sm3|scram-sm3|authentication method|unsupported/iu.test(message)) {
    return "检测到人大金仓服务端可能启用了国密认证（scram-sm3/sm4），标准 PG 协议驱动无法完成国密握手。可在服务端 sys_hba.conf 放通 scram-sha-256/md5，或在「驱动管理」中启用可选 JDBC 桥加载官方 kingbase8.jar。";
  }
  return null;
}

export function createPgFamilyDriver(
  engine: "postgresql" | "kingbase",
): DatabaseDriver {
  return {
    engine,

    async testConnection(
      target,
      timeoutMs,
    ): Promise<DatabaseConnectionTestResponse> {
      const started = Date.now();
      try {
        const info = await withPgClient(
          target,
          timeoutMs,
          undefined,
          async (client) => {
            const verRes = await client.query<{
              version: string;
              encoding: string;
            }>(
              "SELECT version() AS version, pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = current_database()",
            );
            const detectedMode =
              engine === "kingbase"
                ? target.connection.options.kingbaseMode !== "auto"
                  ? target.connection.options.kingbaseMode
                  : ((await detectKingbaseMode(client)) ?? "pg")
                : "pg";
            return {
              serverVersion: verRes.rows[0]?.version ?? null,
              charset: verRes.rows[0]?.encoding ?? "UTF8",
              detectedMode,
            };
          },
        );
        return {
          ok: true,
          latencyMs: Date.now() - started,
          serverVersion: info.serverVersion,
          detectedMode: info.detectedMode,
          caseSensitive: info.detectedMode === "oracle",
          charset: info.charset,
          driverUsed: engine === "kingbase" ? "pg (KingbaseES wire-v3)" : "pg",
          message:
            engine === "kingbase"
              ? `人大金仓连接成功（兼容模式：${info.detectedMode ?? "pg"}）`
              : "PostgreSQL 连接成功",
          guidance: null,
        };
      } catch (error) {
        const message = sanitizeDatabaseErrorMessage(error);
        return {
          ok: false,
          latencyMs: Date.now() - started,
          serverVersion: null,
          detectedMode: null,
          caseSensitive: null,
          charset: null,
          driverUsed: engine === "kingbase" ? "pg (KingbaseES wire-v3)" : "pg",
          message,
          guidance: kingbaseGuidanceForError(engine, message),
        };
      }
    },

    async inspectSchema(
      target,
      query: DatabaseSchemaOverviewQuery,
      timeoutMs,
    ): Promise<DatabaseSchemaOverviewResponse> {
      return withPgClient(target, timeoutMs, query.database, async (client) => {
        const curRes = await client.query<{ db: string; schema: string }>(
          "SELECT current_database() AS db, COALESCE(current_schema(), 'public') AS schema",
        );
        const currentDatabase =
          curRes.rows[0]?.db ?? target.connection.database;
        const currentSchema =
          query.schema?.trim() ||
          target.connection.schema.trim() ||
          curRes.rows[0]?.schema ||
          "public";

        const dbRes = await client.query<{ datname: string }>(
          "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
        );
        const schemaRes = await client.query<{ schema_name: string }>(
          `SELECT schema_name
               FROM information_schema.schemata
              WHERE schema_name NOT LIKE 'pg_toast%'
                AND schema_name NOT LIKE 'pg_temp%'
                AND schema_name NOT IN ('pg_catalog', 'information_schema', 'sys_catalog')
              ORDER BY schema_name`,
        );

        const searchPattern = query.search?.trim()
          ? `%${query.search.trim().toLowerCase()}%`
          : null;
        const tableParams: unknown[] = [currentSchema];
        let searchClause = "";
        if (searchPattern) {
          tableParams.push(searchPattern);
          searchClause = ` AND LOWER(c.relname) LIKE $${tableParams.length}`;
        }

        const tableRes = await client.query<{
          schema_name: string;
          table_name: string;
          relkind: string;
          est_rows: string | number | null;
          table_comment: string | null;
        }>(
          `SELECT n.nspname AS schema_name,
                    c.relname AS table_name,
                    c.relkind AS relkind,
                    CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS est_rows,
                    obj_description(c.oid, 'pg_class') AS table_comment
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1
                AND c.relkind IN ('r', 'p', 'v', 'm')${searchClause}
              ORDER BY c.relname
              LIMIT 500`,
          tableParams,
        );

        const tables: DatabaseTableSummary[] = tableRes.rows.map((row) => ({
          schema: row.schema_name,
          name: row.table_name,
          kind:
            row.relkind === "v"
              ? "view"
              : row.relkind === "m"
                ? "materialized_view"
                : "table",
          estimatedRows:
            row.est_rows === null || row.est_rows === undefined
              ? null
              : Number(row.est_rows),
          comment: row.table_comment ?? null,
        }));

        return {
          engine,
          currentDatabase,
          currentSchema,
          databases: dbRes.rows.map((r) => r.datname),
          schemas: schemaRes.rows.map((r) => r.schema_name),
          tables,
        };
      });
    },

    async inspectTableDetail(
      target,
      query: DatabaseTableDetailQuery,
      timeoutMs,
    ): Promise<DatabaseTableDetailResponse> {
      const schema =
        query.schema?.trim() || target.connection.schema.trim() || "public";
      return withPgClient(target, timeoutMs, undefined, async (client) => {
        const pkRes = await client.query<{ col_name: string }>(
          `SELECT a.attname AS col_name
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
            WHERE n.nspname = $1 AND c.relname = $2 AND i.indisprimary`,
          [schema, query.table],
        );
        const pkSet = new Set(pkRes.rows.map((r) => r.col_name));

        const colRes = await client.query<{
          column_name: string;
          data_type: string;
          is_nullable: string;
          column_default: string | null;
          character_maximum_length: number | null;
          col_comment: string | null;
        }>(
          `SELECT a.attname AS column_name,
                  format_type(a.atttypid, a.atttypmod) AS data_type,
                  CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS is_nullable,
                  pg_get_expr(ad.adbin, ad.adrelid) AS column_default,
                  CASE WHEN a.atttypmod > 4 AND a.atttypid IN (1042, 1043) THEN a.atttypmod - 4 ELSE NULL END AS character_maximum_length,
                  col_description(c.oid, a.attnum) AS col_comment
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
            WHERE n.nspname = $1
              AND c.relname = $2
              AND a.attnum > 0
              AND NOT a.attisdropped
            ORDER BY a.attnum`,
          [schema, query.table],
        );

        const columns: DatabaseColumnInfo[] = colRes.rows.map((row) => ({
          name: row.column_name,
          dataType: row.data_type,
          nullable: row.is_nullable === "YES",
          defaultValue: row.column_default,
          isPrimaryKey: pkSet.has(row.column_name),
          comment: row.col_comment ?? null,
          maxLength: row.character_maximum_length,
        }));

        const idxRes = await client.query<{
          index_name: string;
          is_unique: boolean;
          is_primary: boolean;
          method: string;
          columns: string[];
        }>(
          `SELECT ic.relname AS index_name,
                  i.indisunique AS is_unique,
                  i.indisprimary AS is_primary,
                  am.amname AS method,
                  ARRAY(
                    SELECT a.attname
                      FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
                      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
                     ORDER BY k.ord
                  ) AS columns
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_class ic ON ic.oid = i.indexrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_am am ON am.oid = ic.relam
            WHERE n.nspname = $1 AND c.relname = $2
            ORDER BY i.indisprimary DESC, ic.relname`,
          [schema, query.table],
        );
        const indexes: DatabaseIndexInfo[] = idxRes.rows.map((row) => ({
          name: row.index_name,
          columns: Array.isArray(row.columns) ? row.columns : [],
          unique: Boolean(row.is_unique),
          primary: Boolean(row.is_primary),
          method: row.method ?? null,
        }));

        const fkRes = await client.query<{
          constraint_name: string;
          column_name: string;
          ref_schema: string;
          ref_table: string;
          ref_column: string;
          delete_rule: string | null;
        }>(
          `SELECT tc.constraint_name,
                  kcu.column_name,
                  ccu.table_schema AS ref_schema,
                  ccu.table_name AS ref_table,
                  ccu.column_name AS ref_column,
                  rc.delete_rule
             FROM information_schema.table_constraints tc
             JOIN information_schema.key_column_usage kcu
               ON tc.constraint_name = kcu.constraint_name
              AND tc.table_schema = kcu.table_schema
             JOIN information_schema.constraint_column_usage ccu
               ON ccu.constraint_name = tc.constraint_name
              AND ccu.table_schema = tc.table_schema
             LEFT JOIN information_schema.referential_constraints rc
               ON rc.constraint_name = tc.constraint_name
              AND rc.constraint_schema = tc.table_schema
            WHERE tc.constraint_type = 'FOREIGN KEY'
              AND tc.table_schema = $1
              AND tc.table_name = $2`,
          [schema, query.table],
        );

        const fkMap = new Map<string, DatabaseForeignKeyInfo>();
        for (const row of fkRes.rows) {
          const existing = fkMap.get(row.constraint_name);
          if (existing) {
            if (!existing.columns.includes(row.column_name)) {
              existing.columns.push(row.column_name);
            }
            if (!existing.referencedColumns.includes(row.ref_column)) {
              existing.referencedColumns.push(row.ref_column);
            }
          } else {
            fkMap.set(row.constraint_name, {
              name: row.constraint_name,
              columns: [row.column_name],
              referencedSchema: row.ref_schema,
              referencedTable: row.ref_table,
              referencedColumns: [row.ref_column],
              onDelete: row.delete_rule ?? null,
            });
          }
        }

        const tblCommentRes = await client.query<{
          table_comment: string | null;
        }>(
          `SELECT obj_description(c.oid, 'pg_class') AS table_comment
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1 AND c.relname = $2
            LIMIT 1`,
          [schema, query.table],
        );
        const tableComment = tblCommentRes.rows[0]?.table_comment ?? null;

        // 生成标准可读 DDL 预览
        const colLines = columns.map((col) => {
          const parts = [
            `  ${quoteIdentifier(engine, col.name)} ${col.dataType}`,
          ];
          if (!col.nullable) parts.push("NOT NULL");
          if (col.defaultValue !== null)
            parts.push(`DEFAULT ${col.defaultValue}`);
          return parts.join(" ");
        });
        if (pkSet.size > 0) {
          colLines.push(
            `  PRIMARY KEY (${[...pkSet].map((c) => quoteIdentifier(engine, c)).join(", ")})`,
          );
        }
        const ddl = `CREATE TABLE ${qualifyTable(engine, schema, query.table)} (\n${colLines.join(",\n")}\n);`;

        return {
          schema,
          table: query.table,
          tableComment,
          columns,
          indexes,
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
      const schema =
        query.schema?.trim() || target.connection.schema.trim() || "public";
      return withPgClient(target, timeoutMs, undefined, async (client) => {
        switch (query.kind) {
          case "index": {
            const res = await client.query<{
              schemaname: string;
              indexname: string;
              tablename: string;
              indexdef: string | null;
            }>(
              `SELECT schemaname, indexname, tablename, indexdef
                 FROM pg_indexes
                WHERE schemaname = $1
                ORDER BY indexname
                LIMIT 500`,
              [schema],
            );
            return res.rows.map((row) => ({
              kind: "index",
              schema: row.schemaname,
              name: row.indexname,
              tableName: row.tablename,
              detail: row.indexdef ?? null,
            }));
          }
          case "procedure":
          case "function": {
            const prokind = query.kind === "procedure" ? "p" : "f";
            const res = await client.query<{
              schema_name: string;
              obj_name: string;
              args: string;
            }>(
              `SELECT n.nspname AS schema_name,
                      p.proname AS obj_name,
                      pg_get_function_identity_arguments(p.oid) AS args
                 FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = $1 AND p.prokind = $2
                ORDER BY p.proname, args
                LIMIT 500`,
              [schema, prokind],
            );
            return res.rows.map((row) => ({
              kind: query.kind,
              schema: row.schema_name,
              name: row.obj_name,
              tableName: null,
              detail: row.args ? `(${row.args})` : "()",
            }));
          }
          case "sequence": {
            const res = await client.query<{
              sequence_schema: string;
              sequence_name: string;
              data_type: string | null;
            }>(
              `SELECT sequence_schema, sequence_name, data_type
                 FROM information_schema.sequences
                WHERE sequence_schema = $1
                ORDER BY sequence_name
                LIMIT 500`,
              [schema],
            );
            return res.rows.map((row) => ({
              kind: "sequence",
              schema: row.sequence_schema,
              name: row.sequence_name,
              tableName: null,
              detail: row.data_type ?? null,
            }));
          }
          case "trigger": {
            const res = await client.query<{
              trigger_schema: string;
              trigger_name: string;
              event_object_table: string;
              detail: string | null;
            }>(
              `SELECT trigger_schema,
                      trigger_name,
                      event_object_table,
                      action_timing || ' ' || string_agg(event_manipulation, '/' ORDER BY event_manipulation) AS detail
                 FROM information_schema.triggers
                WHERE trigger_schema = $1
                GROUP BY trigger_schema, trigger_name, event_object_table, action_timing
                ORDER BY trigger_name
                LIMIT 500`,
              [schema],
            );
            return res.rows.map((row) => ({
              kind: "trigger",
              schema: row.trigger_schema,
              name: row.trigger_name,
              tableName: row.event_object_table,
              detail: row.detail ?? null,
            }));
          }
          case "data_type": {
            const typeLabels: Record<string, string> = {
              c: "composite",
              d: "domain",
              e: "enum",
              r: "range",
              m: "multirange",
            };
            const res = await client.query<{
              schema_name: string;
              obj_name: string;
              typtype: string;
            }>(
              `SELECT n.nspname AS schema_name, t.typname AS obj_name, t.typtype
                 FROM pg_type t
                 JOIN pg_namespace n ON n.oid = t.typnamespace
                 LEFT JOIN pg_class c ON c.oid = t.typrelid
                WHERE n.nspname = $1
                  AND t.typtype IN ('c', 'd', 'e', 'r', 'm')
                  AND (t.typtype <> 'c' OR c.relkind = 'c')
                ORDER BY t.typname
                LIMIT 500`,
              [schema],
            );
            return res.rows.map((row) => ({
              kind: "data_type",
              schema: row.schema_name,
              name: row.obj_name,
              tableName: null,
              detail: typeLabels[row.typtype] ?? row.typtype,
            }));
          }
          case "tablespace": {
            const res = await client.query<{
              spcname: string;
              owner: string | null;
            }>(
              `SELECT spcname, pg_get_userbyid(spcowner) AS owner
                 FROM pg_tablespace
                ORDER BY spcname
                LIMIT 200`,
            );
            return res.rows.map((row) => ({
              kind: "tablespace",
              schema: null,
              name: row.spcname,
              tableName: null,
              detail: row.owner ?? null,
            }));
          }
        }
      });
    },

    async getObjectDefinition(
      target,
      query: DatabaseObjectDefinitionQuery,
      timeoutMs,
    ): Promise<DatabaseObjectDefinitionResponse> {
      const schema =
        query.schema?.trim() || target.connection.schema.trim() || "public";
      const base = {
        kind: query.kind,
        schema,
        name: query.name,
        tableName: query.tableName?.trim() || null,
      };
      const q = (ident: string) => quoteIdentifier(engine, ident);
      const qualified = `${q(schema)}.${q(query.name)}`;
      return withPgClient(target, timeoutMs, undefined, async (client) => {
        switch (query.kind) {
          case "index": {
            const res = await client.query<{
              tablename: string;
              indexdef: string | null;
            }>(
              `SELECT tablename, indexdef
                 FROM pg_indexes
                WHERE schemaname = $1 AND indexname = $2
                  AND ($3::text IS NULL OR tablename = $3)
                ORDER BY tablename
                LIMIT 1`,
              [schema, query.name, base.tableName],
            );
            const row = res.rows[0];
            return {
              ...base,
              tableName: row?.tablename ?? base.tableName,
              language: row?.indexdef ? "sql" : null,
              definition: row?.indexdef ?? null,
              note: row?.indexdef ? null : "未找到该索引。",
            };
          }
          case "procedure":
          case "function": {
            const prokind = query.kind === "procedure" ? "p" : "f";
            const res = await client.query<{ def: string | null }>(
              `SELECT pg_get_functiondef(p.oid) AS def
                 FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind = $3
                ORDER BY p.oid`,
              [schema, query.name, prokind],
            );
            const defs = res.rows
              .map((row) => row.def)
              .filter((def): def is string => Boolean(def));
            return {
              ...base,
              language: defs.length > 0 ? "plpgsql" : null,
              definition: defs.length > 0 ? defs.join("\n\n") : null,
              note:
                defs.length > 0
                  ? null
                  : `未找到该${query.kind === "procedure" ? "存储过程" : "函数"}。`,
            };
          }
          case "sequence": {
            const res = await client.query<{
              data_type: string | null;
              start_value: string | null;
              minimum_value: string | null;
              maximum_value: string | null;
              increment_by: string | null;
              cycle_option: string | null;
            }>(
              `SELECT data_type::text AS data_type,
                      start_value::text AS start_value,
                      minimum_value::text AS minimum_value,
                      maximum_value::text AS maximum_value,
                      increment::text AS increment_by,
                      cycle_option
                 FROM information_schema.sequences
                WHERE sequence_schema = $1 AND sequence_name = $2
                LIMIT 1`,
              [schema, query.name],
            );
            const row = res.rows[0];
            if (!row) {
              return {
                ...base,
                language: null,
                definition: null,
                note: "未找到该序列。",
              };
            }
            const parts = [
              `CREATE SEQUENCE ${qualified}`,
              row.data_type ? `    AS ${row.data_type}` : null,
              row.increment_by ? `    INCREMENT BY ${row.increment_by}` : null,
              row.minimum_value ? `    MINVALUE ${row.minimum_value}` : null,
              row.maximum_value ? `    MAXVALUE ${row.maximum_value}` : null,
              row.start_value ? `    START WITH ${row.start_value}` : null,
              row.cycle_option === "YES" ? "    CYCLE" : "    NO CYCLE",
            ].filter((part): part is string => part !== null);
            return {
              ...base,
              language: "sql",
              definition: `${parts.join("\n")};`,
              note: null,
            };
          }
          case "trigger": {
            const res = await client.query<{
              table_name: string;
              def: string | null;
            }>(
              `SELECT c.relname AS table_name,
                      pg_get_triggerdef(t.oid, true) AS def
                 FROM pg_trigger t
                 JOIN pg_class c ON c.oid = t.tgrelid
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = $1 AND t.tgname = $2
                  AND ($3::text IS NULL OR c.relname = $3)
                ORDER BY c.relname
                LIMIT 1`,
              [schema, query.name, base.tableName],
            );
            const row = res.rows[0];
            return {
              ...base,
              tableName: row?.table_name ?? base.tableName,
              language: row?.def ? "plpgsql" : null,
              definition: row?.def ?? null,
              note: row?.def ? null : "未找到该触发器。",
            };
          }
          case "data_type": {
            const typeRes = await client.query<{
              oid: number;
              typtype: string;
            }>(
              `SELECT t.oid, t.typtype
                 FROM pg_type t
                 JOIN pg_namespace n ON n.oid = t.typnamespace
                WHERE n.nspname = $1 AND t.typname = $2
                LIMIT 1`,
              [schema, query.name],
            );
            const type = typeRes.rows[0];
            if (!type) {
              return {
                ...base,
                language: null,
                definition: null,
                note: "未找到该类型。",
              };
            }
            if (type.typtype === "e") {
              const enumRes = await client.query<{ labels: string | null }>(
                `SELECT string_agg(quote_literal(e.enumlabel), E',\\n  ' ORDER BY e.enumsortorder) AS labels
                   FROM pg_enum e
                  WHERE e.enumtypid = $1`,
                [type.oid],
              );
              const labels = enumRes.rows[0]?.labels;
              return {
                ...base,
                language: "sql",
                definition: labels
                  ? `CREATE TYPE ${qualified} AS ENUM (\n  ${labels}\n);`
                  : `CREATE TYPE ${qualified} AS ENUM;`,
                note: null,
              };
            }
            if (type.typtype === "c") {
              const attrRes = await client.query<{
                attname: string;
                data_type: string;
                attnotnull: boolean;
              }>(
                `SELECT a.attname,
                        format_type(a.atttypid, a.atttypmod) AS data_type,
                        a.attnotnull
                   FROM pg_attribute a
                  WHERE a.attrelid = (SELECT typrelid FROM pg_type WHERE oid = $1)
                    AND a.attnum > 0 AND NOT a.attisdropped
                  ORDER BY a.attnum`,
                [type.oid],
              );
              const attrs = attrRes.rows.map(
                (attr) =>
                  `    ${q(attr.attname)} ${attr.data_type}${attr.attnotnull ? " NOT NULL" : ""}`,
              );
              return {
                ...base,
                language: "sql",
                definition: `CREATE TYPE ${qualified} AS (\n${attrs.join(",\n")}\n);`,
                note: null,
              };
            }
            if (type.typtype === "d") {
              const domainRes = await client.query<{
                base_type: string;
                not_null: boolean;
                default_expr: string | null;
              }>(
                `SELECT format_type(t.typbasetype, t.typtypmod) AS base_type,
                        t.typnotnull AS not_null,
                        pg_get_expr(t.typdefaultbin, t.oid) AS default_expr
                   FROM pg_type t
                  WHERE t.oid = $1`,
                [type.oid],
              );
              const domain = domainRes.rows[0];
              if (!domain) {
                return {
                  ...base,
                  language: null,
                  definition: null,
                  note: "未找到该域。",
                };
              }
              const constraintRes = await client.query<{
                conname: string;
                def: string;
              }>(
                `SELECT c.conname, pg_get_constraintdef(c.oid, true) AS def
                   FROM pg_constraint c
                  WHERE c.contypid = $1
                  ORDER BY c.conname`,
                [type.oid],
              );
              const lines = [
                `CREATE DOMAIN ${qualified} AS ${domain.base_type}`,
                domain.default_expr
                  ? `    DEFAULT ${domain.default_expr}`
                  : null,
                domain.not_null ? "    NOT NULL" : null,
                ...constraintRes.rows.map(
                  (constraint) =>
                    `    CONSTRAINT ${q(constraint.conname)} ${constraint.def}`,
                ),
              ].filter((line): line is string => line !== null);
              return {
                ...base,
                language: "sql",
                definition: `${lines.join("\n")};`,
                note: null,
              };
            }
            return {
              ...base,
              language: null,
              definition: null,
              note: "该类型暂不支持生成定义。",
            };
          }
        }
      });
    },

    async readTableData(target, request: DatabaseTableDataRequest, timeoutMs) {
      const schema =
        request.schema?.trim() || target.connection.schema.trim() || "public";
      const qualified = qualifyTable(engine, schema, request.table);
      const { whereSql, params, nextIndex } = buildParameterizedWhere(
        engine,
        request.filters,
        1,
      );
      const orderSql = request.orderBy?.trim()
        ? `ORDER BY ${quoteIdentifier(engine, request.orderBy.trim())} ${request.orderDir === "desc" ? "DESC" : "ASC"}`
        : "";
      const offset = (request.page - 1) * request.pageSize;

      return withPgClient(target, timeoutMs, undefined, async (client) => {
        const countRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM ${qualified} ${whereSql}`,
          params,
        );
        const totalCount = Number(countRes.rows[0]?.cnt ?? 0);
        const dataRes = await client.query(
          `SELECT * FROM ${qualified} ${whereSql} ${orderSql} LIMIT $${nextIndex} OFFSET $${nextIndex + 1}`,
          [...params, request.pageSize, offset],
        );
        const columns = dataRes.fields.map((field) => ({
          name: field.name,
          dataType: String(field.dataTypeID),
        }));
        const normalized = normalizeRowsWithLimits(
          dataRes.rows as Record<string, unknown>[],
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
      return withPgClient(
        target,
        input.timeoutMs,
        input.database,
        async (client) => {
          if (input.schema?.trim()) {
            await client.query(
              `SET search_path TO ${quoteIdentifier(engine, input.schema.trim())}, public`,
            );
          }

          let dryRunRolledBack = false;
          if (input.enforceReadOnly) {
            await client.query("BEGIN TRANSACTION READ ONLY");
          } else if (input.dryRun) {
            await client.query("BEGIN");
          }

          try {
            const res = await client.query(input.sql);
            const rawRows = Array.isArray(res.rows)
              ? (res.rows as Record<string, unknown>[])
              : [];
            const columns = Array.isArray(res.fields)
              ? res.fields.map((field) => ({
                  name: field.name,
                  dataType: String(field.dataTypeID),
                }))
              : [];

            if (input.dryRun) {
              await client.query("ROLLBACK");
              dryRunRolledBack = true;
            } else if (input.enforceReadOnly) {
              await client.query("COMMIT");
            }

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
                typeof res.rowCount === "number" ? res.rowCount : null,
              truncated,
              truncatedReason,
              dryRunRolledBack,
            };
          } catch (error) {
            if (input.enforceReadOnly || input.dryRun) {
              await client.query("ROLLBACK").catch(() => undefined);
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
        request.schema?.trim() || target.connection.schema.trim() || "public";
      const compiled = compileStagedMutations(
        engine,
        schema,
        request.table,
        request.changes,
      );
      const statements = compiled.map((item) => item.previewSql);
      if (request.previewOnly) {
        return { statements, affectedRows: 0 };
      }
      const affectedRows = await withPgClient(
        target,
        timeoutMs,
        undefined,
        async (client) => {
          await client.query("BEGIN");
          try {
            let total = 0;
            for (const item of compiled) {
              const res = await client.query(item.sql, item.params);
              total += typeof res.rowCount === "number" ? res.rowCount : 0;
            }
            await client.query("COMMIT");
            return total;
          } catch (error) {
            await client.query("ROLLBACK").catch(() => undefined);
            throw error;
          }
        },
      );
      return { statements, affectedRows };
    },
  };
}
