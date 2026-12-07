import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import type { CuaDriverManager } from "./cua-driver-manager.js";
import {
  asRecord,
  extractTextBlocks,
  mapActionResult,
  mapDriverApps,
  mapDriverWindows,
  mapPermissionStatus,
} from "./cua-driver-mapper.js";
import {
  createDriverSessionState,
  mapKeyName,
  sessionOf,
} from "./cua-driver-session.js";
import type {
  ComputerUseExecutor,
  CuAccessStatus,
  CuActionResult,
  CuDeliveryMode,
  CuDisplay,
  CuInputAction,
  CuObservation,
  CuRaster,
} from "./executor.js";

export interface CuaDriverExecutorOptions {
  manager: CuaDriverManager;
  ownsManager?: boolean | undefined;
}

export function createCuaDriverExecutor(
  options: CuaDriverExecutorOptions,
): ComputerUseExecutor {
  const { manager, ownsManager = false } = options;
  const state = createDriverSessionState(manager);

  return {
    id: "cua-driver",
    available: true,

    async listApps(context) {
      return mapDriverApps(await state.callDriver("list_apps", {}, context));
    },

    async listWindows(appRef, context) {
      const query: Record<string, unknown> = {};
      if (typeof appRef.pid === "number") query.pid = appRef.pid;
      else if (appRef.bundleId) query.app = appRef.bundleId;
      else if (appRef.name) query.app = appRef.name;
      return mapDriverWindows(
        await state.callDriver("list_windows", query, context),
      );
    },

    async observe(appRef, context): Promise<CuObservation> {
      return state.observeWindow(appRef, context);
    },

    async capture(appRef, context): Promise<CuRaster> {
      return state.captureTarget(appRef, context);
    },

    async click(appRef, target, context) {
      return this.perform!(
        appRef,
        {
          kind: "click",
          target,
          button: "left",
          count: 1,
          deliveryMode: context?.deliveryMode,
          fromZoom: context?.fromZoom,
        },
        context ?? { signal: new AbortController().signal },
      );
    },

    async typeText(appRef, text, target, context) {
      const session = sessionOf(context);
      const desktop = Boolean(appRef.displayId);
      const resolved = desktop
        ? undefined
        : await state.resolveApp(appRef, context);
      const raw = await state.callDriver(
        "type_text",
        {
          text,
          delivery_mode: context?.deliveryMode ?? "background",
          ...state.buildTargetArgs(
            session,
            resolved?.pid,
            resolved?.windowId,
            target,
            context,
            desktop,
          ),
        },
        context,
      );
      return mapActionResult("type_text", raw);
    },

    async perform(
      appRef,
      action: CuInputAction,
      context,
    ): Promise<CuActionResult> {
      const session = sessionOf(context);
      const desktop = Boolean(appRef.displayId);
      const resolved = desktop
        ? undefined
        : await state.resolveApp(appRef, context);
      const deliveryMode: CuDeliveryMode =
        action.kind !== "focus" && action.deliveryMode
          ? action.deliveryMode
          : (context?.deliveryMode ?? "background");

      if (action.kind === "focus") {
        if (!resolved) {
          return {
            actionSent: false,
            detail: "desktop 目标无法聚焦窗口。",
            effect: "refused",
          };
        }
        return mapActionResult(
          "bring_to_front",
          await state.callDriver(
            "bring_to_front",
            { pid: resolved.pid, window_id: resolved.windowId },
            context,
          ),
        );
      }
      if (action.kind === "click") {
        const raw = await state.callDriver(
          "click",
          {
            ...state.buildTargetArgs(
              session,
              resolved?.pid,
              resolved?.windowId,
              action.target,
              { ...context, fromZoom: action.fromZoom ?? context.fromZoom },
              desktop,
              { includeCaptureId: true, includeFromZoom: true },
            ),
            delivery_mode: deliveryMode,
            ...(action.button !== "left" ? { button: action.button } : {}),
            ...(action.count > 1 ? { count: action.count } : {}),
            ...(action.modifiers?.length ? { modifier: action.modifiers } : {}),
          },
          context,
        );
        return mapActionResult("click", raw);
      }
      if (action.kind === "move") {
        if (action.target.kind !== "coordinate") {
          return {
            actionSent: false,
            effect: "refused",
            detail: "move_cursor 仅支持坐标目标 (x, y)。",
          };
        }
        return mapActionResult(
          "move_cursor",
          await state.callDriver(
            "move_cursor",
            {
              x: action.target.x,
              y: action.target.y,
              scope: desktop ? "desktop" : "window",
              ...(desktop && process.platform === "darwin"
                ? { delivery_mode: deliveryMode }
                : {}),
            },
            context,
          ),
        );
      }
      if (action.kind === "drag") {
        if (
          action.from.kind !== "coordinate" ||
          action.to.kind !== "coordinate"
        ) {
          return {
            actionSent: false,
            effect: "refused",
            detail: "drag 需要 coordinate 坐标。",
          };
        }
        return mapActionResult(
          "drag",
          await state.callDriver(
            "drag",
            {
              ...(desktop
                ? { scope: "desktop" }
                : { pid: resolved!.pid, window_id: resolved!.windowId }),
              from_x: action.from.x,
              from_y: action.from.y,
              to_x: action.to.x,
              to_y: action.to.y,
              delivery_mode: deliveryMode,
              ...((action.fromZoom ?? context.fromZoom)
                ? { from_zoom: true }
                : {}),
              ...(action.modifiers?.length
                ? { modifier: action.modifiers }
                : {}),
            },
            context,
          ),
        );
      }
      if (action.kind === "scroll") {
        return mapActionResult(
          "scroll",
          await state.callDriver(
            "scroll",
            {
              ...state.buildTargetArgs(
                session,
                resolved?.pid,
                resolved?.windowId,
                action.target,
                context,
                desktop,
              ),
              direction: action.direction,
              amount: action.amount,
              ...(desktop && deliveryMode === "background"
                ? {}
                : { delivery_mode: deliveryMode }),
            },
            context,
          ),
        );
      }
      const mapped = action.keys.map(mapKeyName);
      const toolName = mapped.length === 1 ? "press_key" : "hotkey";
      return mapActionResult(
        toolName,
        await state.callDriver(
          toolName,
          {
            ...(desktop
              ? { scope: "desktop" }
              : { pid: resolved!.pid, window_id: resolved!.windowId }),
            ...(mapped.length === 1 ? { key: mapped[0] } : { keys: mapped }),
            delivery_mode: deliveryMode,
          },
          context,
        ),
      );
    },

    async readClipboard(context) {
      const raw = await state.callDriver(
        "clipboard_read",
        { include_text: true },
        context,
      );
      const sc = asRecord(raw.structuredContent) ?? {};
      return {
        text:
          typeof sc.text === "string"
            ? sc.text
            : extractTextBlocks(raw.content),
      };
    },

    async writeClipboard(text, context) {
      const raw = await state.callDriver("clipboard_write", { text }, context);
      return { written: raw.isError !== true };
    },

    async listDisplays(context): Promise<CuDisplay[]> {
      const raw = await state.callDriver("get_screen_size", {}, context);
      const sc = asRecord(raw.structuredContent) ?? {};
      const width = typeof sc.width === "number" ? sc.width : 0;
      const height = typeof sc.height === "number" ? sc.height : 0;
      const scaleFactor =
        typeof sc.scale_factor === "number" && sc.scale_factor > 0
          ? sc.scale_factor
          : 1;
      return [
        {
          id: "primary",
          name: "Main Display",
          bounds: [0, 0, width, height],
          scaleFactor,
          primary: true,
        },
      ];
    },

    async accessStatus(context): Promise<CuAccessStatus> {
      return mapPermissionStatus(
        await state.callDriver("check_permissions", { prompt: false }, context),
      );
    },

    async setValue(appRef, params, context) {
      const resolved = await state.resolveApp(appRef, context);
      const snap = state.getSnapshot(
        sessionOf(context),
        resolved.pid,
        resolved.windowId,
      );
      const elementToken =
        params.elementToken ??
        (params.target?.kind === "element"
          ? (snap?.elementTokens[params.target.index] ??
            (snap?.snapshotId
              ? `${snap.snapshotId}:${params.target.index}`
              : undefined))
          : undefined);
      return mapActionResult(
        "set_value",
        await state.callDriver(
          "set_value",
          {
            pid: resolved.pid,
            window_id: resolved.windowId,
            value: params.value,
            ...(elementToken ? { element_token: elementToken } : {}),
            ...(params.uiTreeRevision !== undefined
              ? { ui_tree_revision: params.uiTreeRevision }
              : snap?.uiTreeRevision !== undefined
                ? { ui_tree_revision: snap.uiTreeRevision }
                : {}),
          },
          context,
        ),
      );
    },

    async invokeMenu(appRef, params, context) {
      const resolved = await state.resolveApp(appRef, context);
      return mapActionResult(
        "invoke_menu",
        await state.callDriver(
          "invoke_menu",
          {
            pid: resolved.pid,
            window_id: resolved.windowId,
            path: params.path,
            delivery_mode:
              params.deliveryMode ?? context.deliveryMode ?? "background",
          },
          context,
        ),
      );
    },

    async zoom(appRef, params, context) {
      const resolved = await state.resolveApp(appRef, context);
      return mapActionResult(
        "zoom",
        await state.callDriver(
          "zoom",
          { pid: resolved.pid, window_id: resolved.windowId, ...params },
          context,
        ),
      );
    },

    async verifyState(appRef, params, context) {
      const resolved = await state.resolveApp(appRef, context);
      return mapActionResult(
        "verify_state",
        await state.callDriver(
          "verify_state",
          {
            pid: resolved.pid,
            window_id: resolved.windowId,
            expect: params.expect,
            ...(params.includeScreenshot !== undefined
              ? { include_screenshot: params.includeScreenshot }
              : {}),
          },
          context,
        ),
      );
    },

    async runSteps(appRef, params, context) {
      const resolved = appRef
        ? await state.resolveApp(appRef, context)
        : undefined;
      return mapActionResult(
        "run_steps",
        await state.callDriver(
          "run_steps",
          {
            steps: params.steps,
            ...(resolved
              ? { pid: resolved.pid, window_id: resolved.windowId }
              : {}),
            ...(appRef?.bundleId
              ? { app: appRef.bundleId }
              : appRef?.name
                ? { app: appRef.name }
                : {}),
            ...(params.delayMs !== undefined
              ? { delay_ms: params.delayMs }
              : {}),
            ...(params.deliveryMode
              ? { delivery_mode: params.deliveryMode }
              : {}),
            ...(params.foregroundFallback !== undefined
              ? { foreground_fallback: params.foregroundFallback }
              : {}),
            ...(params.observe !== undefined
              ? { observe: params.observe }
              : {}),
          },
          context,
        ),
      );
    },

    async runScript(params, context) {
      return mapActionResult(
        "run_script",
        await state.callDriver(
          "run_script",
          {
            script: params.script,
            ...(params.maxCalls !== undefined
              ? { max_calls: params.maxCalls }
              : {}),
            ...(params.timeoutMs !== undefined
              ? { timeout_ms: params.timeoutMs }
              : {}),
          },
          {
            ...context,
            timeoutMs:
              params.timeoutMs ??
              Math.max(
                AGENT_GOVERNANCE_DEFAULTS.computerUseActionTimeoutMs,
                context.timeoutMs ?? 0,
              ),
          },
        ),
      );
    },

    async setCursorOverlay(params, context) {
      const session = sessionOf(context);
      await manager.setOverlayEnabled(params.enabled);
      state.snapshots.clear();
      if (!params.enabled) {
        return {
          actionSent: true,
          effect: "confirmed",
          detail: "已关闭 Agent 运行光标悬浮指示。",
        };
      }
      return mapActionResult(
        "set_agent_cursor_enabled",
        await state.callDriver(
          "set_agent_cursor_enabled",
          { enabled: true, session },
          context,
        ),
      );
    },

    async releaseRun(runId, releaseOptions) {
      const active = state.sessionIds.has(runId);
      state.releaseSession(runId);
      if (releaseOptions?.aborted && active && manager.isRunning) {
        await manager.restart().catch(() => {});
        return;
      }
      await manager.endSession(runId);
    },

    async stop() {
      const toEnd = [...state.sessionIds];
      state.sessionIds.clear();
      state.snapshots.clear();
      for (const session of toEnd) {
        await manager.endSession(session);
      }
      if (ownsManager) await manager.close();
    },
  };
}
