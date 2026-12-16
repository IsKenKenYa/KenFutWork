import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultDatabasePolicy } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import { createAgentProviderTools } from "../../agent/provider-tools.js";
import { composePlugins } from "../../kernel/compose.js";
import { AgentRunEventBus, createKernelEvents } from "../../kernel/context.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import type { CodeApprovalMode } from "../permissions/approval-types.js";
import { createPermissionsPlugin } from "../permissions/plugin.js";
import { createDatabasePlugin } from "./plugin.js";
import {
  DATABASE_BUNDLE_ID,
  DATABASE_PANEL_ID,
  type DatabaseDriver,
} from "./types.js";

function createRecordingPgDriver() {
  const calls: Array<{
    sql: string;
    schema?: string;
    enforceReadOnly: boolean;
    dryRun: boolean;
  }> = [];
  const driver: DatabaseDriver = {
    engine: "postgresql",
    async testConnection() {
      return {
        ok: true,
        latencyMs: 1,
        serverVersion: "17.10",
        detectedMode: "postgresql",
        caseSensitive: false,
        charset: "UTF8",
        driverUsed: "recording-pg",
        message: "ok",
        guidance: null,
      };
    },
    async inspectSchema() {
      return {
        engine: "postgresql",
        currentDatabase: "app",
        currentSchema: "public",
        databases: ["app"],
        schemas: ["public", "secret_schema"],
        tables: [
          {
            schema: "public",
            name: "orders",
            kind: "table",
            estimatedRows: 2,
            comment: null,
          },
          {
            schema: "public",
            name: "secrets",
            kind: "table",
            estimatedRows: 1,
            comment: null,
          },
          {
            schema: "secret_schema",
            name: "vault",
            kind: "table",
            estimatedRows: 1,
            comment: null,
          },
        ],
      };
    },
    async inspectTableDetail(_target, query) {
      return {
        schema: query.schema ?? "public",
        table: query.table,
        columns: [
          {
            name: "id",
            dataType: "integer",
            nullable: false,
            defaultValue: null,
            isPrimaryKey: true,
            comment: null,
          },
        ],
        indexes: [],
        foreignKeys: [],
        ddl: `CREATE TABLE "${query.table}" (id integer PRIMARY KEY);`,
      };
    },
    async readTableData() {
      return { columns: [], rows: [], totalCount: 0 };
    },
    async executeStatement(_target, input) {
      calls.push({
        sql: input.sql,
        ...(input.schema ? { schema: input.schema } : {}),
        enforceReadOnly: input.enforceReadOnly,
        dryRun: input.dryRun,
      });
      if (/^SELECT\b/iu.test(input.sql.trim())) {
        return {
          columns: [
            { name: "id", dataType: "int" },
            { name: "password", dataType: "text" },
          ],
          rows: [{ id: 1, password: "raw-secret" }],
          affectedRows: 1,
          truncated: false,
          truncatedReason: null,
          dryRunRolledBack: false,
        };
      }
      return {
        columns: [],
        rows: [],
        affectedRows: 1,
        truncated: false,
        truncatedReason: null,
        dryRunRolledBack: input.dryRun,
      };
    },
  };
  return { driver, calls };
}

