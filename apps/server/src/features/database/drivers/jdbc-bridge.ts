import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import type {
  DatabaseConnectionTestResponse,
  DatabaseEngine,
  DatabaseObjectSummary,
  DatabaseObjectsQuery,
  DatabaseSchemaOverviewQuery,
  DatabaseSchemaOverviewResponse,
  DatabaseStagedMutationRequest,
  DatabaseTableDataRequest,
  DatabaseTableDetailQuery,
  DatabaseTableDetailResponse,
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
  formatSqlLiteral,
  normalizeRowsWithLimits,
  qualifyTable,
  quoteIdentifier,
  sanitizeDatabaseErrorMessage,
} from "./common.js";

/**
 * 可选 JDBC 桥接驱动（DEC-27 / DB-3）：
 * - 优先使用 `javac` 预编译缓存的 `JdbcBridgeRunner.class`（按源码哈希分目录），或用户放入
 *   `<dataDir>/drivers/jdbc-bridge/JdbcBridgeRunner.class` 的预编译类；缺少 `javac` 时回退
 *   Java 11+ 单文件源码直跑 `java -cp <jar> JdbcBridgeRunner.java`（需 `jdk.compiler` 模块）；
 * - 用于应对人大金仓国密 `scram-sm3/sm4`、达梦定制国密环境、老版 Oracle 11g 等纯 JS 驱动受限场景；
 * - 凭据仅经子进程 stdin `KEY=BASE64_UTF8` 逐行协议传递，不进命令行 argv、不落日志。
 */

