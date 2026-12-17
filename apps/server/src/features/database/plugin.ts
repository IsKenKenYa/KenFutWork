import type {
  DatabaseConnectionSummary,
  DatabaseOperationCategory,
} from "@kenfutwork/shared";
import { resolveDesktopDataDir } from "../../desktop/paths.js";
import { isDesktopRuntime } from "../../desktop/runtime.js";
import { registerDatabaseRoutes } from "../../http/database.js";
import type {
  PluginDefinition,
  ToolApprovalOverride,
  ToolExecutionContext,
} from "../../kernel/types.js";
import { CATEGORY_LABELS_ZH } from "./policy-guard.js";
import { createDatabasePromptSection } from "./prompt.js";
import {
  type CreateDatabaseServiceOptions,
  createDatabaseService,
  type PluginsUiLister,
} from "./service.js";
import { createDatabaseToolEntries } from "./tools.js";
import type { DatabaseService } from "./types.js";

/**
 * 数据库内核插件（DEC-27）：
 * - 恒挂载注册 `database` 能力缝，运行期按自带 bundle `plugins/database` 的安装态动态门控 AI 工具与提示段；
 * - 订阅 `tool-pre-execute` 拦截 `db_query`/`db_explain`/`db_execute`：
 *   - 命中连接级 `deny` 直接硬拦截（跳过审批弹窗，即便全局为 full-access 也无法绕过）；
 *   - 命中连接级 `ask` 注入含连接名/环境标签/风险分类/SQL 预览的审批摘要并交给宿主 `permissions` 人审；
 *   - 命中连接级 `allow` 调整只读标记以免重复弹窗。
 */

const DB_GATED_TOOLS = new Set([
  "db_inspect_schema",
  "db_query",
  "db_explain",
  "db_execute",
]);

const ENV_LABELS_ZH: Record<string, string> = {
  production: "生产环境",
  staging: "预发环境",
  testing: "测试环境",
  development: "开发环境",
};

export interface DatabasePluginOptions {
  dataDir?: string;
  drivers?: CreateDatabaseServiceOptions["drivers"];
}

