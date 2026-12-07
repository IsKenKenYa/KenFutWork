import { afterEach, expect, it, vi } from "vitest";
import {
  createCuaPermissionOnboarding,
  localCuaDesktopInvoke,
  prepareCuaSettingsReturn,
  probeLocalCuaScreenCapture,
  readLocalCuaDesktopPermissionStatus,
} from "../src/components/workbench/zcode/host/cuaPermissionPlatform.js";

afterEach(() => vi.unstubAllGlobals());

it("应用级原生焦点完成返回且释放监听，iframe焦点不冒充原生焦点", async () => {
  const controller = new AbortController();
  let emit: (focused: boolean) => void = () => {};
  const unlisten = vi.fn();
  const { returned } = await prepareCuaSettingsReturn(
    window,
    controller.signal,
    async (listener) => {
      emit = listener;
      return unlisten;
    },
  );
  let finished = false;
  void returned.then(() => {
    finished = true;
  });
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  emit(true);
  await Promise.resolve();
  expect(finished).toBe(false);
  emit(false);
  emit(true);
  await returned;
  expect(finished).toBe(true);
  expect(unlisten).toHaveBeenCalledTimes(1);
});

it("Tauri父宿主内部invoke入口可用，普通浏览器不声明桌面能力", () => {
  const invoke = vi.fn(async () => ({}));
  const host = window as Window & {
    __TAURI_INTERNALS__?: { invoke: typeof invoke };
  };
  expect(localCuaDesktopInvoke()).toBeNull();
  host.__TAURI_INTERNALS__ = { invoke };
  try {
    expect(localCuaDesktopInvoke()).toBe(invoke);
  } finally {
    delete host.__TAURI_INTERNALS__;
  }
});

it("普通focus不能冒充系统设置返回，取消会解除监听", async () => {
  const controller = new AbortController();
  let returned = false;
  const { returned: pendingReturn } = await prepareCuaSettingsReturn(
    window,
    controller.signal,
  );
  const pending = pendingReturn.then(() => {
    returned = true;
  });
  window.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  expect(returned).toBe(false);
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  await pending;
  expect(returned).toBe(true);

  const canceled = new AbortController();
  const { returned: waiting } = await prepareCuaSettingsReturn(
    window,
    canceled.signal,
  );
  canceled.abort(new DOMException("取消", "AbortError"));
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
});

it("按权限依次申请并进入系统设置，返回后标记需重启驱动以刷新状态", async () => {
  const calls: Array<{ command: string; permission?: unknown }> = [];
  const onboarding = createCuaPermissionOnboarding(async (command, args) => {
    calls.push({ command, permission: args?.permission });
    if (command === "open_cua_permission_settings") {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    }
    return false;
  });
  const result = await onboarding.openCuaPermissionOnboarding({
    operationId: "manual-1",
    requiredPermissions: ["accessibility", "screen_recording"],
  });
  expect(calls).toEqual([
    { command: "request_cua_accessibility_access", permission: undefined },
    { command: "open_cua_permission_settings", permission: "accessibility" },
    { command: "request_cua_screen_recording_access", permission: undefined },
    { command: "open_cua_permission_settings", permission: "screen_recording" },
  ]);
  expect(result).toEqual({
    success: true,
    sessionId: "manual-1",
    returnedFromSettings: true,
    restartHelperAfterReturn: true,
  });
  expect(result).not.toHaveProperty("permissionStatus");
});

it("关闭权限页取消精确操作，设置打开失败不能报告成功", async () => {
  const onboarding = createCuaPermissionOnboarding(async () => {});
  const pending = onboarding.openCuaPermissionOnboarding({
    operationId: "canceled-1",
  });
  onboarding.cancelCuaPermissionOnboarding("unrelated");
  onboarding.cancelCuaPermissionOnboarding("canceled-1");
  expect(await pending).toEqual({ success: false, canceled: true });

  const failed = createCuaPermissionOnboarding(async () => {
    throw new Error("系统设置打不开");
  });
  expect(await failed.openCuaPermissionOnboarding()).toEqual({
    success: false,
    error: "系统设置打不开",
  });
});

it("系统已授权或原生弹框直接允许时不重复打开系统设置", async () => {
  const calls: string[] = [];
  const onboarding = createCuaPermissionOnboarding(async (command) => {
    calls.push(command);
    return true;
  });
  const result = await onboarding.openCuaPermissionOnboarding({
    operationId: "already-granted",
    requiredPermissions: ["accessibility", "screen_recording"],
  });
  expect(calls).toEqual([
    "request_cua_accessibility_access",
    "request_cua_screen_recording_access",
  ]);
  expect(result).toEqual({
    success: true,
    sessionId: "already-granted",
    returnedFromSettings: true,
    restartHelperAfterReturn: true,
  });
});

