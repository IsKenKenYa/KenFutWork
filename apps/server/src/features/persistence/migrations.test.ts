import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  assertNoDrift,
  checksumSql,
  type LedgerRecord,
  loadMigrationFiles,
  loadMigrationSet,
  MigrationError,
  type MigrationFile,
  parseMigrationFileName,
  planMigrations,
  type SqlQueryable,
} from "./migrations.js";

function migrationFile(
  version: string,
  name: string,
  sql = `select '${version}'`,
): MigrationFile {
  return {
    checksum: checksumSql(sql),
    name,
    path: `/x/${version}_${name}.sql`,
    sql,
    version,
  };
}

function ledgerRecord(file: MigrationFile): LedgerRecord {
  return {
    applied_at: "2026-09-13T00:00:00.000Z",
    checksum: file.checksum,
    name: file.name,
    version: file.version,
  };
}

/** 记录 SQL 的假连接：可注入失败，用于验证「漂移即不执行」与回滚。 */
function createDb(options: { failOn?: string } = {}) {
  const calls: string[] = [];
  const db: SqlQueryable = {
    async query<T>(text: string) {
      calls.push(text.replace(/\s+/g, " ").trim());
      if (options.failOn && text.includes(options.failOn)) {
        throw new Error("boom");
      }
      return { rowCount: 0, rows: [] as T[] };
    },
  };
  return { calls, db };
}

/** 账本查询固定返回给定记录，避免假连接解析 select 语句。 */
function dbWithLedger(
  records: readonly LedgerRecord[],
  options: { failOn?: string } = {},
) {
  const inner = createDb(options);
  const db: SqlQueryable = {
    async query<T>(text: string) {
      if (text.includes("from public.schema_migrations")) {
        inner.calls.push("<ledger-select>");
        return { rowCount: records.length, rows: records as T[] };
      }
      return inner.db.query<T>(text);
    },
  };
  return { calls: inner.calls, db };
}

function writeMigrations(files: Array<[string, string]>): string {
  const dir = mkdtempSync(join(tmpdir(), "kenfutwork-migrations-"));
  for (const [fileName, sql] of files) {
    writeFileSync(join(dir, fileName), sql, "utf8");
  }
  return dir;
}

describe("迁移文件名解析", () => {
  it("解析 YYYYMMDDHHmmss_描述.sql，描述可含下划线", () => {
    expect(
      parseMigrationFileName(
        "20260323000001_loomic_supabase_foundation_v1.sql",
      ),
    ).toEqual({
      name: "loomic_supabase_foundation_v1",
      version: "20260323000001",
    });
  });

  it("文件名不合法即抛错（不静默跳过）", () => {
    expect(() => parseMigrationFileName("not-a-migration.sql")).toThrow(
      MigrationError,
    );
    expect(() => parseMigrationFileName("20260323_short.sql")).toThrow(
      MigrationError,
    );
  });
});

describe("迁移装载", () => {
  it("按版本升序装载，忽略非 sql 文件", () => {
    const dir = writeMigrations([
      ["20260323000002_b.sql", "select 2"],
      ["20260323000001_a.sql", "select 1"],
      ["README.md", "not sql"],
    ]);

    const files = loadMigrationFiles(dir);

    expect(files.map((f) => f.version)).toEqual([
      "20260323000001",
      "20260323000002",
    ]);
    expect(files.map((f) => f.name)).toEqual(["a", "b"]);
    expect(files[0]?.checksum).toBe(checksumSql("select 1"));
  });

  it("时间戳重复即抛错（同一版本不能有两条历史）", () => {
    const dir = writeMigrations([
      ["20260323000001_a.sql", "select 1"],
      ["20260323000001_b.sql", "select 2"],
    ]);

    expect(() => loadMigrationFiles(dir)).toThrow(/时间戳重复/);
  });
});

describe("供给前导与历史合成一个迁移集", () => {
  it("前导排在历史之前（保留版本段 000000000000NN 数值上先于时间戳）", () => {
    const bootstrapDir = writeMigrations([
      ["00000000000001_neutral_supply.sql", "select 'bootstrap'"],
    ]);
    const migrationsDir = writeMigrations([
      ["20260323000001_foundation.sql", "select 'history-1'"],
      ["20260323000002_hardening.sql", "select 'history-2'"],
    ]);

    const set = loadMigrationSet({ bootstrapDir, migrationsDir });

    expect(set.map((f) => f.name)).toEqual([
      "neutral_supply",
      "foundation",
      "hardening",
    ]);
  });

  it("不给前导目录时就是纯历史集（自托管/生产迁移路径不变）", () => {
    const migrationsDir = writeMigrations([
      ["20260323000001_foundation.sql", "select 1"],
    ]);

    const set = loadMigrationSet({ migrationsDir });

    expect(set.map((f) => f.version)).toEqual(["20260323000001"]);
  });
});

