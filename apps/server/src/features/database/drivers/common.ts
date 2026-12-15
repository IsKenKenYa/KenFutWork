import type {
  DatabaseEngine,
  DatabaseStagedRowChange,
  DatabaseTableFilter,
} from "@kenfutwork/shared";

/**
 * 六库方言通用 SQL 构造与结果规范化工具：
 * - 所有标识符严格按方言加引号并转义内部引号；
 * - 所有表格筛选与暂存编辑值走参数化绑定，杜绝拼接注入；
 * - 统一处理 BigInt / Date / Buffer / LOB 等不可直接 JSON 序列化的值。
 */

export function quoteIdentifier(engine: DatabaseEngine, ident: string): string {
  if (engine === "mysql") {
    return `\`${ident.replace(/`/gu, "``")}\``;
  }
  return `"${ident.replace(/"/gu, '""')}"`;
}

export function qualifyTable(
  engine: DatabaseEngine,
  schema: string | undefined,
  table: string,
): string {
  const cleanSchema = schema?.trim();
  if (cleanSchema) {
    return `${quoteIdentifier(engine, cleanSchema)}.${quoteIdentifier(engine, table)}`;
  }
  return quoteIdentifier(engine, table);
}

export function placeholderFor(
  engine: DatabaseEngine,
  indexOneBased: number,
): string {
  if (engine === "postgresql" || engine === "kingbase") {
    return `$${indexOneBased}`;
  }
  if (engine === "oracle") {
    return `:p${indexOneBased}`;
  }
  // MySQL 与达梦 dmdb 使用位置问号占位
  return "?";
}

/** 格式化一个字面量用于 SQL 预览展示（真实执行走参数化，不走本函数）。 */
export function formatLiteralPreview(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (typeof value === "object") {
    const json = JSON.stringify(value);
    return `'${json.replace(/'/gu, "''")}'`;
  }
  return `'${String(value).replace(/'/gu, "''")}'`;
}

export function serializeCellValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) {
    const maxPreview = 256;
    const hex = value.subarray(0, maxPreview).toString("hex");
    return value.length > maxPreview
      ? `[BLOB ${value.length} bytes: 0x${hex}…]`
      : `0x${hex}`;
  }
  if (value instanceof Uint8Array) {
    return serializeCellValue(Buffer.from(value));
  }
  if (typeof value === "object") {
    try {
      return JSON.parse(
        JSON.stringify(value, (_k, v) =>
          typeof v === "bigint" ? v.toString() : v,
        ),
      );
    } catch {
      return String(value);
    }
  }
  return value;
}

export function normalizeRowsWithLimits(
  rawRows: readonly Record<string, unknown>[],
  maxRows: number,
  maxBytes: number,
): {
  rows: Record<string, unknown>[];
  truncated: boolean;
  truncatedReason: string | null;
} {
  const rows: Record<string, unknown>[] = [];
  let byteCount = 2;
  let truncated = false;
  let truncatedReason: string | null = null;

  for (let i = 0; i < rawRows.length; i++) {
    if (rows.length >= maxRows) {
      truncated = true;
      truncatedReason = `结果超过单次行数上限（${maxRows} 行），请补充 WHERE 条件或分页查询`;
      break;
    }
    const raw = rawRows[i] ?? {};
    const normalized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      normalized[k] = serializeCellValue(v);
    }
    const serializedLen = Buffer.byteLength(JSON.stringify(normalized), "utf8");
    if (rows.length > 0 && byteCount + serializedLen > maxBytes) {
      truncated = true;
      truncatedReason = `结果体积超过单次上限（${Math.round(maxBytes / 1024)} KB），已截断前 ${rows.length} 行`;
      break;
    }
    byteCount += serializedLen + 1;
    rows.push(normalized);
  }

  return { rows, truncated, truncatedReason };
}

export function buildParameterizedWhere(
  engine: DatabaseEngine,
  filters: readonly DatabaseTableFilter[],
  startParamIndex = 1,
): { whereSql: string; params: unknown[]; nextIndex: number } {
  if (filters.length === 0) {
    return { whereSql: "", params: [], nextIndex: startParamIndex };
  }
  const clauses: string[] = [];
  const params: unknown[] = [];
  let idx = startParamIndex;

  for (const filter of filters) {
    const col = quoteIdentifier(engine, filter.column);
    if (filter.operator === "is_null") {
      clauses.push(`${col} IS NULL`);
      continue;
    }
    if (filter.operator === "is_not_null") {
      clauses.push(`${col} IS NOT NULL`);
      continue;
    }
    const ph = placeholderFor(engine, idx++);
    switch (filter.operator) {
      case "eq":
        clauses.push(`${col} = ${ph}`);
        params.push(filter.value ?? "");
        break;
      case "neq":
        clauses.push(`${col} <> ${ph}`);
        params.push(filter.value ?? "");
        break;
      case "gt":
        clauses.push(`${col} > ${ph}`);
        params.push(filter.value ?? "");
        break;
      case "gte":
        clauses.push(`${col} >= ${ph}`);
        params.push(filter.value ?? "");
        break;
      case "lt":
        clauses.push(`${col} < ${ph}`);
        params.push(filter.value ?? "");
        break;
      case "lte":
        clauses.push(`${col} <= ${ph}`);
        params.push(filter.value ?? "");
        break;
      case "contains": {
        const val = `%${filter.value ?? ""}%`;
        if (engine === "postgresql" || engine === "kingbase") {
          clauses.push(`CAST(${col} AS TEXT) ILIKE ${ph}`);
        } else {
          clauses.push(`${col} LIKE ${ph}`);
        }
        params.push(val);
        break;
      }
    }
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    params,
    nextIndex: idx,
  };
}