export function createDatabasePlugin(
  options: DatabasePluginOptions = {},
): PluginDefinition {
  return {
    name: "database",
    inject: [],
    apply(ctx) {
      const dataDir =
        options.dataDir ??
        resolveDesktopDataDir({
          env: { KENFUTWORK_DATA_DIR: ctx.env.desktopDataDir },
        });

      const persistence = ctx.tryGet("persistence");
      const tryGetPlugins = () =>
        ctx.tryGet("plugins") as PluginsUiLister | undefined;

      const service: DatabaseService = createDatabaseService({
        ...(persistence ? { persistence } : {}),
        dataDir,
        ...(ctx.env.javaHome ? { javaHome: ctx.env.javaHome } : {}),
        tryGetPlugins,
        ...(options.drivers ? { drivers: options.drivers } : {}),
      });

      ctx.register("database", () => service);

      interface PendingAuditMeta {
        instanceId: string;
        connection: DatabaseConnectionSummary;
        category: DatabaseOperationCategory;
        statementText: string;
        sessionId?: string;
        taskId?: string;
        toolCallId?: string;
      }

      // 记录待审批与经宿主审批放行的 toolCallId（上限 500 防泄漏）
      const pendingAskCalls = new Set<string>();
      const pendingAuditMeta = new Map<string, PendingAuditMeta>();
      const approvedToolCalls = new Set<string>();
      const trimSet = (set: Set<string>) => {
        if (set.size > 500) {
          const first = set.values().next().value;
          if (first) set.delete(first);
        }
      };
      const consumeApprovedCall = (toolCallId: string | undefined): boolean => {
        if (!toolCallId) return false;
        if (!approvedToolCalls.has(toolCallId)) return false;
        approvedToolCalls.delete(toolCallId);
        return true;
      };

      const resolveApproval = async (
        toolName:
          | "db_inspect_schema"
          | "db_query"
          | "db_explain"
          | "db_execute",
        args: Record<string, unknown>,
        execCtx: ToolExecutionContext,
      ): Promise<ToolApprovalOverride | undefined> => {
        const instanceId =
          execCtx.instanceId ??
          execCtx.scopeHandle?.describe().instanceId ??
          execCtx.actor?.instanceId;
        const connectionId =
          typeof args.connectionId === "string" ? args.connectionId : "";
        if (!instanceId || !connectionId) return undefined;

        const sessionId = execCtx.sessionId;
        const taskId =
          execCtx.permissionInvocation?.taskId ??
          execCtx.scopeHandle?.describe().taskId;
        const toolCallId = execCtx.toolCallId;
        const schema =
          typeof args.schema === "string" ? args.schema : undefined;

        if (toolName === "db_inspect_schema") {
          const table = typeof args.table === "string" ? args.table : undefined;
          let meta: Awaited<
            ReturnType<DatabaseService["preflightAgentMetadata"]>
          >;
          try {
            meta = await service.preflightAgentMetadata({
              instanceId,
              connectionId,
              ...(schema ? { schema } : {}),
              ...(table ? { table } : {}),
            });
          } catch (error) {
            return {
              denyReason:
                error instanceof Error ? error.message : String(error),
            };
          }
          const targetDesc = table
            ? `INSPECT TABLE ${schema ? `${schema}.` : ""}${table}`
            : schema
              ? `INSPECT SCHEMA ${schema}`
              : "INSPECT SCHEMA";
          if (meta.action === "deny") {
            await service.recordBlockedAgentAudit({
              instanceId,
              connection: meta.connection,
              category: "META_READ",
              statementText: targetDesc,
              reason: meta.reason,
              ...(sessionId ? { sessionId } : {}),
              ...(taskId ? { taskId } : {}),
              ...(toolCallId ? { toolCallId } : {}),
            });
            return { denyReason: meta.reason };
          }
          if (meta.action === "allow") {
            return { access: "read" };
          }
          const envLabel =
            ENV_LABELS_ZH[meta.connection.environment] ??
            meta.connection.environment;
          if (toolCallId) {
            pendingAskCalls.add(toolCallId);
            trimSet(pendingAskCalls);
            pendingAuditMeta.set(toolCallId, {
              instanceId,
              connection: meta.connection,
              category: "META_READ",
              statementText: targetDesc,
              ...(sessionId ? { sessionId } : {}),
              ...(taskId ? { taskId } : {}),
              toolCallId,
            });
            if (pendingAuditMeta.size > 500) {
              const first = pendingAuditMeta.keys().next().value;
              if (first) pendingAuditMeta.delete(first);
            }
          }
          return {
            access: "write",
            summary: `[${envLabel} · ${meta.connection.engine}] ${meta.connection.name} · ${CATEGORY_LABELS_ZH.META_READ}\n${targetDesc}`,
          };
        }

        const rawSql = typeof args.sql === "string" ? args.sql : "";
        if (!rawSql) return undefined;
        const readOnlyTool =
          toolName === "db_query" || toolName === "db_explain";
        const dryRun = args.dryRun === true;
        const redisArgs = Array.isArray(args.redisArgs)
          ? args.redisArgs.filter((v): v is string => typeof v === "string")
          : undefined;

        let preflight: Awaited<
          ReturnType<DatabaseService["preflightAgentOperation"]>
        >;
        try {
          preflight = await service.preflightAgentOperation({
            instanceId,
            connectionId,
            sql:
              toolName === "db_explain" && !/^EXPLAIN\b/iu.test(rawSql.trim())
                ? `EXPLAIN ${rawSql.trim()}`
                : rawSql,
            ...(schema ? { schema } : {}),
            ...(redisArgs ? { redisArgs } : {}),
            isAutomation: Boolean(
              execCtx.goalId ?? execCtx.permissionInvocation?.goalId,
            ),
            readOnlyTool,
            dryRun,
          });
        } catch (error) {
          return {
            denyReason: error instanceof Error ? error.message : String(error),
          };
        }

        if (preflight.action === "deny") {
          await service.recordBlockedAgentAudit({
            instanceId,
            connection: preflight.connection,
            category: preflight.classification.category,
            statementText: rawSql,
            reason: preflight.reason,
            ...(sessionId ? { sessionId } : {}),
            ...(taskId ? { taskId } : {}),
            ...(toolCallId ? { toolCallId } : {}),
          });
          return { denyReason: preflight.reason };
        }

        if (preflight.action === "allow") {
          return { access: "read" };
        }

        const envLabel =
          ENV_LABELS_ZH[preflight.connection.environment] ??
          preflight.connection.environment;
        const catLabel =
          CATEGORY_LABELS_ZH[preflight.classification.category] ??
          preflight.classification.category;
        const warningText =
          preflight.classification.warnings.length > 0
            ? `\n警告：${preflight.classification.warnings.join("；")}`
            : "";
        const approvalSummary = `[${envLabel} · ${preflight.connection.engine}] ${preflight.connection.name} · ${catLabel}${dryRun ? "（Dry-Run 试跑）" : ""}${warningText}\n${rawSql.slice(0, 600)}`;

        if (toolCallId) {
          pendingAskCalls.add(toolCallId);
          trimSet(pendingAskCalls);
          pendingAuditMeta.set(toolCallId, {
            instanceId,
            connection: preflight.connection,
            category: preflight.classification.category,
            statementText: rawSql,
            ...(sessionId ? { sessionId } : {}),
            ...(taskId ? { taskId } : {}),
            toolCallId,
          });
          if (pendingAuditMeta.size > 500) {
            const first = pendingAuditMeta.keys().next().value;
            if (first) pendingAuditMeta.delete(first);
          }
        }
        return {
          access: preflight.allowForeverApproval ? "write" : "execute",
          summary: approvalSummary,
        };
      };

      // 不在 waterfall 中改写 permissionInvocation（保持 admit / revalidate / claim 签名一致），
      // 仅在宿主审批完成后登记一次性放行凭据或补记被拒绝的审计日志。
      ctx.on("tool-pre-execute", async (payload, next) => {
        if (!DB_GATED_TOOLS.has(payload.toolName)) {
          return next(payload);
        }
        const toolCallId = payload.permissionInvocation?.toolCallId;
        const downstream = await next(payload);
        if (toolCallId && pendingAskCalls.delete(toolCallId)) {
          const meta = pendingAuditMeta.get(toolCallId);
          pendingAuditMeta.delete(toolCallId);
          if (downstream.decision === "allow") {
            approvedToolCalls.add(toolCallId);
            trimSet(approvedToolCalls);
          } else if (meta) {
            await service.recordBlockedAgentAudit({
              ...meta,
              reason: downstream.denyReason || "用户拒绝此操作。",
            });
          }
        }
        return downstream;
      });

      ctx
        .get("systemPrompt")
        .register(
          createDatabasePromptSection({ database: service, tryGetPlugins }),
        );

      const tools = ctx.get("tools");
      for (const entry of createDatabaseToolEntries({
        database: service,
        tryGetPlugins,
        consumeApprovedCall,
        resolveApproval,
      })) {
        tools.registerDynamic(entry);
      }

      ctx.effect(() => () => {
        void service.dispose();
      });
    },
    mounted(ctx) {
      const localAccess = ctx.tryGet("localAccess");
      const localInstance = ctx.tryGet("localInstance");
      if (!localAccess || !localInstance) return;
      void registerDatabaseRoutes(ctx.app, {
        localAccess,
        localInstance,
        database: ctx.get("database"),
        desktop: isDesktopRuntime(ctx.env),
      });
    },
  };
}
