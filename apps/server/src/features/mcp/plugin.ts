import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerEnv } from "../../config/env.js";
import { registerMcpRoutes } from "../../http/mcp.js";
import type { PluginDefinition } from "../../kernel/types.js";
import { CODE_UI_HOST_RPC_CAPABILITY } from "../code-ui/host-rpc-handler.js";
import type { ComputerUseMcpSource } from "../computer-use/mcp-backend.js";
import type { CodeApprovalService } from "../permissions/approval-types.js";
import { PLUGIN_STATE_LIFECYCLE_CAPABILITY } from "../plugins/state-lifecycle.js";
import type { SettingsService } from "../settings/settings-service.js";
import {
  type ClaudeMarketplaceService,
  createClaudeMarketplaceService,
} from "./claude-marketplace-service.js";
import { createCodeUiMcpHost } from "./code-ui-host.js";
import {
  createMcpEnvCredentialReader,
  MCP_ENV_CREDENTIAL_CAPABILITY,
} from "./env-credential.js";
import { createMcpAppPages } from "./mcp-app-pages.js";
import { createMcpService, type McpService } from "./mcp-service.js";
import { mcpConfigurationVersion } from "./mcp-tools.js";
import { createMcpOAuthBroker, type McpOAuthBroker } from "./oauth-broker.js";
import { resolvePluginServerStorageEnv } from "./plugin-storage-env.js";
import { createMcpServerStore } from "./server-store.js";
import {
  createTaskMcpService,
  type TaskMcpService,
} from "./task-mcp-service.js";
import { createTaskMcpTools } from "./task-mcp-tools.js";

/**
 * mcp 插件（P4d，§4.5）：连接 MCP server → 工具注册进 ctx.tools。
 *
 * 配置来源两处（**同名时库内优先**）：
 * - `mcp_servers` 表：界面可增删改（变更类走已授权本机访问门，因为会在本机起子进程）；
 * - `KENFUTWORK_MCP_SERVERS` 环境变量：引导/遗留入口，UI 标注来源且只读。
 *
 * 插件**常驻挂载**（不再以「有没有配 server」决定 enabled）——否则没配环境变量时
 * 连管理入口都不存在。连接失败是运行态（状态里可查原因），不阻断进程启动。
 */

export interface McpServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

/** 官方 MCP 市场完整结果的本地缓存；跨服务重启复用，减少重复抓取 300 多个插件。 */
const MARKETPLACE_CACHE_FILE_NAME = "mcp-marketplace-cache.json";

