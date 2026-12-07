import {
  type CuaPermissionRestartOptions,
  type CuaPermissionStatus,
  type ICuaPermissionService,
  isCuaPermissionStatusAvailable,
} from "@zcode/services";
import type { CuaPermissionKind, IPlatformService } from "@zcode/shared";
import { shouldRestartHelperAfterCuaPermissionReturn } from "@zui/lib/cuaPermissionAction.js";
import { createCuaPermissionOnboardingOperationId } from "@zui/lib/cuaPermissionOnboardingOperation.js";
import { requiredCuaPermissionsForFreshStatus } from "@zui/settings/cuaPermissionPreparation.js";
import { waitForAccessibilityNotStale } from "@zui/settings/cuaPermissionRestartVerify.js";
import {
  type LocalCuaDesktopPermissionStatus,
  probeLocalCuaScreenCapture,
  readLocalCuaDesktopPermissionStatus,
} from "../host/cuaPermissionPlatform.js";
import { probeCuaDriverDirectCapture } from "../settings/cuaDriverConfig.js";

/** 判定当前权限是否由独立 Helper `.app`（而非宿主桌面壳）独立持有。 */
export function isStandaloneCuaHelperOwned(
  status:
    | Pick<CuaPermissionStatus, "driverSource" | "grantOwner">
    | null
    | undefined,
  desktopOwnerPath?: string | undefined,
): boolean {
  if (!status) return false;
  const attribution = status.driverSource?.attribution;
  if (attribution === "driver-daemon") return true;
  if (attribution === "host") return false;
  return Boolean(
    status.grantOwner &&
      desktopOwnerPath &&
      status.grantOwner !== desktopOwnerPath,
  );
}

export interface CuaPermissionResolutionResult {
  cancelled: boolean;
  blockedReason?: string;
  requiredToRequest: CuaPermissionKind[];
  alreadyGrantedCount: number;
}

export async function resolveCuaPermissionsToRequest(params: {
  requestedList: CuaPermissionKind[];
  path: string | null;
  workspaceIdentity?: string | undefined;
  cuaPermissionService?: ICuaPermissionService | undefined;
  desktopPermission: LocalCuaDesktopPermissionStatus | null;
  isCancelled: () => boolean;
}): Promise<CuaPermissionResolutionResult> {
  const {
    requestedList,
    path,
    workspaceIdentity,
    cuaPermissionService,
    desktopPermission,
    isCancelled,
  } = params;
  let requiredToRequest: CuaPermissionKind[] = [];
  let alreadyGrantedCount = 0;

  if (path && cuaPermissionService) {
    let currentStatus = await cuaPermissionService
      .getStatus(path, workspaceIdentity, { includeFunctionalProbes: false })
      .catch(() => undefined);
    for (
      let attempt = 0;
      attempt < 2 && !isCuaPermissionStatusAvailable(currentStatus);
      attempt += 1
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      if (isCancelled()) {
        return {
          cancelled: true,
          requiredToRequest: [],
          alreadyGrantedCount: 0,
        };
      }
      currentStatus = await cuaPermissionService
        .getStatus(path, workspaceIdentity, { includeFunctionalProbes: false })
        .catch(() => undefined);
    }
    if (isCuaPermissionStatusAvailable(currentStatus)) {
      const actionable = requiredCuaPermissionsForFreshStatus(currentStatus);
      requiredToRequest = requestedList.filter((kind) =>
        actionable.includes(kind),
      );
      alreadyGrantedCount = requestedList.length - requiredToRequest.length;
    }
  }

  if (requiredToRequest.length === 0 && alreadyGrantedCount === 0) {
    const desktopSnapshot =
      (await readLocalCuaDesktopPermissionStatus()) ?? desktopPermission;
    if (desktopSnapshot?.inAppBundle === false) {
      return {
        cancelled: false,
        blockedReason:
          desktopSnapshot.reason ?? "请通过 KenFutWork.app 启动桌面应用。",
        requiredToRequest: [],
        alreadyGrantedCount: 0,
      };
    }
    if (desktopSnapshot) {
      requiredToRequest = requestedList.filter((kind) =>
        kind === "accessibility"
          ? !desktopSnapshot.accessibility
          : !desktopSnapshot.screenRecording,
      );
      alreadyGrantedCount = requestedList.length - requiredToRequest.length;
    } else {
      requiredToRequest = requestedList;
    }
  }

  return {
    cancelled: isCancelled(),
    requiredToRequest,
    alreadyGrantedCount,
  };
}

export type CuaOnboardingStepOutcome =
  | { kind: "cancelled" }
  | { kind: "blocked"; reason: string }
  | { kind: "already_satisfied" }
  | { kind: "unavailable" }
  | { kind: "restart_pending"; sessionId?: string }
  | { kind: "returned" }
  | { kind: "failed"; error: string; duringOpen: boolean };

