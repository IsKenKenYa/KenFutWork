import { describe, expect, it, vi } from "vitest";
import type { CodeUiHostRpcContext } from "../code-ui/host-rpc-handler.js";
import { DEFAULT_CUA_DRIVER_CONFIG } from "./cua-driver-config.js";
import type { CuaDriverManager } from "./cua-driver-manager.js";
import {
  createCuaDriverConfigGetRpc,
  createCuaDriverConfigUpdateRpc,
  createCuaDriverDirectCaptureProbeRpc,
  createCuaDriverOverlayRpc,
  createCuaDriverPermissionRequestRpc,
  createCuaDriverPermissionRpc,
  createCuaDriverRestartRpc,
} from "./cua-driver-permission-rpc.js";

const CONTEXT = {} as CodeUiHostRpcContext;
const ACTOR = {} as never;

function fakeManager(
  overrides: Partial<CuaDriverManager> = {},
): CuaDriverManager {
  let config = {
    ...DEFAULT_CUA_DRIVER_CONFIG,
    cursorEffects: { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects },
  };
  return {
    isRunning: true,
    get isOverlayEnabled() {
      return config.overlayEnabled;
    },
    get currentConfig() {
      return config;
    },
    call: vi.fn(async (toolName: string, args: Record<string, unknown>) => {
      if (toolName === "check_permissions") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            accessibility: true,
            screen_recording: true,
            direct_capture_status:
              args.verify_direct_capture === true ? "ready" : "not_checked",
            source: {
              attribution: "host",
              embedded: true,
              host_bundle_id: "com.kenfutwork.desktop",
              responsible_executable:
                "/Applications/KenFutWork.app/Contents/MacOS/kenfutwork-desktop",
            },
          },
        };
      }
      return { content: [], structuredContent: {} };
    }),
    restart: vi.fn(async () => ({ name: "cua-driver", version: "0.73.3" })),
    requestPermissions: vi.fn(async () => ({
      prompted: true,
      accessibility: true,
      screen_recording: false,
    })),
    getConfig: vi.fn(async () => config),
    updateConfig: vi.fn(async (patch) => {
      config = { ...config, ...patch };
      return config;
    }),
    setOverlayEnabled: vi.fn(async (enabled: boolean) => {
      config = { ...config, overlayEnabled: enabled };
    }),
    ...overrides,
  } as unknown as CuaDriverManager;
}

