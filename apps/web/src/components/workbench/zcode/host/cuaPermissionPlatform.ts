import type {
  CuaAccessibilitySettingsResult,
  CuaPermissionKind,
  OpenCuaPermissionOnboardingOptions,
} from "@zcode/shared";

type DesktopInvoke = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

export function localCuaDesktopInvoke() {
  try {
    const parent = window.parent as Window & {
      __TAURI__?: { core?: { invoke?: DesktopInvoke } };
      __TAURI_INTERNALS__?: { invoke?: DesktopInvoke };
    };
    return (
      parent.__TAURI__?.core?.invoke ??
      parent.__TAURI_INTERNALS__?.invoke ??
      null
    );
  } catch {
    return null;
  }
}

type FocusSubscription = (
  listener: (focused: boolean) => void,
) => Promise<() => void>;

export function nativeCuaFocusSubscription(): FocusSubscription | null {
  try {
    const parent = window.parent as Window & {
      __TAURI__?: {
        window?: {
          getCurrentWindow(): {
            onFocusChanged(
              handler: (event: { payload: boolean }) => void,
            ): Promise<() => void>;
          };
        };
      };
    };
    const native = parent.__TAURI__?.window?.getCurrentWindow();
    return native
      ? (listener) => native.onFocusChanged((event) => listener(event.payload))
      : null;
  } catch {
    return null;
  }
}

/** 先安装原生焦点监听再打开设置；iframe的DOM焦点不能代表应用级返回。 */
export async function prepareCuaSettingsReturn(
  target: Window,
  signal: AbortSignal,
  subscribe?: FocusSubscription | null,
) {
  let left = false,
    settled = false;
  let unsubscribe: (() => void) | undefined;
  let resolveReturn: () => void, rejectReturn: (reason: unknown) => void;
  const returned = new Promise<void>((resolve, reject) => {
    resolveReturn = resolve;
    rejectReturn = reject;
  });
  // 注册期取消也由调用方消费，不能产生未处理拒绝。
  void returned.catch(() => {});
  const cleanup = () => {
    settled = true;
    target.removeEventListener("blur", blur);
    target.removeEventListener("focus", focus);
    signal.removeEventListener("abort", cancel);
    unsubscribe?.();
  };
  const update = (focused: boolean) => {
    if (settled) return;
    if (!focused) left = true;
    else if (left) {
      cleanup();
      resolveReturn();
    }
  };
  const blur = () => update(false),
    focus = () => update(true);
  const cancel = () => {
    cleanup();
    rejectReturn(signal.reason);
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    if (settled) return { returned };
    if (subscribe) {
      unsubscribe = await subscribe(update);
      if (settled) unsubscribe();
    } else {
      target.addEventListener("blur", blur);
      target.addEventListener("focus", focus);
    }
  } catch (error) {
    cleanup();
    throw error;
  }
  return { returned };
}

export interface LocalCuaDesktopPermissionStatus {
  inAppBundle: boolean;
  appPath: string;
  displayName: string;
  bundleId: string;
  accessibility: boolean;
  screenRecording: boolean;
  reason?: string | null;
}

export interface LocalCuaScreenCaptureProbeResult {
  screenRecording: boolean;
  capturable: boolean;
  message: string;
}

export async function readLocalCuaDesktopPermissionStatus(): Promise<LocalCuaDesktopPermissionStatus | null> {
  const invoke = localCuaDesktopInvoke();
  if (!invoke) return null;
  try {
    return (await invoke(
      "cua_permission_status",
    )) as LocalCuaDesktopPermissionStatus;
  } catch {
    return null;
  }
}

export async function probeLocalCuaScreenCapture(): Promise<LocalCuaScreenCaptureProbeResult | null> {
  const invoke = localCuaDesktopInvoke();
  if (!invoke) return null;
  return (await invoke(
    "probe_cua_screen_capture",
  )) as LocalCuaScreenCaptureProbeResult;
}