const JDBC_BRIDGE_JAVA_SOURCE = `
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.util.*;

public class JdbcBridgeRunner {
  private static String escapeJson(String s) {
    if (s == null) return "null";
    StringBuilder sb = new StringBuilder("\\"");
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '"': sb.append("\\\\\\""); break;
        case '\\\\': sb.append("\\\\\\\\"); break;
        case '\\b': sb.append("\\\\b"); break;
        case '\\f': sb.append("\\\\f"); break;
        case '\\n': sb.append("\\\\n"); break;
        case '\\r': sb.append("\\\\r"); break;
        case '\\t': sb.append("\\\\t"); break;
        default:
          if (c < 0x20) sb.append(String.format("\\\\u%04x", (int) c));
          else sb.append(c);
      }
    }
    sb.append('"');
    return sb.toString();
  }

  private static Map<String, String> readParams(InputStream in) throws Exception {
    Map<String, String> map = new HashMap<>();
    BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
    String line;
    while ((line = reader.readLine()) != null) {
      if ("END".equals(line)) break;
      int eq = line.indexOf('=');
      if (eq <= 0) continue;
      String key = line.substring(0, eq);
      String b64 = line.substring(eq + 1);
      byte[] bytes = Base64.getDecoder().decode(b64);
      map.put(key, new String(bytes, StandardCharsets.UTF_8));
    }
    return map;
  }

  private static String paramStr(Map<String, String> params, String key) {
    String v = params.get(key);
    return v != null ? v : "";
  }

  private static boolean paramBool(Map<String, String> params, String key) {
    return "true".equalsIgnoreCase(paramStr(params, key).trim());
  }

  private static int paramInt(Map<String, String> params, String key, int defVal) {
    String v = paramStr(params, key).trim();
    if (v.isEmpty()) return defVal;
    try { return Integer.parseInt(v); } catch (Exception e) { return defVal; }
  }

  public static void main(String[] args) {
    try {
      System.setOut(new PrintStream(System.out, true, StandardCharsets.UTF_8));
      Map<String, String> req = readParams(System.in);
      String driverClass = paramStr(req, "driverClass");
      String url = paramStr(req, "url");
      String user = paramStr(req, "user");
      String password = paramStr(req, "password");
      String action = paramStr(req, "action");
      String sql = paramStr(req, "sql");
      boolean readOnly = paramBool(req, "readOnly");
      boolean dryRun = paramBool(req, "dryRun");
      int maxRows = paramInt(req, "maxRows", 200);
      int timeoutSec = Math.max(1, paramInt(req, "timeoutSec", 15));

      if (!driverClass.isEmpty()) Class.forName(driverClass);
      DriverManager.setLoginTimeout(timeoutSec);
      try (Connection conn = DriverManager.getConnection(url, user, password)) {
        if ("test".equals(action)) {
          DatabaseMetaData meta = conn.getMetaData();
          System.out.print("{\\"ok\\":true,\\"serverVersion\\":" + escapeJson(meta.getDatabaseProductName() + " " + meta.getDatabaseProductVersion()) + "}");
          return;
        }
        if ("batch".equals(action)) {
          conn.setAutoCommit(false);
          int sqlCount = paramInt(req, "sqlCount", 0);
          int total = 0;
          try (Statement st = conn.createStatement()) {
            st.setQueryTimeout(timeoutSec);
            for (int i = 0; i < sqlCount; i++) {
              String stmtSql = paramStr(req, "sql_" + i);
              if (stmtSql.trim().isEmpty()) continue;
              int upd = st.executeUpdate(stmtSql);
              if (upd > 0) total += upd;
            }
            conn.commit();
            System.out.print("{\\"ok\\":true,\\"affectedRows\\":" + total + "}");
          } catch (Exception ex) {
            try { conn.rollback(); } catch (Exception ignored) {}
            throw ex;
          }
          return;
        }
        conn.setAutoCommit(false);
        if (readOnly) {
          try { conn.setReadOnly(true); } catch (Exception ignored) {}
        }
        try (Statement st = conn.createStatement()) {
          st.setQueryTimeout(timeoutSec);
          st.setMaxRows(maxRows + 1);
          boolean hasRs = st.execute(sql);
          StringBuilder sb = new StringBuilder();
          sb.append("{\\"ok\\":true,\\"columns\\":[");
          if (hasRs) {
            try (ResultSet rs = st.getResultSet()) {
              ResultSetMetaData md = rs.getMetaData();
              int colCount = md.getColumnCount();
              for (int i = 1; i <= colCount; i++) {
                if (i > 1) sb.append(',');
                sb.append("{\\"name\\":").append(escapeJson(md.getColumnLabel(i)))
                  .append(",\\"dataType\\":").append(escapeJson(md.getColumnTypeName(i))).append('}');
              }
              sb.append("],\\"rows\\":[");
              int count = 0;
              while (rs.next()) {
                if (count > 0) sb.append(',');
                sb.append('{');
                for (int i = 1; i <= colCount; i++) {
                  if (i > 1) sb.append(',');
                  Object val = rs.getObject(i);
                  sb.append(escapeJson(md.getColumnLabel(i))).append(':');
                  if (val == null) sb.append("null");
                  else if (val instanceof Number || val instanceof Boolean) sb.append(val.toString());
                  else sb.append(escapeJson(String.valueOf(val)));
                }
                sb.append('}');
                count++;
              }
              sb.append("],\\"affectedRows\\":null");
            }
          } else {
            int upd = st.getUpdateCount();
            sb.append("],\\"rows\\":[],\\"affectedRows\\":").append(upd);
          }
          if (dryRun || readOnly) {
            try { conn.rollback(); } catch (Exception ignored) {}
            sb.append(",\\"dryRunRolledBack\\":").append(dryRun ? "true" : "false");
          } else {
            conn.commit();
            sb.append(",\\"dryRunRolledBack\\":false");
          }
          sb.append('}');
          System.out.print(sb.toString());
        } catch (Exception ex) {
          try { conn.rollback(); } catch (Exception ignored) {}
          throw ex;
        }
      }
    } catch (Throwable t) {
      String msg = t.getMessage() != null ? t.getMessage() : t.getClass().getName();
      System.out.print("{\\"ok\\":false,\\"error\\":" + escapeJson(msg) + "}");
    }
  }
}
`;