export async function runCuaPermissionOnboardingStep(params: {
  requestedList: CuaPermissionKind[];
  path: string | null;
  workspaceIdentity?: string | undefined;
  platform: IPlatformService;
  cuaPermissionService?: ICuaPermissionService | undefined;
  desktopPermission: LocalCuaDesktopPermissionStatus | null;
  isPrecheckCancelled: () => boolean;
  onOperationStarted: (operationId: string) => void;
  isOperationCurrent: (operationId: string) => boolean;
}): Promise<CuaOnboardingStepOutcome> {
  let activeOperationId: string | null = null;
  try {
    const resolved = await resolveCuaPermissionsToRequest({
      requestedList: params.requestedList,
      path: params.path,
      workspaceIdentity: params.workspaceIdentity,
      cuaPermissionService: params.cuaPermissionService,
      desktopPermission: params.desktopPermission,
      isCancelled: params.isPrecheckCancelled,
    });
    if (resolved.blockedReason) {
      return { kind: "blocked", reason: resolved.blockedReason };
    }
    if (resolved.cancelled) return { kind: "cancelled" };
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (params.isPrecheckCancelled()) return { kind: "cancelled" };
    const firstPermission = resolved.requiredToRequest[0];
    if (!firstPermission) {
      return resolved.alreadyGrantedCount > 0
        ? { kind: "already_satisfied" }
        : { kind: "unavailable" };
    }
    if (typeof params.platform.openCuaPermissionOnboarding !== "function") {
      return { kind: "unavailable" };
    }
    activeOperationId = createCuaPermissionOnboardingOperationId();
    params.onOperationStarted(activeOperationId);
    const result = await params.platform.openCuaPermissionOnboarding({
      initialPermission: firstPermission,
      operationId: activeOperationId,
      requiredPermissions: resolved.requiredToRequest,
    });
    if (!params.isOperationCurrent(activeOperationId)) {
      return { kind: "cancelled" };
    }
    if (shouldRestartHelperAfterCuaPermissionReturn(result)) {
      return {
        kind: "restart_pending",
        ...(result?.sessionId ? { sessionId: result.sessionId } : {}),
      };
    }
    if (result?.success === false && !result.canceled) {
      return {
        kind: "failed",
        error: result.error ?? "unknown error",
        duringOpen: true,
      };
    }
    return {
      kind:
        result?.success && result.returnedFromSettings
          ? "returned"
          : "cancelled",
    };
  } catch (error) {
    return {
      kind: "failed",
      error: error instanceof Error ? error.message : String(error),
      duringOpen: activeOperationId !== null,
    };
  }
}

export async function executeDirectCaptureProbe(params: {
  cuaPermissionService?: ICuaPermissionService | undefined;
  standaloneHelperOwned?: boolean | undefined;
  onRefreshDesktopPermission: () => void;
  onRefreshStatus: (opts: { includeFunctionalProbes: boolean }) => void;
}): Promise<{ ok: boolean; message: string }> {
  let driverProbe: Awaited<
    ReturnType<typeof probeCuaDriverDirectCapture>
  > | null = null;
  if (params.cuaPermissionService) {
    try {
      driverProbe = await probeCuaDriverDirectCapture(
        params.cuaPermissionService,
      );
    } catch (error) {
      driverProbe = {
        ok: false,
        capturable: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const attribution =
    driverProbe?.status && "driverSource" in driverProbe.status
      ? driverProbe.status.driverSource?.attribution
      : undefined;
  const shouldProbeDesktopHost =
    !params.cuaPermissionService ||
    (!params.standaloneHelperOwned &&
      driverProbe?.ok === true &&
      (attribution === "host" ||
        (attribution === undefined &&
          !isStandaloneCuaHelperOwned(
            isCuaPermissionStatusAvailable(driverProbe.status)
              ? driverProbe.status
              : null,
          ))));
  const desktopProbe = shouldProbeDesktopHost
    ? await probeLocalCuaScreenCapture().catch(() => null)
    : null;
  params.onRefreshDesktopPermission();
  params.onRefreshStatus({ includeFunctionalProbes: true });
  return resolveDirectCaptureProbeNote({ desktopProbe, driverProbe });
}

export async function executeCuaHelperRestartWithVerify(params: {
  cuaPermissionService: ICuaPermissionService;
  targetPath: string;
  targetWorkspaceIdentity?: string | undefined;
  restartOptions?: CuaPermissionRestartOptions | undefined;
}): Promise<{
  ok: boolean;
  reason?: string | undefined;
  stillStale?: boolean;
}> {
  const result = await params.cuaPermissionService.restartHelper(
    params.targetPath,
    params.targetWorkspaceIdentity,
    params.restartOptions,
  );
  if (!result.ok) {
    return { ok: false, reason: result.reason ?? "unknown error" };
  }
  const stillStale = await waitForAccessibilityNotStale(() =>
    params.cuaPermissionService.getStatus(
      params.targetPath,
      params.targetWorkspaceIdentity,
    ),
  );
  return { ok: true, stillStale };
}

export function resolveDirectCaptureProbeNote(params: {
  desktopProbe: {
    screenRecording: boolean;
    capturable: boolean;
    message: string;
  } | null;
  driverProbe: {
    ok: boolean;
    capturable?: boolean;
    reason?: string;
  } | null;
}): { ok: boolean; message: string } {
  const { desktopProbe, driverProbe } = params;
  if (desktopProbe && !desktopProbe.capturable) {
    const driverSuffix =
      driverProbe?.capturable === false && driverProbe.reason
        ? `（驱动：${driverProbe.reason}）`
        : "";
    return { ok: false, message: `${desktopProbe.message}${driverSuffix}` };
  }
  if (driverProbe?.capturable) {
    return {
      ok: true,
      message: desktopProbe?.capturable
        ? "宿主应用与 cua-driver 实采权限均已验证通过。"
        : "cua-driver 实采权限验证通过。",
    };
  }
  if (driverProbe && !driverProbe.capturable) {
    const detail = driverProbe.reason
      ? `：${driverProbe.reason}`
      : "，请授权或重启应用后重试。";
    return {
      ok: false,
      message: desktopProbe?.capturable
        ? `宿主应用可采屏，但 cua-driver 实采未通过${detail}`
        : `cua-driver 实采权限未通过${detail}`,
    };
  }
  if (desktopProbe?.capturable) {
    return {
      ok: false,
      message: "宿主应用可采屏，但尚未连接 cua-driver 确认驱动实采能力。",
    };
  }
  return {
    ok: false,
    message: "未能在系统设置确认直接采屏权限，请授权或重启应用后重试。",
  };
}
