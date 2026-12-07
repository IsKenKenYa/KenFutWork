import { z } from "zod";
import type { CodeUiHostRpcHandler } from "../code-ui/host-rpc-handler.js";
import { cuaDriverConfigPatchSchema } from "./cua-driver-config.js";
import type { CuaDriverManager } from "./cua-driver-manager.js";
import { mapPermissionStatus } from "./cua-driver-mapper.js";
import {
  buildPermissionStatus,
  resolveGrantOwner,
} from "./permission-status.js";
import type { CuGateVerdict } from "./tools.js";

export type CuaDriverRuntime =
  | { available: true; manager: CuaDriverManager }
  | { available: false; reason: string };

const statusQueryArgsSchema = z
  .tuple([
    z
      .object({
        includeFunctionalProbes: z.boolean().optional(),
      })
      .optional(),
  ])
  .or(z.tuple([]))
  .or(z.tuple([z.string().optional()]))
  .or(
    z.tuple([
      z.string().optional(),
      z.string().optional(),
      z.object({ includeFunctionalProbes: z.boolean().optional() }).optional(),
    ]),
  );

const requestPermissionArgsSchema = z.tuple([
  z.object({
    kind: z.enum(["accessibility", "screen_recording"]).optional(),
  }),
]);

const setOverlayArgsSchema = z.tuple([
  z.object({
    enabled: z.boolean(),
  }),
]);

const getConfigArgsSchema = z
  .tuple([
    z
      .object({
        live: z.boolean().optional(),
      })
      .nullish(),
  ])
  .or(z.tuple([]));

const updateConfigArgsSchema = z.tuple([cuaDriverConfigPatchSchema]);

function summarizeAccessHint(
  accessibility: "granted" | "denied" | "not_determined",
  screen: "granted" | "denied" | "not_determined",
  rawHint: string,
): string {
  if (accessibility === "granted" && screen === "granted") {
    return "辅助功能与屏幕录制权限均已就绪。";
  }
  const missing: string[] = [];
  if (accessibility !== "granted") missing.push("辅助功能");
  if (screen !== "granted") missing.push("屏幕录制");
  return `仍缺少${missing.join("、")}权限：请在系统设置中为本应用开启开关。${rawHint ? `（${rawHint}）` : ""}`;
}

async function queryCurrentPermissionStatus(
  manager: CuaDriverManager,
  platform: NodeJS.Platform,
  options?: { verifyDirectCapture?: boolean; pluginEnabled?: boolean },
) {
  const raw = await manager.call("check_permissions", {
    prompt: false,
    ...(options?.verifyDirectCapture ? { verify_direct_capture: true } : {}),
  });
  const mapped = mapPermissionStatus(raw, platform);
  if (platform === "darwin") {
    const execPath =
      mapped.source?.attribution === "driver-daemon"
        ? (mapped.source.responsibleExecutable ??
          mapped.source.executable ??
          process.execPath)
        : (mapped.source?.responsibleExecutable ?? process.execPath);
    const owner = resolveGrantOwner(execPath);
    const view = buildPermissionStatus({
      accessibility: mapped.accessibility,
      screen: mapped.screen,
      postEvents: mapped.postEvents,
      automation: mapped.automation,
      hint: summarizeAccessHint(
        mapped.accessibility,
        mapped.screen,
        mapped.hint,
      ),
      owner,
    });
    return {
      ...view,
      ...(options?.pluginEnabled !== undefined
        ? { pluginEnabled: options.pluginEnabled }
        : {}),
      overlayEnabled: manager.isOverlayEnabled,
      directCaptureStatus: mapped.directCaptureStatus,
      driverSource: mapped.source,
    };
  }
  const pending =
    mapped.accessibility !== "granted" || mapped.screen !== "granted";
  return {
    available: true as const,
    platform,
    grantOwner: null,
    accessibility:
      mapped.accessibility === "granted"
        ? ("granted" as const)
        : ("denied" as const),
    screenRecording:
      mapped.screen === "granted" ? ("granted" as const) : ("denied" as const),
    automation:
      mapped.postEvents === "granted"
        ? ("granted" as const)
        : ("unknown" as const),
    pending,
    reason: mapped.hint,
    ...(options?.pluginEnabled !== undefined
      ? { pluginEnabled: options.pluginEnabled }
      : {}),
    overlayEnabled: manager.isOverlayEnabled,
    driverSource: mapped.source,
  };
}

function readFunctionalProbeOption(args: unknown[]): boolean {
  const parsed = statusQueryArgsSchema.safeParse(args);
  if (!parsed.success) return false;
  for (const item of parsed.data) {
    if (
      item &&
      typeof item === "object" &&
      "includeFunctionalProbes" in item &&
      item.includeFunctionalProbes === true
    ) {
      return true;
    }
  }
  return false;
}

export function createCuaDriverPermissionRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
  platform?: NodeJS.Platform;
}): CodeUiHostRpcHandler {
  const platform = deps.platform ?? process.platform;
  return {
    async call(_actor, args) {
      const gate = await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return {
          available: false,
          reason: gate.ok ? runtime.reason : (gate.message ?? runtime.reason),
        };
      }
      const verifyDirectCapture = readFunctionalProbeOption(args);
      try {
        return await queryCurrentPermissionStatus(runtime.manager, platform, {
          verifyDirectCapture,
          pluginEnabled: gate.ok,
        });
      } catch (error) {
        return {
          available: false,
          reason:
            error instanceof Error
              ? error.message
              : `cua-driver 权限查询失败：${String(error)}`,
        };
      }
    },
  };
}