export interface BuiltMutationStatement {
  sql: string;
  params: unknown[];
  previewSql: string;
}

/** 将 GUI 暂存改动列表编译成参数化 SQL + 预览 SQL（均基于 match 精确条件定位，禁止无条件更新/删除）。 */
export function compileStagedMutations(
  engine: DatabaseEngine,
  schema: string | undefined,
  table: string,
  changes: readonly DatabaseStagedRowChange[],
): BuiltMutationStatement[] {
  const target = qualifyTable(engine, schema, table);
  const compiled: BuiltMutationStatement[] = [];

  for (const change of changes) {
    if (change.kind === "insert") {
      const entries = Object.entries(change.values);
      if (entries.length === 0) continue;
      const cols = entries.map(([col]) => quoteIdentifier(engine, col));
      const params: unknown[] = [];
      const placeholders: string[] = [];
      const previewVals: string[] = [];
      entries.forEach(([, val], idx) => {
        placeholders.push(placeholderFor(engine, idx + 1));
        params.push(val);
        previewVals.push(formatLiteralPreview(val));
      });
      compiled.push({
        sql: `INSERT INTO ${target} (${cols.join(", ")}) VALUES (${placeholders.join(", ")})`,
        params,
        previewSql: `INSERT INTO ${target} (${cols.join(", ")}) VALUES (${previewVals.join(", ")});`,
      });
      continue;
    }

    const matchEntries = Object.entries(change.match);
    if (matchEntries.length === 0) {
      throw new Error(
        "暂存修改/删除缺少行定位条件（主键或原行值），已拒绝生成无 WHERE 语句。",
      );
    }

    if (change.kind === "update") {
      const changeEntries = Object.entries(change.changes);
      if (changeEntries.length === 0) continue;
      const params: unknown[] = [];
      let pIdx = 1;
      const setClauses: string[] = [];
      const setPreview: string[] = [];
      for (const [col, val] of changeEntries) {
        const qCol = quoteIdentifier(engine, col);
        setClauses.push(`${qCol} = ${placeholderFor(engine, pIdx++)}`);
        params.push(val);
        setPreview.push(`${qCol} = ${formatLiteralPreview(val)}`);
      }
      const whereClauses: string[] = [];
      const wherePreview: string[] = [];
      for (const [col, val] of matchEntries) {
        const qCol = quoteIdentifier(engine, col);
        if (val === null || val === undefined) {
          whereClauses.push(`${qCol} IS NULL`);
          wherePreview.push(`${qCol} IS NULL`);
        } else {
          whereClauses.push(`${qCol} = ${placeholderFor(engine, pIdx++)}`);
          params.push(val);
          wherePreview.push(`${qCol} = ${formatLiteralPreview(val)}`);
        }
      }
      compiled.push({
        sql: `UPDATE ${target} SET ${setClauses.join(", ")} WHERE ${whereClauses.join(" AND ")}`,
        params,
        previewSql: `UPDATE ${target} SET ${setPreview.join(", ")} WHERE ${wherePreview.join(" AND ")};`,
      });
      continue;
    }

    if (change.kind === "delete") {
      const params: unknown[] = [];
      let pIdx = 1;
      const whereClauses: string[] = [];
      const wherePreview: string[] = [];
      for (const [col, val] of matchEntries) {
        const qCol = quoteIdentifier(engine, col);
        if (val === null || val === undefined) {
          whereClauses.push(`${qCol} IS NULL`);
          wherePreview.push(`${qCol} IS NULL`);
        } else {
          whereClauses.push(`${qCol} = ${placeholderFor(engine, pIdx++)}`);
          params.push(val);
          wherePreview.push(`${qCol} = ${formatLiteralPreview(val)}`);
        }
      }
      compiled.push({
        sql: `DELETE FROM ${target} WHERE ${whereClauses.join(" AND ")}`,
        params,
        previewSql: `DELETE FROM ${target} WHERE ${wherePreview.join(" AND ")};`,
      });
    }
  }

  return compiled;
}

export function sanitizeDatabaseErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  // 屏蔽任何意外出现在底层报错里的口令/连接串片段
  return raw
    .replace(/(password\s*=\s*)[^\s;&'"]+/giu, "$1***")
    .replace(/(:\/\/[^:\s/]+:)[^@\s/]+(@)/giu, "$1***$2");
}
