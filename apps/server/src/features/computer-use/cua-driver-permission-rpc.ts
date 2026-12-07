import { z } from "zod";
import type { CodeUiHostRpcHandler } from "../code-ui/host-rpc-handler.js";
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
) {
  const raw = await manager.call("check_permissions", { prompt: false });
  const mapped = mapPermissionStatus(raw, platform);
  if (platform === "darwin") {
    const execPath = mapped.source?.responsibleExecutable ?? process.execPath;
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
    overlayEnabled: manager.isOverlayEnabled,
    driverSource: mapped.source,
  };
}

export function createCuaDriverPermissionRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
  platform?: NodeJS.Platform;
}): CodeUiHostRpcHandler {
  const platform = deps.platform ?? process.platform;
  return {
    async call() {
      const gate = await deps.gate();
      if (!gate.ok) {
        return {
          available: false,
          reason: gate.message ?? "Computer Use 插件当前不可用。",
        };
      }
      const runtime = deps.driver();
      if (!runtime.available) {
        return { available: false, reason: runtime.reason };
      }
      try {
        return await queryCurrentPermissionStatus(runtime.manager, platform);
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
      if (!gate.ok) {
        return {
          ok: false,
          reason: gate.message ?? "Computer Use 插件当前不可用。",
        };
      }
      const runtime = deps.driver();
      if (!runtime.available) {
        return { ok: false, reason: runtime.reason };
      }
      try {
        await runtime.manager.restart();
        const status = await queryCurrentPermissionStatus(
          runtime.manager,
          platform,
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
      if (!gate.ok) {
        return {
          requested: false,
          reason: gate.message ?? "Computer Use 插件当前不可用。",
        };
      }
      const runtime = deps.driver();
      if (!runtime.available) {
        return { requested: false, reason: runtime.reason };
      }
      try {
        const status = await queryCurrentPermissionStatus(
          runtime.manager,
          platform,
        );
        return {
          requested: true,
          hostManaged: true,
          ...(input.kind ? { kind: input.kind } : {}),
          accessibility: status.accessibility,
          screenRecording: status.screenRecording,
          pending: status.pending,
          grantOwner: status.grantOwner,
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

export function createCuaDriverOverlayRpc(deps: {
  gate: () => Promise<CuGateVerdict>;
  driver: () => CuaDriverRuntime;
}): CodeUiHostRpcHandler {
  return {
    async call(_actor, args) {
      const [input] = setOverlayArgsSchema.parse(args);
      const gate = await deps.gate();
      if (!gate.ok) {
        return {
          ok: false,
          reason: gate.message ?? "Computer Use 插件当前不可用。",
        };
      }
      const runtime = deps.driver();
      if (!runtime.available) {
        return { ok: false, reason: runtime.reason };
      }
      try {
        await runtime.manager.setOverlayEnabled(input.enabled);
        return {
          ok: true,
          overlayEnabled: runtime.manager.isOverlayEnabled,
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
