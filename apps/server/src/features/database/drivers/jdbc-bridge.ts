import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
 * - 复用 KenFutWork 随包或本机 JDK（Java 11+ 单文件源码直跑 `java -cp <jar> JdbcBridgeRunner.java`，免预编译）；
 * - 用于应对人大金仓国密 `scram-sm3/sm4`、达梦定制国密环境、老版 Oracle 11g 等纯 JS 驱动受限场景；
 * - 凭据仅经子进程 stdin JSON 传递，不进命令行 argv、不落日志。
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

  private static String readAll(InputStream in) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buf = new byte[4096];
    int n;
    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
    return out.toString(StandardCharsets.UTF_8);
  }

  private static String extractString(String json, String key) {
    String needle = "\\"" + key + "\\":";
    int idx = json.indexOf(needle);
    if (idx < 0) return "";
    int p = idx + needle.length();
    while (p < json.length() && Character.isWhitespace(json.charAt(p))) p++;
    if (p >= json.length() || json.charAt(p) != '"') return "";
    p++;
    StringBuilder sb = new StringBuilder();
    while (p < json.length()) {
      char c = json.charAt(p++);
      if (c == '\\\\' && p < json.length()) {
        char next = json.charAt(p++);
        if (next == 'n') sb.append('\\n');
        else if (next == 'r') sb.append('\\r');
        else if (next == 't') sb.append('\\t');
        else sb.append(next);
      } else if (c == '"') {
        break;
      } else {
        sb.append(c);
      }
    }
    return sb.toString();
  }

  private static boolean extractBool(String json, String key) {
    String needle = "\\"" + key + "\\":";
    int idx = json.indexOf(needle);
    if (idx < 0) return false;
    String tail = json.substring(idx + needle.length()).trim();
    return tail.startsWith("true");
  }

  private static int extractInt(String json, String key, int defVal) {
    String needle = "\\"" + key + "\\":";
    int idx = json.indexOf(needle);
    if (idx < 0) return defVal;
    String tail = json.substring(idx + needle.length()).trim();
    int end = 0;
    while (end < tail.length() && (Character.isDigit(tail.charAt(end)) || tail.charAt(end) == '-')) end++;
    if (end == 0) return defVal;
    try { return Integer.parseInt(tail.substring(0, end)); } catch (Exception e) { return defVal; }
  }

  public static void main(String[] args) {
    try {
      String req = readAll(System.in);
      String driverClass = extractString(req, "driverClass");
      String url = extractString(req, "url");
      String user = extractString(req, "user");
      String password = extractString(req, "password");
      String action = extractString(req, "action");
      String sql = extractString(req, "sql");
      boolean readOnly = extractBool(req, "readOnly");
      boolean dryRun = extractBool(req, "dryRun");
      int maxRows = extractInt(req, "maxRows", 200);
      int timeoutSec = Math.max(1, extractInt(req, "timeoutSec", 15));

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

async function runJdbcBridgeCall(
  driverManager: DatabaseDriverManager,
  target: DatabaseDriverConnectTarget,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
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
  const bridgeDir = join(driverManager.driversDir, "jdbc-bridge");
  await mkdir(bridgeDir, { recursive: true });
  const sourceFile = join(bridgeDir, "JdbcBridgeRunner.java");
  await writeFile(sourceFile, JDBC_BRIDGE_JAVA_SOURCE, "utf8");

  const { url, driverClass } = defaultJdbcUrl(target);
  const fullPayload = JSON.stringify({
    driverClass,
    url,
    user: target.connection.username,
    password: target.connection.password,
    timeoutSec: Math.max(1, Math.ceil(timeoutMs / 1000)),
    ...payload,
  });

  return new Promise<Record<string, unknown>>((resolvePromise, reject) => {
    const child = spawn(javaBin, ["-cp", jarPath, sourceFile], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new DatabaseServiceError("application_error", "JDBC 桥执行超时。"),
      );
    }, timeoutMs + 5_000);

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(
        new DatabaseServiceError(
          "service_unavailable",
          `无法启动 JDBC 桥进程：${err.message}`,
        ),
      );
    });
    child.on("close", () => {
      clearTimeout(timer);
      const out = Buffer.concat(stdoutChunks).toString("utf8").trim();
      const errOut = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (!out) {
        reject(
          new DatabaseServiceError(
            "application_error",
            `JDBC 桥无输出：${errOut || "未知错误"}`,
          ),
        );
        return;
      }
      try {
        resolvePromise(JSON.parse(out) as Record<string, unknown>);
      } catch {
        reject(
          new DatabaseServiceError(
            "application_error",
            `JDBC 桥输出解析失败：${out.slice(0, 300)}`,
          ),
        );
      }
    });
    child.stdin.write(fullPayload, "utf8");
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
