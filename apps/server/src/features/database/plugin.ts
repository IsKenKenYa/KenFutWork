import { resolveDesktopDataDir } from "../../desktop/paths.js";
import { isDesktopRuntime } from "../../desktop/runtime.js";
import { registerDatabaseRoutes } from "../../http/database.js";
import type { PluginDefinition } from "../../kernel/types.js";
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

const DB_GATED_TOOLS = new Set(["db_query", "db_explain", "db_execute"]);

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

      // 记录经由宿主审批链放行的 toolCallId，供 executeQuery 二次核验
      const approvedToolCalls = new Set<string>();
      const consumeApprovedCall = (toolCallId: string | undefined): boolean => {
        if (!toolCallId) return false;
        if (!approvedToolCalls.has(toolCallId)) return false;
        approvedToolCalls.delete(toolCallId);
        return true;
      };

      ctx.on("tool-pre-execute", async (payload, next) => {
        if (
          payload.decision === "deny" ||
          !DB_GATED_TOOLS.has(payload.toolName)
        ) {
          return next(payload);
        }
        const connectionId =
          typeof payload.args.connectionId === "string"
            ? payload.args.connectionId
            : "";
        const rawSql =
          typeof payload.args.sql === "string" ? payload.args.sql : "";
        const instanceId = payload.permissionInvocation?.instanceId;
        if (!connectionId || !rawSql || !instanceId) {
          return next(payload);
        }

        const readOnlyTool =
          payload.toolName === "db_query" || payload.toolName === "db_explain";
        const dryRun = payload.args.dryRun === true;
        const redisArgs = Array.isArray(payload.args.redisArgs)
          ? payload.args.redisArgs.filter(
              (v): v is string => typeof v === "string",
            )
          : undefined;

        let preflight: Awaited<
          ReturnType<DatabaseService["preflightAgentOperation"]>
        >;
        try {
          preflight = await service.preflightAgentOperation({
            instanceId,
            connectionId,
            sql:
              payload.toolName === "db_explain" &&
              !/^EXPLAIN\b/iu.test(rawSql.trim())
                ? `EXPLAIN ${rawSql.trim()}`
                : rawSql,
            ...(redisArgs ? { redisArgs } : {}),
            isAutomation: Boolean(payload.goalId),
            readOnlyTool,
            dryRun,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          return next({
            ...payload,
            decision: "deny",
            denyReason: message,
          });
        }

        if (preflight.action === "deny") {
          return {
            ...payload,
            decision: "deny",
            denyReason: preflight.reason,
          };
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

        const nextAccess: "read" | "write" | "execute" =
          preflight.action === "allow"
            ? "read"
            : preflight.allowForeverApproval
              ? "write"
              : "execute";

        const nextPayload = {
          ...payload,
          access: nextAccess,
          ...(payload.permissionInvocation
            ? {
                permissionInvocation: {
                  ...payload.permissionInvocation,
                  access: nextAccess,
                  summary: approvalSummary,
                  ...(preflight.action === "allow"
                    ? { readonlyCommandSafe: true }
                    : {}),
                },
              }
            : {}),
        };

        const downstream = await next(nextPayload);
        if (
          downstream.decision === "allow" &&
          preflight.action === "ask" &&
          payload.permissionInvocation?.toolCallId
        ) {
          approvedToolCalls.add(payload.permissionInvocation.toolCallId);
          // 防止未消费泄漏
          if (approvedToolCalls.size > 500) {
            const first = approvedToolCalls.values().next().value;
            if (first) approvedToolCalls.delete(first);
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
