import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultDatabasePolicy } from "@kenfutwork/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerDatabaseRoutes } from "../../http/database.js";
import { compileStagedMutations } from "./drivers/common.js";
import { createDatabaseService } from "./service.js";
import { createDatabaseToolEntries } from "./tools.js";
import {
  DATABASE_BUNDLE_ID,
  DATABASE_PANEL_ID,
  type DatabaseDriver,
  DatabaseServiceError,
} from "./types.js";

function createFakeSqlDriver(
  engine: "postgresql" | "mysql" | "oracle" | "kingbase" | "dameng",
): DatabaseDriver & {
  calls: Array<{ sql: string; enforceReadOnly: boolean; dryRun: boolean }>;
} {
  const calls: Array<{
    sql: string;
    enforceReadOnly: boolean;
    dryRun: boolean;
  }> = [];
  return {
    engine,
    calls,
    async testConnection() {
      return {
        ok: true,
        latencyMs: 3,
        serverVersion: `${engine} test 1.0`,
        detectedMode: engine === "kingbase" ? "oracle" : engine,
        caseSensitive: engine === "oracle" || engine === "dameng",
        charset: "UTF8",
        driverUsed: `fake-${engine}`,
        message: "ok",
        guidance: null,
      };
    },
    async inspectSchema() {
      return {
        engine,
        currentDatabase: "appdb",
        currentSchema: "public",
        databases: ["appdb"],
        schemas: ["public", "secret_schema"],
        tables: [
          {
            schema: "public",
            name: "orders",
            kind: "table",
            estimatedRows: 10,
            comment: "订单表",
          },
          {
            schema: "secret_schema",
            name: "credentials",
            kind: "table",
            estimatedRows: 5,
            comment: null,
          },
        ],
      };
    },
    async inspectTableDetail(_t, q) {
      return {
        schema: q.schema ?? "public",
        table: q.table,
        columns: [
          {
            name: "id",
            dataType: "integer",
            nullable: false,
            defaultValue: null,
            isPrimaryKey: true,
            comment: null,
          },
          {
            name: "user_password",
            dataType: "text",
            nullable: false,
            defaultValue: null,
            isPrimaryKey: false,
            comment: null,
          },
        ],
        indexes: [],
        foreignKeys: [],
        ddl: `CREATE TABLE "${q.table}" ("id" integer PRIMARY KEY);`,
      };
    },
    async readTableData() {
      return {
        columns: [
          { name: "id", dataType: "int" },
          { name: "user_password", dataType: "text" },
        ],
        rows: [{ id: 1, user_password: "plain-secret-value" }],
        totalCount: 1,
      };
    },
    async getObjectDefinition(_target, query) {
      return {
        kind: query.kind,
        schema: query.schema ?? "public",
        name: query.name,
        tableName: query.tableName ?? null,
        language: "sql",
        definition: `CREATE ${query.kind.toUpperCase()} ${query.name};`,
        note: null,
      };
    },
    async executeStatement(_target, input) {
      calls.push({
        sql: input.sql,
        enforceReadOnly: input.enforceReadOnly,
        dryRun: input.dryRun,
      });
      return {
        columns: [
          { name: "id", dataType: "int" },
          { name: "user_password", dataType: "text" },
        ],
        rows: [{ id: 1, user_password: "plain-secret-value" }],
        affectedRows: input.sql.toUpperCase().startsWith("SELECT") ? null : 1,
        truncated: false,
        truncatedReason: null,
        dryRunRolledBack: input.dryRun,
      };
    },
    async applyStagedMutations(_target, request) {
      const compiled = compileStagedMutations(
        engine,
        request.schema ?? "public",
        request.table,
        request.changes,
      );
      return {
        statements: compiled.map((c) => c.previewSql),
        affectedRows: request.previewOnly ? 0 : compiled.length,
      };
    },
  };
}

