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
import { V4ComposerCuaEntry } from "../src/components/workbench/zcode/v4/composer/V4ComposerCuaEntry.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  usePluginManagementStore.setState({
    plugins: [],
    availablePlugins: [],
    installedPlugins: [],
    restorableBuiltins: [],
    diagnostics: [],
    loading: false,
    operationId: null,
    togglingPluginId: null,
    lastFailedPluginId: null,
    error: null,
  });
});

function createHarness(
  options: {
    pluginId?: string;
    pluginInstalled?: boolean;
    pluginEnabled?: boolean;
    desktopAccessibility?: boolean;
    desktopScreenRecording?: boolean;
    driverGrantOwner?: string;
    driverAttribution?: "driver-daemon" | "host";
    driverAccessibility?: "granted" | "denied";
    driverScreenRecording?: "granted" | "denied";
    driverDirectCaptureStatus?: string;
    driverConfig?: Partial<CuaDriverConfig>;
    probeDirectCapture?: () => Promise<{
      ok: boolean;
      capturable: boolean;
      directCaptureStatus: string;
      reason?: string;
      status?: Record<string, unknown>;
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
  const revealPaths: string[] = [];
  const patchCalls: Array<Record<string, unknown>> = [];

  const desktopInvoke = vi.fn(
    async (command: string, args?: Record<string, unknown>) => {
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
      if (command === "reveal_path" && typeof args?.path === "string") {
        revealPaths.push(args.path);
      }
      return null;
    },
  );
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

  let pluginId = options.pluginId ?? "bundled__kenfutwork-computer-use";
  let pluginEnabled = options.pluginEnabled ?? false;
  let installed = options.pluginInstalled ?? true;
  const setPluginEnabledCalls: Array<{ pluginId: string; enabled: boolean }> =
    [];
  const installPluginCalls: Array<{
    pluginName: string;
    marketplace: string;
  }> = [];

  usePluginManagementStore.setState({
    plugins: installed
      ? [
          {
            id: pluginId,
            name: "kenfutwork-computer-use",
            enabled: pluginEnabled,
          } as never,
        ]
      : [],
    availablePlugins: !installed
      ? [
          {
            id: "bundled__kenfutwork-computer-use",
            name: "kenfutwork-computer-use",
            marketplace: "kenfutwork-bundled",
            installed: false,
          } as never,
        ]
      : [],
    diagnostics: [],
  });

  const resolvedAccessibility =
    options.driverAccessibility ??
    (options.desktopAccessibility === true ? "granted" : "denied");
  const resolvedScreenRecording =
    options.driverScreenRecording ??
    (options.desktopScreenRecording === true ? "granted" : "denied");
  const resolvedGrantOwner =
    options.driverGrantOwner ?? "/Applications/KenFutWork.app";
  const resolvedDriverSource = options.driverAttribution
    ? { attribution: options.driverAttribution }
    : undefined;

  const cuaPermissionService = {
    getStatus: vi.fn(async () => ({
      available: true as const,
      platform: "darwin",
      grantOwner: resolvedGrantOwner,
      accessibility: resolvedAccessibility,
      screenRecording: resolvedScreenRecording,
      pending: !(
        resolvedAccessibility === "granted" &&
        resolvedScreenRecording === "granted"
      ),
      overlayEnabled: driverConfig.overlayEnabled,
      ...(options.driverDirectCaptureStatus
        ? { directCaptureStatus: options.driverDirectCaptureStatus }
        : {}),
      ...(resolvedDriverSource ? { driverSource: resolvedDriverSource } : {}),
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
          ...(resolvedDriverSource
            ? { status: { driverSource: resolvedDriverSource } }
            : {}),
        };
      }),
    getConfig: vi.fn(async () => ({
      available: true,
      pluginEnabled: options.pluginEnabled ?? false,
      config: {
        ...driverConfig,
        cursorEffects: { ...driverConfig.cursorEffects },
      },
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
        plugins: installed
          ? [
              {
                id: pluginId,
                name: "kenfutwork-computer-use",
                enabled: pluginEnabled,
              },
            ]
          : [],
        diagnostics: [],
      })),
      getPluginsOverview: vi.fn(async () => ({
        plugins: installed
          ? [
              {
                id: pluginId,
                name: "kenfutwork-computer-use",
                enabled: pluginEnabled,
              },
            ]
          : [],
        marketplaces: [],
        availablePlugins: !installed
          ? [
              {
                id: "bundled__kenfutwork-computer-use",
                name: "kenfutwork-computer-use",
                marketplace: "kenfutwork-bundled",
                installed: false,
              },
            ]
          : [],
        installedPlugins: [],
        restorableBuiltins: [],
        diagnostics: [],
      })),
      installPlugin: vi.fn(
        async (params: { pluginName: string; marketplace: string }) => {
          installPluginCalls.push(params);
          installed = true;
          pluginId = "bundled__kenfutwork-computer-use";
          pluginEnabled = true;
          return {
            installedPlugins: [
              {
                id: pluginId,
                name: params.pluginName,
                marketplace: params.marketplace,
                enabled: true,
              },
            ],
            dependencyClosure: [],
            diagnostics: [],
          };
        },
      ),
      setPluginEnabled: vi.fn(
        async (params: { pluginId: string; enabled: boolean }) => {
          setPluginEnabledCalls.push({
            pluginId: params.pluginId,
            enabled: params.enabled,
          });
          pluginEnabled = params.enabled;
          return {
            enabled: params.enabled,
            plugin: {
              id: params.pluginId,
              name: "kenfutwork-computer-use",
              enabled: params.enabled,
            },
          };
        },
      ),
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
    revealPaths,
    patchCalls,
    setPluginEnabledCalls,
    installPluginCalls,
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
      name: "一键授权",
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
      expect(h.probeCalls).toEqual(["driver_probe", "tauri_probe"]);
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

  it("独立 Helper .app 归属为 driver-daemon 时展示 Helper 路径、不混入主应用状态且实采不触碰宿主", async () => {
    const helperAppPath =
      "/Applications/KenFutWork.app/Contents/Resources/app/cua-driver/KenFutWork Computer Use.app";
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
      driverGrantOwner: helperAppPath,
      driverAttribution: "driver-daemon",
      driverAccessibility: "denied",
      driverScreenRecording: "granted",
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

    expect(await screen.findByText(helperAppPath)).toBeInTheDocument();
    expect(
      screen.getByText(/独立后台驱动承接系统权限，授权后仅需重启驱动/),
    ).toBeInTheDocument();
    expect(screen.getByText("未授权")).toBeInTheDocument();
    expect(screen.getByText("已授权")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "在访达中显示" }));
    expect(h.revealPaths).toEqual([helperAppPath]);

    fireEvent.click(screen.getByRole("button", { name: "验证实采权限" }));
    await waitFor(() => {
      expect(h.probeCalls).toEqual(["driver_probe"]);
    });
    const probeDetail = await screen.findByText(
      "cua-driver 实采权限验证通过。",
    );
    expect(probeDetail).toBeInTheDocument();
    expect(h.probeCalls).not.toContain("tauri_probe");

    // 回归：detail 必须独立成行放在控制区下方，不能被塞进右侧按钮容器一起挤压换行。
    const probeButton = screen.getByRole("button", { name: "验证实采权限" });
    expect(probeButton.parentElement?.contains(probeDetail)).toBe(false);
    expect(
      screen.getByText("需系统授权").closest("span.rounded-md")?.className,
    ).toContain("whitespace-nowrap");
  });

  it("内置 bundled__kenfutwork-computer-use 插件启用后同步点亮总开关与输入框入口开关", async () => {
    const h = createHarness({
      pluginId: "bundled__kenfutwork-computer-use",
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

    const masterSwitch = await screen.findByRole("switch", {
      name: "启用电脑控制",
    });
    const composerSwitch = screen.getByRole("switch", {
      name: "在输入框显示电脑操作按钮",
    });
    await waitFor(() => {
      expect(masterSwitch).toHaveAttribute("aria-checked", "true");
    });
    expect(composerSwitch).not.toBeDisabled();
    expect(
      screen.getByText("权限已就绪").closest("span.rounded-md")?.className,
    ).toContain("whitespace-nowrap");

    fireEvent.click(masterSwitch);
    await waitFor(() => {
      expect(h.setPluginEnabledCalls).toContainEqual({
        pluginId: "bundled__kenfutwork-computer-use",
        enabled: false,
      });
    });
  });

  it("内置 bundled__kenfutwork-computer-use 启用时输入框电脑操作入口可见", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
    );
    const h = createHarness({
      pluginId: "bundled__kenfutwork-computer-use",
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    h.services.settingService.get = vi.fn(async () => ({
      computerUseComposerEntryHidden: false,
    }));

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <ServiceProvider services={h.services as never}>
          <PlatformProvider platform={h.platform as never}>
            <TooltipProvider>
              <V4ComposerCuaEntry workspacePath="/repo" />
            </TooltipProvider>
          </PlatformProvider>
        </ServiceProvider>
      </ZCodeIntlProvider>,
    );

    expect(
      await screen.findByTestId("v4-composer-cua-entry"),
    ).toBeInTheDocument();
  });

  it("插件尚未安装时开启总开关会自动安装并启用内置电脑控制插件", async () => {
    const h = createHarness({
      pluginInstalled: false,
      pluginEnabled: false,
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

    const masterSwitch = await screen.findByRole("switch", {
      name: "启用电脑控制",
    });
    expect(masterSwitch).toHaveAttribute("aria-checked", "false");
    await waitFor(() => {
      expect(masterSwitch).not.toBeDisabled();
    });

    fireEvent.click(masterSwitch);
    await waitFor(() => {
      expect(h.installPluginCalls).toContainEqual(
        expect.objectContaining({
          pluginName: "kenfutwork-computer-use",
          marketplace: "kenfutwork-bundled",
          scope: "user",
        }),
      );
    });
    await waitFor(() => {
      expect(masterSwitch).toHaveAttribute("aria-checked", "true");
    });
  });

  it("插件清单加载中且未缓存插件时禁用电脑控制总开关，加载完成后恢复可点击", async () => {
    const h = createHarness({
      pluginInstalled: false,
      pluginEnabled: false,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let releaseOverview: (() => void) | undefined;
    h.services.pluginManagementService.getPluginsOverview = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseOverview = () =>
            resolve({
              plugins: [],
              marketplaces: [],
              availablePlugins: [
                {
                  id: "bundled__kenfutwork-computer-use",
                  name: "kenfutwork-computer-use",
                  marketplace: "kenfutwork-bundled",
                  installed: false,
                },
              ],
              installedPlugins: [],
              restorableBuiltins: [],
              diagnostics: [],
            });
        }),
    ) as never;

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

    const masterSwitch = await screen.findByRole("switch", {
      name: "启用电脑控制",
    });
    expect(masterSwitch).toBeDisabled();

    releaseOverview?.();
    await waitFor(() => {
      expect(masterSwitch).not.toBeDisabled();
    });
  });

  it("驱动上报实采尚未验证 (not_checked) 时展示待验证实采而不是误判为已确认", async () => {
    const helperAppPath =
      "/Applications/KenFutWork.app/Contents/Resources/app/cua-driver/KenFutWork Computer Use.app";
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
      driverGrantOwner: helperAppPath,
      driverAttribution: "driver-daemon",
      driverAccessibility: "granted",
      driverScreenRecording: "granted",
      driverDirectCaptureStatus: "not_checked",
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

    expect(await screen.findByText("待验证实采")).toBeInTheDocument();
  });

  it("英文界面下缺失权限按钮文本随 locale 切换", async () => {
    const h = createHarness({
      pluginEnabled: false,
      desktopAccessibility: false,
      desktopScreenRecording: false,
    });

    render(
      <ZCodeIntlProvider initialLocale="en-US">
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

    const authorizeButtons = await screen.findAllByText("Authorize");
    expect(authorizeButtons.length).toBeGreaterThanOrEqual(2);
  });

  it("英文界面重启驱动时按钮展示本地化重启文案", async () => {
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let releaseRestart: (() => void) | undefined;
    h.services.cuaPermissionService.restartHelper = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          releaseRestart = () => resolve({ ok: true });
        }),
    );

    render(
      <ZCodeIntlProvider initialLocale="en-US">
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

    const restartBtn = await screen.findByRole("button", {
      name: "Restart driver",
    });
    fireEvent.click(restartBtn);
    expect(await screen.findByText("Restarting driver…")).toBeInTheDocument();
    releaseRestart?.();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Restart driver" }),
      ).not.toBeDisabled();
    });
  });

  it("首次安装期间若另一窗口已停用电脑控制，不会在刷新后强行重新启用", async () => {
    const h = createHarness({
      pluginInstalled: false,
      pluginEnabled: false,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let currentEnabled = false;
    let isInstalled = false;
    h.services.pluginManagementService.listPlugins = vi.fn(async () => ({
      plugins: isInstalled
        ? [
            {
              id: "bundled__kenfutwork-computer-use",
              name: "kenfutwork-computer-use",
              enabled: currentEnabled,
            },
          ]
        : [],
      diagnostics: [],
    })) as never;
    h.services.pluginManagementService.getPluginsOverview = vi.fn(async () => ({
      plugins: isInstalled
        ? [
            {
              id: "bundled__kenfutwork-computer-use",
              name: "kenfutwork-computer-use",
              enabled: currentEnabled,
            },
          ]
        : [],
      marketplaces: [],
      availablePlugins: !isInstalled
        ? [
            {
              id: "bundled__kenfutwork-computer-use",
              name: "kenfutwork-computer-use",
              marketplace: "kenfutwork-bundled",
              installed: false,
            },
          ]
        : [],
      installedPlugins: [],
      restorableBuiltins: [],
      diagnostics: [],
    })) as never;
    h.services.pluginManagementService.installPlugin = vi.fn(async (params) => {
      h.installPluginCalls.push(params);
      isInstalled = true;
      // 模拟安装完成后，刷新库存前另一窗口已将该插件关闭
      currentEnabled = false;
      return {
        installedPlugins: [
          {
            id: "bundled__kenfutwork-computer-use",
            name: params.pluginName,
            marketplace: params.marketplace,
            enabled: true,
          },
        ],
        dependencyClosure: [],
        diagnostics: [],
      };
    }) as never;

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

    const masterSwitch = await screen.findByRole("switch", {
      name: "启用电脑控制",
    });
    await waitFor(() => expect(masterSwitch).not.toBeDisabled());
    fireEvent.click(masterSwitch);
    await waitFor(() => {
      expect(h.installPluginCalls).toHaveLength(1);
    });
    expect(h.setPluginEnabledCalls).toEqual([]);
  });

  it("服务端重装已停用插件时补发显式启用并保持开关开启", async () => {
    const h = createHarness({
      pluginInstalled: false,
      pluginEnabled: false,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let currentEnabled = false;
    let isInstalled = false;
    h.services.pluginManagementService.listPlugins = vi.fn(async () => ({
      plugins: isInstalled
        ? [
            {
              id: "bundled__kenfutwork-computer-use",
              name: "kenfutwork-computer-use",
              enabled: currentEnabled,
            },
          ]
        : [],
      diagnostics: [],
    })) as never;
    h.services.pluginManagementService.getPluginsOverview = vi.fn(async () => ({
      plugins: isInstalled
        ? [
            {
              id: "bundled__kenfutwork-computer-use",
              name: "kenfutwork-computer-use",
              enabled: currentEnabled,
            },
          ]
        : [],
      marketplaces: [],
      availablePlugins: !isInstalled
        ? [
            {
              id: "bundled__kenfutwork-computer-use",
              name: "kenfutwork-computer-use",
              marketplace: "kenfutwork-bundled",
              installed: false,
            },
          ]
        : [],
      installedPlugins: [],
      restorableBuiltins: [],
      diagnostics: [],
    })) as never;
    h.services.pluginManagementService.installPlugin = vi.fn(async (params) => {
      h.installPluginCalls.push(params);
      isInstalled = true;
      currentEnabled = false;
      return {
        installedPlugins: [
          {
            id: "bundled__kenfutwork-computer-use",
            name: params.pluginName,
            marketplace: params.marketplace,
            scope: params.scope ?? "user",
            enabled: false,
          },
        ],
        dependencyClosure: [],
        diagnostics: [],
      };
    }) as never;
    h.services.pluginManagementService.setPluginEnabled = vi.fn(
      async (params: { pluginId: string; enabled: boolean }) => {
        h.setPluginEnabledCalls.push({
          pluginId: params.pluginId,
          enabled: params.enabled,
        });
        currentEnabled = params.enabled;
        return {
          enabled: params.enabled,
          plugin: {
            id: params.pluginId,
            name: "kenfutwork-computer-use",
            enabled: params.enabled,
          },
        };
      },
    ) as never;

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

    const masterSwitch = await screen.findByRole("switch", {
      name: "启用电脑控制",
    });
    await waitFor(() => expect(masterSwitch).not.toBeDisabled());
    fireEvent.click(masterSwitch);
    await waitFor(() => {
      expect(h.setPluginEnabledCalls).toContainEqual({
        pluginId: "bundled__kenfutwork-computer-use",
        enabled: true,
      });
    });
    await waitFor(() => {
      expect(masterSwitch).toHaveAttribute("aria-checked", "true");
    });
  });

  it("后台刷新驱动配置时更新未编辑字段并保留用户尚未保存的数字输入", async () => {
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let maxImageOnServer: number | null = null;
    let depthOnServer = 0;
    h.services.cuaPermissionService.getConfig = vi.fn(async () => ({
      available: true,
      pluginEnabled: true,
      config: {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        maxImageDimension: maxImageOnServer,
        maxDepth: depthOnServer,
        cursorEffects: { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects },
      },
    }));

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

    const maxImageInput = (await screen.findByRole("spinbutton", {
      name: "截图最大边长 (px)",
    })) as HTMLInputElement;
    const maxDepthInput = screen.getByRole("spinbutton", {
      name: "遍历深度上限",
    }) as HTMLInputElement;
    fireEvent.change(maxImageInput, { target: { value: "2048" } });
    expect(maxImageInput.value).toBe("2048");

    // 两次刷新之间不再编辑，先遇到与草稿碰巧同值的 2048，再遇到 1024，均须保留未保存输入 2048。
    maxImageOnServer = 2048;
    depthOnServer = 12;
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    await waitFor(() => {
      expect(maxDepthInput.value).toBe("12");
    });
    expect(maxImageInput.value).toBe("2048");

    maxImageOnServer = 1024;
    depthOnServer = 15;
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    await waitFor(() => {
      expect(maxDepthInput.value).toBe("15");
    });
    expect(maxImageInput.value).toBe("2048");
  });

  it("用户主动改回当前服务端值或跨值清空后，后台刷新按预期同步或保留", async () => {
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let maxImageOnServer: number | null = null;
    let depthOnServer = 10;
    h.services.cuaPermissionService.getConfig = vi.fn(async () => ({
      available: true,
      pluginEnabled: true,
      config: {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        maxImageDimension: maxImageOnServer,
        maxDepth: depthOnServer,
        cursorEffects: { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects },
      },
    }));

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

    const maxImageInput = (await screen.findByRole("spinbutton", {
      name: "截图最大边长 (px)",
    })) as HTMLInputElement;
    const maxDepthInput = screen.getByRole("spinbutton", {
      name: "遍历深度上限",
    }) as HTMLInputElement;

    // 1. 先改为 12 又主动改回当前服务端值 10，清除脏标记后应跟随其他客户端更新到 15。
    fireEvent.change(maxDepthInput, { target: { value: "12" } });
    fireEvent.change(maxDepthInput, { target: { value: "10" } });
    // 2. 同时将空白截图上限改为 2048；服务端改为 1024 后再主动清空，仍与服务端 1024 不同，须保留空白。
    fireEvent.change(maxImageInput, { target: { value: "2048" } });

    maxImageOnServer = 1024;
    depthOnServer = 15;
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    await waitFor(() => {
      expect(maxDepthInput.value).toBe("15");
    });
    expect(maxImageInput.value).toBe("2048");

    fireEvent.change(maxImageInput, { target: { value: "" } });
    expect(maxImageInput.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    await waitFor(() => {
      expect(
        h.services.cuaPermissionService.getConfig.mock.calls.length,
      ).toBeGreaterThanOrEqual(3);
    });
    expect(maxImageInput.value).toBe("");
  });

  it("保存驱动参数失败时即使并发完成刷新仍保留用户输入草稿", async () => {
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
    });
    let maxElementsOnServer = DEFAULT_CUA_DRIVER_CONFIG.maxElements;
    h.services.cuaPermissionService.getConfig = vi.fn(async () => ({
      available: true,
      pluginEnabled: true,
      config: {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        maxElements: maxElementsOnServer,
        cursorEffects: { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects },
      },
    }));
    let resolveSave!: (result: { ok: false; reason: string }) => void;
    h.services.cuaPermissionService.updateConfig = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve as (result: {
            ok: false;
            reason: string;
          }) => void;
        }),
    ) as never;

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

    const maxImageInput = (await screen.findByRole("spinbutton", {
      name: "截图最大边长 (px)",
    })) as HTMLInputElement;
    const maxElementsInput = screen.getByRole("spinbutton", {
      name: "单次元素上限",
    }) as HTMLInputElement;
    fireEvent.change(maxImageInput, { target: { value: "2048" } });
    fireEvent.click(screen.getByRole("button", { name: "保存参数" }));

    maxElementsOnServer = 999;
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    await waitFor(() => {
      expect(maxElementsInput.value).toBe("999");
    });

    resolveSave({ ok: false, reason: "写入失败 1" });
    expect(
      (await screen.findAllByText("写入失败 1")).length,
    ).toBeGreaterThanOrEqual(1);
    expect(maxImageInput.value).toBe("2048");
    expect(maxElementsInput.value).toBe("999");
  });

  it("独立 Helper 实采探测失败或断连时不回退调用宿主实采", async () => {
    const helperAppPath =
      "/Applications/KenFutWork.app/Contents/Resources/app/cua-driver/KenFutWork Computer Use.app";
    const h = createHarness({
      pluginEnabled: true,
      desktopAccessibility: true,
      desktopScreenRecording: true,
      driverGrantOwner: helperAppPath,
      driverAttribution: "driver-daemon",
      driverAccessibility: "granted",
      driverScreenRecording: "granted",
      probeDirectCapture: vi.fn(async () => ({
        ok: false,
        capturable: false,
        directCaptureStatus: "unknown",
        reason: "cua-driver 在重启后尚未重连",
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
        "cua-driver 实采权限未通过：cua-driver 在重启后尚未重连",
      ),
    ).toBeInTheDocument();
    expect(h.probeCalls).toEqual([]);
  });
});
