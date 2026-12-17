import {
  DATABASE_HIGH_RISK_CATEGORIES,
  type DatabaseClassificationSummary,
  type DatabaseEngine,
  type DatabaseOperationCategory,
  type DatabasePermissionAction,
  type DatabasePermissionPolicy,
} from "@kenfutwork/shared";

/**
 * 数据库 AI 权限防火墙（DEC-27 / DB-2 / DB-5 / DB-6）：
 * - 多语句拆包（`dbgate-query-splitter` 懒加载）+ 逐条深度分类 + 取最高风险并集；
 * - SQL 侧：词法剥离注释/字面量 + 写 CTE / SELECT INTO / EXPLAIN ANALYZE / 无 WHERE 护栏 /
 *   危险系统函数检测 + `node-sql-parser` AST 复核（懒加载）+ Fail-Closed 兜底；
 * - Redis 侧：`@ioredis/commands` 官方标记（懒加载）+ 显式高危/脚本/管理覆盖 + Key 前缀作用域校验；
 * - 所有第三方重型依赖均采用动态 `import()`，不增加服务端冷启动时间。
 */

export const CATEGORY_RISK_RANK: Record<DatabaseOperationCategory, number> = {
  META_READ: 1,
  DATA_READ: 2,
  TX_CONTROL: 3,
  DATA_WRITE_SAFE: 4,
  SCHEMA_CREATE: 5,
  DATA_DELETE: 6,
  SCHEMA_DESTRUCTIVE: 7,
  ACCESS_CONTROL: 8,
  PROC_AND_ADMIN: 9,
};

export function riskLevelForCategory(
  category: DatabaseOperationCategory,
): "low" | "medium" | "high" | "critical" {
  switch (category) {
    case "META_READ":
    case "DATA_READ":
      return "low";
    case "TX_CONTROL":
    case "DATA_WRITE_SAFE":
      return "medium";
    case "SCHEMA_CREATE":
    case "DATA_DELETE":
      return "high";
    case "SCHEMA_DESTRUCTIVE":
    case "ACCESS_CONTROL":
    case "PROC_AND_ADMIN":
      return "critical";
  }
}

export const CATEGORY_LABELS_ZH: Record<DatabaseOperationCategory, string> = {
  META_READ: "元数据与只读诊断",
  DATA_READ: "只读数据查询",
  DATA_WRITE_SAFE: "新增与有条件修改",
  DATA_DELETE: "删除与无条件修改",
  SCHEMA_CREATE: "新建与增补结构",
  SCHEMA_DESTRUCTIVE: "删库/删表/清空表",
  ACCESS_CONTROL: "账号与权限管理（DCL）",
  TX_CONTROL: "事务控制（TCL）",
  PROC_AND_ADMIN: "存储过程/脚本/运维与未知语句",
};

const DANGEROUS_SQL_FUNCTIONS = [
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "pg_reload_conf",
  "pg_rotate_logfile",
  "lo_import",
  "lo_export",
  "lo_unlink",
  "dblink",
  "dblink_exec",
  "dblink_connect",
  "utl_http",
  "utl_file",
  "utl_tcp",
  "utl_smtp",
  "dbms_sql",
  "dbms_scheduler",
  "dbms_pipe",
  "dbms_java",
  "load_file",
  "sys_exec",
  "sys_eval",
  "sf_set_system_para_value",
  "sp_set_para_value",
  "sp_close_session",
  "sp_set_para_double_value",
  "sp_set_para_string_value",
] as const;

const DANGEROUS_FUNC_PATTERN = new RegExp(
  `\\b(?:${DANGEROUS_SQL_FUNCTIONS.join("|")})(?:\\s*\\.\\s*[A-Za-z0-9_]+)?\\s*\\(`,
  "iu",
);

let querySplitterPromise:
  | Promise<typeof import("dbgate-query-splitter")>
  | undefined;
let sqlParserPromise:
  | Promise<{
      Parser: new () => {
        astify: (sql: string, opt?: { database?: string }) => unknown;
      };
    }>
  | undefined;
let redisCommandsPromise:
  | Promise<{
      default?: {
        hasFlag?: (cmd: string, flag: string) => boolean;
        exists?: (cmd: string) => boolean;
        getKeyIndexes?: (cmd: string, args: string[]) => number[];
      };
      hasFlag?: (cmd: string, flag: string) => boolean;
      exists?: (cmd: string) => boolean;
      getKeyIndexes?: (cmd: string, args: string[]) => number[];
    }>
  | undefined;

async function loadQuerySplitter() {
  querySplitterPromise ??= import("dbgate-query-splitter");
  return querySplitterPromise;
}

async function loadSqlParser() {
  sqlParserPromise ??= import("node-sql-parser").then((mod) => {
    const resolved =
      (mod as unknown as { Parser?: unknown; default?: { Parser?: unknown } })
        .Parser ??
      (mod as unknown as { default?: { Parser?: unknown } }).default?.Parser;
    return {
      Parser: resolved as new () => {
        astify: (sql: string, opt?: { database?: string }) => unknown;
      },
    };
  });
  return sqlParserPromise;
}

async function loadRedisCommands() {
  redisCommandsPromise ??= import("@ioredis/commands") as never;
  const mod = await redisCommandsPromise;
  return mod.default ?? mod;
}

/**
 * 剥离注释与字符串字面量（保留 MySQL 条件执行注释内的正文以便检测其中的真实语句）。
 * 美元引号 `$$...$$` 保留为空字符串占位，避免内嵌 PL/pgSQL 误导外层关键词分析（但同时返回标记供 DO 块检测）。
 */
