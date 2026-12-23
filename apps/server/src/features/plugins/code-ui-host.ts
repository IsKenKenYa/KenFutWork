import {
  pluginInspectRequestSchema,
  pluginInspectResponseSchema,
  pluginInstallRequestSchema,
  pluginInstallResponseSchema,
} from "@kenfutwork/shared";
import { zcodePluginsMarketplaceMutationResultSchema } from "@zcode/shared";
import { z } from "zod";
import type { CodeUiHostRpcHandler } from "../code-ui/host-rpc-handler.js";
import type { LocalInstanceService } from "../local-instance/types.js";
import {
  type PluginMarketSourceController,
  toZCodeMarketplaceSummary,
} from "./market-source.js";
import type { PluginRegistryService } from "./plugin-registry-service.js";

/**
 * 兼容两类调用外形：
 * - 前端 `IPluginManagementService` 传平铺的 `ZCodeAgentWorkspaceTarget` 字段（`workspacePath` 等）；
 * - 线协议调用传嵌套 `workspace` 对象。
 * 只提取业务字段，不在此处伪造 workspace 或 Task。
 */
const workspaceFieldsSchema = z
  .object({
    workspace: z.unknown().optional(),
    workspacePath: z.string().optional(),
    workspaceIdentity: z.string().optional(),
    projectId: z.string().optional(),
    configScope: z.enum(["user", "workspace"]).optional(),
    remoteSessionId: z.string().optional(),
  })
  .passthrough();

const marketplaceAddFieldsSchema = z
  .object({
    source: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    dryRun: z.boolean().optional(),
    operationId: z.string().trim().min(1).optional(),
  })
  .strict();

const marketplaceRemoveFieldsSchema = z
  .object({
    marketplace: z.string().trim().min(1),
  })
  .strict();

const marketplaceUpdateFieldsSchema = z
  .object({
    marketplace: z.string().trim().min(1).optional(),
    operationId: z.string().trim().min(1).optional(),
  })
  .strict();

function parseMarketplaceFields<T extends z.ZodType>(
  schema: T,
  raw: unknown,
): z.infer<T> {
  const parsed = workspaceFieldsSchema.parse(raw);
  const {
    workspace: _workspace,
    workspacePath: _workspacePath,
    workspaceIdentity: _workspaceIdentity,
    projectId: _projectId,
    configScope: _configScope,
    remoteSessionId: _remoteSessionId,
    ...fields
  } = parsed;
  return schema.parse(fields);
}

/** 原市场来源操作与REST共用现有注册表，不创建Project或Task。 */
export function createCodeUiPluginSourceHost(deps: {
  localInstance: LocalInstanceService;
  registry: PluginRegistryService;
  marketSources?: PluginMarketSourceController;
}): Record<string, CodeUiHostRpcHandler> {
  const handlers: Record<string, CodeUiHostRpcHandler> = {
    "plugin-management.inspectPluginSource": {
      async call(actor, args) {
        await deps.localInstance.resolve(actor);
        const input = pluginInspectRequestSchema.strict().parse(args[0]);
        return pluginInspectResponseSchema.parse(
          await deps.registry.inspect(input),
        );
      },
    },
    "plugin-management.installPluginFromSource": {
      async call(actor, args) {
        await deps.localInstance.resolve(actor);
        const input = pluginInstallRequestSchema
          .extend({ allowLifecycleScripts: z.literal(false).default(false) })
          .strict()
          .parse(args[0]);
        return pluginInstallResponseSchema.parse(
          await deps.registry.install({ ...input, activation: "preserve" }),
        );
      },
    },
  };
  if (deps.marketSources) {
    const controller = deps.marketSources;
    handlers["plugin-management.addPluginMarketplace"] = {
      async call(actor, args) {
        await deps.localInstance.resolve(actor);
        const input = parseMarketplaceFields(
          marketplaceAddFieldsSchema,
          args[0],
        );
        const { added, sources } = await controller.add(
          input.source,
          input.name,
        );
        return zcodePluginsMarketplaceMutationResultSchema.parse({
          marketplace: toZCodeMarketplaceSummary(added),
          marketplaces: sources.map(toZCodeMarketplaceSummary),
          diagnostics: [],
        });
      },
    };
    handlers["plugin-management.removePluginMarketplace"] = {
      async call(actor, args) {
        await deps.localInstance.resolve(actor);
        const input = parseMarketplaceFields(
          marketplaceRemoveFieldsSchema,
          args[0],
        );
        const { sources } = await controller.remove(input.marketplace);
        return zcodePluginsMarketplaceMutationResultSchema.parse({
          marketplaces: sources.map(toZCodeMarketplaceSummary),
          diagnostics: [],
        });
      },
    };
    handlers["plugin-management.updatePluginMarketplace"] = {
      async call(actor, args) {
        await deps.localInstance.resolve(actor);
        const input = parseMarketplaceFields(
          marketplaceUpdateFieldsSchema,
          args[0],
        );
        const { sources } = await controller.update(input.marketplace);
        const diagnostics = sources
          .filter((source) => source.state === "error")
          .map((source) => ({
            code: "marketplace_refresh_failed",
            message: `${source.name ?? source.id}：${source.message ?? "读取失败"}`,
            severity: "error" as const,
          }));
        const matched = input.marketplace
          ? sources.find((source) => source.id === input.marketplace)
          : undefined;
        return zcodePluginsMarketplaceMutationResultSchema.parse({
          ...(matched
            ? { marketplace: toZCodeMarketplaceSummary(matched) }
            : {}),
          marketplaces: sources.map(toZCodeMarketplaceSummary),
          diagnostics,
        });
      },
    };
  }
  return handlers;
}
