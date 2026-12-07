import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { readPngWithinBudget } from "./budget.js";
import type { CuaRawToolResult } from "./cua-driver-client.js";
import type { CuaDriverManager } from "./cua-driver-manager.js";
import {
  asRecord,
  extractImageBlocks,
  extractTextBlocks,
  mapDriverApps,
  mapDriverWindows,
  mapElementsToAxTree,
} from "./cua-driver-mapper.js";
import {
  CU_AX_DEFAULT_LIMITS,
  type CuAppInfo,
  type CuObservation,
  type CuOperationContext,
  type CuRaster,
  type CuWindowRow,
} from "./executor.js";
import type { CuTarget, ParsedAppRef } from "./target.js";

export interface DriverSnapshotState {
  pid: number;
  windowId: number;
  snapshotId?: string | undefined;
  uiTreeRevision?: number | undefined;
  captureId?: string | undefined;
  elementTokens: Record<number, string>;
}

const DEFAULT_DRIVER_SESSION = "kenfutwork";

export function sessionOf(context?: CuOperationContext): string {
  return context?.sessionId?.trim() || DEFAULT_DRIVER_SESSION;
}

export function formatBinding(pid: number, windowId: number): string {
  return `pid:${pid}:win:${windowId}`;
}

export function parseBinding(
  binding: string | undefined,
): { pid: number; windowId: number } | undefined {
  if (!binding) return undefined;
  const match = /^pid:(\d+):win:(\d+)$/u.exec(binding);
  if (!match) return undefined;
  return { pid: Number(match[1]), windowId: Number(match[2]) };
}

export function mapKeyName(key: string): string {
  const lower = key.toLowerCase();
  if (lower === "cmd" || lower === "command" || lower === "super") return "cmd";
  if (lower === "ctrl" || lower === "control") return "ctrl";
  if (lower === "alt" || lower === "option") return "option";
  if (lower === "shift") return "shift";
  if (lower === "enter") return "return";
  if (lower === "esc") return "escape";
  return key;
}

function findMatchingApp(
  apps: CuAppInfo[],
  appRef: ParsedAppRef,
): CuAppInfo | undefined {
  if (typeof appRef.pid === "number") {
    return apps.find((app) => app.pid === appRef.pid);
  }
  if (appRef.bundleId) {
    const target = appRef.bundleId.toLowerCase();
    return apps.find((app) => app.bundleId?.toLowerCase() === target);
  }
  if (appRef.name) {
    const target = appRef.name.toLowerCase();
    return (
      apps.find((app) => app.name?.toLowerCase() === target) ??
      apps.find((app) => app.name?.toLowerCase().includes(target))
    );
  }
  return undefined;
}

function pickBestWindow(windows: CuWindowRow[]): CuWindowRow | undefined {
  return (
    windows.find((w) => w.focused && w.bounds && w.bounds[2] > 0) ??
    windows.find((w) => w.main && w.bounds && w.bounds[2] > 0) ??
    windows.find((w) => w.bounds && w.bounds[2] > 0 && w.bounds[3] > 0) ??
    windows[0]
  );
}