async function readMarketplaceCacheFile(
  dataDir: string,
): Promise<string | null> {
  try {
    return await readFile(join(dataDir, MARKETPLACE_CACHE_FILE_NAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeMarketplaceCacheFile(
  dataDir: string,
  raw: string,
): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file = join(dataDir, MARKETPLACE_CACHE_FILE_NAME);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, raw, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function parseMcpServers(raw: string | undefined): McpServerConfig[] {
  if (!raw?.trim()) {
    return [];
  }
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(
      "[mcp] KENFUTWORK_MCP_SERVERS 必须是 JSON 数组（fail loud）。",
    );
  }
  return parsed.map((entry) => {
    const config = entry as Partial<McpServerConfig>;
    if (!config.name || !config.command) {
      throw new Error(
        "[mcp] KENFUTWORK_MCP_SERVERS 每项需要 name 与 command（fail loud）。",
      );
    }
    return {
      name: config.name,
      command: config.command,
      ...(config.args ? { args: config.args } : {}),
      ...(config.env ? { env: config.env } : {}),
    };
  });
}

export function createMcpPlugin(): PluginDefinition {
  // 同一个 service 实例贯穿 apply（连接）与 mounted（路由）：
  // 两处各建一个实例会让路由拿到空连接表——状态恒为 error、重连会开出第二条连接
  let service: McpService | undefined;
  let marketplace: ClaudeMarketplaceService | undefined;
  let oauth: McpOAuthBroker | undefined;
  let tasks: TaskMcpService | undefined;
  let permissions: CodeApprovalService | undefined;
  let settings: SettingsService | undefined;
  const pages = createMcpAppPages(
    () => permissions,
    (actor) => {
      if (!settings) throw new Error("MCP 实例设置未加载，请重启应用。");
      return settings.getInstanceSettings(actor, actor.instanceId);
    },
  );

  return {
    name: "mcp",
    inject: [
      "localInstance",
      "localAccess",
      "persistence",
      "processSandbox",
      "settings",
      "executionScopes",
      "taskWork",
    ],
    apply(ctx) {
      const settingsService = ctx.get("settings");
      settings = settingsService;
      // OAuth 2.0 授权底座：令牌与密钥落在实例数据目录（加密、0600），
      // http 类 MCP 连接没有显式 Authorization 时使用它（DEC-7：不进日志与事件）。
      oauth = createMcpOAuthBroker({
        storageDir: async () =>
          (await ctx.get("localInstance").getContext()).dataDir,
      });
      service = createMcpService({
        env: ctx.env as ServerEnv,
        pages,
        registry: ctx.get("tools"),
        store: createMcpServerStore(
          ctx.get("persistence"),
          ctx.get("localInstance"),
        ),
        // 可选依赖：测试装配可以没有插件内核；生产装配在 apply 之后仍可懒解析。
        pluginServers: async () => {
          const plugins = ctx.tryGet("plugins");
          if (!plugins) return [];
          const servers = await plugins.listMcpServers();
          if (servers.length === 0) return [];
          // 插件清单只能带 `${plugin_storage.<key>}` 引用；按当前本机实例解析成
          // 真实 env（缺失的键由解析层省略，不传字面占位符）。值不进日志与状态。
          const actor = await ctx.get("localInstance").serviceActor();
          return resolvePluginServerStorageEnv(servers, (pluginId, key) =>
            plugins.readPluginStorageValue({
              pluginId,
              instanceId: actor.instanceId,
              key,
            }),
          );
        },
        // 网络安全：HTTP 类 MCP 连接同样受域名规则管控（运行期读，改设置后重连即生效）。
        checkUrlPolicy: (url) => ctx.tryGet("permissions")?.checkUrlPolicy(url),
        // 本地 OAuth 授权头：配置里没有显式 Authorization 时使用（拿不到则照旧发起）。
        authorizationHeaderFor: (url) =>
          oauth?.authorizationHeader(url) ?? Promise.resolve(null),
        resolveTimeoutMs: async () => {
          const actor = await ctx.get("localInstance").serviceActor();
          return (
            await ctx
              .get("settings")
              .getInstanceSettings(actor, actor.instanceId)
          ).executeTimeoutMs;
        },
        executeTool: async (source, tool, args, context, remoteCall) => {
          if (!tasks) throw new Error("MCP Task工作域未加载，请重启应用。");
          return source.kind === "stdio"
            ? tasks.callConfigured(source, tool, args, context)
            : remoteCall();
        },
        readConfiguredResource: (source, request, context) => {
          if (!tasks) throw new Error("MCP Task工作域未加载，请重启应用。");
          return tasks.readConfiguredResource(source, request, context);
        },
        onDisconnect: (name) => tasks?.closeSource(name) ?? Promise.resolve(),
      });
      // Claude Code 官方市场的 MCP 服务：读取放后台（十几秒），路由只查快照。
      // 市场文件是公开只读，不经过本项目的插件装载与沙箱；添加时只落 mcp_servers 配置。
      const readMarketplaceSettings = async () => {
        const actor = await ctx.get("localInstance").serviceActor();
        return ctx.get("settings").getInstanceSettings(actor, actor.instanceId);
      };
      marketplace = createClaudeMarketplaceService({
        readLimits: async () => {
          const settings = await readMarketplaceSettings();
          return {
            timeoutMs: settings.mcpMarketplaceFetchTimeoutMs,
            maxBytes: settings.mcpMarketplaceReadMaxBytes,
            concurrency: settings.mcpMarketplaceFetchConcurrency,
          };
        },
        readCacheTtlMs: async () =>
          (await readMarketplaceSettings()).mcpMarketplaceCacheTtlMs,
        readSources: async () =>
          (await readMarketplaceSettings()).mcpMarketSources,
        loadPersistedCache: async () =>
          readMarketplaceCacheFile(
            (await ctx.get("localInstance").getContext()).dataDir,
          ),
        savePersistedCache: async (raw) =>
          writeMarketplaceCacheFile(
            (await ctx.get("localInstance").getContext()).dataDir,
            raw,
          ),
        logger: console,
      });
      ctx.effect(() => () => marketplace?.shutdown());
      // 市场来源清单由实例设置保存；任何入口改了这个列表，都让当前快照后台重读。
      ctx.effect(() =>
        settingsService.onUpdated(({ changedKeys }) => {
          if (changedKeys.includes("mcpMarketSources")) marketplace?.refresh();
        }),
      );
    },
    mounted(ctx) {
      if (!service) {
        throw new Error("[mcp] service 未初始化（apply 未执行）。");
      }
      permissions = ctx.tryGet("permissions");
      for (const [id, value] of Object.entries(
        createCodeUiMcpHost({
          service,
          localInstance: ctx.get("localInstance"),
        }),
      )) {
        ctx.effect(() =>
          ctx
            .get("capabilities")
            .register(CODE_UI_HOST_RPC_CAPABILITY, { id, value }),
        );
      }
      for (const [id, value] of Object.entries(pages.handlers))
        ctx.effect(() =>
          ctx
            .get("capabilities")
            .register(CODE_UI_HOST_RPC_CAPABILITY, { id, value }),
        );
      // 两种工作方式都通过固定Task目录与同一沙箱创建MCP工具源。
      // 注册放 mounted（不是 apply）：apply 期 ctx.get 只解析得到「更早 apply 的插件」的
      // key，后装配的能力依赖会因顺序而 fail loud（probe 装配实测踩中）。
      const tools = ctx.get("tools");
      const taskService = createTaskMcpService({
        sandbox: ctx.get("processSandbox"),
        registry: tools,
        settings: ctx.get("settings"),
        version: ctx.env.version,
        pages,
      });
      tasks = taskService;
      ctx.effect(() =>
        ctx
          .get("capabilities")
          .register<ComputerUseMcpSource>("computer-use-mcp-source", {
            id: "mcp:instance-inventory",
            value: {
              list: async (context) => {
                if (
                  !context.actor ||
                  context.actor.instanceId !== context.instanceId
                )
                  throw new Error("桌面MCP缺少可信本地调用上下文");
                await ctx.get("localInstance").resolve(context.actor);
                return [
                  ...(await service!.computerUseConnections()),
                  ...(await taskService.computerUseConnections(context)),
                ];
              },
            },
          }),
      );
      for (const tool of createTaskMcpTools(taskService)) {
        ctx.effect(() =>
          tools.registerDynamic({
            id: `mcp:${tool.name}`,
            scope: "shared",
            configurationVersion: mcpConfigurationVersion({
              version: ctx.env.version,
              parameters: tool.parameters,
              access: tool.access,
              execute: tool.execute.toString(),
            }),
            resolve(run) {
              const handle = run.scopeHandle;
              if (!handle) return null;
              if (
                tool.access !== "read" &&
                (handle.role === "explore" ||
                  handle.role === "review" ||
                  handle.describe().sandboxMode === "read-only")
              )
                return null;
              return tool;
            },
          }),
        );
      }
      ctx.effect(() =>
        ctx.get("capabilities").register("task-before-process-close", {
          id: "mcp:task-connections",
          value: {
            close: (instanceId: string, taskId: string) => {
              pages.closeTask(instanceId, taskId);
              return taskService.closeTask(instanceId, taskId, "Task已关闭");
            },
          },
        }),
      );
      // 只读凭据缝：知识库要复用 jev MCP 条目的 TypeSafe key 注入 `sag config`。
      // 只按「服务器名 + env 键」取单值，不枚举整个 env、不经 HTTP 暴露（DEC-7）。
      const startedService = service;
      if (startedService) {
        ctx.effect(() =>
          ctx.get("capabilities").register(MCP_ENV_CREDENTIAL_CAPABILITY, {
            id: "mcp:env-credential",
            value: createMcpEnvCredentialReader({
              readConfigurations: () =>
                startedService.readSettingsConfigurations(),
            }),
          }),
        );
      }
      // 插件安装/启用/停用/卸载会改插件贡献的 MCP server 集合与 env（含插件存储令牌）：
      // 状态提交后同步连接与工具，不等重启或手动重连。
      ctx.effect(() =>
        ctx.get("capabilities").register(PLUGIN_STATE_LIFECYCLE_CAPABILITY, {
          id: "mcp:plugin-servers",
          value: {
            afterStateChanged() {
              void service?.syncPluginServers().catch((error: unknown) => {
                console.warn(
                  "[mcp] 插件状态变化后同步插件 MCP server 失败：",
                  error instanceof Error ? error.message : error,
                );
              });
            },
          },
        }),
      );
      ctx.effect(() =>
        ctx
          .get("executionScopes")
          .onRevoke(({ previous, next }) => taskService.revoke(previous, next)),
      );
      ctx.effect(() =>
        ctx.get("executionScopes").onUpdated(async ({ previous }) => {
          pages.closeTask(previous.instanceId, previous.taskId);
        }),
      );
      ctx.effect(() =>
        ctx
          .get("taskWork")
          .onHostLost(() => taskService.shutdown("执行宿主租约已失效")),
      );
      const shutdown = async () => {
        await taskService.shutdown("MCP插件/宿主关闭");
        await service?.shutdown();
      };
      ctx.app.addHook("onClose", shutdown);
      void service.connectAll().catch((error: unknown) => {
        console.warn(
          "[mcp] 启动连接异常：",
          error instanceof Error ? error.message : String(error),
        );
      });
      void registerMcpRoutes(ctx.app, {
        localAccess: ctx.get("localAccess"),
        localInstance: ctx.get("localInstance"),
        service,
        ...(marketplace ? { marketplace } : {}),
        ...(oauth ? { oauth } : {}),
      });
      // 最后登记：LIFO卸载先夹紧准入并join真实stop，再撤销工具和生命周期订阅。
      ctx.effect(() => shutdown);
    },
  };
}
