import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultDatabasePolicy } from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import { createDatabaseDriverManager } from "./driver-manager.js";
import { compileStagedMutations, formatSqlLiteral } from "./drivers/common.js";
import {
  createJdbcBridgeDriver,
  encodeJdbcBridgeRequest,
  formatJdbcBridgeEmptyOutputError,
} from "./drivers/jdbc-bridge.js";
import { createIdleResourceCache, hashResourceKey } from "./pool-cache.js";

describe("createIdleResourceCache", () => {
  it("并发同键 acquire 自动单飞去重，并在空闲期内复用同一实例", async () => {
    vi.useFakeTimers();
    try {
      let created = 0;
      let disposed = 0;
      const cache = createIdleResourceCache<{ id: number }>({
        idleMs: 1000,
        onDispose: () => {
          disposed += 1;
        },
      });

      const factory = vi.fn(async () => {
        created += 1;
        return { id: created };
      });

      const [a, b] = await Promise.all([
        cache.acquire("k1", factory),
        cache.acquire("k1", factory),
      ]);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(a.value).toBe(b.value);
      expect(cache.size()).toBe(1);

      a.release();
      // 仍有 b 占用时不应触发空闲回收
      await vi.advanceTimersByTimeAsync(2000);
      expect(disposed).toBe(0);

      b.release();
      // 尚未达到 idleMs 前再次获取应复用同一实例
      await vi.advanceTimersByTimeAsync(500);
      const c = await cache.acquire("k1", factory);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(c.value).toBe(a.value);

      // 全部释放并超过 idleMs 后自动回收
      c.release();
      await vi.advanceTimersByTimeAsync(1100);
      expect(disposed).toBe(1);
      expect(cache.size()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("invalidate 立即移出缓存并在最后一个调用方释放后销毁", async () => {
    const disposed: number[] = [];
    let seq = 0;
    const cache = createIdleResourceCache<{ id: number }>({
      idleMs: 60_000,
      onDispose: (v) => {
        disposed.push(v.id);
      },
    });

    const first = await cache.acquire("k2", async () => ({ id: ++seq }));
    first.invalidate();
    expect(cache.size()).toBe(0);
    expect(disposed).toEqual([]);

    const second = await cache.acquire("k2", async () => ({ id: ++seq }));
    expect(second.value.id).toBe(2);

    first.release();
    await Promise.resolve();
    expect(disposed).toEqual([1]);

    second.release();
    await cache.disposeAll();
    expect(disposed).toEqual([1, 2]);
  });

  it("hashResourceKey 对包含密码的对象生成不可逆摘要且不泄漏明文", () => {
    const k1 = hashResourceKey({
      host: "127.0.0.1",
      password: "SuperSecret!123",
    });
    const k2 = hashResourceKey({
      host: "127.0.0.1",
      password: "OtherSecret!456",
    });
    expect(k1).not.toContain("SuperSecret");
    expect(k1).toMatch(/^[0-9a-f]{64}$/u);
    expect(k1).not.toBe(k2);
  });
});

describe("encodeJdbcBridgeRequest", () => {
  it("使用 KEY=BASE64_UTF8 逐行协议无损编码中文、引号、换行、\\uXXXX 与嵌套 JSON 字面量", () => {
    const trickySql =
      'SELECT \'{"sql":"fake","password":"\\u4e2d\\u6587"}\' AS note,\n  \'本机内嵌达梦\' AS title;';
    const wire = encodeJdbcBridgeRequest({
      action: "execute",
      sql: trickySql,
      readOnly: true,
      maxRows: 50,
      omitted: undefined,
    });

    const lines = wire.split("\n");
    expect(lines.at(-1)).toBe("");
    expect(lines.at(-2)).toBe("END");

    const decoded: Record<string, string> = {};
    for (const line of lines) {
      if (line === "END" || !line) break;
      const eq = line.indexOf("=");
      expect(eq).toBeGreaterThan(0);
      decoded[line.slice(0, eq)] = Buffer.from(
        line.slice(eq + 1),
        "base64",
      ).toString("utf8");
    }

    expect(decoded.action).toBe("execute");
    expect(decoded.sql).toBe(trickySql);
    expect(decoded.readOnly).toBe("true");
    expect(decoded.maxRows).toBe("50");
    expect("omitted" in decoded).toBe(false);
  });

  it("当 JRE 缺少 jdk.compiler 模块时返回清晰的中文 service_unavailable 错误", () => {
    const err = formatJdbcBridgeEmptyOutputError(
      'Exception in thread "main" java.lang.InternalError: Module jdk.compiler not in boot Layer',
      "C:\\data\\drivers",
    );
    expect(err.code).toBe("service_unavailable");
    expect(err.message).toContain("仅为 JRE");
    expect(err.message).toContain("JDK 11+");
    expect(err.message).toContain("JdbcBridgeRunner.class");

    const generic = formatJdbcBridgeEmptyOutputError(
      "boom",
      "C:\\data\\drivers",
    );
    expect(generic.code).toBe("application_error");
    expect(generic.message).toContain("boom");
  });

  it("formatSqlLiteral 与 compileStagedMutations 正确转义并支持 JDBC previewOnly", async () => {
    expect(formatSqlLiteral("postgresql", null)).toBe("NULL");
    expect(formatSqlLiteral("postgresql", 42)).toBe("42");
    expect(formatSqlLiteral("postgresql", true)).toBe("TRUE");
    expect(formatSqlLiteral("oracle", true)).toBe("1");
    expect(formatSqlLiteral("oracle", false)).toBe("0");
    expect(formatSqlLiteral("postgresql", "it's a\\b")).toBe("'it''s a\\b'");
    expect(formatSqlLiteral("mysql", "it's a\\b")).toBe("'it''s a\\\\b'");
    expect(() => formatSqlLiteral("postgresql", Number.NaN)).toThrow();
    expect(() => formatSqlLiteral("postgresql", "bad\0text")).toThrow();

    const compiled = compileStagedMutations("dameng", "FDXG", "users", [
      { kind: "insert", values: { id: 1, name: "O'Brien", active: true } },
      { kind: "update", match: { id: 1 }, changes: { name: "中文名" } },
      { kind: "delete", match: { id: 2, deleted_at: null } },
    ]);
    expect(compiled[0]?.literalSql).toBe(
      `INSERT INTO "FDXG"."users" ("id", "name", "active") VALUES (1, 'O''Brien', TRUE)`,
    );
    expect(compiled[1]?.literalSql).toBe(
      `UPDATE "FDXG"."users" SET "name" = '中文名' WHERE "id" = 1`,
    );
    expect(compiled[2]?.literalSql).toBe(
      `DELETE FROM "FDXG"."users" WHERE "id" = 2 AND "deleted_at" IS NULL`,
    );

    const mgr = createDatabaseDriverManager(tmpdir());
    const jdbcDriver = createJdbcBridgeDriver("dameng", mgr);
    const preview = await jdbcDriver.applyStagedMutations?.(
      {
        connection: {
          id: "c1",
          instanceId: "inst1",
          name: "DM",
          engine: "dameng",
          environment: "development",
          host: "127.0.0.1",
          port: 5236,
          database: "",
          schema: "FDXG",
          username: "SYSDBA",
          password: "",
          ssl: { enabled: false, rejectUnauthorized: false },
          ssh: {
            enabled: false,
            host: "",
            port: 22,
            username: "",
            authType: "password",
          },
          options: {
            kingbaseMode: "auto",
            damengCaseSensitive: "auto",
            redisDb: 0,
            redisKeySeparator: ":",
            redisClusterNodes: [],
            driverMode: "jdbc",
          },
          policy: createDefaultDatabasePolicy("production_readonly"),
          notes: "",
          lastTestedAt: null,
          lastServerVersion: null,
          lastDetectedMode: null,
          createdAt: "",
          updatedAt: "",
        },
        effectiveHost: "127.0.0.1",
        effectivePort: 5236,
        driversDir: tmpdir(),
      },
      {
        schema: "FDXG",
        table: "users",
        changes: [
          { kind: "update", match: { id: 1 }, changes: { name: "ok" } },
        ],
        previewOnly: true,
      },
      5000,
    );
    expect(preview?.affectedRows).toBe(0);
    expect(preview?.statements).toEqual([
      `UPDATE "FDXG"."users" SET "name" = 'ok' WHERE "id" = 1;`,
    ]);
  });
});

describe("createDatabaseDriverManager", () => {
  it("resolveDirectory 解析封闭枚举目录，jdbc-bridge 绑定本地 JAR 落盘且空路径不报错", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kfw-db-driver-"));
    try {
      const mgr = createDatabaseDriverManager(dir);
      expect(await mgr.resolveDirectory("root")).toBe(join(dir, "drivers"));
      expect(await mgr.resolveDirectory("dameng")).toBe(
        join(dir, "drivers", "dameng"),
      );
      expect(await mgr.resolveDirectory("kingbase-external")).toBe(
        join(dir, "drivers", "kingbase"),
      );
      expect(await mgr.resolveDirectory("jdbc-bridge")).toBe(
        join(dir, "drivers", "jdbc-bridge"),
      );

      // 绑定多个真实存在的 JAR 文件不会互相覆盖，并体现在 jdbcJars 列表中
      const jarFile = join(dir, "demo.jar");
      const jarFile2 = join(dir, "kingbase8.jar");
      await writeFile(jarFile, "zip", "utf8");
      await writeFile(jarFile2, "zip", "utf8");
      await mgr.install({ id: "jdbc-bridge", localPath: jarFile });
      const afterSecond = await mgr.install({
        id: "jdbc-bridge",
        localPath: jarFile2,
      });
      const manifest = JSON.parse(
        await readFile(join(dir, "drivers", "manifest.json"), "utf8"),
      ) as { jdbcJarPaths?: Record<string, string> };
      expect(manifest.jdbcJarPaths?.["demo.jar"]).toBe(jarFile);
      expect(manifest.jdbcJarPaths?.["kingbase8.jar"]).toBe(jarFile2);
      expect(afterSecond.jdbcJars.map((j) => j.name).sort()).toEqual([
        "demo.jar",
        "kingbase8.jar",
      ]);
      expect(afterSecond.builtins.map((b) => b.packageName)).toEqual([
        "pg",
        "mysql2",
        "oracledb",
        "ioredis",
      ]);

      // removeJdbcJar 仅解除登记，不删除磁盘原文件
      const afterRemove = await mgr.removeJdbcJar(jarFile);
      expect(afterRemove.jdbcJars.map((j) => j.name)).toEqual([
        "kingbase8.jar",
      ]);
      expect(await readFile(jarFile, "utf8")).toBe("zip");

      // jdbc-bridge 留空仅重新探测，不抛错
      const status = await mgr.install({ id: "jdbc-bridge" });
      expect(status.drivers.map((d) => d.id)).toEqual([
        "dameng",
        "kingbase-external",
        "jdbc-bridge",
      ]);

      // 金仓不支持在线拉取，留空应报 invalid_input
      await expect(
        mgr.install({ id: "kingbase-external" }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("uninstall 区分托管安装与外部绑定：托管删除目录，外部绑定仅清清单且不误删原文件", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kfw-db-uninstall-"));
    try {
      const mgr = createDatabaseDriverManager(dir);
      const managedRoot = join(dir, "drivers", "dameng");
      const managedPkg = join(managedRoot, "node_modules", "dmdb");
      await mkdir(managedPkg, { recursive: true });
      await writeFile(
        join(managedPkg, "package.json"),
        JSON.stringify({
          name: "dmdb",
          version: "1.0.52452",
          main: "index.js",
        }),
        "utf8",
      );
      await writeFile(
        join(managedPkg, "index.js"),
        "module.exports = {};",
        "utf8",
      );

      const initial = await mgr.getStatus();
      expect(initial.drivers.find((d) => d.id === "dameng")).toMatchObject({
        installed: true,
        version: "1.0.52452",
        installSource: "managed",
      });

      // 绑定同名邻接目录（drivers/dameng-custom），验证不会被误判为托管子目录
      const siblingDameng = join(dir, "drivers", "dameng-custom");
      await mkdir(siblingDameng, { recursive: true });
      await writeFile(
        join(siblingDameng, "package.json"),
        JSON.stringify({ name: "dmdb", version: "1.0.99", main: "index.js" }),
        "utf8",
      );
      await writeFile(
        join(siblingDameng, "index.js"),
        "module.exports = { custom: true };",
        "utf8",
      );
      const linkedStatus = await mgr.install({
        id: "dameng",
        localPath: siblingDameng,
      });
      expect(linkedStatus.drivers.find((d) => d.id === "dameng")).toMatchObject(
        {
          installed: true,
          version: "1.0.99",
          installSource: "linked",
        },
      );

      // 第一次 uninstall 仅解除外部绑定，保留原目录并回退暴露底层托管副本
      const afterUnlink = await mgr.uninstall("dameng");
      expect(existsSync(join(siblingDameng, "index.js"))).toBe(true);
      expect(afterUnlink.drivers.find((d) => d.id === "dameng")).toMatchObject({
        installed: true,
        version: "1.0.52452",
        installSource: "managed",
      });

      // 第二次 uninstall 删除托管目录，仍保留外部原目录
      const afterManagedUninstall = await mgr.uninstall("dameng");
      expect(existsSync(managedRoot)).toBe(false);
      expect(existsSync(join(siblingDameng, "index.js"))).toBe(true);
      expect(
        afterManagedUninstall.drivers.find((d) => d.id === "dameng"),
      ).toMatchObject({
        installed: false,
        version: null,
        path: null,
      });
      expect(
        afterManagedUninstall.drivers.find((d) => d.id === "dameng")
          ?.installSource,
      ).toBeUndefined();

      // 幂等重放不报错
      const replay = await mgr.uninstall("dameng");
      expect(replay.drivers.find((d) => d.id === "dameng")?.installed).toBe(
        false,
      );

      // 人大金仓国密驱动永远为外部绑定，uninstall 仅清清单，不删原目录
      const kbDir = join(dir, "ext-kingbase");
      await mkdir(kbDir, { recursive: true });
      await writeFile(
        join(kbDir, "package.json"),
        JSON.stringify({ name: "kingbase", version: "2.0.0" }),
        "utf8",
      );
      const kbLinked = await mgr.install({
        id: "kingbase-external",
        localPath: kbDir,
      });
      expect(
        kbLinked.drivers.find((d) => d.id === "kingbase-external"),
      ).toMatchObject({
        installed: true,
        version: "2.0.0",
        installSource: "linked",
      });
      const kbRemoved = await mgr.uninstall("kingbase-external");
      expect(
        kbRemoved.drivers.find((d) => d.id === "kingbase-external")?.installed,
      ).toBe(false);
      expect(existsSync(join(kbDir, "package.json"))).toBe(true);
      // 幂等重放
      const kbReplay = await mgr.uninstall("kingbase-external");
      expect(
        kbReplay.drivers.find((d) => d.id === "kingbase-external")?.installed,
      ).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
