import type { CuaPermissionStatus } from "@zcode/services";
import type { CuaOsSupport, CuaPermissionKind } from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  SettingsBadge,
  SettingsGroupCard,
  SettingsRow,
} from "@zui/settings/SettingsPageParts.js";
import { StatusDot, type StatusDotTone } from "@zui/settings/StatusDot.js";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { LocalCuaDesktopPermissionStatus } from "../host/cuaPermissionPlatform.js";
import { isStandaloneCuaHelperOwned } from "../lib/cuaPermissionOnboardingRunner.js";

export type EffectivePermissionState =
  | "granted"
  | "stale"
  | "denied"
  | "unknown";

export function resolveEffectiveMacPermissionState(
  desktopGranted: boolean | undefined,
  driverState: EffectivePermissionState | undefined,
): EffectivePermissionState {
  if (driverState === "stale") return "stale";
  if (desktopGranted === true && driverState === "denied") return "stale";
  if (desktopGranted === true || driverState === "granted") return "granted";
  if (desktopGranted === false || driverState === "denied") return "denied";
  return "unknown";
}

interface ComputerUsePermissionCardProps {
  supportsLocalMacWorkspace: boolean;
  supportsLocalWindowsWorkspace: boolean;
  owner: { appPath: string; displayName: string } | undefined;
  desktopPermission: LocalCuaDesktopPermissionStatus | null;
  ownerError: string;
  osSupport: CuaOsSupport | null;
  availableStatus: CuaPermissionStatus | null;
  settled: boolean;
  restarting: boolean;
  probingDirectCapture: boolean;
  directCaptureNote: { ok: boolean; message: string } | null;
  verifyTimedOut: boolean;
  hasPermissionService: boolean;
  hasOnboarding: boolean;
  onRevealOwner: () => void;
  onOpenPermissionSettings: (kind: CuaPermissionKind) => void;
  onGrantMissingPermissions: (kinds: CuaPermissionKind[]) => void;
  onProbeDirectCapture: () => void;
  onRefreshStatus: () => void;
  onManualRestart: () => void;
  onRelaunchApp: () => void;
}