export interface CuaDriverPermissionRequestResult {
  requested: boolean;
  hostManaged?: boolean;
  accessibility?: "granted" | "stale" | "denied" | "unknown";
  screenRecording?: "granted" | "stale" | "denied" | "unknown";
  grantOwner?: string | null;
  grantOwnerDisplayName?: string | null;
  driverSource?: { attribution?: string; [key: string]: unknown };
  reason?: string;
}

export interface CreateCuaPermissionOnboardingOptions {
  requestDriverPermission?: (
    kind: CuaPermissionKind,
  ) => Promise<CuaDriverPermissionRequestResult | undefined>;
}

export function createCuaPermissionOnboarding(
  invoke: NonNullable<ReturnType<typeof localCuaDesktopInvoke>>,
  onboardingOptions?: CreateCuaPermissionOnboardingOptions,
) {
  const operations = new Map<string, AbortController>();
  return {
    async openCuaPermissionOnboarding(
      options: OpenCuaPermissionOnboardingOptions = {},
    ): Promise<CuaAccessibilitySettingsResult> {
      const id = options.operationId ?? crypto.randomUUID();
      const controller = new AbortController();
      operations.get(id)?.abort();
      operations.set(id, controller);
      const required: CuaPermissionKind[] = options.requiredPermissions ?? [
        options.initialPermission ?? "accessibility",
      ];
      try {
        for (const permission of required) {
          controller.signal.throwIfAborted();
          let granted = false;
          if (onboardingOptions?.requestDriverPermission) {
            const driverRequest =
              await onboardingOptions.requestDriverPermission(permission);
            if (!driverRequest?.requested) {
              throw new Error(
                driverRequest?.reason ??
                  "电脑控制后台驱动未就绪，无法发起系统权限授权。",
              );
            }
            if (driverRequest.hostManaged === false) {
              // 独立 Helper .app 守护进程已自行触发原生授权弹窗，不再污染主应用的系统设置列表。
              granted =
                permission === "accessibility"
                  ? driverRequest.accessibility === "granted"
                  : driverRequest.screenRecording === "granted";
            } else if (driverRequest.hostManaged === true) {
              if (permission === "accessibility") {
                granted = Boolean(
                  await invoke("request_cua_accessibility_access").catch(
                    () => false,
                  ),
                );
              } else if (permission === "screen_recording") {
                granted = Boolean(
                  await invoke("request_cua_screen_recording_access").catch(
                    () => false,
                  ),
                );
              }
            } else {
              throw new Error(
                driverRequest.reason ??
                  "无法确认电脑控制权限归属，已中止宿主弹窗。",
              );
            }
          } else if (permission === "accessibility") {
            granted = Boolean(
              await invoke("request_cua_accessibility_access").catch(
                () => false,
              ),
            );
          } else if (permission === "screen_recording") {
            granted = Boolean(
              await invoke("request_cua_screen_recording_access").catch(
                () => false,
              ),
            );
          }
          // OS 已直接信任或用户在原生弹窗中当场批准时无需强开系统设置并挂等切回。
          if (granted) continue;
          const { returned } = await prepareCuaSettingsReturn(
            window,
            controller.signal,
            nativeCuaFocusSubscription(),
          );
          await Promise.all([
            returned,
            invoke("open_cua_permission_settings", { permission }).catch(
              (error) => {
                controller.abort(error);
                throw error;
              },
            ),
          ]);
        }
        // Standalone Helper .app 与嵌入式守护均缓存进程级 TCC 状态，返回后重启驱动进程即可生效。
        return {
          success: true,
          sessionId: id,
          returnedFromSettings: true,
          restartHelperAfterReturn: true,
        };
      } catch (error) {
        return controller.signal.aborted &&
          controller.signal.reason?.name === "AbortError"
          ? { success: false, canceled: true }
          : {
              success: false,
              error: error instanceof Error ? error.message : String(error),
            };
      } finally {
        if (operations.get(id) === controller) operations.delete(id);
      }
    },
    cancelCuaPermissionOnboarding(id: string) {
      operations
        .get(id)
        ?.abort(new DOMException("权限引导已取消", "AbortError"));
    },
  };
}
