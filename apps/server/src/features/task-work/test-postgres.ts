import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Client } from "pg";
import {
  resolvePgBinDir,
  runCapture,
  startEmbeddedPostgres,
} from "../../desktop/postgres.js";

async function createIsolatedDatabaseOnExternalPostgres(adminUrl: string) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "kfw-task-work-pg-")),
  );
  const dbName = `kfw_it_${randomUUID().replace(/-/g, "")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
  const target = new URL(adminUrl);
  target.pathname = `/${dbName}`;
  let closed = false;
  const drop = async () => {
    if (closed) return;
    closed = true;
    const cleanup = new Client({ connectionString: adminUrl });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    } finally {
      await cleanup.end();
    }
  };
  return {
    directory,
    binDir: "",
    connectionString: target.toString(),
    stop: drop,
    async close() {
      await drop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** 显式集成回归使用全新临时库：CI 提供真实 Postgres 时按库隔离，否则启动独立内嵌集群。 */
export async function createTemporaryPostgres() {
  const externalAdminUrl =
    process.env.KENFUTWORK_PERSISTENCE_TEST_PG === "1"
      ? process.env.KENFUTWORK_DATABASE_URL?.trim()
      : undefined;
  if (externalAdminUrl) {
    return createIsolatedDatabaseOnExternalPostgres(externalAdminUrl);
  }
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "kfw-task-work-pg-")),
  );
  const source = dirname(resolvePgBinDir({ env: {} }));
  const copied = join(directory, "pg-runtime");
  await cp(source, copied, { recursive: true });
  if (process.platform === "darwin") {
    // pnpm 未执行上游 postinstall；按项目 Mac packager 使用的同一发行清单复刻软链。
    const entries: Array<{ source: string; target: string }> = JSON.parse(
      await readFile(join(source, "pg-symlinks.json"), "utf8"),
    );
    for (const entry of entries) {
      const target = join(copied, entry.target.replace(/^native\//, ""));
      await mkdir(dirname(target), { recursive: true });
      await rm(target, { force: true });
      await symlink(basename(entry.source), target);
    }
  }
  const binDir = join(copied, "bin");
  const handle = await startEmbeddedPostgres(
    {
      binDir,
      dataDir: join(directory, "cluster"),
      logFile: join(directory, "postgres.log"),
      passwordFile: join(directory, "password"),
      database: "task_work_test",
    },
    {
      async run(command, args) {
        const invocation = [...args];
        const optionsIndex = invocation.indexOf("-o");
        // 隔离回归通过回环 TCP 连接，不在系统临时目录创建 Unix socket。
        if (optionsIndex >= 0 && invocation.includes("start"))
          invocation[optionsIndex + 1] += " -c unix_socket_directories=";
        if ((await runCapture(command, invocation)) === undefined)
          throw new Error("隔离 PostgreSQL 命令失败，请检查测试日志");
      },
    },
  );
  return {
    directory,
    binDir,
    connectionString: handle.connectionString,
    stop: () => handle.stop(),
    async close() {
      await handle.stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
