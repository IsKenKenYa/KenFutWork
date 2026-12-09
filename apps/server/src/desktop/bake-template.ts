import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Pool } from "pg";

import {
  applyMigrations,
  loadMigrationSet,
} from "../features/persistence/migrations.js";
import { ensurePgmqAvailable } from "./pgmq-shim.js";
import { startEmbeddedPostgres } from "./postgres.js";

/**
 * 打包期预烘焙 Postgres 17 模板集群（`<release>/pg/template`）。
 *
 * 复用与运行期完全相同的 `startEmbeddedPostgres` + `ensurePgmqAvailable` + `applyMigrations`
 * 单一链路：把 `initdb` 和全量前导/历史 SQL 迁移前置到构建阶段完成，
 * 让桌面端首次启动只需复制模板目录并轮换独立随机口令，不再在用户机器上现跑十几秒建库。
 */
export async function bakeEmbeddedPostgresTemplate(options: {
  binDir: string;
  shimDir: string;
  bootstrapDir: string;
  migrationsDir: string;
  templateDir: string;
  onLog?: (message: string) => void;
}): Promise<{ appliedCount: number; totalMigrations: number }> {
  const log = options.onLog ?? ((message: string) => console.log(message));
  const templateDir = resolve(options.templateDir);
  const scratchDir = await mkdtemp(join(tmpdir(), "kenfutwork-pg-bake-"));
  const passwordFile = join(scratchDir, "template.pw");
  const logFile = join(scratchDir, "postgres.log");

  await rm(templateDir, { recursive: true, force: true });

  let handle: Awaited<ReturnType<typeof startEmbeddedPostgres>> | undefined;
  try {
    handle = await startEmbeddedPostgres({
      binDir: resolve(options.binDir),
      dataDir: templateDir,
      logFile,
      passwordFile,
      onLog: log,
    });

    const pool = new Pool({ connectionString: handle.connectionString });
    try {
      await ensurePgmqAvailable(pool, {
        binDir: resolve(options.binDir),
        shimDir: resolve(options.shimDir),
        onLog: log,
      });
      const migrationSet = loadMigrationSet({
        bootstrapDir: resolve(options.bootstrapDir),
        migrationsDir: resolve(options.migrationsDir),
      });
      const { applied } = await applyMigrations(
        {
          query: async <T = Record<string, unknown>>(
            text: string,
            values?: unknown[],
          ) => {
            const result = await pool.query(text, values);
            return { rowCount: result.rowCount, rows: result.rows as T[] };
          },
        },
        migrationSet,
      );
      await pool.query("CHECKPOINT");
      await pool.end();

      await handle.stop();
      handle = undefined;

      // 清理临时运行期文件，并写入模板口令标记供首次启动复制后立即轮换为独立随机口令。
      await rm(join(templateDir, "postmaster.pid"), { force: true });
      await rm(join(templateDir, "postmaster.opts"), { force: true });
      const templatePassword = (await readFile(passwordFile, "utf8")).trim();
      await writeFile(
        join(templateDir, ".template-password"),
        `${templatePassword}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
      log(
        `[bake-pg-template] 已预烘焙模板集群：${templateDir}（执行 ${applied.length}/${migrationSet.length} 条迁移）`,
      );
      return {
        appliedCount: applied.length,
        totalMigrations: migrationSet.length,
      };
    } catch (error) {
      await pool.end().catch(() => {});
      throw error;
    }
  } catch (error) {
    if (handle) {
      await handle.stop().catch(() => {});
    }
    await rm(templateDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseCliArgs(argv: readonly string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token?.startsWith("--")) {
      const value = argv[i + 1];
      if (value && !value.startsWith("--")) {
        args[token.slice(2)] = value;
        i += 1;
      }
    }
  }
  return args;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const args = parseCliArgs(process.argv.slice(2));
  const binDir = args.binDir;
  const shimDir = args.shimDir;
  const dbDir = args.dbDir;
  const outDir = args.outDir;
  if (!binDir || !shimDir || !dbDir || !outDir) {
    console.error(
      "用法: bake-template.ts --binDir <dir> --shimDir <dir> --dbDir <dir> --outDir <dir>",
    );
    process.exit(1);
  }
  await bakeEmbeddedPostgresTemplate({
    binDir,
    shimDir,
    bootstrapDir: join(dbDir, "bootstrap"),
    migrationsDir: join(dbDir, "migrations"),
    templateDir: outDir,
  });
}