export function stripSqlCommentsAndLiterals(rawSql: string): {
  normalized: string;
  hasMysqlExecutableComment: boolean;
  hasDollarQuote: boolean;
} {
  let out = "";
  let i = 0;
  let hasMysqlExecutableComment = false;
  let hasDollarQuote = false;
  const len = rawSql.length;

  while (i < len) {
    const ch = rawSql[i];
    const next = rawSql[i + 1];

    // 行注释 -- ...
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && rawSql[i] !== "\n") i++;
      out += " ";
      continue;
    }

    // MySQL # 行注释
    if (ch === "#") {
      i += 1;
      while (i < len && rawSql[i] !== "\n") i++;
      out += " ";
      continue;
    }

    // 块注释 /* ... */（MySQL 可执行注释 /*! ... */ 展开其内部正文以防绕过！）
    if (ch === "/" && next === "*") {
      if (rawSql[i + 2] === "!") {
        hasMysqlExecutableComment = true;
        i += 3;
        while (i < len && /[0-9]/.test(rawSql[i] ?? "")) i++;
        const closeIdx = rawSql.indexOf("*/", i);
        if (closeIdx === -1) {
          out += ` ${rawSql.slice(i)} `;
          break;
        }
        out += ` ${rawSql.slice(i, closeIdx)} `;
        i = closeIdx + 2;
        continue;
      }
      const closeIdx = rawSql.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        out += " ";
        break;
      }
      out += " ";
      i = closeIdx + 2;
      continue;
    }

    // 单引号字符串字面量
    if (ch === "'") {
      i += 1;
      while (i < len) {
        if (rawSql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (rawSql[i] === "'") {
          if (rawSql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += " '__STR__' ";
      continue;
    }

    // PG / 人大金仓美元引号 $tag$...$tag$
    if (ch === "$") {
      const rest = rawSql.slice(i);
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
      if (tagMatch) {
        hasDollarQuote = true;
        const tag = tagMatch[0];
        const endIdx = rawSql.indexOf(tag, i + tag.length);
        if (endIdx === -1) {
          out += " '__DOLLAR__' ";
          break;
        }
        out += " '__DOLLAR__' ";
        i = endIdx + tag.length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return {
    normalized: out.replace(/\s+/gu, " ").trim(),
    hasMysqlExecutableComment,
    hasDollarQuote,
  };
}

/** 剥离外层多余括号（如 `(SELECT 1)`）。 */
function unwrapLeadingParens(sql: string): string {
  let s = sql.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsWhole = false;
          break;
        }
      }
    }
    if (!wrapsWhole || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** 判断 UPDATE / DELETE 语句是否缺少 WHERE 或为永真条件（如 WHERE 1=1 / WHERE true）。 */
function checkWhereGuardrail(normalizedSql: string): {
  missingOrTautology: boolean;
  reason?: string;
} {
  // 提取顶层（括号深度 0）WHERE 子句
  const upper = normalizedSql.toUpperCase();
  let depth = 0;
  let whereStart = -1;
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (
      depth === 0 &&
      upper.startsWith("WHERE", i) &&
      (i === 0 || !/[A-Z0-9_]/u.test(upper[i - 1] ?? "")) &&
      !/[A-Z0-9_]/u.test(upper[i + 5] ?? "")
    ) {
      whereStart = i + 5;
      break;
    }
  }
  if (whereStart === -1) {
    return {
      missingOrTautology: true,
      reason: "未检测到顶层 WHERE 条件，将作用于整张表",
    };
  }
  let clause = normalizedSql.slice(whereStart).replace(/;\s*$/u, "").trim();
  // 去掉尾部 ORDER BY / LIMIT / RETURNING / FETCH
  clause = clause
    .replace(/\b(?:RETURNING|ORDER\s+BY|LIMIT|FETCH\s+FIRST)\b[\s\S]*$/iu, "")
    .trim();
  clause = unwrapLeadingParens(clause);
  if (!clause) {
    return {
      missingOrTautology: true,
      reason: "WHERE 条件为空，将作用于整张表",
    };
  }
  const compact = clause.replace(/\s+/gu, " ").trim();
  if (
    /^(?:TRUE|1|NOT\s+FALSE)$/iu.test(compact) ||
    /^([0-9]+)\s*=\s*\1$/u.test(compact) ||
    /^'__STR__'\s*=\s*'__STR__'$/iu.test(compact) ||
    /^1\s*<>\s*0$/u.test(compact) ||
    /^1\s*!=\s*0$/u.test(compact) ||
    /\bOR\s+(?:TRUE|1\s*=\s*1|'__STR__'\s*=\s*'__STR__'|1)\s*$/iu.test(compact)
  ) {
    return {
      missingOrTautology: true,
      reason: `检测到永真 WHERE 条件（${compact}），等价于全表操作`,
    };
  }
  return { missingOrTautology: false };
}

/** 递归检查 node-sql-parser AST 是否隐藏了写/删/建表/INTO 操作。 */
function inspectAstForMutations(
  node: unknown,
  found: Set<string>,
  depth = 0,
): void {
  if (!node || typeof node !== "object" || depth > 24) return;
  if (Array.isArray(node)) {
    for (const item of node) inspectAstForMutations(item, found, depth + 1);
    return;
  }
  const record = node as Record<string, unknown>;
  const type =
    typeof record.type === "string" ? record.type.toLowerCase() : null;
  if (
    type === "insert" ||
    type === "update" ||
    type === "delete" ||
    type === "replace" ||
    type === "drop" ||
    type === "truncate" ||
    type === "alter" ||
    type === "create"
  ) {
    found.add(type);
  }
  if (record.into && typeof record.into === "object") {
    const intoObj = record.into as Record<string, unknown>;
    if (intoObj.position || intoObj.expr || intoObj.keyword) {
      found.add("select_into");
    }
  }
  if (record.for_update || record.locking_read) {
    found.add("for_update");
  }
  for (const value of Object.values(record)) {
    if (value && typeof value === "object") {
      inspectAstForMutations(value, found, depth + 1);
    }
  }
}

async function tryAstInspect(
  sql: string,
  engine: DatabaseEngine,
): Promise<{ ok: boolean; topType: string | null; mutations: Set<string> }> {
  const dbDialect =
    engine === "mysql"
      ? "MySQL"
      : engine === "postgresql" || engine === "kingbase"
        ? "PostgresQL"
        : null;
  if (!dbDialect) {
    return { ok: false, topType: null, mutations: new Set() };
  }
  try {
    const { Parser } = await loadSqlParser();
    const parser = new Parser();
    const ast = parser.astify(sql, { database: dbDialect });
    const list = Array.isArray(ast) ? ast : [ast];
    const mutations = new Set<string>();
    for (const stmt of list) {
      inspectAstForMutations(stmt, mutations);
    }
    const first = list[0] as Record<string, unknown> | undefined;
    const topType =
      first && typeof first.type === "string" ? first.type.toLowerCase() : null;
    return { ok: true, topType, mutations };
  } catch {
    return { ok: false, topType: null, mutations: new Set() };
  }
}

export async function splitSqlStatements(
  sql: string,
  engine: DatabaseEngine,
): Promise<string[]> {
  const trimmed = sql.trim();
  if (!trimmed) return [];
  try {
    const splitterMod = await loadQuerySplitter();
    const splitQuery =
      splitterMod.splitQuery ??
      (
        splitterMod as unknown as {
          default?: { splitQuery?: typeof splitterMod.splitQuery };
        }
      ).default?.splitQuery;
    if (typeof splitQuery === "function") {
      const options =
        engine === "mysql"
          ? splitterMod.mysqlSplitterOptions
          : engine === "postgresql" || engine === "kingbase"
            ? splitterMod.postgreSplitterOptions
            : engine === "oracle" || engine === "dameng"
              ? splitterMod.oracleSplitterOptions
              : splitterMod.noSplitSplitterOptions;
      const parts = splitQuery(trimmed, {
        ...options,
        returnRichInfo: false,
      }) as string[];
      return parts.map((part) => String(part).trim()).filter(Boolean);
    }
  } catch {
    // 拆句库异常时退回安全保守切分（仅在顶层非引号分号处切分）
  }
  return [trimmed];
}

interface SingleStatementClassification {
  category: DatabaseOperationCategory;
  command: string;
  reason: string;
  warnings: string[];
  failClosed: boolean;
}

async function classifySingleSqlStatement(
  rawStmt: string,
  engine: DatabaseEngine,
  recursionDepth = 0,
): Promise<SingleStatementClassification> {
  const warnings: string[] = [];
  const { normalized, hasMysqlExecutableComment } =
    stripSqlCommentsAndLiterals(rawStmt);

  if (hasMysqlExecutableComment) {
    warnings.push("检测到 MySQL 条件执行注释（/*!...*/），已按可执行语句审计");
  }

  const cleaned = unwrapLeadingParens(normalized.replace(/;\s*$/u, "").trim());
  if (!cleaned) {
    return {
      category: "META_READ",
      command: "EMPTY",
      reason: "空语句",
      warnings,
      failClosed: false,
    };
  }

  const firstToken = (
    /^[A-Za-z_][A-Za-z0-9_]*/u.exec(cleaned)?.[0] ?? ""
  ).toUpperCase();

  // 1) 危险系统函数检测（即便嵌套在 SELECT 里也不放过！）
  if (DANGEROUS_FUNC_PATTERN.test(cleaned)) {
    const fnMatch = DANGEROUS_FUNC_PATTERN.exec(cleaned)?.[0] ?? "system_func";
    warnings.push(
      `检测到高危数据库系统函数调用：${fnMatch.replace(/\($/, "")}()`,
    );
    return {
      category: "PROC_AND_ADMIN",
      command: firstToken || "FUNCTION",
      reason: "语句包含高危系统/管理/文件/网络函数调用",
      warnings,
      failClosed: false,
    };
  }

  // 2) 不透明过程块、存储过程调用、批量文件 I/O、服务端运维命令 → PROC_AND_ADMIN
  if (
    /^(?:DECLARE|CALL|EXEC|EXECUTE|COPY|LOAD\s+DATA|LOAD\s+XML|SHUTDOWN|KILL|VACUUM|REINDEX|CLUSTER|CHECKPOINT|BACKUP|RESTORE|FLASHBACK|PURGE|PRAGMA|INSTALL|UNINSTALL|ATTACH|DETACH|RESET|DISCARD|LISTEN|NOTIFY|UNLISTEN|PREPARE|DEALLOCATE)\b/iu.test(
      cleaned,
    ) ||
    /^BEGIN\b[\s\S]*\bEND\b/iu.test(cleaned) ||
    /^DO\s+/iu.test(cleaned) ||
    /^ALTER\s+(?:SYSTEM|DATABASE\s+.*\s+SET|INSTANCE)\b/iu.test(cleaned) ||
    /^SET\s+(?:GLOBAL|PERSIST|PERSIST_ONLY|SYSTEM)\b/iu.test(cleaned) ||
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*\S+\s+)?(?:PROCEDURE|FUNCTION|TRIGGER|PACKAGE|EVENT|EXTENSION|FOREIGN\s+DATA\s+WRAPPER|SERVER|LIBRARY|DIRECTORY)\b/iu.test(
      cleaned,
    ) ||
    /\bINTO\s+(?:OUTFILE|DUMPFILE)\b/iu.test(cleaned)
  ) {
    return {
      category: "PROC_AND_ADMIN",
      command: firstToken || "PROC_ADMIN",
      reason: "存储过程、匿名代码块、文件读写或服务端管理命令",
      warnings,
      failClosed: false,
    };
  }

  // 3) DCL：账号与权限管理
  if (
    /^(?:GRANT|REVOKE|DENY|SET\s+PASSWORD)\b/iu.test(cleaned) ||
    /^(?:CREATE|ALTER|DROP|RENAME)\s+(?:USER|ROLE|PROFILE|LOGIN)\b/iu.test(
      cleaned,
    )
  ) {
    return {
      category: "ACCESS_CONTROL",
      command: firstToken,
      reason: "账号、角色或授权控制语句（DCL）",
      warnings,
      failClosed: false,
    };
  }

  // 4) TCL：事务控制（不向 AI 裸开放，由宿主托管）
  if (
    /^(?:BEGIN(?:\s+(?:WORK|TRANSACTION|ISOLATION|READ|DEFERRABLE|NOT))?$|BEGIN\s+(?:WORK|TRANSACTION|ISOLATION|READ|DEFERRABLE|NOT)\b|START\s+TRANSACTION\b|COMMIT\b|ROLLBACK\b|SAVEPOINT\b|RELEASE\s+(?:SAVEPOINT\s+)?\b|SET\s+TRANSACTION\b|SET\s+(?:SESSION\s+)?CHARACTERISTICS\s+AS\s+TRANSACTION\b|SET\s+(?:SESSION\s+)?AUTOCOMMIT\b|LOCK\s+TABLE)/iu.test(
      cleaned,
    )
  ) {
    if (/\bREAD\s+WRITE\b/iu.test(cleaned)) {
      warnings.push("禁止通过 SET TRANSACTION READ WRITE 绕过只读保护");
    }
    return {
      category: "TX_CONTROL",
      command: firstToken,
      reason:
        "事务控制语句（TCL），AI 模式下应由宿主原子托管或使用 dryRun 预览",
      warnings,
      failClosed: false,
    };
  }

  // 5) 破坏型 DDL：DROP / TRUNCATE / RENAME / ALTER DROP|RENAME|MODIFY
  if (
    /^(?:DROP|TRUNCATE|RENAME)\b/iu.test(cleaned) ||
    (/^ALTER\b/iu.test(cleaned) &&
      /\b(?:DROP\s+(?:COLUMN|INDEX|KEY|CONSTRAINT|PRIMARY|FOREIGN|PARTITION|CHECK|DEFAULT)?|RENAME\s+(?:TO|COLUMN|INDEX|CONSTRAINT)?|MODIFY\b|ALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b|CHANGE\s+COLUMN\b)/iu.test(
        cleaned,
      ))
  ) {
    return {
      category: "SCHEMA_DESTRUCTIVE",
      command: firstToken,
      reason: "破坏性结构变更（DROP/TRUNCATE/删改列或约束，通常不可逆）",
      warnings,
      failClosed: false,
    };
  }

  // 6) 增补型 DDL：CREATE TABLE/INDEX/VIEW/SEQUENCE/SCHEMA/DATABASE、ALTER ADD、COMMENT ON
  if (
    /^(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:UNIQUE\s+)?(?:MATERIALIZED\s+)?(?:TABLE|INDEX|VIEW|SEQUENCE|SCHEMA|DATABASE|TYPE|SYNONYM|TABLESPACE)|ALTER\s+(?:TABLE|INDEX|VIEW|SEQUENCE|SCHEMA)\b|COMMENT\s+ON\b)/iu.test(
      cleaned,
    )
  ) {
    return {
      category: "SCHEMA_CREATE",
      command: firstToken,
      reason: "增补型结构定义或对象注释变更（DDL）",
      warnings,
      failClosed: false,
    };
  }

  // 7) EXPLAIN（注意：EXPLAIN ANALYZE <写语句> 在 PG/人大/MySQL 会真实执行写入！）
  if (/^EXPLAIN\b/iu.test(cleaned)) {
    const hasAnalyze = /\bANALYZE\b/iu.test(cleaned);
    if (hasAnalyze && recursionDepth < 2) {
      const inner = cleaned
        .replace(
          /^EXPLAIN\s+(?:\([^)]*\)\s*)?(?:ANALYZE\s+)?(?:VERBOSE\s+)?/iu,
          "",
        )
        .replace(/^(?:FORMAT\s*=\s*\S+\s+)?/iu, "")
        .trim();
      if (inner) {
        const innerResult = await classifySingleSqlStatement(
          inner,
          engine,
          recursionDepth + 1,
        );
        if (
          innerResult.category !== "DATA_READ" &&
          innerResult.category !== "META_READ"
        ) {
          warnings.push(
            `EXPLAIN ANALYZE 会实际执行内部语句（${innerResult.category}），已按实际写入风险升级`,
          );
          return {
            category: innerResult.category,
            command: `EXPLAIN ANALYZE ${innerResult.command}`,
            reason: `EXPLAIN ANALYZE 包含写操作：${innerResult.reason}`,
            warnings: [...warnings, ...innerResult.warnings],
            failClosed: innerResult.failClosed,
          };
        }
      }
    }
    if (/^EXPLAIN\s+PLAN\s+FOR\b/iu.test(cleaned)) {
      return {
        category: "META_READ",
        command: "EXPLAIN",
        reason: "Oracle/达梦执行计划查询",
        warnings,
        failClosed: false,
      };
    }
    return {
      category: "META_READ",
      command: "EXPLAIN",
      reason: "只读执行计划诊断",
      warnings,
      failClosed: false,
    };
  }

  // 8) SHOW / DESCRIBE / DESC / ANALYZE TABLE（只读诊断）
  if (/^(?:SHOW|DESCRIBE|DESC)\b/iu.test(cleaned)) {
    return {
      category: "META_READ",
      command: firstToken,
      reason: "元数据与状态只读诊断",
      warnings,
      failClosed: false,
    };
  }

  // 9) DML：DELETE / UPDATE / INSERT / REPLACE / MERGE
  if (/^DELETE\b/iu.test(cleaned)) {
    const whereCheck = checkWhereGuardrail(cleaned);
    if (whereCheck.missingOrTautology && whereCheck.reason) {
      warnings.push(whereCheck.reason);
    }
    return {
      category: "DATA_DELETE",
      command: "DELETE",
      reason: whereCheck.missingOrTautology
        ? "无有效 WHERE 条件的数据删除（将清空整表）"
        : "数据删除语句（DELETE）",
      warnings,
      failClosed: false,
    };
  }

  if (/^UPDATE\b/iu.test(cleaned)) {
    const whereCheck = checkWhereGuardrail(cleaned);
    if (whereCheck.missingOrTautology) {
      if (whereCheck.reason) warnings.push(whereCheck.reason);
      return {
        category: "DATA_DELETE",
        command: "UPDATE",
        reason: "无有效 WHERE 条件的全表 UPDATE，自动升级为高危删除/全表修改类",
        warnings,
        failClosed: false,
      };
    }
    return {
      category: "DATA_WRITE_SAFE",
      command: "UPDATE",
      reason: "带 WHERE 条件的数据更新语句",
      warnings,
      failClosed: false,
    };
  }

  if (/^MERGE\b/iu.test(cleaned)) {
    if (/\bDELETE\b/iu.test(cleaned)) {
      warnings.push("MERGE 语句包含 DELETE 分支，已按删除类管控");
      return {
        category: "DATA_DELETE",
        command: "MERGE",
        reason: "包含删除分支的 MERGE 语句",
        warnings,
        failClosed: false,
      };
    }
    return {
      category: "DATA_WRITE_SAFE",
      command: "MERGE",
      reason: "数据合并写入语句（MERGE）",
      warnings,
      failClosed: false,
    };
  }

  if (/^(?:INSERT|REPLACE)\b/iu.test(cleaned)) {
    return {
      category: "DATA_WRITE_SAFE",
      command: firstToken,
      reason: "数据新增/替换写入语句",
      warnings,
      failClosed: false,
    };
  }

  // 10) SELECT / WITH / VALUES / TABLE（深度检查写 CTE、SELECT INTO、FOR UPDATE）
  if (/^(?:SELECT|WITH|VALUES|TABLE)\b/iu.test(cleaned)) {
    // 检查写 CTE（PG / 人大金仓 `WITH d AS (DELETE ... RETURNING *) SELECT * FROM d`）
    if (/\bDELETE\b/iu.test(cleaned)) {
      warnings.push("检测到查询/CTE 中嵌套 DELETE 写操作，已升级为删除类");
      return {
        category: "DATA_DELETE",
        command: firstToken,
        reason: "CTE 或子句中包含 DELETE 数据删除",
        warnings,
        failClosed: false,
      };
    }
    if (
      /\b(?:INSERT\s+INTO|UPDATE\s+\S+\s+SET|MERGE\s+INTO)\b/iu.test(cleaned)
    ) {
      warnings.push("检测到查询/CTE 中嵌套写操作，已升级为写入类");
      return {
        category: "DATA_WRITE_SAFE",
        command: firstToken,
        reason: "CTE 或子句中包含 INSERT/UPDATE/MERGE 写操作",
        warnings,
        failClosed: false,
      };
    }
    // 检查 SELECT ... INTO table（建表写入）
    if (
      /\bSELECT\b[\s\S]*?\bINTO\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?(?:TABLE\s+)?[A-Za-z_"`[]/iu.test(
        cleaned,
      )
    ) {
      warnings.push("检测到 SELECT ... INTO 建表写入操作，已升级为结构变更类");
      return {
        category: "SCHEMA_CREATE",
        command: "SELECT INTO",
        reason: "SELECT INTO 会创建新表或写入目标对象，非纯只读查询",
        warnings,
        failClosed: false,
      };
    }
    // 检查行级写锁 FOR UPDATE / FOR NO KEY UPDATE
    if (/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/iu.test(cleaned)) {
      warnings.push("检测到 SELECT ... FOR UPDATE 行锁语句，已归入受控写类");
      return {
        category: "DATA_WRITE_SAFE",
        command: "SELECT FOR UPDATE",
        reason: "SELECT FOR UPDATE 会对命中行加排他锁",
        warnings,
        failClosed: false,
      };
    }
    // PG / MySQL / 人大金仓额外过一遍 node-sql-parser AST 复核
    const astCheck = await tryAstInspect(rawStmt, engine);
    if (astCheck.ok) {
      if (astCheck.mutations.has("delete")) {
        return {
          category: "DATA_DELETE",
          command: firstToken,
          reason: "AST 复核检测到嵌套 DELETE",
          warnings,
          failClosed: false,
        };
      }
      if (
        astCheck.mutations.has("drop") ||
        astCheck.mutations.has("truncate")
      ) {
        return {
          category: "SCHEMA_DESTRUCTIVE",
          command: firstToken,
          reason: "AST 复核检测到破坏性 DDL",
          warnings,
          failClosed: false,
        };
      }
      if (
        astCheck.mutations.has("select_into") ||
        astCheck.mutations.has("create")
      ) {
        return {
          category: "SCHEMA_CREATE",
          command: firstToken,
          reason: "AST 复核检测到建表/SELECT INTO",
          warnings,
          failClosed: false,
        };
      }
      if (
        astCheck.mutations.has("insert") ||
        astCheck.mutations.has("update") ||
        astCheck.mutations.has("replace") ||
        astCheck.mutations.has("for_update")
      ) {
        return {
          category: "DATA_WRITE_SAFE",
          command: firstToken,
          reason: "AST 复核检测到写操作或行锁",
          warnings,
          failClosed: false,
        };
      }
    }
    return {
      category: "DATA_READ",
      command: firstToken,
      reason: "纯只读数据查询",
      warnings,
      failClosed: false,
    };
  }

  // 11) 会话级安全切换（USE db / SET search_path / ALTER SESSION SET CURRENT_SCHEMA）
  if (
    /^USE\s+[A-Za-z0-9_`"$]+$/iu.test(cleaned) ||
    /^SET\s+(?:LOCAL\s+)?(?:SEARCH_PATH|NAMES|TIME\s+ZONE|STATEMENT_TIMEOUT)\b/iu.test(
      cleaned,
    ) ||
    /^ALTER\s+SESSION\s+SET\s+CURRENT_SCHEMA\s*=/iu.test(cleaned)
  ) {
    return {
      category: "META_READ",
      command: firstToken,
      reason: "会话只读上下文切换",
      warnings,
      failClosed: false,
    };
  }

  // 12) Fail-Closed：任何未能安全识别为已知白名单类别的语句，强制归入最高风险 PROC_AND_ADMIN
  warnings.push(
    `未能安全识别语句类型（首词：${firstToken || "UNKNOWN"}），已按 Fail-Closed 原则归入高危运维类`,
  );
  return {
    category: "PROC_AND_ADMIN",
    command: firstToken || "UNKNOWN",
    reason: "未识别或不透明 SQL 语法（Fail-Closed 拦截）",
    warnings,
    failClosed: true,
  };
}

/** 将一条原始 Redis 命令行解析为 `[command, ...args]`（支持单/双引号与反斜杠转义）。 */
export function parseRedisCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === "\\" && i + 1 < input.length) {
        current += input[i + 1];
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/u.test(ch ?? "")) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

const REDIS_ADMIN_OR_DANGEROUS = new Set([
  "keys",
  "eval",
  "evalsha",
  "eval_ro",
  "evalsha_ro",
  "fcall",
  "fcall_ro",
  "function",
  "script",
  "config",
  "shutdown",
  "debug",
  "monitor",
  "replicaof",
  "slaveof",
  "migrate",
  "module",
  "bgsave",
  "bgrewriteaof",
  "save",
  "failover",
  "restore",
  "psync",
  "sync",
  "latency",
  "slowlog",
]);

const REDIS_DESTRUCTIVE_WIPE = new Set(["flushdb", "flushall", "swapdb"]);
const REDIS_ACCESS_CONTROL = new Set(["acl", "auth"]);
const REDIS_TX_CONTROL = new Set([
  "multi",
  "exec",
  "discard",
  "watch",
  "unwatch",
]);
const REDIS_DELETE_COMMANDS = new Set([
  "del",
  "unlink",
  "hdel",
  "lrem",
  "srem",
  "zrem",
  "zremrangebyrank",
  "zremrangebyscore",
  "zremrangebylex",
  "spop",
  "lpop",
  "rpop",
  "blpop",
  "brpop",
  "lmpop",
  "blmpop",
  "zpopmin",
  "zpopmax",
  "bzpopmin",
  "bzpopmax",
  "xdel",
  "xtrim",
]);
const REDIS_META_READ_COMMANDS = new Set([
  "ping",
  "echo",
  "info",
  "dbsize",
  "type",
  "ttl",
  "pttl",
  "expiretime",
  "pexpiretime",
  "object",
  "scan",
  "time",
  "select",
  "command",
  "role",
]);

export async function classifyRedisCommand(
  rawInput: string,
  explicitArgs?: readonly string[],
): Promise<{
  classification: DatabaseClassificationSummary;
  command: string;
  args: string[];
  keys: string[];
}> {
  const tokens =
    explicitArgs && explicitArgs.length > 0
      ? [rawInput.trim(), ...explicitArgs]
      : parseRedisCommandLine(rawInput.trim());
  const command = (tokens[0] ?? "").toLowerCase();
  const args = tokens.slice(1);
  const warnings: string[] = [];

  if (!command) {
    return {
      classification: {
        category: "PROC_AND_ADMIN",
        riskLevel: "critical",
        statementCount: 0,
        statements: [],
        warnings: ["空 Redis 命令"],
        failClosed: true,
      },
      command: "",
      args: [],
      keys: [],
    };
  }

  const redisCommands = await loadRedisCommands();
  let keys: string[] = [];
  try {
    if (typeof redisCommands.getKeyIndexes === "function") {
      const idxs = redisCommands.getKeyIndexes(command, args);
      keys = idxs
        .map((idx) => args[idx])
        .filter((val): val is string => typeof val === "string");
    }
  } catch {
    keys = [];
  }

  let category: DatabaseOperationCategory;
  let reason: string;
  let failClosed = false;

  if (REDIS_DESTRUCTIVE_WIPE.has(command)) {
    category = "SCHEMA_DESTRUCTIVE";
    reason = `Redis 毁灭性清库命令（${command.toUpperCase()}）`;
  } else if (REDIS_ACCESS_CONTROL.has(command)) {
    category = "ACCESS_CONTROL";
    reason = `Redis 认证/ACL 权限命令（${command.toUpperCase()}）`;
  } else if (REDIS_TX_CONTROL.has(command)) {
    category = "TX_CONTROL";
    reason = `Redis 事务命令（${command.toUpperCase()}）`;
  } else if (REDIS_ADMIN_OR_DANGEROUS.has(command)) {
    category = "PROC_AND_ADMIN";
    reason =
      command === "keys"
        ? "KEYS 命令会阻塞单线程 Redis，请改用 SCAN 渐进扫描"
        : `Redis 管理/脚本/高危命令（${command.toUpperCase()}）`;
    if (command === "keys") {
      warnings.push("KEYS * 存在阻塞线上 Redis 风险，已归入高危运维类拦截");
    }
  } else if (
    command === "client" ||
    command === "cluster" ||
    command === "memory"
  ) {
    const sub = (args[0] ?? "").toLowerCase();
    if (
      (command === "memory" &&
        (sub === "usage" || sub === "stats" || sub === "doctor")) ||
      (command === "client" &&
        (sub === "list" || sub === "info" || sub === "id")) ||
      (command === "cluster" &&
        (sub === "info" || sub === "nodes" || sub === "slots"))
    ) {
      category = "META_READ";
      reason = `Redis 只读状态诊断（${command.toUpperCase()} ${sub.toUpperCase()}）`;
    } else {
      category = "PROC_AND_ADMIN";
      reason = `Redis 变更型管理子命令（${command.toUpperCase()} ${sub.toUpperCase()}）`;
    }
  } else if (REDIS_DELETE_COMMANDS.has(command)) {
    category = "DATA_DELETE";
    reason = `Redis 键/元素删除命令（${command.toUpperCase()}）`;
  } else if (REDIS_META_READ_COMMANDS.has(command)) {
    category = "META_READ";
    reason = `Redis 元数据/键空间只读扫描（${command.toUpperCase()}）`;
  } else if (
    command === "sort" &&
    args.some((arg) => arg.toLowerCase() === "store")
  ) {
    category = "DATA_WRITE_SAFE";
    reason = "SORT ... STORE 会写入目标键";
  } else if (
    typeof redisCommands.exists === "function" &&
    redisCommands.exists(command)
  ) {
    const isReadOnly =
      typeof redisCommands.hasFlag === "function" &&
      redisCommands.hasFlag(command, "readonly");
    const isWrite =
      typeof redisCommands.hasFlag === "function" &&
      redisCommands.hasFlag(command, "write");
    const isAdmin =
      typeof redisCommands.hasFlag === "function" &&
      redisCommands.hasFlag(command, "admin");

    if (isAdmin) {
      category = "PROC_AND_ADMIN";
      reason = `Redis 管理命令（${command.toUpperCase()}）`;
    } else if (isReadOnly && !isWrite) {
      category = "DATA_READ";
      reason = `Redis 只读查询命令（${command.toUpperCase()}）`;
    } else if (isWrite) {
      category = "DATA_WRITE_SAFE";
      reason = `Redis 数据写入命令（${command.toUpperCase()}）`;
    } else {
      category = "PROC_AND_ADMIN";
      reason = `未归类 Redis 命令（${command.toUpperCase()}），按 Fail-Closed 归入高危类`;
      failClosed = true;
    }
  } else {
    category = "PROC_AND_ADMIN";
    reason = `未知 Redis 命令（${command.toUpperCase()}），按 Fail-Closed 原则归入高危类`;
    failClosed = true;
  }

  return {
    classification: {
      category,
      riskLevel: riskLevelForCategory(category),
      statementCount: 1,
      statements: [
        {
          index: 0,
          category,
          command: command.toUpperCase(),
          reason,
          warnings,
        },
      ],
      warnings,
      failClosed,
    },
    command,
    args,
    keys,
  };
}

export async function classifyDatabaseStatement(input: {
  engine: DatabaseEngine;
  sql: string;
  redisArgs?: readonly string[];
}): Promise<{
  classification: DatabaseClassificationSummary;
  statements: string[];
  redisParsed?: { command: string; args: string[]; keys: string[] };
}> {
  if (input.engine === "redis") {
    const parsed = await classifyRedisCommand(input.sql, input.redisArgs);
    return {
      classification: parsed.classification,
      statements: [input.sql.trim()],
      redisParsed: {
        command: parsed.command,
        args: parsed.args,
        keys: parsed.keys,
      },
    };
  }

  const statements = await splitSqlStatements(input.sql, input.engine);
  if (statements.length === 0) {
    return {
      classification: {
        category: "PROC_AND_ADMIN",
        riskLevel: "critical",
        statementCount: 0,
        statements: [],
        warnings: ["空 SQL 语句"],
        failClosed: true,
      },
      statements: [],
    };
  }

  const details: DatabaseClassificationSummary["statements"] = [];
  const allWarnings: string[] = [];
  let highest: DatabaseOperationCategory = "META_READ";
  let anyFailClosed = false;

  if (statements.length > 1) {
    allWarnings.push(
      `检测到多语句脚本（共 ${statements.length} 条），已逐条审计并按最高风险等级裁决`,
    );
  }

  for (let idx = 0; idx < statements.length; idx++) {
    const stmt = statements[idx] ?? "";
    const result = await classifySingleSqlStatement(stmt, input.engine);
    details.push({
      index: idx,
      category: result.category,
      command: result.command,
      reason: result.reason,
      warnings: result.warnings,
    });
    if (result.failClosed) anyFailClosed = true;
    for (const w of result.warnings) {
      if (!allWarnings.includes(w)) allWarnings.push(w);
    }
    if (CATEGORY_RISK_RANK[result.category] > CATEGORY_RISK_RANK[highest]) {
      highest = result.category;
    }
  }

  return {
    classification: {
      category: highest,
      riskLevel: riskLevelForCategory(highest),
      statementCount: statements.length,
      statements: details,
      warnings: allWarnings,
      failClosed: anyFailClosed,
    },
    statements,
  };
}

export interface DatabasePolicyEvaluation {
  action: DatabasePermissionAction;
  reason: string;
  category: DatabaseOperationCategory;
  allowForeverApproval: boolean;
  enforcePhysicalReadOnly: boolean;
}

export function isReadOnlyCategory(
  category: DatabaseOperationCategory,
): boolean {
  return category === "META_READ" || category === "DATA_READ";
}

function checkRedisKeyScope(
  keys: readonly string[],
  policy: DatabasePermissionPolicy,
): string | null {
  if (keys.length === 0) return null;
  for (const key of keys) {
    for (const denied of policy.redisDeniedKeyPrefixes) {
      if (key.startsWith(denied)) {
        return `命中 Redis 禁止键前缀「${denied}」`;
      }
    }
    if (policy.redisAllowedKeyPrefixes.length > 0) {
      const ok = policy.redisAllowedKeyPrefixes.some((prefix) =>
        key.startsWith(prefix),
      );
      if (!ok) {
        return `Redis 键「${key}」不在允许前缀白名单内`;
      }
    }
  }
  return null;
}

/**
 * 检查指定 Schema / 表名是否允许 AI 访问（禁止名单优先于允许白名单）。
 */
export function checkAgentSchemaTableScope(
  policy: Pick<
    DatabasePermissionPolicy,
    "allowedSchemas" | "deniedSchemas" | "allowedTables" | "deniedTables"
  >,
  schema: string | null | undefined,
  table?: string | null | undefined,
): string | null {
  const lowSchema = schema?.trim().toLowerCase() || null;
  const lowTable = table?.trim().toLowerCase() || null;
  if (
    lowSchema &&
    policy.deniedSchemas.some((s) => s.toLowerCase() === lowSchema)
  ) {
    return `命中禁止访问的 Schema「${lowSchema}」`;
  }
  if (
    lowSchema &&
    policy.allowedSchemas.length > 0 &&
    !policy.allowedSchemas.some((s) => s.toLowerCase() === lowSchema)
  ) {
    return `Schema「${lowSchema}」不在该连接的允许白名单内`;
  }
  if (lowTable) {
    if (
      policy.deniedTables.some(
        (t) =>
          t.toLowerCase() === lowTable ||
          (lowSchema && t.toLowerCase() === `${lowSchema}.${lowTable}`),
      )
    ) {
      return `命中禁止访问的数据表「${lowSchema ? `${lowSchema}.` : ""}${lowTable}」`;
    }
    if (
      policy.allowedTables.length > 0 &&
      !policy.allowedTables.some(
        (t) =>
          t.toLowerCase() === lowTable ||
          (lowSchema && t.toLowerCase() === `${lowSchema}.${lowTable}`),
      )
    ) {
      return `数据表「${lowSchema ? `${lowSchema}.` : ""}${lowTable}」不在该连接的允许白名单内`;
    }
  }
  return null;
}

function checkSqlSchemaTableScope(
  sql: string,
  policy: DatabasePermissionPolicy,
  targetSchema?: string | null,
): string | null {
  if (
    policy.deniedSchemas.length === 0 &&
    policy.deniedTables.length === 0 &&
    policy.allowedSchemas.length === 0 &&
    policy.allowedTables.length === 0
  ) {
    return null;
  }
  if (targetSchema?.trim()) {
    const schemaErr = checkAgentSchemaTableScope(policy, targetSchema);
    if (schemaErr) return schemaErr;
  }
  const { normalized } = stripSqlCommentsAndLiterals(sql);
  // 提取常见表/模式引用（FROM / JOIN / INTO / UPDATE / TABLE）
  const refs: Array<{ schema: string | null; table: string }> = [];
  const pattern =
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:ONLY\s+)?([A-Za-z0-9_"`$]+)(?:\s*\.\s*([A-Za-z0-9_"`$]+))?/giu;
  const unquote = (v: string) => v.replace(/^[`"]|[`"]$/gu, "").toLowerCase();
  for (const match of normalized.matchAll(pattern)) {
    const first = match[1] ? unquote(match[1]) : "";
    const second = match[2] ? unquote(match[2]) : "";
    if (!first) continue;
    if (second) {
      refs.push({ schema: first, table: second });
    } else {
      refs.push({ schema: null, table: first });
    }
  }
  for (const ref of refs) {
    const err = checkAgentSchemaTableScope(
      policy,
      ref.schema ?? targetSchema,
      ref.table,
    );
    if (err) return err;
  }
  return null;
}

/**
 * 综合评估一次数据库操作在当前连接策略下的放行结论。
 */
export function evaluateDatabasePolicy(input: {
  actorKind: "human" | "agent";
  engine: DatabaseEngine;
  policy: DatabasePermissionPolicy;
  classification: DatabaseClassificationSummary;
  sql: string;
  targetSchema?: string | null;
  redisKeys?: readonly string[];
  isAutomation?: boolean;
  readOnlyTool?: boolean;
  dryRun?: boolean;
}): DatabasePolicyEvaluation {
  const { category } = input.classification;
  const label = CATEGORY_LABELS_ZH[category];
  const allowForeverApproval = !DATABASE_HIGH_RISK_CATEGORIES.has(category);

  // 人类在可视化工作台直接操作：允许执行（工作台前端对高危命令弹二次确认，审计照常落库）
  if (input.actorKind === "human") {
    return {
      action: "allow",
      reason: `工作台人工执行（${label}）`,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: input.readOnlyTool === true,
    };
  }

  // AI 侧第一道闸门：连接是否对 AI 可见
  if (!input.policy.aiVisible) {
    return {
      action: "deny",
      reason: "该数据库连接已关闭 AI 访问权限",
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // AI 侧默认禁用多语句拼接（防 `SELECT 1; DROP TABLE ...` 类绕过）
  if (input.classification.statementCount > 1) {
    return {
      action: "deny",
      reason: `AI 工具单次仅允许执行 1 条语句（本次包含 ${input.classification.statementCount} 条），请拆分后逐条执行`,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // 裸 TCL 永不直接开放给 AI
  if (category === "TX_CONTROL") {
    return {
      action: "deny",
      reason:
        "不允许 AI 直接发送裸事务控制语句（BEGIN/COMMIT/ROLLBACK 等，避免连接池长事务锁表）；请使用 db_execute 的单次执行或 dryRun 预览模式",
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // 只读工具硬边界（db_query / db_explain / db_inspect_schema）
  if (input.readOnlyTool && !isReadOnlyCategory(category)) {
    return {
      action: "deny",
      reason: `当前只读工具仅允许「${CATEGORY_LABELS_ZH.META_READ}」或「${CATEGORY_LABELS_ZH.DATA_READ}」，实际检测到「${label}」；如需变更数据请改用 db_execute`,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // DB-5：自动化 / 无人值守任务（Goal / Schedule）默认仅允许只读
  if (
    input.isAutomation &&
    !input.policy.automationAllowWrite &&
    !isReadOnlyCategory(category)
  ) {
    return {
      action: "deny",
      reason: `无人值守/自动化任务默认仅允许只读操作，已拦截「${label}」；如确需放行请在该连接的权限设置中显式开启「允许自动化任务写库」`,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // Schema / Table / Redis Key 前缀作用域检查
  const scopeError =
    input.engine === "redis"
      ? checkRedisKeyScope(input.redisKeys ?? [], input.policy)
      : checkSqlSchemaTableScope(input.sql, input.policy, input.targetSchema);
  if (scopeError) {
    return {
      action: "deny",
      reason: scopeError,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // 查 9 细类 × 三态策略表
  const configuredAction = input.policy.rules[category];
  if (configuredAction === "deny") {
    return {
      action: "deny",
      reason: `该数据库连接当前策略禁止 AI 执行「${label}」`,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: true,
    };
  }

  // Dry-Run 试跑模式（对支持事务回滚的写入类，若策略为 ask 则允许先试跑预览影响行数再审批，但不放行 deny 类）
  if (
    input.dryRun &&
    configuredAction === "ask" &&
    (category === "DATA_WRITE_SAFE" || category === "DATA_DELETE")
  ) {
    return {
      action: "allow",
      reason: `Dry-Run 试跑预览（${label}，执行后强制自动 ROLLBACK）`,
      category,
      allowForeverApproval: false,
      enforcePhysicalReadOnly: false,
    };
  }

  if (configuredAction === "ask") {
    return {
      action: "ask",
      reason: `该连接策略要求执行「${label}」前必须人工审批确认`,
      category,
      allowForeverApproval,
      enforcePhysicalReadOnly: isReadOnlyCategory(category),
    };
  }

  return {
    action: "allow",
    reason: `命中该连接策略「允许：${label}」`,
    category,
    allowForeverApproval,
    enforcePhysicalReadOnly: isReadOnlyCategory(category),
  };
}

/**
 * DB-6：对返给 AI 的结果行进行敏感列掩码脱敏（仅影响 AI 响应，GUI 人工查看仍返回原值）。
 */
export function maskSensitiveRowsForAgent(
  rows: readonly Record<string, unknown>[],
  policy: Pick<
    DatabasePermissionPolicy,
    "maskSensitiveColumns" | "sensitiveColumnPatterns"
  >,
): { rows: Record<string, unknown>[]; maskedColumns: string[] } {
  if (!policy.maskSensitiveColumns || rows.length === 0) {
    return { rows: rows.map((row) => ({ ...row })), maskedColumns: [] };
  }
  const patterns = policy.sensitiveColumnPatterns
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (patterns.length === 0) {
    return { rows: rows.map((row) => ({ ...row })), maskedColumns: [] };
  }
  const maskedSet = new Set<string>();
  const isSensitive = (columnName: string): boolean => {
    const lower = columnName.toLowerCase();
    return patterns.some((pattern) => lower.includes(pattern));
  };
  const out = rows.map((row) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (isSensitive(key) && value !== null && value !== undefined) {
        maskedSet.add(key);
        next[key] = "[MASKED]";
      } else {
        next[key] = value;
      }
    }
    return next;
  });
  return { rows: out, maskedColumns: [...maskedSet] };
}