function defaultJdbcUrl(target: DatabaseDriverConnectTarget): {
  url: string;
  driverClass: string;
} {
  const conn = target.connection;
  if (conn.options.jdbcUrlOverride?.trim()) {
    return {
      url: conn.options.jdbcUrlOverride.trim(),
      driverClass: conn.options.jdbcDriverClass?.trim() ?? "",
    };
  }
  switch (conn.engine) {
    case "dameng":
      return {
        url: `jdbc:dm://${target.effectiveHost}:${target.effectivePort}${conn.options.damengSchema ? `?schema=${encodeURIComponent(conn.options.damengSchema)}` : ""}`,
        driverClass:
          conn.options.jdbcDriverClass?.trim() || "dm.jdbc.driver.DmDriver",
      };
    case "kingbase":
      return {
        url: `jdbc:kingbase8://${target.effectiveHost}:${target.effectivePort}/${conn.database || "test"}`,
        driverClass:
          conn.options.jdbcDriverClass?.trim() || "com.kingbase8.Driver",
      };
    case "oracle": {
      const sid = conn.options.oracleSid?.trim();
      const service =
        conn.options.oracleServiceName?.trim() || conn.database || "FREEPDB1";
      return {
        url: sid
          ? `jdbc:oracle:thin:@${target.effectiveHost}:${target.effectivePort}:${sid}`
          : `jdbc:oracle:thin:@//${target.effectiveHost}:${target.effectivePort}/${service}`,
        driverClass:
          conn.options.jdbcDriverClass?.trim() || "oracle.jdbc.OracleDriver",
      };
    }
    case "mysql":
      return {
        url: `jdbc:mysql://${target.effectiveHost}:${target.effectivePort}/${conn.database}`,
        driverClass:
          conn.options.jdbcDriverClass?.trim() || "com.mysql.cj.jdbc.Driver",
      };
    default:
      return {
        url: `jdbc:postgresql://${target.effectiveHost}:${target.effectivePort}/${conn.database || "postgres"}`,
        driverClass:
          conn.options.jdbcDriverClass?.trim() || "org.postgresql.Driver",
      };
  }
}

const JDBC_SOURCE_HASH = createHash("sha256")
  .update(JDBC_BRIDGE_JAVA_SOURCE)
  .digest("hex")
  .slice(0, 12);

const compiledBridgeCache = new Map<
  string,
  Promise<
    { mode: "class"; classDir: string } | { mode: "source"; sourceFile: string }
  >
>();

/**
 * 将请求字段编码为严格 `KEY=BASE64_UTF8` 逐行协议（末尾 `END`）：
 * 彻底规避手写 JSON 扫描在 SQL 含 `\\uXXXX`、引号、换行或 `"sql":` 字面量时的截断风险。
 */
export function encodeJdbcBridgeRequest(
  fields: Record<string, string | number | boolean | undefined>,
): string {
  const lines: string[] = [];
  for (const key of Object.keys(fields).sort()) {
    const raw = fields[key];
    if (raw === undefined) continue;
    const encoded = Buffer.from(String(raw), "utf8").toString("base64");
    lines.push(`${key}=${encoded}`);
  }
  lines.push("END", "");
  return lines.join("\n");
}

function resolveJavacBinary(javaBin: string): string {
  const binDir = dirname(javaBin);
  const ext = process.platform === "win32" ? ".exe" : "";
  const sibling = join(binDir, `javac${ext}`);
  if (existsSync(sibling)) return sibling;
  if (process.env.JAVA_HOME) {
    const fromHome = join(process.env.JAVA_HOME, "bin", `javac${ext}`);
    if (existsSync(fromHome)) return fromHome;
  }
  return `javac${ext}`;
}

async function ensureJdbcBridgeArtifact(
  driversDir: string,
  javaBin: string,
): Promise<
  { mode: "class"; classDir: string } | { mode: "source"; sourceFile: string }
> {
  const cacheKey = `${driversDir}::${javaBin}::${JDBC_SOURCE_HASH}`;
  const existing = compiledBridgeCache.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<
    { mode: "class"; classDir: string } | { mode: "source"; sourceFile: string }
  > => {
    const bridgeRoot = join(driversDir, "jdbc-bridge");
    const classDir = join(bridgeRoot, `classes-${JDBC_SOURCE_HASH}`);
    await mkdir(classDir, { recursive: true });
    const sourceFile = join(classDir, "JdbcBridgeRunner.java");
    const classFile = join(classDir, "JdbcBridgeRunner.class");
    const manualClassFile = join(bridgeRoot, "JdbcBridgeRunner.class");
    if (!existsSync(sourceFile)) {
      await writeFile(sourceFile, JDBC_BRIDGE_JAVA_SOURCE, "utf8");
    }
    if (existsSync(classFile)) {
      return { mode: "class", classDir };
    }
    try {
      const javacBin = resolveJavacBinary(javaBin);
      await execFileAsync(
        javacBin,
        ["-encoding", "UTF-8", "-d", classDir, sourceFile],
        { timeout: 15_000, windowsHide: true },
      );
      if (existsSync(classFile)) {
        return { mode: "class", classDir };
      }
    } catch {
      // 若仅含 JRE 缺少 javac，继续检查手动预编译 .class 或回退单文件直跑
    }
    if (existsSync(manualClassFile)) {
      return { mode: "class", classDir: bridgeRoot };
    }
    return { mode: "source", sourceFile };
  })();

  // 仅持久化已编译成功的 .class 缓存，避免用户后续补装 JDK 或放入预编译类后被旧回退结果锁死
  compiledBridgeCache.set(cacheKey, task);
  void task.then(
    (artifact) => {
      if (artifact.mode !== "class") {
        compiledBridgeCache.delete(cacheKey);
      }
    },
    () => {
      compiledBridgeCache.delete(cacheKey);
    },
  );
  return task;
}