describe("迁移计划", () => {
  it("区分待执行 / 校验和漂移 / 文件缺失", () => {
    const done = migrationFile("20260323000001", "done");
    const drifted = migrationFile("20260323000002", "drifted");
    const pending = migrationFile("20260323000003", "pending");

    const plan = planMigrations(
      [done, drifted, pending],
      [
        ledgerRecord(done),
        // 账本记录的是旧校验和 → 该迁移被改动过
        { ...ledgerRecord(drifted), checksum: "0".repeat(64) },
        // 账本里有、文件里没有
        {
          applied_at: "2026-09-13T00:00:00.000Z",
          checksum: "1".repeat(64),
          name: "gone",
          version: "20260323000000",
        },
      ],
    );

    expect(plan.pending.map((f) => f.version)).toEqual(["20260323000003"]);
    expect(plan.checksumDrift.map((d) => d.file.version)).toEqual([
      "20260323000002",
    ]);
    expect(plan.missingFiles.map((m) => m.recorded.name)).toEqual(["gone"]);
  });

  it("账本为空时全部待执行", () => {
    const files = [
      migrationFile("20260323000001", "a"),
      migrationFile("20260323000002", "b"),
    ];

    const plan = planMigrations(files, []);

    expect(plan.pending).toHaveLength(2);
    expect(plan.checksumDrift).toHaveLength(0);
    expect(plan.missingFiles).toHaveLength(0);
  });
});

describe("漂移门禁（禁止改已执行的迁移）", () => {
  it("校验和不一致 → 抛错并点名是哪条", async () => {
    const drifted = migrationFile("20260323000002", "drifted");
    const dir = writeMigrations([["20260323000002_drifted.sql", drifted.sql]]);
    const { db } = dbWithLedger([
      { ...ledgerRecord(drifted), checksum: "0".repeat(64) },
    ]);

    await expect(assertNoDrift(db, loadMigrationFiles(dir))).rejects.toThrow(
      /20260323000002_drifted/,
    );
  });

  it("账本有记录但文件消失 → 抛错（迁移不得删除/重命名）", async () => {
    const dir = writeMigrations([["20260323000001_a.sql", "select 1"]]);
    const { db } = dbWithLedger([
      {
        applied_at: "2026-09-13T00:00:00.000Z",
        checksum: "1".repeat(64),
        name: "gone",
        version: "20260323000000",
      },
    ]);

    await expect(assertNoDrift(db, loadMigrationFiles(dir))).rejects.toThrow(
      /20260323000000_gone/,
    );
  });

  it("superseded.json 声明的历史等价校验和允许通过漂移校验，未登记的校验和仍拒绝", async () => {
    const dir = writeMigrations([
      ["20261115085024_context_request_inspection.sql", "select 1;\n"],
      ["20261128071326_forward_fix.sql", "select 2;\n"],
    ]);
    const extendedChecksum = checksumSql("select 1;\nselect 2;\n");
    writeFileSync(
      join(dir, "superseded.json"),
      JSON.stringify({
        "20261115085024": {
          byVersion: "20261128071326",
          acceptedChecksums: [extendedChecksum],
        },
      }),
    );

    const files = loadMigrationFiles(dir);
    const { db: pushedDb } = dbWithLedger([
      {
        applied_at: "2026-11-15T09:00:00.000Z",
        checksum: extendedChecksum,
        name: "context_request_inspection",
        version: "20261115085024",
      },
    ]);
    const plan = await assertNoDrift(pushedDb, files);
    expect(plan.checksumDrift).toHaveLength(0);
    expect(plan.pending.map((file) => file.version)).toEqual([
      "20261128071326",
    ]);

    const { db: tamperedDb } = dbWithLedger([
      {
        applied_at: "2026-11-15T09:00:00.000Z",
        checksum: "f".repeat(64),
        name: "context_request_inspection",
        version: "20261115085024",
      },
    ]);
    await expect(assertNoDrift(tamperedDb, files)).rejects.toThrow(
      /20261115085024_context_request_inspection/,
    );
  });
});