it("可直接从桌面壳读取实时 TCC 状态并触发屏幕实采验证", async () => {
  const invoke = vi.fn(async (command: string) => {
    if (command === "cua_permission_status") {
      return {
        inAppBundle: true,
        appPath: "/Applications/KenFutWork.app",
        displayName: "KenFutWork",
        bundleId: "com.kenfutwork.desktop",
        accessibility: true,
        screenRecording: false,
      };
    }
    if (command === "probe_cua_screen_capture") {
      return {
        screenRecording: true,
        capturable: true,
        message: "屏幕录制与实采权限验证通过。",
      };
    }
    return null;
  });
  const host = window as Window & {
    __TAURI_INTERNALS__?: { invoke: typeof invoke };
  };
  host.__TAURI_INTERNALS__ = { invoke };
  try {
    expect(await readLocalCuaDesktopPermissionStatus()).toMatchObject({
      accessibility: true,
      screenRecording: false,
      bundleId: "com.kenfutwork.desktop",
    });
    expect(await probeLocalCuaScreenCapture()).toMatchObject({
      capturable: true,
    });
  } finally {
    delete host.__TAURI_INTERNALS__;
  }
});

it("driver-daemon 独立 Helper 归属时直接向驱动请求原生权限，不再调用宿主 Tauri 授权弹窗", async () => {
  const desktopCalls: Array<{ command: string; permission?: unknown }> = [];
  const driverCalls: string[] = [];
  const onboarding = createCuaPermissionOnboarding(
    async (command, args) => {
      desktopCalls.push({ command, permission: args?.permission });
      if (command === "open_cua_permission_settings") {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      }
      return false;
    },
    {
      requestDriverPermission: async (kind) => {
        driverCalls.push(kind);
        return {
          requested: true,
          hostManaged: false,
          accessibility: "denied",
          screenRecording: "denied",
          grantOwner: "/Applications/KenFutWork Computer Use.app",
          driverSource: { attribution: "driver-daemon" },
        };
      },
    },
  );

  const result = await onboarding.openCuaPermissionOnboarding({
    operationId: "daemon-1",
    requiredPermissions: ["accessibility", "screen_recording"],
  });

  expect(driverCalls).toEqual(["accessibility", "screen_recording"]);
  expect(desktopCalls).toEqual([
    { command: "open_cua_permission_settings", permission: "accessibility" },
    { command: "open_cua_permission_settings", permission: "screen_recording" },
  ]);
  expect(result).toEqual({
    success: true,
    sessionId: "daemon-1",
    returnedFromSettings: true,
    restartHelperAfterReturn: true,
  });
});

it("driver-daemon 返回该权限已授予时跳过打开系统设置面板", async () => {
  const desktopCalls: string[] = [];
  const onboarding = createCuaPermissionOnboarding(
    async (command) => {
      desktopCalls.push(command);
      return false;
    },
    {
      requestDriverPermission: async () => ({
        requested: true,
        hostManaged: false,
        accessibility: "granted",
        screenRecording: "granted",
      }),
    },
  );

  const result = await onboarding.openCuaPermissionOnboarding({
    operationId: "daemon-granted",
    requiredPermissions: ["accessibility"],
  });

  expect(desktopCalls).toEqual([]);
  expect(result).toEqual({
    success: true,
    sessionId: "daemon-granted",
    returnedFromSettings: true,
    restartHelperAfterReturn: true,
  });
});

it("驱动权限请求失败或超时时绝不回落触发宿主原生授权弹窗", async () => {
  const desktopCalls: string[] = [];
  const onboarding = createCuaPermissionOnboarding(
    async (command) => {
      desktopCalls.push(command);
      return true;
    },
    {
      requestDriverPermission: async () => {
        throw new Error("Helper 启动失败：socket 超时");
      },
    },
  );

  const failedThrow = await onboarding.openCuaPermissionOnboarding({
    operationId: "daemon-fail-1",
    requiredPermissions: ["accessibility"],
  });
  expect(failedThrow).toEqual({
    success: false,
    error: "Helper 启动失败：socket 超时",
  });
  expect(desktopCalls).toEqual([]);

  const onboardingUnavailable = createCuaPermissionOnboarding(
    async (command) => {
      desktopCalls.push(command);
      return true;
    },
    {
      requestDriverPermission: async () => ({
        requested: false,
        reason: "cua-driver 不可用",
      }),
    },
  );
  const failedFlag = await onboardingUnavailable.openCuaPermissionOnboarding({
    operationId: "daemon-fail-2",
    requiredPermissions: ["screen_recording"],
  });
  expect(failedFlag).toEqual({
    success: false,
    error: "cua-driver 不可用",
  });
  expect(desktopCalls).toEqual([]);
});
