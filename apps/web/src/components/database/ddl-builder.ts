import type {
  DatabaseEngine,
  DatabaseObjectDefinitionKind,
  DatabaseTableDetailResponse,
} from "@kenfutwork/shared";

/**
 * 五种 SQL 方言（PostgreSQL / 人大金仓 / MySQL / Oracle / 达梦）的纯前端 DDL 生成器：
 * - 所有标识符严格按方言加引号并转义内部引号；
 * - 生成后的语句始终先进入可编辑的「DDL 预览与执行」弹窗，由用户确认后再提交执行；
 * - 对比编辑态与原始快照时，若无实际改动则返回空数组 `[]`。
 */

export interface TableColumnDraft {
  /** 内部行键（供 React 渲染与暂存编辑稳定追踪）。 */
  id: string;
  /** 编辑态对应原始列名；新增列为 null。 */
  originalName: string | null;
  name: string;
  dataType: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  comment: string | null;
  deleted?: boolean;
}

export interface TableIndexDraft {
  id: string;
  originalName: string | null;
  name: string;
  columns: string[];
  unique: boolean;
  primary?: boolean;
  method?: string | null;
  deleted?: boolean;
}

export interface TableForeignKeyDraft {
  id: string;
  originalName: string | null;
  name: string;
  columns: string[];
  referencedSchema: string | null;
  referencedTable: string;
  referencedColumns: string[];
  onDelete: string | null;
  deleted?: boolean;
}

export interface TableDesignDraft {
  schema: string;
  table: string;
  tableComment: string | null;
  columns: TableColumnDraft[];
  indexes: TableIndexDraft[];
  foreignKeys: TableForeignKeyDraft[];
}

export const FOREIGN_KEY_DELETE_ACTIONS = [
  "NO ACTION",
  "RESTRICT",
  "CASCADE",
  "SET NULL",
  "SET DEFAULT",
] as const;

export const DIALECT_COMMON_TYPES: Record<DatabaseEngine, readonly string[]> = {
  postgresql: [
    "bigint",
    "integer",
    "smallint",
    "bigserial",
    "serial",
    "text",
    "varchar(255)",
    "boolean",
    "numeric(18,2)",
    "double precision",
    "timestamp with time zone",
    "timestamp",
    "date",
    "uuid",
    "jsonb",
    "bytea",
  ],
  kingbase: [
    "bigint",
    "integer",
    "smallint",
    "text",
    "varchar(255)",
    "boolean",
    "numeric(18,2)",
    "double precision",
    "timestamp with time zone",
    "timestamp",
    "date",
    "uuid",
    "jsonb",
    "bytea",
  ],
  mysql: [
    "BIGINT",
    "INT",
    "SMALLINT",
    "TINYINT(1)",
    "VARCHAR(255)",
    "CHAR(36)",
    "TEXT",
    "LONGTEXT",
    "DECIMAL(18,2)",
    "DOUBLE",
    "DATETIME",
    "TIMESTAMP",
    "DATE",
    "JSON",
    "BLOB",
  ],
  oracle: [
    "NUMBER(19)",
    "NUMBER(10)",
    "NUMBER(18,2)",
    "NUMBER(1)",
    "VARCHAR2(255)",
    "NVARCHAR2(255)",
    "CHAR(1)",
    "CLOB",
    "DATE",
    "TIMESTAMP",
    "TIMESTAMP WITH TIME ZONE",
    "BLOB",
    "RAW(16)",
  ],
  dameng: [
    "BIGINT",
    "INT",
    "SMALLINT",
    "TINYINT",
    "BIT",
    "VARCHAR(255)",
    "TEXT",
    "CLOB",
    "DECIMAL(18,2)",
    "NUMBER",
    "DOUBLE",
    "DATE",
    "DATETIME",
    "TIMESTAMP",
    "BLOB",
  ],
  redis: [],
};

let draftSeq = 1;
export function nextDraftId(prefix: string): string {
  draftSeq += 1;
  return `${prefix}-${draftSeq}`;
}

export function isOracleLikeEngine(engine: DatabaseEngine): boolean {
  return engine === "oracle" || engine === "dameng";
}

export function quoteSqlIdent(engine: DatabaseEngine, ident: string): string {
  if (engine === "mysql") {
    return `\`${ident.replace(/`/gu, "``")}\``;
  }
  return `"${ident.replace(/"/gu, '""')}"`;
}