describe("database plugin + kernel approval gate end-to-end", () => {
  it("keeps admit/revalidate/claim signatures aligned, blocks scope bypasses, and audits every denial", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "kfw-db-approval-"));
    const { driver, calls } = createRecordingPgDriver();
    const events = new AgentRunEventBus();
    const baseDbPlugin = createDatabasePlugin({
      dataDir: tmp,
      drivers: { postgresql: driver },
    });
    // 让 database 插件使用内置内存 store，避免单测依赖外部 PG
    const memoryDbPlugin = {
      ...baseDbPlugin,
      apply(ctx: Parameters<typeof baseDbPlugin.apply>[0]) {
        const maskedCtx = new Proxy(ctx, {
          get(target, prop, receiver) {
            if (prop === "tryGet") {
              return (key: string) =>
                key === "persistence" ? undefined : target.tryGet(key as never);
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        return baseDbPlugin.apply(maskedCtx);
      },
    };

    const kernel = composePlugins(
      { desktopDataDir: tmp } as never,
      [
        memoryDbPlugin,
        createPermissionsPlugin({ events: createKernelEvents(events) }),
      ],
      {
        events,
        app: {
          get() {},
          post() {},
          patch() {},
          put() {},
          delete() {},
          route() {},
        } as never,
        overrides: {
          localAccess: {} as never,
          localInstance: {} as never,
          persistence: {
            queryOne: async () => null,
            query: async () => [],
            execute: async () => {},
          } as never,
          approvalReview: { review: async () => "manual" } as never,
          plugins: {
            listUiEntries: () => [
              {
                id: DATABASE_PANEL_ID,
                pluginId: `bundled__${DATABASE_BUNDLE_ID}`,
              },
            ],
          } as never,
        },
      },
    );

    try {
      const db = kernel.get("database");
      const permissions = kernel.get("permissions");
      const tools = kernel.get("tools");
      const prompts = kernel.get("systemPrompt");
      const instanceId = "00000000-0000-4000-8000-000000000001";
      const taskId = "00000000-0000-4000-8000-000000000003";
      const conn = await db.createConnection(instanceId, {
        name: "测试库",
        engine: "postgresql",
        environment: "development",
        host: "127.0.0.1",
        port: 5432,
        database: "app",
        schema: "public",
        username: "u",
        password: "p",
        notes: "",
      });

      const scope = await createExecutionScopes({
        repository: {
          load: async () => ({
            preset: "code",
            state: "ready",
            branchGeneration: 1,
            scope: {
              instanceId,
              projectId: "00000000-0000-4000-8000-000000000002",
              taskId,
              generation: 1,
              rootDirectory: await realpath(tmp),
              additionalDirectories: [],
              sandboxMode: "workspace-write",
            },
          }),
        },
        localInstance: {
          resolve: async () => ({ instanceId, dataDir: tmp }),
        } as never,
      }).openTask({ instanceId, accessClientId: null }, taskId);

      let mode: CodeApprovalMode = "build";
      let answer: "accept" | "decline" = "accept";
      let approvalCount = 0;
      const approvalSummaries: string[] = [];
      permissions.onEvent(async (ev) => {
        if (ev.type === "requested") {
          approvalCount += 1;
          if (ev.interaction.payload.kind === "permission") {
            approvalSummaries.push(ev.interaction.payload.summary);
          }
          await permissions.resolve({
            interactionId: ev.interaction.interactionId,
            binding: ev.identity,
            answer: { action: answer },
          });
        }
      });

      const providerTools = createAgentProviderTools(
        tools,
        {
          preset: "code",
          actor: { instanceId, accessClientId: null },
          sessionId: "s1",
          modelSpecifier: "m",
          delegationDepth: 0,
          scopeHandle: scope,
        } as never,
        {
          scopeHandle: scope,
          actor: { instanceId, accessClientId: null },
          instanceId,
          sessionId: "s1",
          runId: "r1",
          workContext: { preset: "code" },
          codeApproval: {
            ceiling: "yolo",
            resolve: async () => ({
              mode,
              scopeGeneration: 1,
              branchGeneration: 1,
            }),
          },
        },
      );

      expect(providerTools.catalog.map((t) => t.name)).toEqual([
        "db_list_connections",
        "db_inspect_schema",
        "db_query",
        "db_explain",
        "db_execute",
      ]);
      const promptText = await prompts.compose({
        preset: "code",
        instanceId,
        execution: {} as never,
      } as never);
      expect(promptText).toContain(conn.id);

      const auditCount = async () =>
        (await db.listAuditLogs(instanceId, { limit: 200 })).entries.length;

      // 1. production_readonly：SELECT 放行并脱敏；DROP / 多语句硬拦截且写入 blocked 审计
      const selectRes = (await providerTools.execute(
        "db_query",
        { connectionId: conn.id, sql: "SELECT id, password FROM orders" },
        "tc-1",
      )) as { rows: Array<Record<string, unknown>> };
      expect(selectRes.rows).toEqual([{ id: 1, password: "[MASKED]" }]);
      expect(calls.at(-1)?.enforceReadOnly).toBe(true);

      const beforeDrop = await auditCount();
      await expect(
        providerTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "DROP TABLE orders" },
          "tc-2",
        ),
      ).rejects.toThrow(/禁止 AI 执行/);
      expect(await auditCount()).toBe(beforeDrop + 1);
      expect(
        (await db.listAuditLogs(instanceId, { limit: 1 })).entries[0]?.status,
      ).toBe("blocked");

      // 2. controlled_readwrite：dryRun 在 build 下无需弹窗；高危 DELETE（access=execute）点允许后签名一致可放行；点拒绝写审计
      await db.updateConnectionPolicy(
        instanceId,
        conn.id,
        createDefaultDatabasePolicy("controlled_readwrite"),
      );
      const beforeDry = calls.length;
      const beforeDryApprovals = approvalCount;
      await providerTools.execute(
        "db_execute",
        {
          connectionId: conn.id,
          sql: "INSERT INTO orders VALUES (1)",
          dryRun: true,
        },
        "tc-3",
      );
      expect(calls.length).toBe(beforeDry + 1);
      expect(calls.at(-1)?.dryRun).toBe(true);
      expect(approvalCount).toBe(beforeDryApprovals);

      answer = "accept";
      await providerTools.execute(
        "db_execute",
        { connectionId: conn.id, sql: "DELETE FROM orders WHERE id = 1" },
        "tc-4",
      );
      expect(approvalCount).toBe(beforeDryApprovals + 1);
      expect(approvalSummaries.at(-1)).toContain("DELETE FROM orders");

      // 同一 toolCallId 不能重放
      await expect(
        providerTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "DELETE FROM orders WHERE id = 1" },
          "tc-4",
        ),
      ).rejects.toThrow(/已消费|拒绝/);

      answer = "decline";
      const beforeDecline = await auditCount();
      await expect(
        providerTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "INSERT INTO orders VALUES (2)" },
          "tc-5",
        ),
      ).rejects.toThrow(/拒绝/);
      expect(await auditCount()).toBe(beforeDecline + 1);
      expect(
        (await db.listAuditLogs(instanceId, { limit: 1 })).entries[0],
      ).toMatchObject({ status: "blocked", policyDecision: "denied", taskId });

      // 3. dev_open：build 下 INSERT (allow) 无需弹窗直接执行；plan 模式下仍拒绝降级执行；yolo 下 DROP (deny) 仍拦截
      await db.updateConnectionPolicy(
        instanceId,
        conn.id,
        createDefaultDatabasePolicy("dev_open"),
      );
      const beforeDevApprovals = approvalCount;
      await providerTools.execute(
        "db_execute",
        { connectionId: conn.id, sql: "INSERT INTO orders VALUES (3)" },
        "tc-6",
      );
      expect(approvalCount).toBe(beforeDevApprovals);

      mode = "plan";
      await expect(
        providerTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "INSERT INTO orders VALUES (4)" },
          "tc-7",
        ),
      ).rejects.toThrow(/不允许此工具效果/);

      // dev_open 下 GRANT（ACCESS_CONTROL=deny）即便 yolo 模式仍硬拦截；controlled_readwrite 下 DROP（SCHEMA_DESTRUCTIVE=deny）同样硬拦截
      mode = "yolo";
      await expect(
        providerTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "GRANT ALL ON orders TO u" },
          "tc-8",
        ),
      ).rejects.toThrow(/禁止 AI 执行/);
      await db.updateConnectionPolicy(
        instanceId,
        conn.id,
        createDefaultDatabasePolicy("controlled_readwrite"),
      );
      await expect(
        providerTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "DROP TABLE orders" },
          "tc-8b",
        ),
      ).rejects.toThrow(/禁止 AI 执行/);

      // 4. DATA_READ=ask + META_READ=ask + deniedSchemas/deniedTables（含 inspectTableDetail 与 schema 参数）
      mode = "build";
      answer = "accept";
      const custom = createDefaultDatabasePolicy("production_readonly");
      await db.updateConnectionPolicy(instanceId, conn.id, {
        ...custom,
        rules: { ...custom.rules, DATA_READ: "ask", META_READ: "ask" },
        deniedSchemas: ["secret_schema"],
        deniedTables: ["secrets"],
      });
      await providerTools.execute(
        "db_query",
        { connectionId: conn.id, sql: "SELECT id FROM orders" },
        "tc-9",
      );
      const beforeMetaApprovals = approvalCount;
      const schemaRes = (await providerTools.execute(
        "db_inspect_schema",
        { connectionId: conn.id },
        "tc-10",
      )) as { tables: Array<{ name: string }> };
      expect(approvalCount).toBe(beforeMetaApprovals + 1);
      expect(schemaRes.tables.map((t) => t.name)).toEqual(["orders"]);

      // 禁止表即使直接指定 table 也拦下，不泄漏 DDL
      await expect(
        providerTools.execute(
          "db_inspect_schema",
          { connectionId: conn.id, table: "secrets" },
          "tc-11",
        ),
      ).rejects.toThrow(/禁止访问的数据表/);

      // 禁止 Schema 通过 schema 参数传参也拦下
      await expect(
        providerTools.execute(
          "db_query",
          {
            connectionId: conn.id,
            schema: "secret_schema",
            sql: "SELECT id FROM vault",
          },
          "tc-12",
        ),
      ).rejects.toThrow(/禁止访问的 Schema/);

      // 5. 无人值守任务（goalId）：dev_open 下默认仍禁止写库
      await db.updateConnectionPolicy(
        instanceId,
        conn.id,
        createDefaultDatabasePolicy("dev_open"),
      );
      const goalTools = createAgentProviderTools(
        tools,
        {
          preset: "code",
          actor: { instanceId, accessClientId: null },
          sessionId: "s-goal",
          modelSpecifier: "m",
          delegationDepth: 0,
          scopeHandle: scope,
        } as never,
        {
          scopeHandle: scope,
          actor: { instanceId, accessClientId: null },
          instanceId,
          sessionId: "s-goal",
          runId: "r-goal",
          goalId: "goal-1",
          workContext: { preset: "code" },
          codeApproval: {
            ceiling: "yolo",
            resolve: async () => ({
              mode: "build",
              scopeGeneration: 1,
              branchGeneration: 1,
            }),
          },
        },
      );
      await expect(
        goalTools.execute(
          "db_execute",
          { connectionId: conn.id, sql: "INSERT INTO orders VALUES (9)" },
          "tc-13",
        ),
      ).rejects.toThrow(/无人值守\/自动化任务默认仅允许只读/);

      // 6. 无 scopeHandle 的 Design 路径在 dev_open 下也能正常执行 allow 写操作
      const noScopeTools = createAgentProviderTools(
        tools,
        {
          preset: "design",
          actor: { instanceId, accessClientId: null },
          sessionId: "s-design",
          modelSpecifier: "m",
          delegationDepth: 0,
        } as never,
        {
          actor: { instanceId, accessClientId: null },
          instanceId,
          sessionId: "s-design",
          runId: "r-design",
          workContext: { preset: "design" },
        },
      );
      await noScopeTools.execute(
        "db_execute",
        { connectionId: conn.id, sql: "INSERT INTO orders VALUES (10)" },
        "tc-14",
      );
    } finally {
      await kernel.dispose();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
