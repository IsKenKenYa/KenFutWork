import {
  type CuaPermissionRestartOptions,
  type ICuaPermissionService,
  isCuaPermissionStatusAvailable,
} from "@zcode/services";
import type {
  CuaOsSupport,
  CuaPermissionKind,
  IPlatformService,
} from "@zcode/shared";
import { DesktopCommandIds } from "@zcode/shared";
import { toast } from "@zui/components/ui/toast.js";
import { useCuaPermissionStatus } from "@zui/hooks/useCuaPermissionStatus.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  type CuaPermissionReturnRecoveryClaim,
  captureCuaPermissionReturnRecovery,
  claimCuaPermissionReturnRecovery,
  completeCuaPermissionReturnRecovery,
  createCuaPermissionReturnRecoveryState,
  isCuaPermissionReturnRecoveryCurrent,
  markCuaPermissionOnboardingOpened,
} from "@zui/lib/cuaPermissionAction.js";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type LocalCuaDesktopPermissionStatus,
  localCuaDesktopInvoke,
  nativeCuaFocusSubscription,
  readLocalCuaDesktopPermissionStatus,
} from "../host/cuaPermissionPlatform.js";
import {
  executeCuaHelperRestartWithVerify,
  executeDirectCaptureProbe,
  isStandaloneCuaHelperOwned,
  runCuaPermissionOnboardingStep,
} from "../lib/cuaPermissionOnboardingRunner.js";