export function createDriverSessionState(manager: CuaDriverManager) {
  const snapshots = new Map<string, DriverSnapshotState>();
  const sessionIds = new Set<string>();
  let seenGeneration = manager.generation;

  const syncGeneration = () => {
    if (manager.generation !== seenGeneration) {
      snapshots.clear();
      seenGeneration = manager.generation;
    }
  };

  const snapshotKey = (session: string, pid: number, windowId: number) =>
    `${session}:${pid}:${windowId}`;
  const latestPidKey = (session: string, pid: number) => `${session}:${pid}`;

  const saveSnapshot = (
    session: string,
    state: DriverSnapshotState,
    options?: { replaceTokens?: boolean },
  ) => {
    syncGeneration();
    const prev = snapshots.get(snapshotKey(session, state.pid, state.windowId));
    const elementTokens = options?.replaceTokens
      ? state.elementTokens
      : Object.keys(state.elementTokens).length
        ? state.elementTokens
        : (prev?.elementTokens ?? {});
    const merged: DriverSnapshotState = {
      pid: state.pid,
      windowId: state.windowId,
      snapshotId: state.snapshotId ?? prev?.snapshotId,
      uiTreeRevision: state.uiTreeRevision ?? prev?.uiTreeRevision,
      captureId: state.captureId ?? prev?.captureId,
      elementTokens,
    };
    snapshots.set(snapshotKey(session, state.pid, state.windowId), merged);
    snapshots.set(latestPidKey(session, state.pid), merged);
  };

  const getSnapshot = (session: string, pid: number, windowId?: number) => {
    syncGeneration();
    return windowId !== undefined
      ? snapshots.get(snapshotKey(session, pid, windowId))
      : snapshots.get(latestPidKey(session, pid));
  };

  const callDriver = async (
    name: string,
    args: Record<string, unknown>,
    context?: CuOperationContext,
  ) => {
    const session = sessionOf(context);
    sessionIds.add(session);
    return manager.call(
      name,
      { ...args, session },
      {
        sessionId: session,
        timeoutMs: context?.timeoutMs,
        signal: context?.signal,
      },
    );
  };

  const resolveApp = async (
    appRef: ParsedAppRef,
    context?: CuOperationContext,
  ): Promise<{
    pid: number;
    windowId: number;
    app?: CuAppInfo;
    window?: CuWindowRow;
  }> => {
    const fromBinding = parseBinding(context?.binding);
    const pidHint = appRef.pid ?? fromBinding?.pid;
    const windowHint = appRef.windowId ?? fromBinding?.windowId;
    if (pidHint && windowHint) {
      return { pid: pidHint, windowId: windowHint };
    }

    let matchedApp: CuAppInfo | undefined;
    let pid = pidHint;
    if (!pid && (appRef.bundleId || appRef.name)) {
      const appsRaw = await callDriver("list_apps", {}, context);
      matchedApp = findMatchingApp(mapDriverApps(appsRaw), appRef);
      if (matchedApp?.pid) pid = matchedApp.pid;
    }

    if (pid) {
      const winRaw = await callDriver("list_windows", { pid }, context);
      const windows = mapDriverWindows(winRaw);
      const chosen =
        windowHint !== undefined
          ? (windows.find((w) => w.windowId === windowHint) ??
            pickBestWindow(windows))
          : pickBestWindow(windows);
      if (!chosen) {
        throw new Error(
          `应用 ${appRef.name ?? appRef.bundleId ?? pid} 当前没有可用窗口。`,
        );
      }
      return {
        pid,
        windowId: chosen.windowId,
        ...(matchedApp ? { app: matchedApp } : {}),
        window: chosen,
      };
    }

    if (appRef.windowId !== undefined) {
      const winRaw = await callDriver("list_windows", {}, context);
      const chosen = mapDriverWindows(winRaw).find(
        (w) => w.windowId === appRef.windowId,
      );
      if (chosen?.pid) {
        return { pid: chosen.pid, windowId: chosen.windowId, window: chosen };
      }
    }

    throw new Error(
      `找不到运行中的目标应用：${appRef.bundleId ?? appRef.name ?? "未指定"}`,
    );
  };

  const buildTargetArgs = (
    session: string,
    pid: number | undefined,
    windowId: number | undefined,
    target: CuTarget | undefined,
    context?: CuOperationContext,
    desktop = false,
    options?: { includeCaptureId?: boolean; includeFromZoom?: boolean },
  ): Record<string, unknown> => {
    const args: Record<string, unknown> = {};
    if (desktop) {
      args.scope = "desktop";
    } else if (pid !== undefined) {
      args.pid = pid;
      if (windowId !== undefined) args.window_id = windowId;
    }

    const snap =
      pid !== undefined ? getSnapshot(session, pid, windowId) : undefined;
    if (target?.kind === "element") {
      const token =
        context?.elementToken ??
        snap?.elementTokens[target.index] ??
        (snap?.snapshotId ? `${snap.snapshotId}:${target.index}` : undefined);
      if (!token) {
        throw new Error(
          `元素索引 ${target.index} 没有关联的快照 token，请先重新执行 get_app_state。`,
        );
      }
      args.element_token = token;
      const rev = context?.uiTreeRevision ?? snap?.uiTreeRevision;
      if (rev !== undefined) args.ui_tree_revision = rev;
    } else if (target?.kind === "coordinate") {
      const raster = context?.raster;
      const shouldRescale =
        !options?.includeFromZoom || !context?.fromZoom
          ? Boolean(
              raster?.sourceWidth &&
                raster?.sourceHeight &&
                raster.width > 0 &&
                raster.height > 0 &&
                (raster.sourceWidth !== raster.width ||
                  raster.sourceHeight !== raster.height),
            )
          : false;
      args.x = shouldRescale
        ? Math.round(target.x * (raster!.sourceWidth! / raster!.width))
        : target.x;
      args.y = shouldRescale
        ? Math.round(target.y * (raster!.sourceHeight! / raster!.height))
        : target.y;
      if (options?.includeFromZoom && context?.fromZoom) {
        args.from_zoom = true;
      } else if (options?.includeCaptureId) {
        const captureId = context?.captureId ?? snap?.captureId;
        if (captureId) args.capture_id = captureId;
      }
    }
    return args;
  };

  const readImageRaster = (
    raw: CuaRawToolResult,
    maxBytes: number,
    fallbackFrameId: string,
    missingError: string,
  ): {
    parsed: ReturnType<typeof readPngWithinBudget>;
    base64: string;
    sc: Record<string, unknown>;
    captureId?: string | undefined;
    snapshotId?: string | undefined;
    frameId: string;
  } => {
    const image = extractImageBlocks(raw.content)[0];
    if (!image) throw new Error(missingError);
    const buf = Buffer.from(image.data, "base64");
    const parsed = readPngWithinBudget(
      buf,
      Math.max(maxBytes, 16 * 1024 * 1024),
      64 * 1024 * 1024,
    );
    const sc = asRecord(raw.structuredContent) ?? {};
    const captureId =
      typeof sc.capture_id === "string" ? sc.capture_id : undefined;
    const snapshotId =
      typeof sc.snapshot_id === "string" ? sc.snapshot_id : undefined;
    return {
      parsed,
      base64: image.data,
      sc,
      captureId,
      snapshotId,
      frameId: captureId ?? snapshotId ?? fallbackFrameId,
    };
  };

  const observeWindow = async (
    appRef: ParsedAppRef,
    context?: CuOperationContext,
  ): Promise<CuObservation> => {
    const session = sessionOf(context);
    const resolved = await resolveApp(appRef, context);
    const raw = await callDriver(
      "get_window_state",
      {
        pid: resolved.pid,
        window_id: resolved.windowId,
        include_screenshot: false,
        tree_format: "both",
        ...(context?.query ? { query: context.query } : {}),
        ...(context?.since ? { since: context.since } : {}),
        ...(context?.maxElements !== undefined
          ? { max_elements: context.maxElements }
          : {}),
        ...(context?.maxDepth !== undefined
          ? { max_depth: context.maxDepth }
          : {}),
      },
      context,
    );
    if (raw.isError) {
      throw new Error(
        extractTextBlocks(raw.content) || "get_window_state 执行失败",
      );
    }
    const sc = asRecord(raw.structuredContent) ?? {};
    const snapshotId =
      typeof sc.snapshot_id === "string" ? sc.snapshot_id : undefined;
    const uiTreeRevision =
      typeof sc.ui_tree_revision === "number" ? sc.ui_tree_revision : undefined;
    const windowTitle =
      resolved.window?.title ??
      (typeof sc.window_title === "string" ? sc.window_title : null);
    const { root, elementTokens } = mapElementsToAxTree(
      sc.elements,
      windowTitle,
      context?.treeLimits ?? CU_AX_DEFAULT_LIMITS,
    );
    saveSnapshot(
      session,
      {
        pid: resolved.pid,
        windowId: resolved.windowId,
        snapshotId,
        uiTreeRevision,
        elementTokens,
      },
      { replaceTokens: true },
    );
    return {
      binding: formatBinding(resolved.pid, resolved.windowId),
      app: {
        pid: resolved.pid,
        bundleId: resolved.app?.bundleId ?? appRef.bundleId ?? null,
        name: resolved.app?.name ?? appRef.name ?? null,
      },
      window: {
        windowId: resolved.windowId,
        title: windowTitle,
        ...(resolved.window?.bounds ? { bounds: resolved.window.bounds } : {}),
      },
      root,
      treeLimits: context?.treeLimits,
      ...(snapshotId ? { snapshotId } : {}),
      ...(uiTreeRevision !== undefined ? { uiTreeRevision } : {}),
      ...(typeof sc.tree_markdown === "string"
        ? { treeMarkdown: sc.tree_markdown }
        : {}),
      ...(typeof sc.tree_diff === "string" ? { treeDiff: sc.tree_diff } : {}),
      ...(typeof sc.since_status === "string"
        ? { sinceStatus: sc.since_status }
        : {}),
      ...(context?.query ? { query: context.query } : {}),
      ...(typeof sc.element_count === "number"
        ? { elementCount: sc.element_count }
        : {}),
      ...(typeof sc.filtered_element_count === "number"
        ? { filteredElementCount: sc.filtered_element_count }
        : {}),
      ...(sc.truncated === true ? { truncated: true } : {}),
      elementTokens,
      ...(Array.isArray(sc.observations)
        ? { observations: sc.observations }
        : {}),
    };
  };

  const captureTarget = async (
    appRef: ParsedAppRef,
    context?: CuOperationContext,
  ): Promise<CuRaster> => {
    const session = sessionOf(context);
    const maxBytes =
      context?.screenshotMaxBytes ??
      AGENT_GOVERNANCE_DEFAULTS.computerUseScreenshotMaxBytes;
    if (appRef.displayId) {
      const raw = await callDriver(
        "get_desktop_state",
        context?.maxDimension !== undefined
          ? { max_image_dimension: context.maxDimension }
          : {},
        context,
      );
      if (raw.isError) {
        throw new Error(
          extractTextBlocks(raw.content) || "get_desktop_state 执行失败",
        );
      }
      const { parsed, base64, captureId, frameId } = readImageRaster(
        raw,
        maxBytes,
        `desktop-${Date.now()}`,
        "get_desktop_state 未返回桌面截图。",
      );
      return {
        frameId,
        mimeType: "image/png",
        width: parsed.width,
        height: parsed.height,
        base64,
        blackFrame: false,
        bounds: [0, 0, parsed.width, parsed.height],
        ...(captureId ? { captureId } : {}),
      };
    }
    const resolved = await resolveApp(appRef, context);
    const raw = await callDriver(
      "get_window_state",
      {
        pid: resolved.pid,
        window_id: resolved.windowId,
        include_accessibility_tree: false,
        include_screenshot: true,
        ...(context?.maxDimension !== undefined
          ? { max_dimension: context.maxDimension }
          : {}),
      },
      context,
    );
    if (raw.isError) {
      throw new Error(
        extractTextBlocks(raw.content) || "get_window_state 截图失败",
      );
    }
    const { parsed, base64, captureId, snapshotId, frameId } = readImageRaster(
      raw,
      maxBytes,
      `win-${resolved.windowId}-${Date.now()}`,
      "get_window_state 未返回窗口截图。",
    );
    saveSnapshot(session, {
      pid: resolved.pid,
      windowId: resolved.windowId,
      snapshotId,
      captureId,
      elementTokens: {},
    });
    return {
      binding: formatBinding(resolved.pid, resolved.windowId),
      app: {
        pid: resolved.pid,
        bundleId: resolved.app?.bundleId ?? appRef.bundleId ?? null,
        name: resolved.app?.name ?? appRef.name ?? null,
      },
      frameId,
      mimeType: "image/png",
      width: parsed.width,
      height: parsed.height,
      base64,
      blackFrame: false,
      ...(resolved.window?.bounds ? { bounds: resolved.window.bounds } : {}),
      ...(captureId ? { captureId } : {}),
      ...(snapshotId ? { snapshotId } : {}),
    };
  };

  const releaseSession = (session: string) => {
    sessionIds.delete(session);
    const prefix = `${session}:`;
    for (const key of snapshots.keys()) {
      if (key.startsWith(prefix)) snapshots.delete(key);
    }
  };

  return {
    sessionIds,
    snapshots,
    saveSnapshot,
    getSnapshot,
    releaseSession,
    callDriver,
    resolveApp,
    buildTargetArgs,
    observeWindow,
    captureTarget,
    readRecord: asRecord,
  };
}
