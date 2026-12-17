import { z } from "zod";
import type {
  DynamicToolEntry,
  ToolApprovalOverride,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import { isDatabaseBundleLoaded, type PluginsUiLister } from "./service.js";
import type { DatabaseService } from "./types.js";

/**
 * 数据库 AI 工具集（DEC-27）：
 * - 借鉴 bytebase/dbhub 极简高信噪比设计，拆分为 5 个语义工具：
 *   1. db_list_connections（只读，列脱敏连接与权限摘要）
 *   2. db_inspect_schema（只读，浏览库/表/列/索引/DDL）
 *   3. db_query（只读查询，强制物理 READ ONLY + 自动 LIMIT + 敏感列脱敏）
 *   4. db_explain（只读执行计划诊断）
 *   5. db_execute（受控写/结构变更，支持 dryRun 试跑回滚，接入连接级策略与宿主审批）
 * - 全部经 `registerDynamic` 按市场 bundle 安装态实时门控，卸载/停用下一轮即收回。
 */

function resolveInstanceId(ctx: ToolExecutionContext): string {
  const id =
    ctx.instanceId ??
    ctx.scopeHandle?.describe().instanceId ??
    ctx.actor?.instanceId;
  if (!id) {
    throw new Error("缺少当前本地实例身份，无法访问数据库连接。");
  }
  return id;
}

function isAutomationRun(ctx: ToolExecutionContext): boolean {
  return Boolean(ctx.goalId ?? ctx.permissionInvocation?.goalId);
}

function resolveTaskId(ctx: ToolExecutionContext): string | undefined {
  return ctx.permissionInvocation?.taskId ?? ctx.scopeHandle?.describe().taskId;
}

const listConnectionsSchema = z.object({}).strict();

const inspectSchemaSchema = z
  .object({
    connectionId: z
      .string()
      .uuid()
      .describe("目标数据库连接 ID（先用 db_list_connections 获取）"),
    database: z
      .string()
      .max(255)
      .optional()
      .describe("可选：指定数据库名（Redis 可传 db0..db15）"),
    schema: z.string().max(255).optional().describe("可选：指定 Schema 名"),
    search: z
      .string()
      .max(255)
      .optional()
      .describe("可选：按表名/键名关键字筛选"),
    table: z
      .string()
      .max(255)
      .optional()
      .describe("可选：指定具体表名时返回该表的完整列、主键、索引、外键与 DDL"),
  })
  .strict();

const querySchema = z
  .object({
    connectionId: z.string().uuid().describe("目标数据库连接 ID"),
    sql: z
      .string()
      .min(1)
      .max(50_000)
      .describe(
        "只读 SQL 查询（SELECT/SHOW/DESCRIBE）或只读 Redis 命令（如 GET key / HGETALL key / SCAN 0）",
      ),
    database: z.string().max(255).optional(),
    schema: z.string().max(255).optional(),
    maxRows: z.number().int().min(1).max(2000).optional(),
    redisArgs: z.array(z.string()).max(128).optional(),
  })
  .strict();

const explainSchema = z
  .object({
    connectionId: z.string().uuid().describe("目标数据库连接 ID"),
    sql: z
      .string()
      .min(1)
      .max(50_000)
      .describe(
        "要查看执行计划的只读 SELECT 语句（会自动包装为只读 EXPLAIN，禁止写操作）",
      ),
    schema: z.string().max(255).optional(),
  })
  .strict();

const executeSchema = z
  .object({
    connectionId: z.string().uuid().describe("目标数据库连接 ID"),
    sql: z
      .string()
      .min(1)
      .max(50_000)
      .describe(
        "单条变更 SQL（INSERT/UPDATE/DELETE/DDL 等）或单条 Redis 写命令；禁止裸 BEGIN/COMMIT",
      ),
    database: z.string().max(255).optional(),
    schema: z.string().max(255).optional(),
    dryRun: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "设为 true 时在事务内试跑并返回影响行数后强制 ROLLBACK，用于审批前安全预览",
      ),
    redisArgs: z.array(z.string()).max(128).optional(),
  })
  .strict();

export type DatabaseToolApprovalResolver = (
  toolName: "db_inspect_schema" | "db_query" | "db_explain" | "db_execute",
  args: Record<string, unknown>,
  execCtx: ToolExecutionContext,
) => Promise<ToolApprovalOverride | undefined>;