export function useCuaPermissionController({
  supportsLocalMacWorkspace,
  path,
  workspaceIdentity,
  platform,
  cuaPermissionService,
}: {
  supportsLocalMacWorkspace: boolean;
  path: string | null;
  workspaceIdentity?: string | undefined;
  platform: IPlatformService;
  cuaPermissionService?: ICuaPermissionService | undefined;
}) {
  const { intl } = useZCodeIntl();
  const { status, settled, refresh } = useCuaPermissionStatus(
    path ?? null,
    workspaceIdentity,
  );
  const availableStatus =
    status && isCuaPermissionStatusAvailable(status) ? status : null;

  const mountedRef = useRef(true);
  const [owner, setOwner] = useState<{
    appPath: string;
    displayName: string;
  }>();
  const [desktopPermission, setDesktopPermission] =
    useState<LocalCuaDesktopPermissionStatus | null>(null);
  const [ownerError, setOwnerError] = useState("");
  const [osSupport, setOsSupport] = useState<CuaOsSupport | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [verifyTimedOut, setVerifyTimedOut] = useState(false);
  const [probingDirectCapture, setProbingDirectCapture] = useState(false);
  const [directCaptureNote, setDirectCaptureNote] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const restartPromiseRef = useRef<Promise<boolean> | null>(null);
  const pendingGrantSessionIdRef = useRef<string | undefined>(undefined);
  const recoveryIdentity = workspaceIdentity?.trim() || path || "<none>";
  const returnRecoveryRef = useRef(
    createCuaPermissionReturnRecoveryState(recoveryIdentity),
  );
  const helperContextKey = [path ?? "", workspaceIdentity?.trim() ?? ""].join(
    "\u0000",
  );
  const helperContextKeyRef = useRef(helperContextKey);
  helperContextKeyRef.current = helperContextKey;
  const activeOnboardingOperationIdRef = useRef<string | null>(null);
  const permissionStatusCheckTokenRef = useRef<symbol | null>(null);
  const platformRef = useRef(platform);
  platformRef.current = platform;

  const refreshDesktopPermission = useCallback(() => {
    void readLocalCuaDesktopPermissionStatus().then((next) => {
      if (next && mountedRef.current) setDesktopPermission(next);
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    returnRecoveryRef.current =
      createCuaPermissionReturnRecoveryState(recoveryIdentity);
    pendingGrantSessionIdRef.current = undefined;
    return () => {
      permissionStatusCheckTokenRef.current = null;
      const operationId = activeOnboardingOperationIdRef.current;
      activeOnboardingOperationIdRef.current = null;
      if (operationId) {
        platformRef.current.cancelCuaPermissionOnboarding?.(operationId);
      }
    };
  }, [recoveryIdentity]);

  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    const onWindowFocus = () => {
      if (!disposed) refreshDesktopPermission();
    };
    window.addEventListener("focus", onWindowFocus);
    const subscribe = nativeCuaFocusSubscription();
    if (subscribe) {
      void subscribe((focused) => {
        if (focused && !disposed) window.dispatchEvent(new Event("focus"));
      })
        .then((unlisten) => {
          if (disposed) unlisten();
          else release = unlisten;
        })
        .catch((error) => {
          if (!disposed) setOwnerError(String(error));
        });
    }
    return () => {
      disposed = true;
      window.removeEventListener("focus", onWindowFocus);
      release?.();
    };
  }, [refreshDesktopPermission]);

  useEffect(() => {
    let disposed = false;
    const invoke = localCuaDesktopInvoke();
    if (invoke) {
      void invoke("cua_permission_owner")
        .then((value) => {
          if (!disposed) {
            setOwner(value as { appPath: string; displayName: string });
          }
        })
        .catch((error) => {
          if (!disposed) setOwnerError(String(error));
        });
      void readLocalCuaDesktopPermissionStatus().then((next) => {
        if (!disposed && next) setDesktopPermission(next);
      });
    }
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (
      !supportsLocalMacWorkspace ||
      typeof platform.executeDesktopCommand !== "function"
    ) {
      return;
    }
    let cancelled = false;
    void platform
      .executeDesktopCommand(DesktopCommandIds.GetCuaOsSupport)
      .then((result) => {
        if (!cancelled) setOsSupport(result as CuaOsSupport);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [supportsLocalMacWorkspace, platform]);

  useEffect(() => {
    if (availableStatus?.accessibility === "granted") setVerifyTimedOut(false);
  }, [availableStatus?.accessibility]);

  const onRestart = useCallback(
    (
      targetPath = path,
      targetWorkspaceIdentity = workspaceIdentity,
      restartOptions?: CuaPermissionRestartOptions,
    ): Promise<boolean> => {
      if (!targetPath || !cuaPermissionService) return Promise.resolve(false);
      if (restartPromiseRef.current) return restartPromiseRef.current;
      const targetContextKey = [
        targetPath,
        targetWorkspaceIdentity?.trim() ?? "",
      ].join("\u0000");
      if (helperContextKeyRef.current === targetContextKey) {
        setVerifyTimedOut(false);
      }
      setRestarting(true);
      const operation = (async (): Promise<boolean> => {
        let queuedActiveProbe = false;
        try {
          const outcome = await executeCuaHelperRestartWithVerify({
            cuaPermissionService,
            targetPath,
            targetWorkspaceIdentity,
            restartOptions,
          });
          if (!outcome.ok) {
            if (mountedRef.current) {
              toast(
                intl.formatMessage(
                  { id: "cuaPermission.modal.restartFailed" },
                  { error: outcome.reason ?? "unknown error" },
                ),
              );
            }
            return false;
          }
          if (
            mountedRef.current &&
            helperContextKeyRef.current === targetContextKey
          ) {
            setVerifyTimedOut(Boolean(outcome.stillStale));
            refresh({ includeFunctionalProbes: true });
            queuedActiveProbe = true;
          }
          return true;
        } catch (error) {
          if (mountedRef.current) {
            toast(
              intl.formatMessage(
                { id: "cuaPermission.modal.restartFailed" },
                {
                  error: error instanceof Error ? error.message : String(error),
                },
              ),
            );
          }
          return false;
        } finally {
          restartPromiseRef.current = null;
          if (mountedRef.current) {
            setRestarting(false);
            if (!queuedActiveProbe) refresh();
          }
        }
      })();
      restartPromiseRef.current = operation;
      return operation;
    },
    [path, workspaceIdentity, cuaPermissionService, refresh, intl],
  );

  const applyPendingGrant = useCallback(
    async (
      expectedClaim?: CuaPermissionReturnRecoveryClaim,
      target?: { workspacePath: string; workspaceIdentity?: string },
      onboardingSessionId?: string,
    ): Promise<boolean> => {
      const claim =
        expectedClaim ??
        captureCuaPermissionReturnRecovery(returnRecoveryRef.current);
      if (!claim || !isCuaPermissionReturnRecoveryCurrent(claim.state, claim)) {
        return false;
      }
      const existing = restartPromiseRef.current;
      if (existing) await existing;
      if (!isCuaPermissionReturnRecoveryCurrent(claim.state, claim)) {
        return false;
      }
      const sessionId = onboardingSessionId ?? pendingGrantSessionIdRef.current;
      const ok = await onRestart(
        target?.workspacePath,
        target?.workspaceIdentity,
        {
          reason: "permission_granted",
          ...(sessionId ? { onboardingSessionId: sessionId } : {}),
        },
      );
      completeCuaPermissionReturnRecovery(claim, ok);
      return ok;
    },
    [onRestart],
  );

  const openPermissionSettings = useCallback(
    async (
      requested: CuaPermissionKind | CuaPermissionKind[],
    ): Promise<void> => {
      if (
        typeof platform.openCuaPermissionOnboarding !== "function" ||
        activeOnboardingOperationIdRef.current ||
        permissionStatusCheckTokenRef.current
      ) {
        return;
      }
      const requestedList = Array.isArray(requested) ? requested : [requested];
      if (requestedList.length === 0) return;
      const checkToken = Symbol("cua-permission-status-check");
      permissionStatusCheckTokenRef.current = checkToken;
      const operationContextKey = helperContextKey;
      let operationId: string | null = null;
      const recoveryState = returnRecoveryRef.current;
      const recoveryTarget = path
        ? {
            workspacePath: path,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
          }
        : null;
      try {
        const isPrecheckCancelled = () =>
          !mountedRef.current ||
          permissionStatusCheckTokenRef.current !== checkToken ||
          helperContextKeyRef.current !== operationContextKey ||
          returnRecoveryRef.current !== recoveryState;
        const outcome = await runCuaPermissionOnboardingStep({
          requestedList,
          path,
          workspaceIdentity,
          platform,
          cuaPermissionService,
          desktopPermission,
          isPrecheckCancelled,
          onOperationStarted: (id) => {
            operationId = id;
            activeOnboardingOperationIdRef.current = id;
          },
          isOperationCurrent: (id) =>
            mountedRef.current &&
            activeOnboardingOperationIdRef.current === id &&
            helperContextKeyRef.current === operationContextKey,
        });
        if (outcome.kind === "blocked") {
          setOwnerError(outcome.reason);
          return;
        }
        if (outcome.kind === "cancelled") return;
        refreshDesktopPermission();
        if (
          outcome.kind === "already_satisfied" ||
          outcome.kind === "unavailable"
        ) {
          toast(
            intl.formatMessage({
              id:
                outcome.kind === "already_satisfied"
                  ? "cuaPermission.grantAlreadySatisfied"
                  : "cuaPermission.modal.unavailable",
            }),
          );
          refresh();
          return;
        }
        if (outcome.kind === "restart_pending") {
          markCuaPermissionOnboardingOpened(recoveryState);
          pendingGrantSessionIdRef.current = outcome.sessionId;
          const claim = claimCuaPermissionReturnRecovery(recoveryState);
          if (claim && recoveryTarget && cuaPermissionService) {
            void applyPendingGrant(claim, recoveryTarget, outcome.sessionId);
          } else {
            refresh();
          }
          return;
        }
        if (outcome.kind === "returned") {
          refresh();
          return;
        }
        if (outcome.kind === "failed" && mountedRef.current) {
          toast(
            outcome.duringOpen
              ? intl.formatMessage(
                  { id: "chat.cuaPermission.openFailed" },
                  { error: outcome.error },
                )
              : intl.formatMessage({ id: "cuaPermission.modal.unavailable" }),
          );
        }
      } finally {
        if (permissionStatusCheckTokenRef.current === checkToken) {
          permissionStatusCheckTokenRef.current = null;
        }
        if (
          operationId &&
          activeOnboardingOperationIdRef.current === operationId
        ) {
          activeOnboardingOperationIdRef.current = null;
        }
      }
    },
    [
      platform,
      path,
      cuaPermissionService,
      desktopPermission,
      workspaceIdentity,
      intl,
      applyPendingGrant,
      refresh,
      refreshDesktopPermission,
      helperContextKey,
    ],
  );

  const onManualRestart = useCallback((): void => {
    void (returnRecoveryRef.current.pending
      ? applyPendingGrant()
      : onRestart());
  }, [applyPendingGrant, onRestart]);

  const onRelaunchApp = useCallback(async () => {
    if (typeof platform.executeDesktopCommand !== "function") return;
    await platform.executeDesktopCommand(DesktopCommandIds.RelaunchApp);
  }, [platform]);

  const onRevealOwner = useCallback(() => {
    const desktopOwner = owner?.appPath ?? desktopPermission?.appPath;
    const standaloneHelper = isStandaloneCuaHelperOwned(
      availableStatus,
      desktopOwner,
    );
    const revealTarget = standaloneHelper
      ? (availableStatus?.grantOwner ?? desktopOwner)
      : (desktopOwner ?? availableStatus?.grantOwner);
    if (!revealTarget) return;
    void localCuaDesktopInvoke()?.("reveal_path", {
      path: revealTarget,
    }).catch((error) => setOwnerError(String(error)));
  }, [availableStatus, owner, desktopPermission]);

  const handleProbeDirectCapture = useCallback(async () => {
    if (probingDirectCapture) return;
    setProbingDirectCapture(true);
    setDirectCaptureNote(null);
    const standaloneHelperOwned = isStandaloneCuaHelperOwned(
      availableStatus,
      owner?.appPath ?? desktopPermission?.appPath,
    );
    try {
      const note = await executeDirectCaptureProbe({
        cuaPermissionService,
        standaloneHelperOwned,
        onRefreshDesktopPermission: refreshDesktopPermission,
        onRefreshStatus: refresh,
      });
      if (mountedRef.current) setDirectCaptureNote(note);
    } catch (error) {
      if (mountedRef.current) {
        setDirectCaptureNote({
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (mountedRef.current) setProbingDirectCapture(false);
    }
  }, [
    probingDirectCapture,
    availableStatus,
    owner,
    desktopPermission,
    cuaPermissionService,
    refresh,
    refreshDesktopPermission,
  ]);

  return {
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
    refresh,
    refreshDesktopPermission,
    openPermissionSettings,
    onManualRestart,
    onRelaunchApp,
    onRevealOwner,
    handleProbeDirectCapture,
  };
}