describe("cua-driver 权限与配置宿主 RPC", () => {
  it("插件未启用或未安装时只要驱动可用，设置页仍可读取权限、重启探测与修改配置", async () => {
    const gate = async () => ({
      ok: false as const,
      code: "disabled" as const,
      message: "Computer Use 插件已停用",
    });
    const manager = fakeManager();
    const driver = () => ({ available: true as const, manager });

    const status = await createCuaDriverPermissionRpc({
      gate,
      driver,
      platform: "darwin",
    }).call(ACTOR, [{ includeFunctionalProbes: true }], CONTEXT);
    expect(status).toMatchObject({
      available: true,
      pluginEnabled: false,
      accessibility: "granted",
      screenRecording: "granted",
      directCaptureStatus: "ready",
      grantOwner: "/Applications/KenFutWork.app",
    });
    expect(manager.call).toHaveBeenCalledWith("check_permissions", {
      prompt: false,
      verify_direct_capture: true,
    });

    const restarted = await createCuaDriverRestartRpc({
      gate,
      driver,
      platform: "darwin",
    }).call(ACTOR, [], CONTEXT);
    expect(restarted).toMatchObject({ ok: true });
    expect(manager.restart).toHaveBeenCalledTimes(1);

    const req = await createCuaDriverPermissionRequestRpc({
      gate,
      driver,
      platform: "darwin",
    }).call(ACTOR, [{ kind: "accessibility" }], CONTEXT);
    expect(req).toMatchObject({
      requested: true,
      hostManaged: true,
      accessibility: "granted",
    });

    const cfgBefore = await createCuaDriverConfigGetRpc({ gate, driver }).call(
      ACTOR,
      [],
      CONTEXT,
    );
    expect(cfgBefore).toMatchObject({
      available: true,
      pluginEnabled: false,
    });

    const serializedNull = await createCuaDriverConfigGetRpc({
      gate,
      driver,
    }).call(ACTOR, JSON.parse(JSON.stringify([undefined])), CONTEXT);
    expect(serializedNull).toMatchObject({ available: true });

    const cfgAfter = await createCuaDriverConfigUpdateRpc({
      gate,
      driver,
    }).call(
      ACTOR,
      [
        {
          fastPath: "guard",
          cursorBadges: "verbose",
          defaultDeliveryMode: "foreground",
        },
      ],
      CONTEXT,
    );
    expect(cfgAfter).toMatchObject({
      ok: true,
      config: {
        fastPath: "guard",
        cursorBadges: "verbose",
        defaultDeliveryMode: "foreground",
      },
    });
  });

  it("cua-driver 二进制缺失时返回可读失败原因", async () => {
    const gate = async () => ({ ok: true as const });
    const driver = () => ({
      available: false as const,
      reason: "未找到 cua-driver 可执行文件",
    });

    expect(
      await createCuaDriverPermissionRpc({ gate, driver }).call(
        ACTOR,
        [],
        CONTEXT,
      ),
    ).toEqual({
      available: false,
      reason: "未找到 cua-driver 可执行文件",
    });

    expect(
      await createCuaDriverRestartRpc({ gate, driver }).call(
        ACTOR,
        [],
        CONTEXT,
      ),
    ).toEqual({
      ok: false,
      reason: "未找到 cua-driver 可执行文件",
    });

    expect(
      await createCuaDriverConfigGetRpc({ gate, driver }).call(
        ACTOR,
        [],
        CONTEXT,
      ),
    ).toEqual({
      available: false,
      reason: "未找到 cua-driver 可执行文件",
    });

    expect(
      await createCuaDriverOverlayRpc({ gate, driver }).call(
        ACTOR,
        [{ enabled: true }],
        CONTEXT,
      ),
    ).toEqual({
      ok: false,
      reason: "未找到 cua-driver 可执行文件",
    });
  });

  it("实采权限探测 RPC 主动触发 verify_direct_capture 并返回实采结果", async () => {
    const manager = fakeManager();
    const res = await createCuaDriverDirectCaptureProbeRpc({
      gate: async () => ({ ok: true }),
      driver: () => ({ available: true, manager }),
      platform: "darwin",
    }).call(ACTOR, [], CONTEXT);
    expect(res).toMatchObject({
      ok: true,
      capturable: true,
      directCaptureStatus: "ready",
    });
    expect(manager.call).toHaveBeenCalledWith("check_permissions", {
      prompt: false,
      verify_direct_capture: true,
    });
  });

  it("未知权限类型与非法配置在访问守护前即拒绝", async () => {
    let touched = false;
    const rpc = createCuaDriverPermissionRequestRpc({
      gate: async () => ({ ok: true }),
      driver: () => {
        touched = true;
        return { available: false, reason: "不可用" };
      },
    });
    await expect(
      rpc.call(ACTOR, [{ kind: "microphone" }], CONTEXT),
    ).rejects.toThrow();
    expect(touched).toBe(false);

    const cfgRpc = createCuaDriverConfigUpdateRpc({
      gate: async () => ({ ok: true }),
      driver: () => {
        touched = true;
        return { available: false, reason: "不可用" };
      },
    });
    await expect(
      cfgRpc.call(ACTOR, [{ fastPath: "invalid_mode" }], CONTEXT),
    ).rejects.toThrow();
    expect(touched).toBe(false);
  });

  it("独立 Helper 归属为 driver-daemon 时请求权限直调守护进程并返回 hostManaged=false", async () => {
    const nestedHelperExe =
      "/Applications/KenFutWork.app/Contents/Resources/app/cua-driver/KenFutWork Computer Use.app/Contents/MacOS/cua-driver";
    const manager = fakeManager({
      call: vi.fn(async () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          accessibility: true,
          screen_recording: false,
          direct_capture_status: "not_checked",
          source: {
            attribution: "driver-daemon",
            embedded: false,
            bundle_id: "com.kenfutwork.cua-helper",
            responsible_executable: nestedHelperExe,
          },
        },
      })),
    });

    const res = await createCuaDriverPermissionRequestRpc({
      gate: async () => ({ ok: false, code: "disabled", message: "off" }),
      driver: () => ({ available: true, manager }),
      platform: "darwin",
    }).call(ACTOR, [{ kind: "screen_recording" }], CONTEXT);

    expect(manager.requestPermissions).toHaveBeenCalledWith("screen_recording");
    expect(res).toMatchObject({
      requested: true,
      hostManaged: false,
      kind: "screen_recording",
      accessibility: "granted",
      screenRecording: "denied",
      grantOwner:
        "/Applications/KenFutWork.app/Contents/Resources/app/cua-driver/KenFutWork Computer Use.app",
      grantOwnerDisplayName: "KenFutWork Computer Use",
    });
  });
});