export function createDatabaseToolEntries(deps: {
  database: DatabaseService;
  tryGetPlugins: () => PluginsUiLister | undefined;
  consumeApprovedCall: (toolCallId: string | undefined) => boolean;
  resolveApproval?: DatabaseToolApprovalResolver;
}): DynamicToolEntry[] {
  const gate = (make: () => ToolDefinition): DynamicToolEntry["resolve"] => {
    return () => (isDatabaseBundleLoaded(deps.tryGetPlugins()) ? make() : null);
  };
  const approvalHook = (
    toolName: "db_inspect_schema" | "db_query" | "db_explain" | "db_execute",
  ) =>
    deps.resolveApproval
      ? {
          resolveApproval: (
            args: Record<string, unknown>,
            execCtx: ToolExecutionContext,
          ) => deps.resolveApproval!(toolName, args, execCtx),
        }
      : {};

  const listConnectionsTool = (): ToolDefinition => ({
    name: "db_list_connections",
    scope: "shared",
    exposure: "core",
    access: "read",
    description:
      "列出当前用户已配置且对 AI 可见的数据库连接（含 connectionId、数据库类型、环境标签与 9 类操作权限摘要；不含任何密码或密钥）。",
    parameters: z.toJSONSchema(listConnectionsSchema),
    zodSchema: listConnectionsSchema,
    async execute(_args, execCtx) {
      const instanceId = resolveInstanceId(execCtx);
      const all = await deps.database.listConnections(instanceId);
      const visible = all.filter((c) => c.policy.aiVisible);
      return {
        connections: visible.map((c) => ({
          id: c.id,
          name: c.name,
          engine: c.engine,
          environment: c.environment,
          database: c.database,
          schema: c.schema,
          preset: c.policy.preset,
          rules: c.policy.rules,
          automationAllowWrite: c.policy.automationAllowWrite,
          maxRows: c.policy.maxRows,
          lastServerVersion: c.lastServerVersion,
          lastDetectedMode: c.lastDetectedMode,
        })),
      };
    },
  });

  const inspectSchemaTool = (): ToolDefinition => ({
    name: "db_inspect_schema",
    scope: "shared",
    exposure: "core",
    access: "read",
    description:
      "只读查看目标数据库的库/Schema/表列表（或 Redis 键抽样）；传入 table 时返回该表的完整列定义、主键、索引、外键与建表 DDL。",
    parameters: z.toJSONSchema(inspectSchemaSchema),
    zodSchema: inspectSchemaSchema,
    ...approvalHook("db_inspect_schema"),
    async execute(args, execCtx) {
      const input = inspectSchemaSchema.parse(args);
      const taskId = resolveTaskId(execCtx);
      const ctx = {
        instanceId: resolveInstanceId(execCtx),
        actorKind: "agent" as const,
        ...(execCtx.sessionId ? { sessionId: execCtx.sessionId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(execCtx.toolCallId ? { toolCallId: execCtx.toolCallId } : {}),
        isAutomation: isAutomationRun(execCtx),
        readOnlyTool: true,
        approvedByHuman: deps.consumeApprovedCall(execCtx.toolCallId),
        ...(execCtx.signal ? { signal: execCtx.signal } : {}),
      };
      if (input.table) {
        return deps.database.inspectTableDetail(ctx, input.connectionId, {
          ...(input.schema ? { schema: input.schema } : {}),
          table: input.table,
        });
      }
      return deps.database.inspectSchema(ctx, input.connectionId, {
        ...(input.database ? { database: input.database } : {}),
        ...(input.schema ? { schema: input.schema } : {}),
        ...(input.search ? { search: input.search } : {}),
      });
    },
  });

  const queryTool = (): ToolDefinition => ({
    name: "db_query",
    scope: "shared",
    exposure: "core",
    access: "read",
    description:
      "在指定数据库连接上执行只读查询（SELECT / SHOW / DESCRIBE 或只读 Redis 命令）。强制物理只读事务、行数/体积截断及敏感列自动脱敏。",
    parameters: z.toJSONSchema(querySchema),
    zodSchema: querySchema,
    ...approvalHook("db_query"),
    async execute(args, execCtx) {
      const input = querySchema.parse(args);
      const taskId = resolveTaskId(execCtx);
      return deps.database.executeQuery(
        {
          instanceId: resolveInstanceId(execCtx),
          actorKind: "agent",
          ...(execCtx.sessionId ? { sessionId: execCtx.sessionId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(execCtx.toolCallId ? { toolCallId: execCtx.toolCallId } : {}),
          isAutomation: isAutomationRun(execCtx),
          readOnlyTool: true,
          approvedByHuman: deps.consumeApprovedCall(execCtx.toolCallId),
          ...(execCtx.signal ? { signal: execCtx.signal } : {}),
        },
        input.connectionId,
        {
          sql: input.sql,
          ...(input.database ? { database: input.database } : {}),
          ...(input.schema ? { schema: input.schema } : {}),
          ...(input.maxRows !== undefined ? { maxRows: input.maxRows } : {}),
          ...(input.redisArgs ? { redisArgs: input.redisArgs } : {}),
          dryRun: false,
          readOnly: true,
        },
      );
    },
  });

  const explainTool = (): ToolDefinition => ({
    name: "db_explain",
    scope: "shared",
    exposure: "core",
    access: "read",
    description:
      "只读查看 SQL 语句的执行计划（EXPLAIN），用于慢查询诊断与索引优化，绝不修改任何数据。",
    parameters: z.toJSONSchema(explainSchema),
    zodSchema: explainSchema,
    ...approvalHook("db_explain"),
    async execute(args, execCtx) {
      const input = explainSchema.parse(args);
      const taskId = resolveTaskId(execCtx);
      const raw = input.sql.trim();
      const explainSql = /^EXPLAIN\b/iu.test(raw) ? raw : `EXPLAIN ${raw}`;
      return deps.database.executeQuery(
        {
          instanceId: resolveInstanceId(execCtx),
          actorKind: "agent",
          ...(execCtx.sessionId ? { sessionId: execCtx.sessionId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(execCtx.toolCallId ? { toolCallId: execCtx.toolCallId } : {}),
          isAutomation: isAutomationRun(execCtx),
          readOnlyTool: true,
          approvedByHuman: deps.consumeApprovedCall(execCtx.toolCallId),
          ...(execCtx.signal ? { signal: execCtx.signal } : {}),
        },
        input.connectionId,
        {
          sql: explainSql,
          ...(input.schema ? { schema: input.schema } : {}),
          dryRun: false,
          readOnly: true,
        },
      );
    },
  });

  const executeTool = (): ToolDefinition => ({
    name: "db_execute",
    scope: "shared",
    exposure: "core",
    access: "write",
    description:
      "在指定数据库连接上执行受控变更语句（INSERT/UPDATE/DELETE/DDL 或 Redis 写命令）。受连接级 9 细类权限矩阵与人工审批管控；建议高风险修改前先用 dryRun=true 试跑预览影响行数。",
    parameters: z.toJSONSchema(executeSchema),
    zodSchema: executeSchema,
    ...approvalHook("db_execute"),
    async execute(args, execCtx) {
      const input = executeSchema.parse(args);
      const taskId = resolveTaskId(execCtx);
      return deps.database.executeQuery(
        {
          instanceId: resolveInstanceId(execCtx),
          actorKind: "agent",
          ...(execCtx.sessionId ? { sessionId: execCtx.sessionId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(execCtx.toolCallId ? { toolCallId: execCtx.toolCallId } : {}),
          isAutomation: isAutomationRun(execCtx),
          readOnlyTool: false,
          approvedByHuman: deps.consumeApprovedCall(execCtx.toolCallId),
          ...(execCtx.signal ? { signal: execCtx.signal } : {}),
        },
        input.connectionId,
        {
          sql: input.sql,
          ...(input.database ? { database: input.database } : {}),
          ...(input.schema ? { schema: input.schema } : {}),
          dryRun: input.dryRun ?? false,
          readOnly: false,
          ...(input.redisArgs ? { redisArgs: input.redisArgs } : {}),
        },
      );
    },
  });

  return [
    {
      id: "database.list_connections",
      scope: "shared",
      resolve: gate(listConnectionsTool),
    },
    {
      id: "database.inspect_schema",
      scope: "shared",
      resolve: gate(inspectSchemaTool),
    },
    { id: "database.query", scope: "shared", resolve: gate(queryTool) },
    { id: "database.explain", scope: "shared", resolve: gate(explainTool) },
    { id: "database.execute", scope: "shared", resolve: gate(executeTool) },
  ];
}
