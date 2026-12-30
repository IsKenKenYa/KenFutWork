import type { CuaPermissionStatus } from "@zcode/services";
import type { CuaOsSupport, CuaPermissionKind } from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  SettingsBadge,
  SettingsGroupCard,
  SettingsRow,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { StatusDot, type StatusDotTone } from "@zui/settings/StatusDot.js";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { LocalCuaDesktopPermissionStatus } from "../host/cuaPermissionPlatform";
import { isStandaloneCuaHelperOwned } from "../lib/cuaPermissionOnboardingRunner";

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

const PERMISSION_STATUS_VIEW: Record<
  EffectivePermissionState,
  { tone: StatusDotTone; messageId: string }
> = {
  granted: { tone: "green", messageId: "cuaPermission.status.granted" },
  stale: { tone: "amber", messageId: "cuaPermission.status.stale" },
  denied: { tone: "red", messageId: "cuaPermission.status.missing" },
  unknown: { tone: "muted", messageId: "cuaPermission.status.unknown" },
};

function PermissionStatusPill({
  tone,
  text,
}: {
  tone: StatusDotTone;
  text: string;
}) {
  return (
    <SettingsBadge>
      <span className="inline-flex items-center gap-1.5">
        <StatusDot tone={tone} />
        {text}
      </span>
    </SettingsBadge>
  );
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

  const statusView = (state: EffectivePermissionState) => ({
    tone: PERMISSION_STATUS_VIEW[state].tone,
    text: intl.formatMessage({ id: PERMISSION_STATUS_VIEW[state].messageId }),
  });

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
    const badge = <PermissionStatusPill tone={view.tone} text={view.text} />;
    if (!clickable) return badge;
    return (
      <Button
        bare
        type="button"
        className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={view.text}
        onClick={() => onOpenPermissionSettings(kind)}
      >
        {badge}
      </Button>
    );
  };

  const renderGrantButton = (
    kind: CuaPermissionKind,
    labelId: string,
    granted: boolean,
  ): ReactNode => {
    if (!hasOnboarding) return null;
    const readyToClick = settled || desktopPermission !== null;
    const labelText = intl.formatMessage({ id: labelId });
    return (
      <Button
        type="button"
        variant={granted ? "ghost" : "outline"}
        size={granted ? "icon-sm" : "sm"}
        className={
          granted
            ? "text-foreground-subtle hover:text-foreground"
            : "whitespace-nowrap"
        }
        aria-label={labelText}
        title={labelText}
        disabled={!readyToClick}
        onClick={() => onOpenPermissionSettings(kind)}
      >
        <ExternalLink className="size-3.5" aria-hidden="true" />
        {granted ? null : (
          <span>
            {intl.formatMessage({
              id: readyToClick
                ? "cuaPermission.live.confirm"
                : "cuaPermission.status.verifying",
            })}
          </span>
        )}
      </Button>
    );
  };

  const directCaptureFailed =
    directCaptureNote?.ok === false ||
    driverDirectCaptureStatus === "denied" ||
    driverDirectCaptureStatus === "unavailable" ||
    driverDirectCaptureStatus === "probe_failed" ||
    driverDirectCaptureStatus === "timed_out";

  const screenBadge = (() => {
    if (screenState !== "granted") return screenView;
    if (directCaptureNote?.ok || driverDirectCaptureStatus === "ready") {
      return { tone: "green" as const, text: "实采已确认" };
    }
    if (directCaptureFailed) {
      return { tone: "red" as const, text: "实采未通过" };
    }
    if (driverDirectCaptureStatus === "consented") {
      return { tone: "green" as const, text: "系统已记录" };
    }
    if (driverDirectCaptureStatus === "not_checked") {
      return { tone: "amber" as const, text: "待验证实采" };
    }
    return screenView;
  })();

  return (
    <div className="space-y-6">
      {effectiveOwnerPath ? (
        <div className="space-y-2.5">
          <SettingsSubheading>
            {intl.formatMessage({ id: "cuaPermission.group.owner" })}
          </SettingsSubheading>
          <SettingsGroupCard>
            <SettingsRow
              controlLayout="wide"
              label="授权应用"
              description={
                <div className="space-y-1">
                  {standaloneHelperOwned ? (
                    <div>独立后台驱动承接系统权限，授权后仅需重启驱动</div>
                  ) : null}
                  <div className="break-all font-mono text-ui-xs text-foreground-subtle/90">
                    {effectiveOwnerPath}
                  </div>
                  {notInAppBundle && desktopPermission?.reason ? (
                    <div className="text-ui-xs text-destructive">
                      {desktopPermission.reason}
                    </div>
                  ) : null}
                </div>
              }
              control={
                <>
                  <PermissionStatusPill
                    tone={ownerBadge.tone}
                    text={ownerBadge.text}
                  />
                  {missingPermissions.length > 0 && hasOnboarding ? (
                    <Button
                      type="button"
                      size="sm"
                      className="whitespace-nowrap"
                      onClick={() =>
                        onGrantMissingPermissions(missingPermissions)
                      }
                    >
                      一键授权
                    </Button>
                  ) : null}
                  {canRevealOwner ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="whitespace-nowrap"
                      onClick={onRevealOwner}
                    >
                      在访达中显示
                    </Button>
                  ) : null}
                </>
              }
            />
          </SettingsGroupCard>
        </div>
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
              <PermissionStatusPill
                tone="green"
                text={intl.formatMessage({
                  id: "settings.computerUse.windows.ready",
                })}
              />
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
          <div className="space-y-2.5">
            <SettingsSubheading>
              {intl.formatMessage({ id: "cuaPermission.group.macos" })}
            </SettingsSubheading>
            <SettingsGroupCard>
              <SettingsRow
                controlLayout="wide"
                label={intl.formatMessage({
                  id: "cuaPermission.perm.accessibility",
                })}
                description={
                  accState === "granted"
                    ? undefined
                    : "用于读取界面元素并模拟键鼠操作"
                }
                control={
                  <>
                    {renderGrantButton(
                      "accessibility",
                      "chat.cuaPermission.openAccessibility",
                      accState === "granted",
                    )}
                    {renderPermissionBadge("accessibility", accView, accState)}
                  </>
                }
              />
              <SettingsRow
                controlLayout="wide"
                label={intl.formatMessage({
                  id: "cuaPermission.perm.screenRecording",
                })}
                description={
                  screenState === "granted"
                    ? undefined
                    : "用于截取桌面与窗口画面"
                }
                control={
                  <>
                    {renderGrantButton(
                      "screen_recording",
                      "chat.cuaPermission.openScreenRecording",
                      screenState === "granted",
                    )}
                    {screenState === "granted" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="whitespace-nowrap"
                        aria-label="验证实采权限"
                        disabled={probingDirectCapture}
                        onClick={onProbeDirectCapture}
                      >
                        {probingDirectCapture ? "验证中…" : "验证实采"}
                      </Button>
                    ) : null}
                    {renderPermissionBadge(
                      "screen_recording",
                      screenBadge,
                      screenState,
                    )}
                  </>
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
                label={intl.formatMessage({ id: "cuaPermission.syncLabel" })}
                control={
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="whitespace-nowrap"
                      onClick={onRefreshStatus}
                    >
                      {intl.formatMessage({ id: "cuaPermission.syncRefresh" })}
                    </Button>
                    {hasPermissionService ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="whitespace-nowrap"
                        disabled={restarting}
                        onClick={onManualRestart}
                      >
                        {restarting
                          ? intl.formatMessage({
                              id: "cuaPermission.modal.restarting",
                            })
                          : intl.formatMessage({
                              id: "cuaPermission.syncRestart",
                            })}
                      </Button>
                    ) : null}
                    {verifyTimedOut && !standaloneHelperOwned ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="whitespace-nowrap"
                        onClick={onRelaunchApp}
                      >
                        {intl.formatMessage({
                          id: "cuaPermission.modal.relaunchAppButton",
                        })}
                      </Button>
                    ) : null}
                  </>
                }
                detail={
                  verifyTimedOut && !restarting ? (
                    <div className="text-ui-xs text-foreground-subtle">
                      {standaloneHelperOwned
                        ? "未生效？确认系统设置中已开启独立后台驱动开关，然后点击「重启驱动」。"
                        : intl.formatMessage({
                            id: "cuaPermission.modal.relaunchAppHint",
                          })}
                    </div>
                  ) : undefined
                }
              />
            </SettingsGroupCard>
          </div>
        )
      ) : null}
    </div>
  );
}
