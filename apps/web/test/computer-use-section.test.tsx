// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { instanceSettingsSchema } from "@kenfutwork/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@zui/components/ui/tooltip.js";
import { PlatformProvider } from "@zui/hooks/usePlatform.js";
import { ServiceProvider } from "@zui/hooks/useServices.js";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import { usePluginManagementStore } from "@zui/store/pluginManagementStore.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerUseSection } from "../src/components/workbench/zcode/settings/ComputerUseSection.js";
import {
  type CuaDriverConfig,
  DEFAULT_CUA_DRIVER_CONFIG,
} from "../src/components/workbench/zcode/settings/cuaDriverConfig.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  usePluginManagementStore.setState({
    plugins: [],
    availablePlugins: [],
    installedPlugins: [],
    diagnostics: [],
    togglingPluginId: null,
    error: null,
  });
});

function createHarness(
  options: {
    pluginEnabled?: boolean;
    desktopAccessibility?: boolean;
    desktopScreenRecording?: boolean;
    driverConfig?: Partial<CuaDriverConfig>;
    probeDirectCapture?: () => Promise<{
      ok: boolean;
      capturable: boolean;
      directCaptureStatus: string;
      reason?: string;
    }>;
  } = {},
) {
  let driverConfig: CuaDriverConfig = {
    ...DEFAULT_CUA_DRIVER_CONFIG,
    cursorEffects: { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects },
    ...options.driverConfig,
  };
  let instanceSettings = instanceSettingsSchema.parse({ defaultModel: "" });
  const onboardingCalls: unknown[] = [];
  const updateConfigCalls: unknown[] = [];
  const probeCalls: string[] = [];
  const patchCalls: Array<Record<string, unknown>> = [];

  const desktopInvoke = vi.fn(async (command: string) => {
    if (command === "cua_permission_owner") {
      return {
        appPath: "/Applications/KenFutWork.app",
        displayName: "KenFutWork",
      };
    }
    if (command === "cua_permission_status") {
      return {
        inAppBundle: true,
        appPath: "/Applications/KenFutWork.app",
        displayName: "KenFutWork",
        bundleId: "com.kenfutwork.desktop",
        accessibility: options.desktopAccessibility ?? false,
        screenRecording: options.desktopScreenRecording ?? false,
        reason: null,
      };
    }
    if (command === "probe_cua_screen_capture") {
      probeCalls.push("tauri_probe");
      return {
        screenRecording: true,
        capturable: true,
        message: "屏幕录制与实采权限验证通过。",
      };
    }
    return null;
  });
  (
    window as Window & {
      __TAURI_INTERNALS__?: { invoke: typeof desktopInvoke };
    }
  ).__TAURI_INTERNALS__ = { invoke: desktopInvoke };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const path = String(url);
      if (path.includes("/api/instance/settings")) {
        if (init?.method === "PATCH" && typeof init.body === "string") {
          const patch = JSON.parse(init.body) as Record<string, unknown>;
          patchCalls.push(patch);
          instanceSettings = instanceSettingsSchema.parse({
            ...instanceSettings,
            ...patch,
          });
        }
        return new Response(JSON.stringify({ settings: instanceSettings }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }),
  );

  usePluginManagementStore.setState({
    plugins: [
      {
        id: "zcode-cua",
        name: "zcode-cua",
        enabled: options.pluginEnabled ?? false,
      } as never,
    ],
    diagnostics: [],
  });

  const cuaPermissionService = {
    getStatus: vi.fn(async () => ({
      available: true as const,
      platform: "darwin",
      grantOwner: "/Applications/KenFutWork.app",
      accessibility:
        options.desktopAccessibility === true
          ? ("granted" as const)
          : ("denied" as const),
      screenRecording:
        options.desktopScreenRecording === true
          ? ("granted" as const)
          : ("denied" as const),
      pending: !(
        options.desktopAccessibility && options.desktopScreenRecording
      ),
      overlayEnabled: driverConfig.overlayEnabled,
    })),
    restartHelper: vi.fn(async () => ({ ok: true })),
    probeDirectCapture:
      options.probeDirectCapture ??
      vi.fn(async () => {
        probeCalls.push("driver_probe");
        return {
          ok: true,
          capturable: true,
          directCaptureStatus: "ready",
        };
      }),
    getConfig: vi.fn(async () => ({
      available: true,
      pluginEnabled: options.pluginEnabled ?? false,
      config: driverConfig,
    })),
    updateConfig: vi.fn(async (patch: Partial<CuaDriverConfig>) => {
      updateConfigCalls.push(patch);
      driverConfig = {
        ...driverConfig,
        ...patch,
        cursorEffects: {
          ...driverConfig.cursorEffects,
          ...(patch.cursorEffects ?? {}),
        },
      };
      return {
        ok: true,
        config: driverConfig,
        overlayEnabled: driverConfig.overlayEnabled,
      };
    }),
  };

  const services = {
    cuaPermissionService,
    pluginManagementService: {
      listPlugins: vi.fn(async () => ({
        plugins: [
          {
            id: "zcode-cua",
            name: "zcode-cua",
            enabled: options.pluginEnabled ?? false,
          },
        ],
        diagnostics: [],
      })),
      getPluginsOverview: vi.fn(async () => ({
        plugins: [
          {
            id: "zcode-cua",
            name: "zcode-cua",
            enabled: options.pluginEnabled ?? false,
          },
        ],
        marketplaces: [],
        availablePlugins: [],
        installedPlugins: [],
        restorableBuiltins: [],
        diagnostics: [],
      })),
      setPluginEnabled: vi.fn(async () => undefined),
    },
    settingService: {
      get: vi.fn(async () => ({ computerUseComposerEntryHidden: true })),
      update: vi.fn(async () => ({ computerUseComposerEntryHidden: true })),
    },
  };

  const platform = {
    openCuaPermissionOnboarding: vi.fn(async (opts: unknown) => {
      onboardingCalls.push(opts);
      return {
        success: true,
        sessionId: "s1",
        returnedFromSettings: true,
        restartHelperAfterReturn: true,
      };
    }),
    executeDesktopCommand: vi.fn(async () => ({ kind: "supported" })),
  };

  return {
    services,
    platform,
    onboardingCalls,
    updateConfigCalls,
    probeCalls,
    patchCalls,
    desktopInvoke,
  };
}

