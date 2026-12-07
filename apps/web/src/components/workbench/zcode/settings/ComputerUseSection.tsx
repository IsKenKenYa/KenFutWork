// 修改说明：本文件基于 ZCode 源码修改（KenFutWork）。授权应用卡片、原生窗口焦点监听与电脑控制配置均按宿主实际接入。
// 设置页「电脑控制 (Computer Use)」分区：
//  - macOS TCC 权限卡片与授权应用（即使插件未开启也完整展示，可实时检测/授权/实采探测）。
//  - 插件总开关、输入框入口开关、cua-driver 运行/光标/动效/采集配置与安全护栏配额。

import type { RemoteTarget } from "@zcode/shared";
import {
  findCuaOfficialPlugin,
  isCuaOfficialPluginIdentity,
  isRemoteWorkspaceIdentity,
  ZCODE_CUA_OFFICIAL_PLUGIN_ID,
} from "@zcode/shared";
import { Switch } from "@zui/components/ui/switch.js";
import { toast } from "@zui/components/ui/toast.js";
import { useCuaPermissionController } from "@zui/hooks/useCuaPermissionController.js";
import { usePlatform } from "@zui/hooks/usePlatform.js";
import { useServices } from "@zui/hooks/useServices.js";
import { useSettings } from "@zui/hooks/useSettingService.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  supportsLocalMacCuaPermissionOnboarding,
  supportsLocalWindowsCuaEntry,
} from "@zui/lib/cuaPlatform.js";
import {
  isComputerUseRemoteOrLinux,
  resolveComputerUseAvailability,
} from "@zui/settings/computerUseAvailability.js";
import { runAfterSuccessfulPluginEnabledChange } from "@zui/settings/pluginEnabledChange.js";
import {
  SettingsGroupCard,
  SettingsRow,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { usePluginManagementStore } from "@zui/store/pluginManagementStore.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { ComputerUseConfigCards } from "./ComputerUseConfigCards.js";
import { ComputerUsePermissionCard } from "./ComputerUsePermissionCard.js";
import {
  type CuaDriverConfig,
  type CuaDriverConfigPatch,
  fetchCuaDriverConfig,
  saveCuaDriverConfig,
  submitCuaOfficialPluginToggle,
} from "./cuaDriverConfig.js";

interface ComputerUseSectionProps {
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  workspacePath?: string | null;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  remoteTarget?: RemoteTarget | null;
  // SSH 远端设置页里 workspacePath 是远端路径；本机 Helper 状态查询必须使用本机 workspace 路径。
  localWorkspacePath?: string | null;
}

export function ComputerUseSection({
  isDesktop = false,
  isMacDesktop,
  isWindowsDesktop = false,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  remoteTarget,
  localWorkspacePath,
}: ComputerUseSectionProps) {
  const { intl } = useZCodeIntl();
  const services = useServices();
  const platform = usePlatform();
  const pluginManagementService = services.pluginManagementService;
  const cuaPermissionService = services.cuaPermissionService;
  const isLocalWorkspace =
    !remoteSessionId &&
    !remoteTarget &&
    !(
      workspaceIdentity?.trim() &&
      isRemoteWorkspaceIdentity(workspaceIdentity.trim())
    );
  const supportsLocalMacWorkspace =
    !isWindowsDesktop &&
    (isMacDesktop ?? supportsLocalMacCuaPermissionOnboarding(platform)) &&
    isLocalWorkspace;
  const supportsLocalWindowsWorkspace =
    !isMacDesktop &&
    (isWindowsDesktop || supportsLocalWindowsCuaEntry(platform)) &&
    isLocalWorkspace;
  const supportsComputerUseSettings =
    supportsLocalMacWorkspace || supportsLocalWindowsWorkspace;
  const availability = resolveComputerUseAvailability({
    isDesktop:
      isDesktop || supportsLocalWindowsWorkspace || supportsLocalMacWorkspace,
    isMacDesktop: isMacDesktop || supportsLocalMacWorkspace,
    isWindowsDesktop: supportsLocalWindowsWorkspace,
    remoteSessionId: remoteSessionId ?? null,
    remoteTarget: remoteTarget ?? null,
    ...(workspaceIdentity !== undefined ? { workspaceIdentity } : {}),
  });
  // CUA 权限是 macOS 本机应用级属性：无激活工作区时仍以实例兜底键拉取状态，不留空壳。
  const path = supportsLocalMacWorkspace
    ? (localWorkspacePath ?? workspacePath ?? "__instance__")
    : null;

  const perm = useCuaPermissionController({
    supportsLocalMacWorkspace,
    path,
    workspaceIdentity,
    platform,
    cuaPermissionService,
  });

  const plugins = usePluginManagementStore((state) => state.plugins);
  const pluginsLoading = usePluginManagementStore((state) => state.loading);
  const initializePlugins = usePluginManagementStore(
    (state) => state.initialize,
  );
  const togglingPluginId = usePluginManagementStore(
    (state) => state.togglingPluginId,
  );
  const operationId = usePluginManagementStore((state) => state.operationId);
  const cuaPlugin = findCuaOfficialPlugin(plugins);
  const cuaPluginId = cuaPlugin?.id ?? ZCODE_CUA_OFFICIAL_PLUGIN_ID;
  const cuaEnabled = cuaPlugin?.enabled ?? false;
  const cuaToggling =
    isCuaOfficialPluginIdentity(togglingPluginId) ||
    Boolean(
      operationId &&
        (operationId.includes("kenfutwork-computer-use") ||
          operationId.includes(cuaPluginId)),
    );

  const initRef = useRef(false);
  useEffect(() => {
    if (
      initRef.current ||
      !supportsComputerUseSettings ||
      !pluginManagementService
    )
      return;
    initRef.current = true;
    const effectiveWorkspacePath = workspacePath ?? localWorkspacePath ?? "";
    void initializePlugins({
      workspacePath: effectiveWorkspacePath,
      ...(effectiveWorkspacePath && workspaceIdentity !== undefined
        ? { workspaceIdentity }
        : {}),
      pluginService: pluginManagementService,
    });
  }, [
    supportsComputerUseSettings,
    workspacePath,
    localWorkspacePath,
    workspaceIdentity,
    pluginManagementService,
    initializePlugins,
  ]);

  const mountedRef = useRef(true);
  const pluginToggleGenerationRef = useRef(0);
  const pluginToggleContextKey = [
    workspacePath ?? "",
    workspaceIdentity ?? "",
    localWorkspacePath ?? "",
    remoteSessionId ?? "",
    remoteTarget ? "remote" : "local",
  ].join("\u0000");
  const pluginToggleContextKeyRef = useRef(pluginToggleContextKey);
  pluginToggleContextKeyRef.current = pluginToggleContextKey;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pluginToggleGenerationRef.current += 1;
    };
  }, []);

  const [driverConfig, setDriverConfig] = useState<CuaDriverConfig | null>(
    null,
  );
  const [driverAvailable, setDriverAvailable] = useState(false);
  const [driverSaving, setDriverSaving] = useState(false);
  const [driverError, setDriverError] = useState<string | null>(null);

  const loadDriverConfig = useCallback(async () => {
    if (!cuaPermissionService) {
      setDriverAvailable(false);
      return;
    }
    try {
      const res = await fetchCuaDriverConfig(cuaPermissionService);
      if (!mountedRef.current) return;
      if (res.available && res.config) {
        setDriverConfig(res.config);
        setDriverAvailable(true);
        setDriverError(null);
      } else {
        setDriverAvailable(false);
        setDriverError(res.reason ?? null);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setDriverAvailable(false);
      setDriverError(error instanceof Error ? error.message : String(error));
    }
  }, [cuaPermissionService]);

  const onTogglePlugin = useCallback(
    async (next: boolean) => {
      if (!pluginManagementService) return;
      const operationGeneration = ++pluginToggleGenerationRef.current;
      const operationContextKey = pluginToggleContextKey;
      const completed = await runAfterSuccessfulPluginEnabledChange({
        submit: () =>
          submitCuaOfficialPluginToggle({
            nextEnabled: next,
            fallbackPluginId: cuaPluginId,
            pluginService: pluginManagementService,
            getStore: usePluginManagementStore.getState,
          }),
        isCurrent: () =>
          mountedRef.current &&
          pluginToggleGenerationRef.current === operationGeneration &&
          pluginToggleContextKeyRef.current === operationContextKey,
        onSuccess: () => {
          if (supportsLocalMacWorkspace) {
            perm.refresh();
          }
          void loadDriverConfig();
          if (!next) {
            toast(
              intl.formatMessage({ id: "settings.computerUse.disabledToast" }),
            );
          }
        },
      });
      if (!completed && mountedRef.current) {
        const message = usePluginManagementStore.getState().error;
        if (message) toast(message);
      }
    },
    [
      pluginManagementService,
      pluginToggleContextKey,
      cuaPluginId,
      perm,
      supportsLocalMacWorkspace,
      loadDriverConfig,
      intl,
    ],
  );

  useEffect(() => {
    if (supportsComputerUseSettings) {
      void loadDriverConfig();
    }
  }, [supportsComputerUseSettings, loadDriverConfig]);

  const prevRestartingRef = useRef(false);
  useEffect(() => {
    const restarted = prevRestartingRef.current && !perm.restarting;
    prevRestartingRef.current = perm.restarting;
    if (!supportsComputerUseSettings) return;
    if (restarted || (!driverAvailable && perm.availableStatus?.available)) {
      void loadDriverConfig();
    }
  }, [
    supportsComputerUseSettings,
    perm.restarting,
    perm.availableStatus?.available,
    driverAvailable,
    loadDriverConfig,
  ]);

  const handleUpdateDriverConfig = useCallback(
    async (patch: CuaDriverConfigPatch) => {
      if (!cuaPermissionService) return;
      setDriverSaving(true);
      setDriverError(null);
      try {
        const next = await saveCuaDriverConfig(cuaPermissionService, patch);
        if (mountedRef.current) {
          setDriverConfig(next);
          setDriverAvailable(true);
          perm.refresh();
        }
        return next;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (mountedRef.current) {
          setDriverError(message);
          toast(
            intl.formatMessage(
              { id: "settings.computerUse.cursorOverlay.saveFailed" },
              { error: message },
            ),
          );
        }
        throw error;
      } finally {
        if (mountedRef.current) setDriverSaving(false);
      }
    },
    [cuaPermissionService, intl, perm],
  );

  const { settings: appSettings, update: updateAppSettings } = useSettings();
  const [composerEntryHiddenOverride, setComposerEntryHiddenOverride] =
    useState<boolean | null>(null);
  const [composerEntrySaving, setComposerEntrySaving] = useState(false);
  const persistedComposerEntryHidden =
    appSettings?.computerUseComposerEntryHidden !== false;
  const composerEntryVisible = !(
    composerEntryHiddenOverride ?? persistedComposerEntryHidden
  );
  useEffect(() => {
    if (composerEntryHiddenOverride === null) return;
    if (persistedComposerEntryHidden === composerEntryHiddenOverride) {
      setComposerEntryHiddenOverride(null);
    }
  }, [composerEntryHiddenOverride, persistedComposerEntryHidden]);
  const onToggleComposerEntry = useCallback(
    async (visible: boolean) => {
      const nextHidden = !visible;
      setComposerEntryHiddenOverride(nextHidden);
      setComposerEntrySaving(true);
      try {
        await updateAppSettings({ computerUseComposerEntryHidden: nextHidden });
      } catch (error) {
        if (mountedRef.current) {
          setComposerEntryHiddenOverride(null);
          toast(
            intl.formatMessage(
              { id: "settings.computerUse.composerEntry.saveFailed" },
              { error: error instanceof Error ? error.message : String(error) },
            ),
          );
        }
      } finally {
        if (mountedRef.current) setComposerEntrySaving(false);
      }
    },
    [intl, updateAppSettings],
  );

  const permissionCard = (
    <ComputerUsePermissionCard
      supportsLocalMacWorkspace={supportsLocalMacWorkspace}
      supportsLocalWindowsWorkspace={supportsLocalWindowsWorkspace}
      owner={perm.owner}
      desktopPermission={perm.desktopPermission}
      ownerError={perm.ownerError}
      osSupport={perm.osSupport}
      availableStatus={perm.availableStatus}
      settled={perm.settled}
      restarting={perm.restarting}
      probingDirectCapture={perm.probingDirectCapture}
      directCaptureNote={perm.directCaptureNote}
      verifyTimedOut={perm.verifyTimedOut}
      hasPermissionService={Boolean(cuaPermissionService)}
      hasOnboarding={typeof platform.openCuaPermissionOnboarding === "function"}
      onRevealOwner={perm.onRevealOwner}
      onOpenPermissionSettings={(kind) =>
        void perm.openPermissionSettings(kind)
      }
      onGrantMissingPermissions={(kinds) =>
        void perm.openPermissionSettings(kinds)
      }
      onProbeDirectCapture={() => void perm.handleProbeDirectCapture()}
      onRefreshStatus={() => {
        perm.refreshDesktopPermission();
        perm.refresh();
        void loadDriverConfig();
      }}
      onManualRestart={perm.onManualRestart}
      onRelaunchApp={() => void perm.onRelaunchApp()}
    />
  );

  if (!supportsComputerUseSettings) {
    return (
      <div className="space-y-4">
        {permissionCard}
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-ui-base text-warning">
          <p className="font-medium">
            {intl.formatMessage({
              id: "settings.computerUse.unsupported.title",
            })}
          </p>
          <p className="mt-1 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({
              id: isComputerUseRemoteOrLinux(availability)
                ? availability.kind === "local-linux"
                  ? "settings.computerUse.unsupported.linuxDescription"
                  : "settings.computerUse.unsupported.remoteDescription"
                : "settings.computerUse.unsupported.remoteDescription",
            })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {permissionCard}

      <div className="space-y-2.5">
        <SettingsSubheading>
          {intl.formatMessage({ id: "settings.computerUse.group.toggles" })}
        </SettingsSubheading>
        <SettingsGroupCard>
          <SettingsRow
            label={intl.formatMessage({
              id: "settings.computerUse.toggleLabel",
            })}
            description={intl.formatMessage({
              id: "settings.computerUse.toggleDescription",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({
                  id: "settings.computerUse.toggleLabel",
                })}
                checked={cuaEnabled}
                disabled={
                  cuaToggling || pluginsLoading || !pluginManagementService
                }
                onCheckedChange={(checked) => void onTogglePlugin(checked)}
              />
            }
          />
          <SettingsRow
            label={intl.formatMessage({
              id: "settings.computerUse.composerEntry.label",
            })}
            description={
              cuaEnabled
                ? undefined
                : intl.formatMessage({
                    id: "settings.computerUse.composerEntry.requiresEnabled",
                  })
            }
            control={
              <Switch
                aria-label={intl.formatMessage({
                  id: "settings.computerUse.composerEntry.label",
                })}
                checked={composerEntryVisible}
                disabled={composerEntrySaving || !cuaEnabled}
                onCheckedChange={(checked) =>
                  void onToggleComposerEntry(checked)
                }
              />
            }
          />
        </SettingsGroupCard>
      </div>

      <ComputerUseConfigCards
        isMacDesktop={supportsLocalMacWorkspace}
        isWindowsDesktop={supportsLocalWindowsWorkspace}
        driverConfig={driverConfig}
        driverAvailable={driverAvailable}
        driverSaving={driverSaving}
        driverError={driverError}
        onUpdateDriverConfig={handleUpdateDriverConfig}
      />
    </div>
  );
}