export function formatJdbcBridgeEmptyOutputError(
  errOut: string,
  driversDir: string,
): DatabaseServiceError {
  if (errOut.includes("jdk.compiler")) {
    const bridgeRoot = join(driversDir, "jdbc-bridge");
    return new DatabaseServiceError(
      "service_unavailable",
      `当前 Java 运行时仅为 JRE（缺少 jdk.compiler 模块与 javac），无法直接编译运行 JDBC 桥。请安装完整 JDK 11+（推荐 JDK 17/21）并配置 JAVA_HOME 或加入 PATH，或将预编译的 JdbcBridgeRunner.class 放入 ${bridgeRoot}。`,
    );
  }
  return new DatabaseServiceError(
    "application_error",
    `JDBC 桥无输出：${errOut || "未知错误"}`,
  );
}

async function runJdbcBridgeCall(
  driverManager: DatabaseDriverManager,
  target: DatabaseDriverConnectTarget,
  payload: Record<string, string | number | boolean | undefined>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (signal?.aborted) {
    throw new DatabaseServiceError("application_error", "查询已被取消。");
  }
  const javaBin = await driverManager.resolveJavaBinary();
  if (!javaBin) {
    throw new DatabaseServiceError(
      "service_unavailable",
      "未找到 Java 运行时（JDK 11+），无法启动可选 JDBC 桥。请先安装 JDK 或使用随包 JDK。",
    );
  }
  const jarPath = target.connection.options.jdbcJarPath?.trim();
  if (!jarPath || !existsSync(jarPath)) {
    throw new DatabaseServiceError(
      "invalid_input",
      "JDBC 桥模式要求在连接高级设置中填写有效的官方 JDBC JAR 文件路径（如 DmJdbcDriver18.jar / kingbase8.jar / ojdbc11.jar）。",
    );
  }
  const artifact = await ensureJdbcBridgeArtifact(
    driverManager.driversDir,
    javaBin,
  );
  const utf8Flags = [
    "-Dfile.encoding=UTF-8",
    "-Dstdout.encoding=UTF-8",
    "-Dstderr.encoding=UTF-8",
  ];
  const spawnArgs =
    artifact.mode === "class"
      ? [
          ...utf8Flags,
          "-cp",
          `${artifact.classDir}${delimiter}${jarPath}`,
          "JdbcBridgeRunner",
        ]
      : [...utf8Flags, "-cp", jarPath, artifact.sourceFile];

  const { url, driverClass } = defaultJdbcUrl(target);
  const wirePayload = encodeJdbcBridgeRequest({
    driverClass,
    url,
    user: target.connection.username,
    password: target.connection.password,
    timeoutSec: Math.max(1, Math.ceil(timeoutMs / 1000)),
    ...payload,
  });

  return new Promise<Record<string, unknown>>((resolvePromise, reject) => {
    const child = spawn(javaBin, spawnArgs, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal && abortListener) {
        signal.removeEventListener("abort", abortListener);
      }
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() =>
        reject(
          new DatabaseServiceError("application_error", "JDBC 桥执行超时。"),
        ),
      );
    }, timeoutMs + 5_000);

    let abortListener: (() => void) | undefined;
    if (signal) {
      abortListener = () => {
        child.kill("SIGKILL");
        finish(() =>
          reject(
            new DatabaseServiceError("application_error", "查询已被取消。"),
          ),
        );
      };
      if (signal.aborted) {
        abortListener();
        return;
      }
      signal.addEventListener("abort", abortListener, { once: true });
    }

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      finish(() =>
        reject(
          new DatabaseServiceError(
            "service_unavailable",
            `无法启动 JDBC 桥进程：${err.message}`,
          ),
        ),
      );
    });
    child.on("close", () => {
      const out = Buffer.concat(stdoutChunks).toString("utf8").trim();
      const errOut = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (!out) {
        finish(() =>
          reject(
            formatJdbcBridgeEmptyOutputError(errOut, driverManager.driversDir),
          ),
        );
        return;
      }
      try {
        const parsed = JSON.parse(out) as Record<string, unknown>;
        finish(() => resolvePromise(parsed));
      } catch {
        finish(() =>
          reject(
            new DatabaseServiceError(
              "application_error",
              `JDBC 桥输出解析失败：${out.slice(0, 300)}`,
            ),
          ),
        );
      }
    });
    child.stdin.write(wirePayload, "utf8");
    child.stdin.end();
  });
}