export function qualifySqlName(
  engine: DatabaseEngine,
  schema: string | null | undefined,
  name: string,
): string {
  const cleanSchema = schema?.trim();
  const cleanName = name.trim();
  if (cleanSchema) {
    return `${quoteSqlIdent(engine, cleanSchema)}.${quoteSqlIdent(engine, cleanName)}`;
  }
  return quoteSqlIdent(engine, cleanName);
}

export function quoteSqlString(engine: DatabaseEngine, value: string): string {
  const slashEscaped =
    engine === "mysql" ? value.replace(/\\/gu, "\\\\") : value;
  return `'${slashEscaped.replace(/'/gu, "''")}'`;
}

function normOpt(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normList(items: readonly string[]): string[] {
  return items.map((item) => item.trim()).filter(Boolean);
}

function normDeleteAction(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim().toUpperCase();
  if (!trimmed || trimmed === "NO ACTION") return "NO ACTION";
  return trimmed;
}

export function createDraftFromDetail(
  detail: DatabaseTableDetailResponse,
): TableDesignDraft {
  return {
    schema: detail.schema,
    table: detail.table,
    tableComment: detail.tableComment ?? null,
    columns: detail.columns.map((col, idx) => ({
      id: `col-orig-${idx}-${col.name}`,
      originalName: col.name,
      name: col.name,
      dataType: col.dataType,
      nullable: col.nullable,
      defaultValue: col.defaultValue,
      isPrimaryKey: col.isPrimaryKey,
      comment: col.comment,
    })),
    indexes: detail.indexes.map((idx, i) => ({
      id: `idx-orig-${i}-${idx.name}`,
      originalName: idx.name,
      name: idx.name,
      columns: [...idx.columns],
      unique: idx.unique,
      primary: idx.primary,
      method: idx.method,
    })),
    foreignKeys: detail.foreignKeys.map((fk, i) => ({
      id: `fk-orig-${i}-${fk.name}`,
      originalName: fk.name,
      name: fk.name,
      columns: [...fk.columns],
      referencedSchema: fk.referencedSchema,
      referencedTable: fk.referencedTable,
      referencedColumns: [...fk.referencedColumns],
      onDelete: fk.onDelete ?? null,
    })),
  };
}

export function createEmptyTableDraft(
  engine: DatabaseEngine,
  schema: string,
): TableDesignDraft {
  const idType =
    engine === "oracle"
      ? "NUMBER(19)"
      : engine === "mysql" || engine === "dameng"
        ? "BIGINT"
        : "bigint";
  return {
    schema,
    table: "",
    tableComment: null,
    columns: [
      {
        id: nextDraftId("col"),
        originalName: null,
        name: "id",
        dataType: idType,
        nullable: false,
        defaultValue: null,
        isPrimaryKey: true,
        comment: "主键",
      },
    ],
    indexes: [],
    foreignKeys: [],
  };
}

function formatColumnDefinition(
  engine: DatabaseEngine,
  col: TableColumnDraft,
): string {
  const parts = [quoteSqlIdent(engine, col.name.trim()), col.dataType.trim()];
  const def = normOpt(col.defaultValue);
  // Oracle/达梦要求 DEFAULT 位于 NOT NULL 之前；PG/MySQL 同样兼容该顺序
  if (def !== null) {
    parts.push(`DEFAULT ${def}`);
  }
  if (!col.nullable) {
    parts.push("NOT NULL");
  } else if (engine === "mysql") {
    parts.push("NULL");
  }
  const comment = normOpt(col.comment);
  if (engine === "mysql" && comment !== null) {
    parts.push(`COMMENT ${quoteSqlString(engine, comment)}`);
  }
  return parts.join(" ");
}

function formatForeignKeyClause(
  engine: DatabaseEngine,
  defaultSchema: string,
  fk: TableForeignKeyDraft,
): string | null {
  const cols = normList(fk.columns);
  const refCols = normList(fk.referencedColumns);
  const refTable = fk.referencedTable.trim();
  const fkName = fk.name.trim();
  if (!fkName || !refTable || cols.length === 0 || refCols.length === 0) {
    return null;
  }
  const refSchema =
    fk.referencedSchema === null
      ? defaultSchema
      : fk.referencedSchema.trim() || defaultSchema;
  const refTarget = qualifySqlName(engine, refSchema, refTable);
  const action = normDeleteAction(fk.onDelete);
  const onDeleteSql = action !== "NO ACTION" ? ` ON DELETE ${action}` : "";
  return `CONSTRAINT ${quoteSqlIdent(engine, fkName)} FOREIGN KEY (${cols.map((c) => quoteSqlIdent(engine, c)).join(", ")}) REFERENCES ${refTarget} (${refCols.map((c) => quoteSqlIdent(engine, c)).join(", ")})${onDeleteSql}`;
}

function formatCreateIndexStatement(
  engine: DatabaseEngine,
  target: string,
  idx: TableIndexDraft,
): string | null {
  const name = idx.name.trim();
  const cols = normList(idx.columns);
  if (!name || cols.length === 0) return null;
  const uniqueSql = idx.unique ? "UNIQUE " : "";
  return `CREATE ${uniqueSql}INDEX ${quoteSqlIdent(engine, name)} ON ${target} (${cols.map((c) => quoteSqlIdent(engine, c)).join(", ")});`;
}

export function buildCreateTableDdl(
  engine: DatabaseEngine,
  draft: TableDesignDraft,
): string[] {
  const tableName = draft.table.trim();
  const activeCols = draft.columns.filter(
    (c) => !c.deleted && c.name.trim() && c.dataType.trim(),
  );
  if (!tableName || activeCols.length === 0) return [];

  const target = qualifySqlName(engine, draft.schema, tableName);
  const lines = activeCols.map(
    (col) => `  ${formatColumnDefinition(engine, col)}`,
  );

  const pkCols = activeCols
    .filter((c) => c.isPrimaryKey)
    .map((c) => c.name.trim());
  if (pkCols.length > 0) {
    lines.push(
      `  PRIMARY KEY (${pkCols.map((c) => quoteSqlIdent(engine, c)).join(", ")})`,
    );
  }

  for (const fk of draft.foreignKeys) {
    if (fk.deleted) continue;
    const clause = formatForeignKeyClause(engine, draft.schema, fk);
    if (clause) lines.push(`  ${clause}`);
  }

  const tableComment = normOpt(draft.tableComment);
  const mysqlSuffix =
    engine === "mysql" && tableComment !== null
      ? ` COMMENT=${quoteSqlString(engine, tableComment)}`
      : "";

  const statements: string[] = [
    `CREATE TABLE ${target} (\n${lines.join(",\n")}\n)${mysqlSuffix};`,
  ];

  if (engine !== "mysql") {
    if (tableComment !== null) {
      statements.push(
        `COMMENT ON TABLE ${target} IS ${quoteSqlString(engine, tableComment)};`,
      );
    }
    for (const col of activeCols) {
      const cmt = normOpt(col.comment);
      if (cmt !== null) {
        statements.push(
          `COMMENT ON COLUMN ${target}.${quoteSqlIdent(engine, col.name.trim())} IS ${quoteSqlString(engine, cmt)};`,
        );
      }
    }
  }

  for (const idx of draft.indexes) {
    if (idx.deleted || idx.primary) continue;
    const stmt = formatCreateIndexStatement(engine, target, idx);
    if (stmt) statements.push(stmt);
  }

  return statements;
}

export function buildRenameTableDdl(
  engine: DatabaseEngine,
  schema: string | null | undefined,
  oldName: string,
  newName: string,
): string {
  const cleanOld = oldName.trim();
  const cleanNew = newName.trim();
  if (engine === "mysql") {
    return `RENAME TABLE ${qualifySqlName(engine, schema, cleanOld)} TO ${qualifySqlName(engine, schema, cleanNew)};`;
  }
  return `ALTER TABLE ${qualifySqlName(engine, schema, cleanOld)} RENAME TO ${quoteSqlIdent(engine, cleanNew)};`;
}

export type DatabaseDroppableKind =
  | "table"
  | "view"
  | "materialized_view"
  | DatabaseObjectDefinitionKind;

export function buildDropObjectDdl(
  engine: DatabaseEngine,
  schema: string | null | undefined,
  name: string,
  kind: DatabaseDroppableKind,
  tableName?: string | null,
): string {
  const target = qualifySqlName(engine, schema, name);
  switch (kind) {
    case "materialized_view":
      return `DROP MATERIALIZED VIEW ${target};`;
    case "view":
      return `DROP VIEW ${target};`;
    case "index": {
      if (engine === "mysql") {
        const table = tableName?.trim();
        if (!table) return "-- 缺少表名，无法生成删除索引语句";
        return `DROP INDEX ${quoteSqlIdent(
          engine,
          name,
        )} ON ${qualifySqlName(engine, schema, table)};`;
      }
      return `DROP INDEX ${target};`;
    }
    case "procedure":
      return `DROP PROCEDURE ${target};`;
    case "function":
      return `DROP FUNCTION ${target};`;
    case "sequence":
      return `DROP SEQUENCE ${target};`;
    case "trigger":
      return engine === "mysql" || !tableName?.trim()
        ? `DROP TRIGGER ${target};`
        : `DROP TRIGGER ${target} ON ${qualifySqlName(
            engine,
            schema,
            tableName.trim(),
          )};`;
    case "data_type":
      return `DROP TYPE ${target};`;
    default:
      return `DROP TABLE ${target};`;
  }
}

export function buildTruncateTableDdl(
  engine: DatabaseEngine,
  schema: string | null | undefined,
  name: string,
): string {
  return `TRUNCATE TABLE ${qualifySqlName(engine, schema, name)};`;
}

function isIndexEqual(a: TableIndexDraft, b: TableIndexDraft): boolean {
  if (a.name.trim() !== b.name.trim()) return false;
  if (Boolean(a.unique) !== Boolean(b.unique)) return false;
  const colsA = normList(a.columns);
  const colsB = normList(b.columns);
  if (colsA.length !== colsB.length) return false;
  return colsA.every((col, i) => col === colsB[i]);
}

function isForeignKeyEqual(
  a: TableForeignKeyDraft,
  b: TableForeignKeyDraft,
  defaultSchema: string,
): boolean {
  if (a.name.trim() !== b.name.trim()) return false;
  if (a.referencedTable.trim() !== b.referencedTable.trim()) return false;
  const schemaA = normOpt(a.referencedSchema) ?? normOpt(defaultSchema);
  const schemaB = normOpt(b.referencedSchema) ?? normOpt(defaultSchema);
  if (schemaA !== schemaB) return false;
  if (normDeleteAction(a.onDelete) !== normDeleteAction(b.onDelete))
    return false;
  const colsA = normList(a.columns);
  const colsB = normList(b.columns);
  const refA = normList(a.referencedColumns);
  const refB = normList(b.referencedColumns);
  if (colsA.length !== colsB.length || refA.length !== refB.length)
    return false;
  return (
    colsA.every((col, i) => col === colsB[i]) &&
    refA.every((col, i) => col === refB[i])
  );
}

export function buildAlterTableDdl(
  engine: DatabaseEngine,
  original: TableDesignDraft,
  draft: TableDesignDraft,
): string[] {
  const statements: string[] = [];
  const schema = original.schema;
  let currentTable = original.table.trim();
  const nextTable = draft.table.trim();
  let target = qualifySqlName(engine, schema, currentTable);
  const oracleLike = isOracleLikeEngine(engine);

  const origColMap = new Map(original.columns.map((c) => [c.name, c]));
  const origIdxMap = new Map(
    original.indexes.filter((i) => !i.primary).map((i) => [i.name, i]),
  );
  const origFkMap = new Map(original.foreignKeys.map((fk) => [fk.name, fk]));

  // 1. 先删除移除或被修改的外键，避免阻塞删列/改列
  const fksToAdd: TableForeignKeyDraft[] = [];
  for (const fk of draft.foreignKeys) {
    if (fk.originalName) {
      const orig = origFkMap.get(fk.originalName);
      if (fk.deleted) {
        statements.push(
          engine === "mysql"
            ? `ALTER TABLE ${target} DROP FOREIGN KEY ${quoteSqlIdent(engine, fk.originalName)};`
            : `ALTER TABLE ${target} DROP CONSTRAINT ${quoteSqlIdent(engine, fk.originalName)};`,
        );
      } else if (orig && !isForeignKeyEqual(orig, fk, schema)) {
        statements.push(
          engine === "mysql"
            ? `ALTER TABLE ${target} DROP FOREIGN KEY ${quoteSqlIdent(engine, fk.originalName)};`
            : `ALTER TABLE ${target} DROP CONSTRAINT ${quoteSqlIdent(engine, fk.originalName)};`,
        );
        fksToAdd.push(fk);
      }
    } else if (!fk.deleted) {
      fksToAdd.push(fk);
    }
  }

  // 2. 删除移除或被修改的非主键索引
  const indexesToAdd: TableIndexDraft[] = [];
  for (const idx of draft.indexes) {
    if (idx.primary) continue;
    if (idx.originalName) {
      const orig = origIdxMap.get(idx.originalName);
      if (idx.deleted) {
        statements.push(
          engine === "mysql"
            ? `DROP INDEX ${quoteSqlIdent(engine, idx.originalName)} ON ${target};`
            : `DROP INDEX ${qualifySqlName(engine, schema, idx.originalName)};`,
        );
      } else if (orig && !isIndexEqual(orig, idx)) {
        statements.push(
          engine === "mysql"
            ? `DROP INDEX ${quoteSqlIdent(engine, idx.originalName)} ON ${target};`
            : `DROP INDEX ${qualifySqlName(engine, schema, idx.originalName)};`,
        );
        indexesToAdd.push(idx);
      }
    } else if (!idx.deleted) {
      indexesToAdd.push(idx);
    }
  }

  // 3. 重命名表
  if (nextTable && nextTable !== currentTable) {
    statements.push(
      buildRenameTableDdl(engine, schema, currentTable, nextTable),
    );
    currentTable = nextTable;
    target = qualifySqlName(engine, schema, currentTable);
  }

  // 4. 修改表注释
  const origTableComment = normOpt(original.tableComment);
  const nextTableComment = normOpt(draft.tableComment);
  if (origTableComment !== nextTableComment) {
    if (engine === "mysql") {
      statements.push(
        `ALTER TABLE ${target} COMMENT = ${quoteSqlString(engine, nextTableComment ?? "")};`,
      );
    } else {
      const valSql =
        nextTableComment === null
          ? oracleLike
            ? "''"
            : "NULL"
          : quoteSqlString(engine, nextTableComment);
      statements.push(`COMMENT ON TABLE ${target} IS ${valSql};`);
    }
  }

  // 5. 删除列
  for (const col of draft.columns) {
    if (col.originalName && col.deleted) {
      statements.push(
        `ALTER TABLE ${target} DROP COLUMN ${quoteSqlIdent(engine, col.originalName)};`,
      );
    }
  }

  // 6. 重命名 / 修改现有列
  for (const col of draft.columns) {
    if (!col.originalName || col.deleted) continue;
    const orig = origColMap.get(col.originalName);
    if (!orig) continue;
    const nextName = col.name.trim();
    const nextType = col.dataType.trim();
    if (!nextName || !nextType) continue;

    const renamed = nextName !== orig.name;
    const typeChanged = nextType !== orig.dataType.trim();
    const nullChanged = col.nullable !== orig.nullable;
    const origDef = normOpt(orig.defaultValue);
    const nextDef = normOpt(col.defaultValue);
    const defChanged = origDef !== nextDef;
    const origCmt = normOpt(orig.comment);
    const nextCmt = normOpt(col.comment);
    const cmtChanged = origCmt !== nextCmt;

    if (
      !renamed &&
      !typeChanged &&
      !nullChanged &&
      !defChanged &&
      !cmtChanged
    ) {
      continue;
    }

    if (engine === "mysql") {
      const defSql = formatColumnDefinition(engine, {
        ...col,
        name: nextName,
        dataType: nextType,
      });
      if (renamed) {
        statements.push(
          `ALTER TABLE ${target} CHANGE COLUMN ${quoteSqlIdent(engine, orig.name)} ${defSql};`,
        );
      } else {
        statements.push(`ALTER TABLE ${target} MODIFY COLUMN ${defSql};`);
      }
      continue;
    }

    if (renamed) {
      statements.push(
        `ALTER TABLE ${target} RENAME COLUMN ${quoteSqlIdent(engine, orig.name)} TO ${quoteSqlIdent(engine, nextName)};`,
      );
    }

    const qCol = quoteSqlIdent(engine, nextName);
    if (oracleLike) {
      if (typeChanged || nullChanged || defChanged) {
        const modParts = [qCol, nextType];
        if (defChanged) {
          modParts.push(`DEFAULT ${nextDef === null ? "NULL" : nextDef}`);
        }
        // Oracle 重复声明相同的 NULL/NOT NULL 会报 ORA-01442/ORA-01451
        if (nullChanged) {
          modParts.push(col.nullable ? "NULL" : "NOT NULL");
        }
        statements.push(
          `ALTER TABLE ${target} MODIFY (${modParts.join(" ")});`,
        );
      }
    } else {
      if (typeChanged) {
        statements.push(
          `ALTER TABLE ${target} ALTER COLUMN ${qCol} TYPE ${nextType};`,
        );
      }
      if (nullChanged) {
        statements.push(
          `ALTER TABLE ${target} ALTER COLUMN ${qCol} ${col.nullable ? "DROP NOT NULL" : "SET NOT NULL"};`,
        );
      }
      if (defChanged) {
        statements.push(
          nextDef === null
            ? `ALTER TABLE ${target} ALTER COLUMN ${qCol} DROP DEFAULT;`
            : `ALTER TABLE ${target} ALTER COLUMN ${qCol} SET DEFAULT ${nextDef};`,
        );
      }
    }

    if (cmtChanged) {
      const valSql =
        nextCmt === null
          ? oracleLike
            ? "''"
            : "NULL"
          : quoteSqlString(engine, nextCmt);
      statements.push(`COMMENT ON COLUMN ${target}.${qCol} IS ${valSql};`);
    }
  }

  // 7. 新增列
  for (const col of draft.columns) {
    if (col.originalName || col.deleted) continue;
    const nextName = col.name.trim();
    const nextType = col.dataType.trim();
    if (!nextName || !nextType) continue;
    const defSql = formatColumnDefinition(engine, {
      ...col,
      name: nextName,
      dataType: nextType,
    });
    if (oracleLike) {
      statements.push(`ALTER TABLE ${target} ADD (${defSql});`);
    } else {
      statements.push(`ALTER TABLE ${target} ADD COLUMN ${defSql};`);
    }
    if (engine !== "mysql") {
      const cmt = normOpt(col.comment);
      if (cmt !== null) {
        statements.push(
          `COMMENT ON COLUMN ${target}.${quoteSqlIdent(engine, nextName)} IS ${quoteSqlString(engine, cmt)};`,
        );
      }
    }
  }

  // 8. 主键变更（按重命名后的列名对比，避免仅改列名时误重建主键）
  const renameMap = new Map<string, string>();
  for (const col of draft.columns) {
    if (col.originalName && !col.deleted && col.name.trim()) {
      renameMap.set(col.originalName, col.name.trim());
    }
  }
  const origPkCols = original.columns
    .filter((c) => c.isPrimaryKey)
    .map((c) => c.name);
  const mappedOrigPkCols = origPkCols
    .filter((name) => renameMap.has(name))
    .map((name) => renameMap.get(name)!);
  const nextPkCols = draft.columns
    .filter((c) => !c.deleted && c.isPrimaryKey && c.name.trim())
    .map((c) => c.name.trim());
  const pkChanged =
    origPkCols.length !== mappedOrigPkCols.length ||
    mappedOrigPkCols.length !== nextPkCols.length ||
    mappedOrigPkCols.some((name, i) => name !== nextPkCols[i]);
  if (pkChanged) {
    if (
      origPkCols.length > 0 &&
      mappedOrigPkCols.length === origPkCols.length
    ) {
      if (engine === "mysql") {
        statements.push(`ALTER TABLE ${target} DROP PRIMARY KEY;`);
      } else {
        const pkConstraint =
          original.indexes.find((i) => i.primary)?.name ??
          `${original.table}_pkey`;
        statements.push(
          `ALTER TABLE ${target} DROP CONSTRAINT ${quoteSqlIdent(engine, pkConstraint)};`,
        );
      }
    }
    if (nextPkCols.length > 0) {
      statements.push(
        `ALTER TABLE ${target} ADD PRIMARY KEY (${nextPkCols.map((c) => quoteSqlIdent(engine, c)).join(", ")});`,
      );
    }
  }

  // 9. 新建或重建非主键索引
  for (const idx of indexesToAdd) {
    const stmt = formatCreateIndexStatement(engine, target, idx);
    if (stmt) statements.push(stmt);
  }

  // 10. 新建或重建外键
  for (const fk of fksToAdd) {
    const clause = formatForeignKeyClause(engine, schema, fk);
    if (clause) {
      statements.push(`ALTER TABLE ${target} ADD ${clause};`);
    }
  }

  return statements;
}