describe("执行迁移", () => {
  it("只跑待执行项、按升序、每条一个事务并写账本", async () => {
    const a = migrationFile("20260323000001", "a", "create table t1 ()");
    const b = migrationFile("20260323000002", "b", "create table t2 ()");
    const dir = writeMigrations([
      ["20260323000001_a.sql", a.sql],
      ["20260323000002_b.sql", b.sql],
    ]);
    const applied: string[] = [];
    let clock = 1000;
    const { calls, db } = dbWithLedger([ledgerRecord(a)]);

    const result = await applyMigrations(db, loadMigrationFiles(dir), {
      now: () => (clock += 5),
      onApplied: (file) => applied.push(file.version),
    });

    expect(result.applied).toEqual(["20260323000002"]);
    expect(applied).toEqual(["20260323000002"]);

    // 建账本 → 查账本 → begin → 迁移体 → 记账本 → commit（a 已执行故不出现）
    const executable = calls.filter((sql) => sql !== "<ledger-select>");
    expect(executable[0]).toContain(
      "create table if not exists public.schema_migrations",
    );
    expect(executable).toContain("create table t2 ()");
    expect(executable).not.toContain("create table t1 ()");
    expect(executable.filter((sql) => sql === "begin")).toHaveLength(1);
    expect(executable.filter((sql) => sql === "commit")).toHaveLength(1);
    expect(
      executable.some((sql) =>
        sql.startsWith("insert into public.schema_migrations"),
      ),
    ).toBe(true);
  });

  it("漂移时一条都不执行（先门禁后动手）", async () => {
    const a = migrationFile("20260323000001", "a");
    const dir = writeMigrations([["20260323000001_a.sql", a.sql]]);
    const { calls, db } = dbWithLedger([
      { ...ledgerRecord(a), checksum: "0".repeat(64) },
    ]);

    await expect(applyMigrations(db, loadMigrationFiles(dir))).rejects.toThrow(
      MigrationError,
    );

    const executable = calls.filter((sql) => sql !== "<ledger-select>");
    expect(executable).not.toContain("begin");
    expect(executable.some((sql) => sql.startsWith("insert into"))).toBe(false);
  });

  it("迁移体失败 → 回滚且不写账本", async () => {
    const a = migrationFile("20260323000001", "a", "this is not sql");
    const dir = writeMigrations([["20260323000001_a.sql", a.sql]]);
    const { calls, db } = dbWithLedger([], { failOn: "this is not sql" });

    await expect(applyMigrations(db, loadMigrationFiles(dir))).rejects.toThrow(
      /已回滚/,
    );

    const executable = calls.filter((sql) => sql !== "<ledger-select>");
    expect(executable).toContain("rollback");
    expect(executable).not.toContain("commit");
    expect(executable.some((sql) => sql.startsWith("insert into"))).toBe(false);
  });

  it("账本已齐时二次执行是 no-op，温启动只做单次只读校验、不重复建表 DDL", async () => {
    const a = migrationFile("20260323000001", "a");
    const dir = writeMigrations([["20260323000001_a.sql", a.sql]]);
    const { calls, db } = dbWithLedger([ledgerRecord(a)]);

    const result = await applyMigrations(db, loadMigrationFiles(dir));

    expect(result.applied).toEqual([]);
    expect(calls).toEqual(["<ledger-select>"]);
  });

  it("首次空库尚无账本表（42P01）时自动建账本并执行全部待执行迁移", async () => {
    const a = migrationFile("20260323000001", "a", "create table t1 ()");
    const dir = writeMigrations([["20260323000001_a.sql", a.sql]]);
    const calls: string[] = [];
    let ledgerCreated = false;
    const db: SqlQueryable = {
      async query<T>(text: string) {
        const normalized = text.replace(/\s+/g, " ").trim();
        calls.push(normalized);
        if (
          normalized.includes(
            "create table if not exists public.schema_migrations",
          )
        ) {
          ledgerCreated = true;
          return { rowCount: 0, rows: [] as T[] };
        }
        if (normalized.includes("from public.schema_migrations")) {
          if (!ledgerCreated) {
            const err = new Error("relation does not exist") as Error & {
              code?: string;
            };
            err.code = "42P01";
            throw err;
          }
          return { rowCount: 0, rows: [] as T[] };
        }
        return { rowCount: 0, rows: [] as T[] };
      },
    };

    const result = await applyMigrations(db, loadMigrationFiles(dir));
    expect(result.applied).toEqual(["20260323000001"]);
    expect(
      calls.some((sql) => sql.includes("create table if not exists")),
    ).toBe(true);
    expect(calls).toContain("create table t1 ()");
  });
});

/**
 * 校验和与行尾风格（Windows 假漂移回归）。
 *
 * 同一份迁移，在 `core.autocrlf=true` 的工作区里是 CRLF、在仓库与 CI 上是 LF；
 * 若按原样取摘要，Windows 上跑 `migrate status` 会把一条**一字未改**的已执行迁移
 * 判成「被改动」并拒绝继续（实测踩到 `20260916021900_provider_instance_headers`）。
 */
describe("迁移校验和的行尾归一", () => {
  it("CRLF 与 LF 的同内容迁移摘要一致", () => {
    const lf = "create table t (id int);\ninsert into t values (1);\n";
    const crlf = lf.replace(/\n/g, "\r\n");
    expect(checksumSql(crlf)).toBe(checksumSql(lf));
  });

  it("内容真的变了，摘要仍然不同（归一不等于放过改动）", () => {
    expect(checksumSql("select 1\n")).not.toBe(checksumSql("select 2\n"));
  });

  it("装载时按归一后的内容算校验和（CRLF 文件也能与历史账本对上）", () => {
    const dir = writeMigrations([
      ["20260323000001_a.sql", "create table t (id int);\r\n"],
    ]);
    const files = loadMigrationFiles(dir);
    expect(files[0]?.checksum).toBe(checksumSql("create table t (id int);\n"));
  });
});