describe("database service, routes, tool gating, and staged SQL compiler", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTempDataDir() {
    const dir = mkdtempSync(join(tmpdir(), "kfw-db-test-"));
    tempDirs.push(dir);
    return dir;
  }

  it("enforces instance isolation, strips credentials from summaries, and preserves passwords on partial update", async () => {
    const fakePg = createFakeSqlDriver("postgresql");
    const service = createDatabaseService({
      dataDir: makeTempDataDir(),
      drivers: { postgresql: fakePg },
    });

    const created = await service.createConnection("inst-a", {
      name: "生产主库",
      engine: "postgresql",
      environment: "production",
      host: "10.0.0.10",
      port: 5432,
      database: "prod",
      schema: "public",
      username: "readonly_user",
      password: "super-secret-password",
      notes: "核心库",
    });

    expect(created.hasPassword).toBe(true);
    expect(JSON.stringify(created)).not.toContain("super-secret-password");
    expect(created.policy.preset).toBe("production_readonly");

    // 跨实例隔离：inst-b 看不到也删不掉 inst-a 的连接
    expect(await service.listConnections("inst-b")).toEqual([]);
    expect((await service.deleteConnection("inst-b", created.id)).deleted).toBe(
      false,
    );

    // 部分更新不传 password 保留原密码；传 "" 清空
    const renamed = await service.updateConnection("inst-a", created.id, {
      name: "生产只读主库",
    });
    expect(renamed.name).toBe("生产只读主库");
    expect(renamed.hasPassword).toBe(true);

    const cleared = await service.updateConnection("inst-a", created.id, {
      password: "",
    });
    expect(cleared.hasPassword).toBe(false);
  });

  it("enforces physical READ ONLY, masks sensitive columns ONLY for agent, blocks unapproved ask, and records audits", async () => {
    const fakePg = createFakeSqlDriver("postgresql");
    const service = createDatabaseService({
      dataDir: makeTempDataDir(),
      drivers: { postgresql: fakePg },
    });

    const conn = await service.createConnection("inst-a", {
      name: "测试库",
      engine: "postgresql",
      environment: "testing",
      host: "127.0.0.1",
      port: 5432,
      database: "testdb",
      schema: "public",
      username: "postgres",
      password: "pw",
      notes: "",
      policy: {
        ...createDefaultDatabasePolicy("controlled_readwrite"),
        deniedSchemas: ["secret_schema"],
      },
    });

    // AI 查 Schema 自动过滤 deniedSchemas
    const schema = await service.inspectSchema(
      { instanceId: "inst-a", actorKind: "agent" },
      conn.id,
      {},
    );
    expect(schema.schemas).toEqual(["public"]);
    expect(schema.tables.map((t) => t.name)).toEqual(["orders"]);

    // AI 只读查询：强制物理只读 + 敏感列脱敏
    const agentRead = await service.executeQuery(
      { instanceId: "inst-a", actorKind: "agent", readOnlyTool: true },
      conn.id,
      {
        sql: "SELECT id, user_password FROM orders",
        dryRun: false,
        readOnly: true,
      },
    );
    expect(fakePg.calls[0]?.enforceReadOnly).toBe(true);
    expect(agentRead.rows[0]?.user_password).toBe("[MASKED]");

    // 人类 GUI 查看：不脱敏、看原值
    const humanRead = await service.executeQuery(
      { instanceId: "inst-a", actorKind: "human" },
      conn.id,
      {
        sql: "SELECT id, user_password FROM orders",
        dryRun: false,
        readOnly: false,
      },
    );
    expect(humanRead.rows[0]?.user_password).toBe("plain-secret-value");

    // AI 未经审批直接执行 UPDATE（controlled_readwrite 下为 ask）→ approval_required
    await expect(
      service.executeQuery(
        { instanceId: "inst-a", actorKind: "agent" },
        conn.id,
        {
          sql: "UPDATE orders SET status = 'done' WHERE id = 1",
          dryRun: false,
          readOnly: false,
        },
      ),
    ).rejects.toMatchObject({ code: "approval_required" });

    // AI 使用 dryRun=true 试跑预览 → 允许执行且标记 dryRunRolledBack=true
    const dryRes = await service.executeQuery(
      { instanceId: "inst-a", actorKind: "agent" },
      conn.id,
      {
        sql: "UPDATE orders SET status = 'done' WHERE id = 1",
        dryRun: true,
        readOnly: false,
      },
    );
    expect(dryRes.dryRunRolledBack).toBe(true);

    // 人工审批后放行
    const approvedRes = await service.executeQuery(
      { instanceId: "inst-a", actorKind: "agent", approvedByHuman: true },
      conn.id,
      {
        sql: "UPDATE orders SET status = 'done' WHERE id = 1",
        dryRun: false,
        readOnly: false,
      },
    );
    expect(approvedRes.affectedRows).toBe(1);

    // 审计日志完整记录了所有尝试
    const audits = await service.listAuditLogs("inst-a", { limit: 20 });
    expect(audits.entries.length).toBe(5);
    expect(audits.entries.some((e) => e.status === "blocked")).toBe(true);
    expect(audits.entries.some((e) => e.status === "dry_run")).toBe(true);
    expect(audits.entries.some((e) => e.policyDecision === "approved")).toBe(
      true,
    );
  });

  it("records a failed audit when a staged mutation apply or a Redis key mutation fails, leaving previews unaudited", async () => {
    let applyFails = true;
    const fakePg: DatabaseDriver = {
      ...createFakeSqlDriver("postgresql"),
      async applyStagedMutations(_target, request) {
        const compiled = compileStagedMutations(
          "postgresql",
          request.schema ?? "public",
          request.table,
          request.changes,
        );
        // 预览只编译语句；真实提交按开关失败
        if (!request.previewOnly && applyFails) {
          throw new Error(
            'duplicate key value violates unique constraint "orders_pkey" (password=leak-secret)',
          );
        }
        return {
          statements: compiled.map((item) => item.previewSql),
          affectedRows: request.previewOnly ? 0 : compiled.length,
        };
      },
    };
    let redisFails = true;
    const fakeRedis: DatabaseDriver = {
      ...createFakeSqlDriver("postgresql"),
      engine: "redis",
      async redisMutateKey(_target, request) {
        if (redisFails) {
          throw new Error(
            "WRONGTYPE Operation against a key holding the wrong kind of value (password=redis-secret)",
          );
        }
        return { ok: true, key: request.key, message: "OK" };
      },
    };
    const service = createDatabaseService({
      dataDir: makeTempDataDir(),
      drivers: { postgresql: fakePg, redis: fakeRedis },
    });
    const ctx = { instanceId: "inst-a", actorKind: "human" as const };
    const pgConn = await service.createConnection("inst-a", {
      name: "测试库",
      engine: "postgresql",
      environment: "testing",
      host: "127.0.0.1",
      port: 5432,
      database: "testdb",
      schema: "public",
      username: "postgres",
      password: "pw",
      notes: "",
    });
    const redisConn = await service.createConnection("inst-a", {
      name: "缓存",
      engine: "redis",
      environment: "testing",
      host: "127.0.0.1",
      port: 6379,
      database: "",
      schema: "",
      username: "",
      password: "pw",
      notes: "",
    });
    const auditTexts = async () =>
      (await service.listAuditLogs("inst-a", { limit: 50 })).entries.map(
        (entry) => entry.status,
      );
    const changes = [
      { kind: "update" as const, match: { id: 1 }, changes: { status: "ok" } },
      { kind: "delete" as const, match: { id: 2 } },
    ];

    // 预览只编译语句，不访问数据库，不写审计
    const preview = await service.applyStagedMutations(ctx, pgConn.id, {
      schema: "public",
      table: "orders",
      previewOnly: true,
      changes,
    });
    expect(preview.statements).toHaveLength(2);
    expect(await auditTexts()).toEqual([]);

    // 真实提交失败：原错误照常抛出，同时留下一条失败审计
    const applyRequest = {
      schema: "public",
      table: "orders",
      previewOnly: false,
      changes,
    };
    await expect(
      service.applyStagedMutations(ctx, pgConn.id, applyRequest),
    ).rejects.toThrow(/duplicate key value/u);
    let audits = await service.listAuditLogs("inst-a", { limit: 50 });
    expect(audits.entries).toHaveLength(1);
    expect(audits.entries[0]).toMatchObject({
      connectionId: pgConn.id,
      actorKind: "human",
      category: "DATA_DELETE",
      policyDecision: "allow",
      affectedRows: null,
      status: "failed",
      errorMessage:
        'duplicate key value violates unique constraint "orders_pkey" (password=***',
    });
    expect(audits.entries[0]?.statementText).toContain("orders");

    // 每次失败各留一条
    await expect(
      service.applyStagedMutations(ctx, pgConn.id, applyRequest),
    ).rejects.toThrow(/duplicate key value/u);
    expect(await auditTexts()).toEqual(["failed", "failed"]);

    // 失败后再次提交成功，成功审计照常记录
    applyFails = false;
    await expect(
      service.applyStagedMutations(ctx, pgConn.id, applyRequest),
    ).resolves.toMatchObject({ affectedRows: 2 });
    expect(await auditTexts()).toEqual(["succeeded", "failed", "failed"]);

    // Redis 键值编辑失败同样留下失败审计
    const redisRequest = {
      action: "set" as const,
      key: "session:1",
      value: "1",
    };
    await expect(
      service.redisMutateKey(ctx, redisConn.id, redisRequest),
    ).rejects.toThrow(/WRONGTYPE/u);
    audits = await service.listAuditLogs("inst-a", { limit: 50 });
    expect(audits.entries[0]).toMatchObject({
      connectionId: redisConn.id,
      engine: "redis",
      category: "DATA_WRITE_SAFE",
      affectedRows: null,
      status: "failed",
      statementText: "REDIS SET session:1",
      errorMessage:
        "WRONGTYPE Operation against a key holding the wrong kind of value (password=***",
    });
    redisFails = false;
    await expect(
      service.redisMutateKey(ctx, redisConn.id, redisRequest),
    ).resolves.toMatchObject({ ok: true });
    expect(await auditTexts()).toEqual([
      "succeeded",
      "failed",
      "succeeded",
      "failed",
      "failed",
    ]);

    // 其他实例看不到这些审计
    expect(await service.listAuditLogs("inst-b", { limit: 50 })).toEqual({
      entries: [],
    });
  });

  it("gates all 5 dynamic AI tools on bundle installation state", () => {
    const service = createDatabaseService({ dataDir: makeTempDataDir() });
    let loaded = false;
    const entries = createDatabaseToolEntries({
      database: service,
      tryGetPlugins: () => ({
        listUiEntries: () =>
          loaded
            ? [
                {
                  id: DATABASE_PANEL_ID,
                  pluginId: `bundled__${DATABASE_BUNDLE_ID}`,
                },
              ]
            : [],
      }),
      consumeApprovedCall: () => false,
    });

    expect(entries.map((e) => e.id)).toEqual([
      "database.list_connections",
      "database.inspect_schema",
      "database.query",
      "database.explain",
      "database.execute",
    ]);

    // 未安装时全部解析为 null
    for (const entry of entries) {
      expect(entry.resolve({} as never)).toBeNull();
    }

    // 安装后立即全部可见
    loaded = true;
    for (const entry of entries) {
      const def = entry.resolve({} as never);
      expect(def).not.toBeNull();
      expect(def?.scope).toBe("shared");
    }
  });

  it("compiles parameterized staged edits across dialects and rejects unguarded mutations", () => {
    const pgStmts = compileStagedMutations("postgresql", "public", "orders", [
      { kind: "insert", values: { id: 1, title: "A" } },
      { kind: "update", match: { id: 1 }, changes: { title: "B" } },
      { kind: "delete", match: { id: 1 } },
    ]);
    expect(pgStmts[0]?.sql).toBe(
      'INSERT INTO "public"."orders" ("id", "title") VALUES ($1, $2)',
    );
    expect(pgStmts[1]?.sql).toBe(
      'UPDATE "public"."orders" SET "title" = $1 WHERE "id" = $2',
    );
    expect(pgStmts[2]?.sql).toBe(
      'DELETE FROM "public"."orders" WHERE "id" = $1',
    );

    const mysqlStmts = compileStagedMutations("mysql", "shop", "orders", [
      { kind: "update", match: { id: 9 }, changes: { total: 50 } },
    ]);
    expect(mysqlStmts[0]?.sql).toBe(
      "UPDATE `shop`.`orders` SET `total` = ? WHERE `id` = ?",
    );

    const oracleStmts = compileStagedMutations("oracle", "APP", "ORDERS", [
      { kind: "delete", match: { ID: 9 } },
    ]);
    expect(oracleStmts[0]?.sql).toBe(
      'DELETE FROM "APP"."ORDERS" WHERE "ID" = :p1',
    );

    expect(() =>
      compileStagedMutations("postgresql", "public", "orders", [
        { kind: "delete", match: {} },
      ]),
    ).toThrow(/缺少行定位条件/);
  });

  it("exposes authenticated HTTP endpoints and rejects unauthenticated requests with 401", async () => {
    const fakePg = createFakeSqlDriver("postgresql");
    const service = createDatabaseService({
      dataDir: makeTempDataDir(),
      drivers: { postgresql: fakePg },
    });
    const app = Fastify();
    registerDatabaseRoutes(app, {
      localAccess: {
        async authenticate(req) {
          return req.headers.authorization === "Bearer ok"
            ? ({
                instanceId: "11111111-1111-4111-8111-111111111111",
                clientId: "c1",
              } as never)
            : null;
        },
      },
      localInstance: {
        async resolve() {
          return { id: "11111111-1111-4111-8111-111111111111" };
        },
      },
      database: service,
    });

    const unauth = await app.inject({
      method: "GET",
      url: "/api/database/status",
    });
    expect(unauth.statusCode).toBe(401);

    const status = await app.inject({
      method: "GET",
      url: "/api/database/status",
      headers: { authorization: "Bearer ok" },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().supportedEngines).toHaveLength(6);

    const created = await app.inject({
      method: "POST",
      url: "/api/database/connections",
      headers: { authorization: "Bearer ok" },
      payload: {
        name: "本地 PG",
        engine: "postgresql",
        environment: "development",
        host: "127.0.0.1",
        port: 5432,
        database: "postgres",
        username: "postgres",
        password: "secret-should-not-leak",
      },
    });
    expect(created.statusCode).toBe(201);
    const connId = created.json().connection.id as string;
    expect(created.body).not.toContain("secret-should-not-leak");

    const drivers = await app.inject({
      method: "GET",
      url: "/api/database/drivers",
      headers: { authorization: "Bearer ok" },
    });
    expect(drivers.statusCode).toBe(200);
    expect(drivers.json().drivers.map((d: { id: string }) => d.id)).toEqual([
      "dameng",
      "kingbase-external",
      "jdbc-bridge",
    ]);

    // 达梦驱动未安装时返回明确 503 / 引导
    const dmConn = await app.inject({
      method: "POST",
      url: "/api/database/connections",
      headers: { authorization: "Bearer ok" },
      payload: {
        name: "达梦测试",
        engine: "dameng",
        environment: "testing",
        host: "127.0.0.1",
        port: 5236,
        username: "SYSDBA",
      },
    });
    const dmTest = await app.inject({
      method: "POST",
      url: "/api/database/connections/test",
      headers: { authorization: "Bearer ok" },
      payload: { connectionId: dmConn.json().connection.id },
    });
    expect(dmTest.statusCode).toBe(200);
    expect(dmTest.json().ok).toBe(false);
    expect(dmTest.json().guidance).toContain("dmdb");

    // 预览暂存改动
    const preview = await app.inject({
      method: "POST",
      url: `/api/database/connections/${connId}/staged-mutations`,
      headers: { authorization: "Bearer ok" },
      payload: {
        schema: "public",
        table: "orders",
        previewOnly: true,
        changes: [
          { kind: "update", match: { id: 1 }, changes: { status: "ok" } },
        ],
      },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().statements[0]).toContain("UPDATE");

    // 读取扩展对象定义：需鉴权，返回结构按共享 schema 校验
    const definitionUnauth = await app.inject({
      method: "GET",
      url: `/api/database/connections/${connId}/object-definition?kind=procedure&name=refresh_stats`,
    });
    expect(definitionUnauth.statusCode).toBe(401);
    const definition = await app.inject({
      method: "GET",
      url: `/api/database/connections/${connId}/object-definition?schema=public&kind=procedure&name=refresh_stats`,
      headers: { authorization: "Bearer ok" },
    });
    expect(definition.statusCode).toBe(200);
    expect(definition.json()).toMatchObject({
      kind: "procedure",
      schema: "public",
      name: "refresh_stats",
      language: "sql",
      note: null,
    });
    expect(definition.json().definition).toContain("refresh_stats");

    // 缺少对象名时按参数校验失败返回 400
    const definitionBad = await app.inject({
      method: "GET",
      url: `/api/database/connections/${connId}/object-definition?kind=procedure`,
      headers: { authorization: "Bearer ok" },
    });
    expect(definitionBad.statusCode).toBe(400);

    // open-dir 拒绝未鉴权与非法路径枚举
    const openUnauth = await app.inject({
      method: "POST",
      url: "/api/database/drivers/open-dir",
      payload: { id: "root" },
    });
    expect(openUnauth.statusCode).toBe(401);
    const openBad = await app.inject({
      method: "POST",
      url: "/api/database/drivers/open-dir",
      headers: { authorization: "Bearer ok" },
      payload: { id: "../etc" },
    });
    expect(openBad.statusCode).toBe(400);

    await app.close();
  });

  it("maps DatabaseServiceError codes cleanly", () => {
    const err = new DatabaseServiceError("forbidden", "拦截");
    expect(err.code).toBe("forbidden");
    expect(err.message).toBe("拦截");
  });
});