describe("ComputerUseSection 权限展示与全量配置", () => {
  it("插件未开启且无工作区时仍完整展示 macOS 双权限并支持一键授权缺失项", async () => {
    const h = createHarness({
      pluginEnabled: false,
      desktopAccessibility: false,
      desktopScreenRecording: false,
    });

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ServiceProvider services={h.services as never}>
          <PlatformProvider platform={h.platform as never}>
            <TooltipProvider>
              <ComputerUseSection isDesktop isMacDesktop workspacePath={null} />
            </TooltipProvider>
          </PlatformProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );

    expect(await screen.findByText("授权应用")).toBeInTheDocument();
    expect(
      screen.getByText("/Applications/KenFutWork.app"),
    ).toBeInTheDocument();
    expect(screen.getByText("辅助功能 (Accessibility)")).toBeInTheDocument();
    expect(screen.getByText("屏幕录制 (Screen Recording)")).toBeInTheDocument();

    const grantAll = await screen.findByRole("button", {
      name: "一键授权缺失项",
    });
    fireEvent.click(grantAll);

    await waitFor(() => {
      expect(h.onboardingCalls).toHaveLength(1);
    });
    expect(h.onboardingCalls[0]).toMatchObject({
      requiredPermissions: ["accessibility", "screen_recording"],
    });
  });

  it("双权限已授予时展示就绪态与实采验证入口，并全量渲染与保存驱动配置及运行护栏", async () => {
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ServiceProvider services={h.services as never}>
          <PlatformProvider platform={h.platform as never}>
            <TooltipProvider>
              <ComputerUseSection
                isDesktop
                isMacDesktop
                workspacePath="/repo"
              />
            </TooltipProvider>
          </PlatformProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("权限已就绪")).toBeInTheDocument();
    });
    expect(h.services.cuaPermissionService.getConfig).toHaveBeenCalledWith();
    expect(
      h.services.cuaPermissionService.getConfig.mock.calls[0]?.length,
    ).toBe(0);

    const probeBtn = screen.getByRole("button", { name: "验证实采权限" });
    fireEvent.click(probeBtn);
    await waitFor(() => {
      expect(h.probeCalls).toEqual(["tauri_probe", "driver_probe"]);
    });
    expect(
      await screen.findByText("宿主应用与 cua-driver 实采权限均已验证通过。"),
    ).toBeInTheDocument();

    const [firstSwitch] = screen.getAllByRole("switch", {
      name: "桌面代理光标",
    });
    expect(firstSwitch).toBeDefined();
    if (!firstSwitch) throw new Error("缺少桌面代理光标开关");
    expect(
      screen.getAllByRole("switch", { name: "桌面代理光标" }),
    ).toHaveLength(1);
    fireEvent.click(firstSwitch);
    await waitFor(() => {
      expect(h.updateConfigCalls).toContainEqual({ overlayEnabled: false });
    });

    fireEvent.click(screen.getByRole("switch", { name: "后台按键焦点保护" }));
    await waitFor(() => {
      expect(h.updateConfigCalls).toContainEqual({
        keyFocusGuardEnabled: false,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "恢复默认动效" }));
    await waitFor(() => {
      expect(h.updateConfigCalls).toContainEqual({ resetCursorMotion: true });
    });

    const maxImageInput = await screen.findByRole("spinbutton", {
      name: "截图最大边长 (px)",
    });
    fireEvent.change(maxImageInput, { target: { value: "1600" } });
    fireEvent.click(screen.getByRole("button", { name: "保存参数" }));
    await waitFor(() => {
      expect(h.updateConfigCalls).toContainEqual({
        maxImageDimension: 1600,
        maxElements: 0,
        maxDepth: 0,
        keepDisplayAwakeSec: 600,
      });
    });

    const maxActionsInput = await screen.findByRole("spinbutton", {
      name: "单轮动作上限",
    });
    fireEvent.change(maxActionsInput, { target: { value: "350" } });
    fireEvent.click(screen.getByRole("button", { name: "保存护栏" }));
    await waitFor(() => {
      expect(h.patchCalls).toHaveLength(1);
    });
    expect(h.patchCalls[0]?.computerUseMaxActionsPerRun).toBe(350);

    fireEvent.change(maxImageInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存参数" }));
    await waitFor(() => {
      expect(h.updateConfigCalls).toContainEqual({
        maxImageDimension: null,
        maxElements: 0,
        maxDepth: 0,
        keepDisplayAwakeSec: 600,
      });
    });
  });

  it("宿主可采屏但驱动 ScreenCaptureKit 未通过时不得判定实采可用", async () => {
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
      probeDirectCapture: vi.fn(async () => ({
        ok: true,
        capturable: false,
        directCaptureStatus: "denied",
        reason: "请在屏幕录制列表重新勾选授权后重启应用。",
      })),
    });

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ServiceProvider services={h.services as never}>
          <PlatformProvider platform={h.platform as never}>
            <TooltipProvider>
              <ComputerUseSection
                isDesktop
                isMacDesktop
                workspacePath="/repo"
              />
            </TooltipProvider>
          </PlatformProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );

    const probeBtn = await screen.findByRole("button", {
      name: "验证实采权限",
    });
    fireEvent.click(probeBtn);
    expect(
      await screen.findByText(
        "宿主应用可采屏，但 cua-driver 实采未通过：请在屏幕录制列表重新勾选授权后重启应用。",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/实采权限.*已验证通过/)).not.toBeInTheDocument();
  });
});