export function createJdbcBridgeDriver(
  engine: DatabaseEngine,
  driverManager: DatabaseDriverManager,
): DatabaseDriver {
  return {
    engine,

    async testConnection(
      target,
      timeoutMs,
    ): Promise<DatabaseConnectionTestResponse> {
      const started = Date.now();
      try {
        const res = await runJdbcBridgeCall(
          driverManager,
          target,
          { action: "test" },
          timeoutMs,
        );
        if (!res.ok) {
          return {
            ok: false,
            latencyMs: Date.now() - started,
            serverVersion: null,
            detectedMode: "jdbc",
            caseSensitive: null,
            charset: null,
            driverUsed: "jdbc-bridge",
            message: sanitizeDatabaseErrorMessage(res.error ?? "JDBC 连接失败"),
            guidance: null,
          };
        }
        return {
          ok: true,
          latencyMs: Date.now() - started,
          serverVersion: res.serverVersion ? String(res.serverVersion) : "JDBC",
          detectedMode: "jdbc",
          caseSensitive: null,
          charset: null,
          driverUsed: "jdbc-bridge",
          message: "JDBC 桥连接成功",
          guidance: null,
        };
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          serverVersion: null,
          detectedMode: "jdbc",
          caseSensitive: null,
          charset: null,
          driverUsed: "jdbc-bridge",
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
      const schema =
        query.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username ||
        "public";
      const schemaLit = formatSqlLiteral(engine, schema);
      const sql =
        engine === "dameng" || engine === "oracle"
          ? `SELECT OWNER AS TABLE_SCHEMA, TABLE_NAME FROM ALL_TABLES WHERE OWNER = ${schemaLit} ORDER BY TABLE_NAME`
          : `SELECT table_schema AS TABLE_SCHEMA, table_name AS TABLE_NAME FROM information_schema.tables WHERE table_schema = ${schemaLit} ORDER BY table_name`;
      const res = await this.executeStatement(target, {
        sql,
        maxRows: 500,
        timeoutMs,
        enforceReadOnly: true,
        dryRun: false,
      });
      return {
        engine,
        currentDatabase: target.connection.database || schema,
        currentSchema: schema,
        databases: [target.connection.database || schema],
        schemas: [schema],
        tables: res.rows.map((row) => ({
          schema: String(row.TABLE_SCHEMA ?? row.table_schema ?? schema),
          name: String(row.TABLE_NAME ?? row.table_name ?? ""),
          kind: "table",
          estimatedRows: null,
          comment: null,
        })),
      };
    },

    async inspectTableDetail(
      _target,
      query: DatabaseTableDetailQuery,
    ): Promise<DatabaseTableDetailResponse> {
      return {
        schema: query.schema ?? "",
        table: query.table,
        columns: [],
        indexes: [],
        foreignKeys: [],
        ddl: null,
      };
    },

    async listObjects(
      target,
      query: DatabaseObjectsQuery,
      timeoutMs,
    ): Promise<DatabaseObjectSummary[]> {
      const schema =
        query.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.username ||
        "public";
      const schemaLit = formatSqlLiteral(engine, schema);
      const isOracleLike = engine === "oracle" || engine === "dameng";
      let sql: string | null = null;
      if (isOracleLike) {
        switch (query.kind) {
          case "index":
            sql = `SELECT INDEX_NAME AS OBJ_NAME, TABLE_NAME AS TBL_NAME, UNIQUENESS AS DETAIL FROM ALL_INDEXES WHERE OWNER = ${schemaLit} ORDER BY INDEX_NAME`;
            break;
          case "procedure":
            sql = `SELECT OBJECT_NAME AS OBJ_NAME, NULL AS TBL_NAME, STATUS AS DETAIL FROM ALL_OBJECTS WHERE OWNER = ${schemaLit} AND OBJECT_TYPE = 'PROCEDURE' ORDER BY OBJECT_NAME`;
            break;
          case "function":
            sql = `SELECT OBJECT_NAME AS OBJ_NAME, NULL AS TBL_NAME, STATUS AS DETAIL FROM ALL_OBJECTS WHERE OWNER = ${schemaLit} AND OBJECT_TYPE = 'FUNCTION' ORDER BY OBJECT_NAME`;
            break;
          case "sequence":
            sql = `SELECT SEQUENCE_NAME AS OBJ_NAME, NULL AS TBL_NAME, LAST_NUMBER AS DETAIL FROM ALL_SEQUENCES WHERE SEQUENCE_OWNER = ${schemaLit} ORDER BY SEQUENCE_NAME`;
            break;
          case "trigger":
            sql = `SELECT TRIGGER_NAME AS OBJ_NAME, TABLE_NAME AS TBL_NAME, TRIGGERING_EVENT AS DETAIL FROM ALL_TRIGGERS WHERE OWNER = ${schemaLit} ORDER BY TRIGGER_NAME`;
            break;
          case "data_type":
            sql = `SELECT TYPE_NAME AS OBJ_NAME, NULL AS TBL_NAME, TYPECODE AS DETAIL FROM ALL_TYPES WHERE OWNER = ${schemaLit} ORDER BY TYPE_NAME`;
            break;
          case "tablespace":
            sql =
              "SELECT TABLESPACE_NAME AS OBJ_NAME, NULL AS TBL_NAME, STATUS AS DETAIL FROM USER_TABLESPACES ORDER BY TABLESPACE_NAME";
            break;
        }
      } else if (engine === "mysql") {
        switch (query.kind) {
          case "index":
            sql = `SELECT DISTINCT INDEX_NAME AS OBJ_NAME, TABLE_NAME AS TBL_NAME, INDEX_TYPE AS DETAIL FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ${schemaLit} ORDER BY INDEX_NAME`;
            break;
          case "procedure":
          case "function":
            sql = `SELECT ROUTINE_NAME AS OBJ_NAME, NULL AS TBL_NAME, DTD_IDENTIFIER AS DETAIL FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${schemaLit} AND ROUTINE_TYPE = '${query.kind === "procedure" ? "PROCEDURE" : "FUNCTION"}' ORDER BY ROUTINE_NAME`;
            break;
          case "trigger":
            sql = `SELECT TRIGGER_NAME AS OBJ_NAME, EVENT_OBJECT_TABLE AS TBL_NAME, EVENT_MANIPULATION AS DETAIL FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${schemaLit} ORDER BY TRIGGER_NAME`;
            break;
          case "tablespace":
            sql =
              "SELECT TABLESPACE_NAME AS OBJ_NAME, NULL AS TBL_NAME, ENGINE AS DETAIL FROM information_schema.TABLESPACES ORDER BY TABLESPACE_NAME";
            break;
          case "sequence":
          case "data_type":
            return [];
        }
      } else {
        switch (query.kind) {
          case "index":
            sql = `SELECT indexname AS OBJ_NAME, tablename AS TBL_NAME, indexdef AS DETAIL FROM pg_indexes WHERE schemaname = ${schemaLit} ORDER BY indexname`;
            break;
          case "procedure":
          case "function":
            sql = `SELECT p.proname AS OBJ_NAME, NULL AS TBL_NAME, pg_get_function_identity_arguments(p.oid) AS DETAIL FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ${schemaLit} AND p.prokind = '${query.kind === "procedure" ? "p" : "f"}' ORDER BY p.proname`;
            break;
          case "sequence":
            sql = `SELECT sequence_name AS OBJ_NAME, NULL AS TBL_NAME, data_type AS DETAIL FROM information_schema.sequences WHERE sequence_schema = ${schemaLit} ORDER BY sequence_name`;
            break;
          case "trigger":
            sql = `SELECT DISTINCT trigger_name AS OBJ_NAME, event_object_table AS TBL_NAME, action_timing AS DETAIL FROM information_schema.triggers WHERE trigger_schema = ${schemaLit} ORDER BY trigger_name`;
            break;
          case "data_type":
            sql = `SELECT t.typname AS OBJ_NAME, NULL AS TBL_NAME, t.typtype AS DETAIL FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid WHERE n.nspname = ${schemaLit} AND t.typtype IN ('c','d','e','r','m') AND (t.typtype <> 'c' OR c.relkind = 'c') ORDER BY t.typname`;
            break;
          case "tablespace":
            sql =
              "SELECT spcname AS OBJ_NAME, NULL AS TBL_NAME, NULL AS DETAIL FROM pg_tablespace ORDER BY spcname";
            break;
        }
      }
      if (!sql) return [];
      try {
        const res = await this.executeStatement(target, {
          sql,
          maxRows: 500,
          timeoutMs,
          enforceReadOnly: true,
          dryRun: false,
        });
        return res.rows.map((row) => ({
          kind: query.kind,
          schema: query.kind === "tablespace" ? null : schema,
          name: String(row.OBJ_NAME ?? row.obj_name ?? ""),
          tableName:
            row.TBL_NAME !== null && row.TBL_NAME !== undefined
              ? String(row.TBL_NAME)
              : row.tbl_name !== null && row.tbl_name !== undefined
                ? String(row.tbl_name)
                : null,
          detail:
            row.DETAIL !== null && row.DETAIL !== undefined
              ? String(row.DETAIL)
              : row.detail !== null && row.detail !== undefined
                ? String(row.detail)
                : null,
        }));
      } catch (error) {
        if (query.kind === "tablespace") return [];
        throw error;
      }
    },

    async readTableData(target, request: DatabaseTableDataRequest, timeoutMs) {
      const qualified = qualifyTable(engine, request.schema, request.table);
      const { whereSql } = buildParameterizedWhere(engine, [], 1);
      const orderSql = request.orderBy?.trim()
        ? `ORDER BY ${quoteIdentifier(engine, request.orderBy.trim())} ${request.orderDir === "desc" ? "DESC" : "ASC"}`
        : "";
      const res = await this.executeStatement(target, {
        sql: `SELECT * FROM ${qualified} ${whereSql} ${orderSql}`,
        maxRows: request.pageSize,
        timeoutMs,
        enforceReadOnly: true,
        dryRun: false,
      });
      return {
        columns: res.columns,
        rows: res.rows,
        totalCount: null,
      };
    },

    async executeStatement(
      target,
      input,
    ): Promise<DatabaseDriverExecuteResult> {
      const res = await runJdbcBridgeCall(
        driverManager,
        target,
        {
          action: "execute",
          sql: input.sql,
          readOnly: input.enforceReadOnly,
          dryRun: input.dryRun,
          maxRows: input.maxRows,
        },
        input.timeoutMs,
        input.signal,
      );
      if (!res.ok) {
        throw new DatabaseServiceError(
          "application_error",
          sanitizeDatabaseErrorMessage(res.error ?? "JDBC 执行失败"),
        );
      }
      const rawRows = Array.isArray(res.rows)
        ? (res.rows as Record<string, unknown>[])
        : [];
      const columns = Array.isArray(res.columns)
        ? (res.columns as Array<{ name: string; dataType: string | null }>)
        : [];
      const { rows, truncated, truncatedReason } = normalizeRowsWithLimits(
        rawRows,
        input.maxRows,
        target.connection.policy.maxResultBytes,
      );
      return {
        columns,
        rows,
        affectedRows:
          typeof res.affectedRows === "number" ? res.affectedRows : null,
        truncated,
        truncatedReason,
        dryRunRolledBack: Boolean(res.dryRunRolledBack),
      };
    },

    async applyStagedMutations(
      target,
      request: DatabaseStagedMutationRequest,
      timeoutMs,
    ) {
      const schema =
        request.schema?.trim() ||
        target.connection.schema.trim() ||
        target.connection.database.trim() ||
        undefined;
      const compiled = compileStagedMutations(
        engine,
        schema,
        request.table,
        request.changes,
      );
      const statements = compiled.map((item) => item.previewSql);
      if (request.previewOnly || compiled.length === 0) {
        return { statements, affectedRows: 0 };
      }
      const payload: Record<string, string | number | boolean | undefined> = {
        action: "batch",
        sqlCount: compiled.length,
      };
      compiled.forEach((item, idx) => {
        payload[`sql_${idx}`] = item.literalSql;
      });
      const res = await runJdbcBridgeCall(
        driverManager,
        target,
        payload,
        timeoutMs,
      );
      if (!res.ok) {
        throw new DatabaseServiceError(
          "application_error",
          sanitizeDatabaseErrorMessage(res.error ?? "JDBC 批量提交失败"),
        );
      }
      return {
        statements,
        affectedRows:
          typeof res.affectedRows === "number" ? res.affectedRows : 0,
      };
    },
  };
}
