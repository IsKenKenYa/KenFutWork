/**
 * Computer Use 插件（内核代码级，双层插件的「重活」层）。
 *
 * 分工（对齐 FORM-11 flow 范式）：
 * - `plugins/computer-use/`（市场 bundle）= 产品入口：安装态决定能力是否可用；
 * - 本插件 = 能力实现：ctx.tools 注册桌面原语与后端选择工具
 *   （scope: "shared"，code/design 均可见；子代理与外部 Run 由执行校验隔离）。
 *
 * 门控在**调用时**读安装态（browser 插件同款纪律：注册期 plugins 可能未装配、
 * 且安装/卸载/停用是运行期动作）。执行器按平台异步装配；原生层未就绪时
 * 保持 unavailable，工具显式报不可用。
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  clampComputerUseActionTimeoutMs,
  clampComputerUseMaxActionsPerRun,
  clampComputerUseObserveMaxBytes,
  clampComputerUseScreenshotMaxBytes,
  clampComputerUseSessionMaxMs,
} from "@kenfutwork/shared";
import { z } from "zod";
import { requireContentStore } from "../../agent/persistence/index.js";
import type { ServerEnv } from "../../config/env.js";
import { registerComputerUseControlRoutes } from "../../http/computer-use-control.js";
import { registerComputerUseMcpRoutes } from "../../http/computer-use-mcp.js";
import { registerComputerUseSnapshotRoutes } from "../../http/computer-use-snapshots.js";
import type {
  PluginDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import {
  CODE_UI_HOST_RPC_CAPABILITY,
  type CodeUiHostRpcHandler,
} from "../code-ui/host-rpc-handler.js";
import { createActiveComputerUseRuns } from "./active-runs.js";
import { createMacosApplicationIconResolver } from "./application-icon.js";
import { cuContextDenial } from "./context-guard.js";
import {
  resolveCuaDriverBinary,
  resolveCuaDriverEndpoint,
  resolveCuaHostBundleId,
} from "./cua-driver-location.js";
import { CuaDriverManager } from "./cua-driver-manager.js";
import {
  type CuaDriverRuntime,
  createCuaDriverConfigGetRpc,
  createCuaDriverConfigUpdateRpc,
  createCuaDriverDirectCaptureProbeRpc,
  createCuaDriverOverlayRpc,
  createCuaDriverPermissionRequestRpc,
  createCuaDriverPermissionRpc,
  createCuaDriverRestartRpc,
} from "./cua-driver-permission-rpc.js";
import type { ComputerUseExecutor } from "./executor.js";
import { createUnavailableExecutor } from "./executor.js";
import { createCuaDriverExecutor } from "./executor-cua-driver.js";
import {
  type ComputerUseMcpSource,
  createMcpComputerUseExecutor,
} from "./mcp-backend.js";
import {
  type ComputerUseMcpExport,
  createComputerUseMcpServer,
} from "./mcp-server.js";
import {
  type CuGovernanceValues,
  createComputerUseService,
} from "./service.js";
import { createCuSnapshotArchive } from "./snapshot-archive.js";
import {
  CU_BUNDLE_ID,
  type CuGateVerdict,
  createComputerUseTools,
} from "./tools.js";

/** 插件注册表的最小结构面（避免与 features/plugins 的具体类型硬耦合）。 */
interface PluginsServiceLike {
  list(): Promise<
    Array<{ id: string; name: string; installed: boolean; enabled?: boolean }>
  >;
}

function resolveGovernance(env: ServerEnv): CuGovernanceValues {
  const overrides = env.agentGovernance ?? {};
  const gov = (
    setting:
      | "computerUseActionTimeoutMs"
      | "computerUseObserveMaxBytes"
      | "computerUseScreenshotMaxBytes"
      | "computerUseMaxActionsPerRun"
      | "computerUseSessionMaxMs",
    clamp: (value: number) => number,
  ): number => {
    const override = overrides[setting];
    if (override !== undefined) return clamp(override);
    const fallback = AGENT_GOVERNANCE_DEFAULTS[setting] as number;
    return clamp(fallback);
  };
  return {
    actionTimeoutMs: gov(
      "computerUseActionTimeoutMs",
      clampComputerUseActionTimeoutMs,
    ),
    observeMaxBytes: gov(
      "computerUseObserveMaxBytes",
      clampComputerUseObserveMaxBytes,
    ),
    screenshotMaxBytes: gov(
      "computerUseScreenshotMaxBytes",
      clampComputerUseScreenshotMaxBytes,
    ),
    maxActionsPerRun: gov(
      "computerUseMaxActionsPerRun",
      clampComputerUseMaxActionsPerRun,
    ),
    sessionMaxMs: gov("computerUseSessionMaxMs", clampComputerUseSessionMaxMs),
  };
}

