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
  DatabaseSchemaOverviewQuery,
  DatabaseSchemaOverviewResponse,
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
      const sql =
        engine === "dameng" || engine === "oracle"
          ? `SELECT OWNER AS TABLE_SCHEMA, TABLE_NAME FROM ALL_TABLES WHERE OWNER = '${schema.replace(/'/gu, "''")}' ORDER BY TABLE_NAME`
          : `SELECT table_schema AS TABLE_SCHEMA, table_name AS TABLE_NAME FROM information_schema.tables WHERE table_schema = '${schema.replace(/'/gu, "''")}' ORDER BY table_name`;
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
  };
}