export function createCuaDriverRestartRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
  platform?: NodeJS.Platform;
}): CodeUiHostRpcHandler {
  const platform = deps.platform ?? process.platform;
  return {
    async call() {
      const gate = await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return {
          ok: false,
          reason: gate.ok ? runtime.reason : (gate.message ?? runtime.reason),
        };
      }
      try {
        await runtime.manager.restart();
        const status = await queryCurrentPermissionStatus(
          runtime.manager,
          platform,
          { pluginEnabled: gate.ok },
        );
        return { ok: true, status };
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : `重启 cua-driver 失败：${String(error)}`,
        };
      }
    },
  };
}

export function createCuaDriverPermissionRequestRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
  platform?: NodeJS.Platform;
}): CodeUiHostRpcHandler {
  const platform = deps.platform ?? process.platform;
  return {
    async call(_actor, args) {
      const [input] = requestPermissionArgsSchema.parse(args);
      const gate = await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return {
          requested: false,
          reason: gate.ok ? runtime.reason : (gate.message ?? runtime.reason),
        };
      }
      try {
        const before = await queryCurrentPermissionStatus(
          runtime.manager,
          platform,
          { pluginEnabled: gate.ok },
        );
        const driverOwned =
          platform === "darwin" && before.driverSource?.attribution !== "host";
        if (driverOwned) {
          await runtime.manager.requestPermissions(input.kind);
          const refreshed = await queryCurrentPermissionStatus(
            runtime.manager,
            platform,
            { pluginEnabled: gate.ok },
          );
          return {
            requested: true,
            hostManaged: false,
            ...(input.kind ? { kind: input.kind } : {}),
            accessibility: refreshed.accessibility,
            screenRecording: refreshed.screenRecording,
            pending: refreshed.pending,
            grantOwner: refreshed.grantOwner,
            ...("grantOwnerDisplayName" in refreshed &&
            refreshed.grantOwnerDisplayName
              ? { grantOwnerDisplayName: refreshed.grantOwnerDisplayName }
              : {}),
            driverSource: refreshed.driverSource,
          };
        }
        return {
          requested: true,
          hostManaged: true,
          ...(input.kind ? { kind: input.kind } : {}),
          accessibility: before.accessibility,
          screenRecording: before.screenRecording,
          pending: before.pending,
          grantOwner: before.grantOwner,
          ...("grantOwnerDisplayName" in before && before.grantOwnerDisplayName
            ? { grantOwnerDisplayName: before.grantOwnerDisplayName }
            : {}),
          driverSource: before.driverSource,
        };
      } catch (error) {
        return {
          requested: false,
          reason:
            error instanceof Error
              ? error.message
              : `查询权限状态失败：${String(error)}`,
        };
      }
    },
  };
}

export function createCuaDriverDirectCaptureProbeRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
  platform?: NodeJS.Platform;
}): CodeUiHostRpcHandler {
  const platform = deps.platform ?? process.platform;
  return {
    async call() {
      const gate = await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return { ok: false, reason: runtime.reason };
      }
      try {
        const status = await queryCurrentPermissionStatus(
          runtime.manager,
          platform,
          { verifyDirectCapture: true, pluginEnabled: gate.ok },
        );
        const directCaptureStatus =
          "directCaptureStatus" in status
            ? status.directCaptureStatus
            : undefined;
        const capturable = directCaptureStatus === "ready";
        return {
          ok: capturable || status.screenRecording === "granted",
          directCaptureStatus: directCaptureStatus ?? "unknown",
          capturable,
          ...(!capturable && "hint" in status && status.hint
            ? { reason: status.hint }
            : {}),
          status,
        };
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : `实采权限验证失败：${String(error)}`,
        };
      }
    },
  };
}

export function createCuaDriverOverlayRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
}): CodeUiHostRpcHandler {
  return {
    async call(_actor, args) {
      const [input] = setOverlayArgsSchema.parse(args);
      await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return { ok: false, reason: runtime.reason };
      }
      try {
        const config = await runtime.manager.updateConfig({
          overlayEnabled: input.enabled,
        });
        return {
          ok: true,
          overlayEnabled: config.overlayEnabled,
          config,
        };
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : `切换 Agent 光标失败：${String(error)}`,
        };
      }
    },
  };
}

export function createCuaDriverConfigGetRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
}): CodeUiHostRpcHandler {
  return {
    async call(_actor, args) {
      const [options] = getConfigArgsSchema.parse(args);
      const gate = await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return { available: false, reason: runtime.reason };
      }
      try {
        const config = await runtime.manager.getConfig({
          live: options?.live === true,
        });
        return {
          available: true,
          pluginEnabled: gate.ok,
          config,
        };
      } catch (error) {
        return {
          available: false,
          reason:
            error instanceof Error
              ? error.message
              : `读取 CUA 驱动配置失败：${String(error)}`,
        };
      }
    },
  };
}

export function createCuaDriverConfigUpdateRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
}): CodeUiHostRpcHandler {
  return {
    async call(_actor, args) {
      const [patch] = updateConfigArgsSchema.parse(args);
      const gate = await deps.gate();
      const runtime = deps.driver();
      if (!runtime.available) {
        return { ok: false, reason: runtime.reason };
      }
      try {
        const config = await runtime.manager.updateConfig(patch);
        return {
          ok: true,
          pluginEnabled: gate.ok,
          config,
          overlayEnabled: config.overlayEnabled,
        };
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : `更新 CUA 驱动配置失败：${String(error)}`,
        };
      }
    },
  };
}