function createBundleGate(
  tryGetPlugins: () => PluginsServiceLike | undefined,
): () => Promise<CuGateVerdict> {
  return async () => {
    const plugins = tryGetPlugins();
    if (!plugins) {
      return {
        ok: false,
        code: "plugins_unavailable",
        message:
          "插件注册表不可用：无法确认 Computer Use 安装状态（fail closed）。",
      };
    }
    try {
      const entries = await plugins.list();
      const entry = entries.find(
        (candidate) =>
          candidate.id === CU_BUNDLE_ID || candidate.name === CU_BUNDLE_ID,
      );
      if (!entry?.installed) {
        return {
          ok: false,
          code: "not_installed",
          message: `Computer Use 插件未安装：请在工作台「插件市场」安装 ${CU_BUNDLE_ID} 后重试。`,
        };
      }
      if (entry.enabled === false) {
        return {
          ok: false,
          code: "disabled",
          message: "Computer Use 插件已停用：请在「插件市场」重新启用后重试。",
        };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code: "error",
        message: `插件状态查询失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  };
}

export function createComputerUsePlugin(options?: {
  platform?: NodeJS.Platform;
}): PluginDefinition {
  return {
    name: "computer-use",
    inject: [
      "settings",
      "localAccess",
      "localInstance",
      "blob",
      "persistence",
      "agentPersistence",
    ],
    apply(ctx) {
      if ((options?.platform ?? process.platform) === "darwin") {
        const icons = createMacosApplicationIconResolver();
        const controller = new AbortController();
        const iconRpc: CodeUiHostRpcHandler = {
          async call(actor, args) {
            const [request] = z.tuple([z.unknown()]).parse(args);
            const settings = await ctx
              .get("settings")
              .getInstanceSettings(actor, actor.instanceId);
            return icons.read(request, {
              signal: controller.signal,
              timeoutMs: settings.computerUseActionTimeoutMs,
              maxBytes: settings.processMaxOutputBytes,
            });
          },
        };
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "platform.getApplicationIcon",
            value: iconRpc,
          }),
        );
        ctx.effect(() => () => controller.abort());
      }
      const runGovernance = new AsyncLocalStorage<CuGovernanceValues>();
      const blob = ctx.get("blob");
      const readContentStore = () =>
        requireContentStore(ctx.get("agentPersistence"));
      const archive = createCuSnapshotArchive({
        blob,
        persistence: ctx.get("persistence"),
        contentStore: {
          putObject: async (instanceId, bytes) =>
            (await readContentStore()).putObject(instanceId, bytes),
          getObject: async (instanceId, hash) =>
            (await readContentStore()).getObject(instanceId, hash),
        },
      });
      registerComputerUseSnapshotRoutes(ctx.app, {
        archive,
        localAccess: ctx.get("localAccess"),
        settings: ctx.get("settings"),
      });
      const executionContext = new AsyncLocalStorage<ToolExecutionContext>();
      let disposed = false;
      let selected = "native";
      let native = createUnavailableExecutor("平台执行器装配中。");
      let driverRuntimeProvider: (() => CuaDriverRuntime) | null = null;
      const service = createComputerUseService({
        executor: createUnavailableExecutor("平台执行器装配中。"),
        governance: () =>
          runGovernance.getStore() ?? resolveGovernance(ctx.env),
      });

      const gate = createBundleGate(
        () => ctx.tryGet("plugins") as PluginsServiceLike | undefined,
      );
      const targetPlatform = options?.platform ?? process.platform;
      if (
        targetPlatform === "darwin" ||
        targetPlatform === "win32" ||
        targetPlatform === "linux"
      ) {
        let driverManager: CuaDriverManager | null = null;
        let driverFailure: string | null = null;
        const driverRuntime = (): CuaDriverRuntime => {
          if (driverManager) return { available: true, manager: driverManager };
          if (driverFailure) return { available: false, reason: driverFailure };
          const resolution = resolveCuaDriverBinary({
            platform: targetPlatform,
          });
          if (!resolution.available) {
            driverFailure = resolution.reason;
            return { available: false, reason: driverFailure };
          }
          const dataDir = ctx.env.desktopDataDir ?? process.cwd();
          driverManager = new CuaDriverManager({
            binaryPath: resolution.binaryPath,
            ...(resolution.helperAppPath
              ? { helperAppPath: resolution.helperAppPath }
              : {}),
            endpoint: resolveCuaDriverEndpoint(dataDir, targetPlatform),
            hostBundleId: resolveCuaHostBundleId(),
            overlayStateFile: join(dataDir, "cua-cursor-overlay.json"),
            requestTimeoutMs: () =>
              (runGovernance.getStore() ?? resolveGovernance(ctx.env))
                .actionTimeoutMs,
          });
          return { available: true, manager: driverManager };
        };
        const permissionRpc = createCuaDriverPermissionRpc({
          gate,
          driver: driverRuntime,
          platform: targetPlatform,
        });
        const restartRpc = createCuaDriverRestartRpc({
          gate,
          driver: driverRuntime,
          platform: targetPlatform,
        });
        const permissionRequestRpc = createCuaDriverPermissionRequestRpc({
          gate,
          driver: driverRuntime,
          platform: targetPlatform,
        });
        const overlayRpc = createCuaDriverOverlayRpc({
          gate,
          driver: driverRuntime,
        });
        const probeRpc = createCuaDriverDirectCaptureProbeRpc({
          gate,
          driver: driverRuntime,
          platform: targetPlatform,
        });
        const getConfigRpc = createCuaDriverConfigGetRpc({
          gate,
          driver: driverRuntime,
        });
        const updateConfigRpc = createCuaDriverConfigUpdateRpc({
          gate,
          driver: driverRuntime,
        });
        driverRuntimeProvider = driverRuntime;
        // 桌面壳环境随主服务预拉起内嵌 cua-driver；开发/无桌面环境按需启动。
        if (ctx.env.desktopDataDir) {
          const runtime = driverRuntime();
          if (runtime.available) {
            void runtime.manager.start().catch((error: unknown) => {
              console.warn(
                "[computer-use] cua-driver 预启动失败：",
                error instanceof Error ? error.message : String(error),
              );
            });
          } else {
            console.warn(`[computer-use] ${runtime.reason}`);
          }
        }
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.getStatus",
            value: permissionRpc,
          }),
        );
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.restartHelper",
            value: restartRpc,
          }),
        );
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.requestPermission",
            value: permissionRequestRpc,
          }),
        );
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.setOverlayEnabled",
            value: overlayRpc,
          }),
        );
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.probeDirectCapture",
            value: probeRpc,
          }),
        );
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.getConfig",
            value: getConfigRpc,
          }),
        );
        ctx.effect(() =>
          ctx.get("capabilities").register(CODE_UI_HOST_RPC_CAPABILITY, {
            id: "cua-permission.updateConfig",
            value: updateConfigRpc,
          }),
        );
        ctx.effect(() => async () => {
          await driverManager?.close();
          driverManager = null;
        });
      }
      const tools = ctx.get("tools");
      const activeRuns = createActiveComputerUseRuns(tools);
      registerComputerUseControlRoutes(ctx.app, {
        service,
        localAccess: ctx.get("localAccess"),
        localInstance: ctx.get("localInstance"),
        findActiveRun: activeRuns.findRun,
      });
      ctx.effect(() =>
        ctx.get("capabilities").register("agent-run-extension", {
          id: "computer-use:active-main-run",
          value: activeRuns.extension,
        }),
      );
      const exporter: ComputerUseMcpExport = {
        assertRun: (actor, runId) => activeRuns.assertRun(actor, runId),
        createServer: (actor, runId) => {
          activeRuns.assertRun(actor, runId);
          return createComputerUseMcpServer({
            registry: tools,
            version: ctx.env.version,
            resolveContext: async (signal) =>
              activeRuns.resolveContext(actor, runId, signal),
            execute: (name, args, execution) =>
              activeRuns.execute(actor, runId, name, args, execution),
          });
        },
      };
      ctx.effect(() =>
        ctx.get("capabilities").register("computer-use-mcp-export", {
          id: "computer-use:trusted-run",
          value: exporter,
        }),
      );
      const http = registerComputerUseMcpRoutes(ctx.app, {
        exporter,
        localAccess: ctx.get("localAccess"),
        localInstance: ctx.get("localInstance"),
        settings: ctx.get("settings"),
      });
      const external = async (context: ToolExecutionContext) =>
        (
          await Promise.all(
            ctx
              .get("capabilities")
              .list<ComputerUseMcpSource>("computer-use-mcp-source")
              .map((source) => source.value.list(context)),
          )
        ).flat();
      const backends = {
        list: async (context: ToolExecutionContext) => ({
          content: [
            {
              type: "text" as const,
              text: "桌面后端来自本机provider与原MCP库存",
            },
          ],
          structuredContent: {
            selected,
            backends: [
              {
                id: "native",
                name: native.id,
                available: native.available,
                reason: native.unavailableReason,
              },
              ...(await external(context)).map((connection) => ({
                id: `mcp:${connection.id}`,
                name: connection.name,
                available: true,
              })),
            ],
          },
        }),
        select: async (id: string, context: ToolExecutionContext) => {
          const runId = context.runId;
          if (!runId) throw new Error("后端选择缺少可信Run身份");
          const connection =
            id === "native"
              ? undefined
              : (await external(context)).find(
                  (candidate) => `mcp:${candidate.id}` === id,
                );
          if (id !== "native" && !connection)
            return {
              isError: true,
              content: [
                {
                  type: "text" as const,
                  text: "选中的桌面MCP连接不存在、未就绪或不支持已声明的协议",
                },
              ],
            };
          const next = connection
            ? createMcpComputerUseExecutor(
                connection,
                () => executionContext.getStore() ?? context,
              )
            : native;
          const result = await service.replaceExecutor(next, runId);
          if (!result.isError) selected = id;
          return result;
        },
      };
      for (const definition of createComputerUseTools({
        service,
        gate,
        backends,
        defaultDeliveryMode: () => {
          const runtime = driverRuntimeProvider?.();
          return runtime?.available
            ? runtime.manager.currentConfig.defaultDeliveryMode
            : "background";
        },
      })) {
        ctx.effect(() =>
          tools.register({
            ...definition,
            async execute(args, context) {
              const denial = cuContextDenial(context);
              if (denial)
                return {
                  isError: true,
                  content: [{ type: "text", text: denial }],
                  structuredContent: {
                    error: { code: "context_required", actionSent: false },
                  },
                };
              const actor = context.actor;
              if (!actor) {
                return {
                  isError: true,
                  content: [
                    { type: "text", text: "桌面控制缺少可信实例和Run上下文" },
                  ],
                  structuredContent: {
                    error: { code: "context_required", actionSent: false },
                  },
                };
              }
              const settings = await ctx
                .get("settings")
                .getInstanceSettings(actor, actor.instanceId);
              const governance: CuGovernanceValues = {
                actionTimeoutMs: settings.computerUseActionTimeoutMs,
                observeMaxBytes: settings.computerUseObserveMaxBytes,
                screenshotMaxBytes: settings.computerUseScreenshotMaxBytes,
                maxActionsPerRun: settings.computerUseMaxActionsPerRun,
                sessionMaxMs: settings.computerUseSessionMaxMs,
                axMaxDepth: settings.computerUseAxMaxDepth,
                axMaxChildren: settings.computerUseAxMaxChildren,
                axTitleMaxChars: settings.computerUseAxTitleMaxChars,
                axValueMaxChars: settings.computerUseAxValueMaxChars,
                axMaxActions: settings.computerUseAxMaxActions,
                inputDelayMs: settings.computerUseInputDelayMs,
                processMaxOutputBytes: settings.processMaxOutputBytes,
              };
              if (context.runId) {
                service.bindRunMeta(context.runId, {
                  instanceId: actor.instanceId,
                  taskId: context.scopeHandle?.describe().taskId,
                });
              }
              const result = await executionContext.run(context, () =>
                runGovernance.run(governance, () =>
                  definition.execute(args, context),
                ),
              );
              return archive.project(
                result as import("./service.js").CuToolResult,
                context,
              );
            },
          }),
        );
      }

      // 执行器异步装配：全平台统一接入内嵌 cua-driver。
      const cuGovernance = resolveGovernance(ctx.env);
      void (async (): Promise<ComputerUseExecutor> => {
        const runtime = driverRuntimeProvider?.();
        if (runtime) {
          return runtime.available
            ? createCuaDriverExecutor({ manager: runtime.manager })
            : createUnavailableExecutor(runtime.reason);
        }
        const { createExecutorForPlatform } = await import("./executor.js");
        return await createExecutorForPlatform({
          ...(options?.platform !== undefined
            ? { platform: options.platform }
            : {}),
          ...(ctx.env.desktopDataDir
            ? { dataDir: ctx.env.desktopDataDir }
            : {}),
          actionTimeoutMs: cuGovernance.actionTimeoutMs,
          log: (message) => console.warn(message),
        });
      })()
        .then(async (executor) => {
          if (disposed) {
            await executor.stop();
            return;
          }
          native = executor;
          if (selected === "native") service.setExecutor(executor);
          if (!executor.available) {
            console.warn(
              `[computer-use] ${executor.unavailableReason ?? "执行器不可用"}`,
            );
          }
        })
        .catch((error: unknown) => {
          console.warn(
            "[computer-use] 执行器装配失败：",
            error instanceof Error ? error.message : String(error),
          );
        });

      // run 结束释放控制租约（防泄漏的租约把后续 run 全挡在 controller_busy）
      ctx.on("turn-stopping", async (_payload, next) => {
        activeRuns.closeRun(_payload.runId);
        await http.closeRun(_payload.runId);
        await next();
        await service.releaseLease(_payload.runId);
      });

      ctx.effect(() => async () => {
        disposed = true;
        activeRuns.dispose();
        await http.dispose();
        await service.dispose();
      });
    },
  };
}