export function ComputerUsePermissionCard({
  supportsLocalMacWorkspace,
  supportsLocalWindowsWorkspace,
  owner,
  desktopPermission,
  ownerError,
  osSupport,
  availableStatus,
  settled,
  restarting,
  probingDirectCapture,
  directCaptureNote,
  verifyTimedOut,
  hasPermissionService,
  hasOnboarding,
  onRevealOwner,
  onOpenPermissionSettings,
  onGrantMissingPermissions,
  onProbeDirectCapture,
  onRefreshStatus,
  onManualRestart,
  onRelaunchApp,
}: ComputerUsePermissionCardProps) {
  const { intl } = useZCodeIntl();

  const statusView = (
    state: EffectivePermissionState,
  ): { tone: StatusDotTone; text: string } => {
    if (state === "granted") {
      return {
        tone: "green",
        text: intl.formatMessage({ id: "cuaPermission.status.granted" }),
      };
    }
    if (state === "stale") {
      return {
        tone: "amber",
        text: intl.formatMessage({ id: "cuaPermission.status.stale" }),
      };
    }
    if (state === "denied") {
      return {
        tone: "red",
        text: intl.formatMessage({ id: "cuaPermission.status.missing" }),
      };
    }
    return {
      tone: "muted",
      text: intl.formatMessage({ id: "cuaPermission.status.unknown" }),
    };
  };

  const desktopOwnerPath = owner?.appPath ?? desktopPermission?.appPath;
  const standaloneHelperOwned = isStandaloneCuaHelperOwned(
    availableStatus,
    desktopOwnerPath,
  );
  const useHostDesktopBooleans =
    !standaloneHelperOwned && Boolean(desktopPermission?.inAppBundle);

  const accState = resolveEffectiveMacPermissionState(
    useHostDesktopBooleans ? desktopPermission?.accessibility : undefined,
    availableStatus?.accessibility,
  );
  const screenState = resolveEffectiveMacPermissionState(
    useHostDesktopBooleans ? desktopPermission?.screenRecording : undefined,
    availableStatus?.screenRecording,
  );
  const accView = statusView(accState);
  const screenView = statusView(screenState);

  const missingPermissions: CuaPermissionKind[] = [];
  if (accState === "denied" || accState === "stale") {
    missingPermissions.push("accessibility");
  }
  if (screenState === "denied" || screenState === "stale") {
    missingPermissions.push("screen_recording");
  }

  const macOsBelowCuaFloor = osSupport?.kind === "macos-below-minimum";
  const driverDirectCaptureStatus = (
    availableStatus as { directCaptureStatus?: string } | null
  )?.directCaptureStatus;
  const effectiveOwnerPath = standaloneHelperOwned
    ? (availableStatus?.grantOwner ?? desktopOwnerPath)
    : (desktopOwnerPath ?? availableStatus?.grantOwner);
  const canRevealOwner = Boolean(owner && effectiveOwnerPath);
  const notInAppBundle =
    !standaloneHelperOwned && desktopPermission?.inAppBundle === false;

  const ownerBadge = (() => {
    if (notInAppBundle) {
      return { tone: "red" as const, text: "未从 .app 启动" };
    }
    if (accState === "granted" && screenState === "granted") {
      return {
        tone: "green" as const,
        text: intl.formatMessage({ id: "cuaPermission.ready" }),
      };
    }
    if (accState === "stale" || screenState === "stale") {
      return {
        tone: "amber" as const,
        text: intl.formatMessage({ id: "cuaPermission.status.stale" }),
      };
    }
    return { tone: "amber" as const, text: "需系统授权" };
  })();

  const renderPermissionBadge = (
    kind: CuaPermissionKind,
    view: { tone: StatusDotTone; text: string },
    state: EffectivePermissionState,
  ): ReactNode => {
    const clickable = state === "denied" || state === "stale";
    const badge = (
      <SettingsBadge>
        <span className="inline-flex items-center gap-1.5">
          <StatusDot tone={view.tone} />
          {view.text}
        </span>
      </SettingsBadge>
    );
    if (!clickable) return badge;
    return (
      <button
        type="button"
        className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={view.text}
        onClick={() => onOpenPermissionSettings(kind)}
      >
        {badge}
      </button>
    );
  };

  const renderGrantButton = (
    kind: CuaPermissionKind,
    labelId: string,
  ): ReactNode => {
    if (!hasOnboarding) return null;
    const readyToClick = settled || desktopPermission !== null;
    return (
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-1 text-sky-500 hover:text-sky-600 dark:text-sky-400 dark:hover:text-sky-300"
        aria-label={intl.formatMessage({ id: labelId })}
        title={intl.formatMessage({ id: labelId })}
        disabled={!readyToClick}
        onClick={() => onOpenPermissionSettings(kind)}
      >
        <ExternalLink className="size-4" aria-hidden="true" />
        <span className="hidden sm:inline">
          {intl.formatMessage({
            id: readyToClick ? labelId : "cuaPermission.status.verifying",
          })}
        </span>
      </Button>
    );
  };

  const directCaptureBadgeText = (() => {
    if (directCaptureNote?.ok || driverDirectCaptureStatus === "ready") {
      return { tone: "green" as const, text: "实采已确认" };
    }
    if (driverDirectCaptureStatus === "consented") {
      return { tone: "green" as const, text: "系统已记录" };
    }
    if (
      directCaptureNote?.ok === false ||
      driverDirectCaptureStatus === "unavailable" ||
      driverDirectCaptureStatus === "probe_failed" ||
      driverDirectCaptureStatus === "timed_out"
    ) {
      return { tone: "red" as const, text: "实采未通过" };
    }
    return { tone: "amber" as const, text: "待验证实采" };
  })();

  return (
    <div className="space-y-4">
      {effectiveOwnerPath ? (
        <SettingsGroupCard>
          <SettingsRow
            controlLayout="wide"
            label="授权应用"
            control={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <SettingsBadge>
                  <span className="inline-flex items-center gap-1.5">
                    <StatusDot tone={ownerBadge.tone} />
                    {ownerBadge.text}
                  </span>
                </SettingsBadge>
                {missingPermissions.length > 0 && hasOnboarding ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      onGrantMissingPermissions(missingPermissions)
                    }
                  >
                    一键授权缺失项
                  </Button>
                ) : null}
                {canRevealOwner ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onRevealOwner}
                  >
                    在访达中显示
                  </Button>
                ) : null}
              </div>
            }
            detail={
              <div className="space-y-1">
                {standaloneHelperOwned ? (
                  <div className="text-ui-xs text-foreground-subtle">
                    独立后台驱动承接系统权限，授权后仅需重启驱动，无需重启
                    KenFutWork 主程序。
                  </div>
                ) : null}
                <div className="break-all text-ui-sm text-foreground-subtle">
                  {effectiveOwnerPath}
                </div>
                {notInAppBundle && desktopPermission?.reason ? (
                  <div className="text-ui-xs text-destructive">
                    {desktopPermission.reason}
                  </div>
                ) : null}
              </div>
            }
          />
        </SettingsGroupCard>
      ) : null}

      {ownerError ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {ownerError}
        </p>
      ) : null}

      {supportsLocalWindowsWorkspace ? (
        <SettingsGroupCard>
          <SettingsRow
            label={intl.formatMessage({
              id: "settings.computerUse.windows.backendLabel",
            })}
            control={
              <SettingsBadge>
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone="green" />
                  {intl.formatMessage({
                    id: "settings.computerUse.windows.ready",
                  })}
                </span>
              </SettingsBadge>
            }
          />
        </SettingsGroupCard>
      ) : null}

      {supportsLocalMacWorkspace ? (
        macOsBelowCuaFloor ? (
          <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
            <p className="font-medium">
              {intl.formatMessage(
                { id: "cuaPermission.osFloorTitle" },
                {
                  minimum: osSupport?.minimumMacOs ?? "12.0",
                  current: osSupport?.currentMacOs ?? "12 以下",
                },
              )}
            </p>
            <p>
              {intl.formatMessage({ id: "cuaPermission.osFloorDescription" })}
            </p>
          </div>
        ) : (
          <SettingsGroupCard>
            <SettingsRow
              controlLayout="wide"
              label={intl.formatMessage({
                id: "cuaPermission.perm.accessibility",
              })}
              control={
                <div className="flex items-center justify-end gap-2">
                  {renderGrantButton(
                    "accessibility",
                    "chat.cuaPermission.openAccessibility",
                  )}
                  {renderPermissionBadge("accessibility", accView, accState)}
                </div>
              }
            />
            <SettingsRow
              controlLayout="wide"
              label={intl.formatMessage({
                id: "cuaPermission.perm.screenRecording",
              })}
              control={
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {screenState === "granted" ? (
                    <>
                      <SettingsBadge>
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot tone={directCaptureBadgeText.tone} />
                          {directCaptureBadgeText.text}
                        </span>
                      </SettingsBadge>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={probingDirectCapture}
                        onClick={onProbeDirectCapture}
                      >
                        {probingDirectCapture ? "验证中…" : "验证实采权限"}
                      </Button>
                    </>
                  ) : null}
                  {renderGrantButton(
                    "screen_recording",
                    "chat.cuaPermission.openScreenRecording",
                  )}
                  {renderPermissionBadge(
                    "screen_recording",
                    screenView,
                    screenState,
                  )}
                </div>
              }
              detail={
                directCaptureNote ? (
                  <div
                    className={`text-ui-xs ${
                      directCaptureNote.ok
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-destructive"
                    }`}
                  >
                    {directCaptureNote.message}
                  </div>
                ) : undefined
              }
            />
            <SettingsRow
              controlLayout="wide"
              label="权限状态维护"
              control={
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onRefreshStatus}
                  >
                    刷新权限
                  </Button>
                  {hasPermissionService ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={restarting}
                      onClick={onManualRestart}
                    >
                      {restarting
                        ? intl.formatMessage({
                            id: "cuaPermission.modal.restarting",
                          })
                        : "重启驱动刷新权限"}
                    </Button>
                  ) : null}
                  {verifyTimedOut && !standaloneHelperOwned ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={onRelaunchApp}
                    >
                      {intl.formatMessage({
                        id: "cuaPermission.modal.relaunchAppButton",
                      })}
                    </Button>
                  ) : null}
                </div>
              }
              detail={
                verifyTimedOut && !restarting ? (
                  <div className="text-ui-xs text-foreground-subtle">
                    {standaloneHelperOwned
                      ? "请确认已在系统设置中开启独立后台驱动开关，然后点击「重启驱动刷新权限」。"
                      : intl.formatMessage({
                          id: "cuaPermission.modal.relaunchAppHint",
                        })}
                  </div>
                ) : undefined
              }
            />
          </SettingsGroupCard>
        )
      ) : null}
    </div>
  );
}
