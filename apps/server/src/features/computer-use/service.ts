/**
 * ComputerUseService：行为核心（租约/预算/帧绑定/动作上限的执行者）。
 *
 * 职责边界：executor 只做平台原语（读树/截屏/注入），本层持有会话状态——
 * 最新观察（元素索引寻址基准）、最新 raster（坐标帧绑定基准）、run 级控制
 * 租约与动作计数。所有失败以 CallToolResult 形状返回（isError + error.code +
 * suggested_action），不向上抛裸异常——模型与 UI 都按 code 走恢复路径。
 */

import {
  AGENT_GOVERNANCE_DEFAULTS,
  type ComputerUseControlStatusResponse,
} from "@kenfutwork/shared";
import {
  type AxAppRef,
  type AxNode,
  type AxWindowRef,
  flattenAxTree,
  formatAxTree,
} from "./ax-tree.js";
import type {
  ComputerUseExecutor,
  CuActionResult,
  CuDeliveryMode,
  CuInputAction,
  CuOperationContext,
  CuRaster,
} from "./executor.js";
import {
  type CuActionError,
  createCuLease,
  toActionSentError,
} from "./lease.js";
import { fitRasterPreview } from "./raster-preview.js";
import {
  type ParsedAppRef,
  parseAppRef,
  parseTarget,
  validateTarget,
} from "./target.js";

export interface CuGovernanceValues {
  actionTimeoutMs: number;
  observeMaxBytes: number;
  screenshotMaxBytes: number;
  maxActionsPerRun: number;
  sessionMaxMs: number;
  axMaxDepth?: number | undefined;
  axMaxChildren?: number | undefined;
  axTitleMaxChars?: number | undefined;
  axValueMaxChars?: number | undefined;
  axMaxActions?: number | undefined;
  inputDelayMs?: number | undefined;
  processMaxOutputBytes?: number | undefined;
}

export type CuContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

export interface CuToolResult {
  content: CuContentBlock[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  display?: Record<string, unknown>;
  canonicalOutput?: {
    content: CuContentBlock[];
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  };
  modelContent?: (
    | { type: "text"; text: string }
    | {
        type: "image";
        source_type: "base64";
        mime_type: string;
        data: string;
      }
  )[];
}

export interface CuRequestContext {
  runId?: string | undefined;
  signal?: AbortSignal | undefined;
  taskId?: string | undefined;
  instanceId?: string | undefined;
  deliveryMode?: CuDeliveryMode | undefined;
  elementToken?: string | undefined;
  uiTreeRevision?: number | undefined;
  fromZoom?: boolean | undefined;
}

export interface RawTarget {
  type?: unknown;
  index?: unknown;
  x?: unknown;
  y?: unknown;
  frameId?: unknown;
  element_token?: unknown;
}

export interface CuControlResult {
  ok: true;
  state: ComputerUseControlStatusResponse;
}

export interface CuControlCancelResult {
  ok: true;
  cancelled: boolean;
  state: ComputerUseControlStatusResponse;
}

export interface CuControlErrorResult {
  ok: false;
  statusCode: number;
  code: string;
  message: string;
}

const SUGGESTED_ACTIONS: Record<string, string> = {
  element_stale:
    "重新调用 mcp__computer-use__get_app_state 获取当前帧后再动作。",
  element_unavailable: "重新观察目标应用，用最新树里的索引寻址。",
  invalid_target: "按返回的 raster 边界给出合法坐标，或改用元素索引。",
  permission_denied:
    "在系统设置里为本应用授予「辅助功能」与「屏幕录制」权限后重试。",
  controller_busy: "让用户停止当前持有桌面控制权的会话后再试。",
  occluded:
    "目标窗口被遮挡或不在当前屏幕：先调用 mcp__computer-use__focus_window 激活，或让用户移开遮挡窗口后重新截图。",
  unavailable: "确认运行平台与执行器装配状态。",
  action_limit: "本轮动作数已达上限，让用户确认后续再继续。",
  session_expired: "控制会话超时，让用户重新发起。",
  timeout: "动作超时：先重新观察确认现场，再决定是否重试。",
  cancelled: "桌面控制已由用户取消或中止，停止后续桌面动作。",
  stale_revision:
    "界面树已变化，请先重新调用 get_app_state 获取最新 snapshot 与元素索引。",
  background_unavailable:
    '该控件或应用不支持后台静默投递，可按需传 delivery_mode="foreground" 重试。',
  target_focus_unconfirmed:
    "未能确认控件键盘焦点，请先 click 激活输入框或改用 set_value。",
  screenshot_context_missing:
    "缺少有效截图上下文，请先带截图调用 get_app_state。",
  zoom_context_missing:
    "局部放大上下文已失效，请重新调用 zoom 后使用 from_zoom。",
  refused: "驱动拒绝执行该动作，请检查 hint 与 next_call 后再试。",
};

function errorResult(
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): CuToolResult {
  return {
    content: [{ type: "text", text: `${message}（${code}）` }],
    isError: true,
    structuredContent: {
      error: {
        code,
        suggested_action: SUGGESTED_ACTIONS[code] ?? "检查参数后重试。",
        ...extra,
      },
    },
  };
}

function okResult(
  text: string,
  structuredContent?: Record<string, unknown>,
  extraContent: CuContentBlock[] = [],
): CuToolResult {
  return {
    content: [{ type: "text", text }, ...extraContent],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function toDriverOutcomeStructured(
  result: CuActionResult,
  latest?: LatestObservation,
): Record<string, unknown> {
  return {
    actionSent: result.actionSent,
    ...(latest?.binding ? { app: latest.app } : {}),
    ...(result.effect ? { effect: result.effect } : {}),
    ...(result.route ? { route: result.route } : {}),
    ...(result.delivery ? { delivery: result.delivery } : {}),
    ...(result.committed ? { committed: result.committed } : {}),
    ...(result.evidence?.length ? { evidence: result.evidence } : {}),
    ...(result.escalation ? { escalation: result.escalation } : {}),
    ...(result.hint ? { hint: result.hint } : {}),
    ...(result.nextCall ? { next_call: result.nextCall } : {}),
    ...(result.refusal ? { refusal: result.refusal } : {}),
    ...(result.structured ? { driver: result.structured } : {}),
  };
}

function capObserveText(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "\n...[truncated]";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  const cut = Buffer.from(text, "utf8").subarray(0, budget).toString("utf8");
  return `${cut.replace(/\uFFFD+$/u, "")}${suffix}`;
}

function toDriverActionToolResult(
  result: CuActionResult,
  label: string,
  latest?: LatestObservation,
): CuToolResult {
  const structured = toDriverOutcomeStructured(result, latest);
  if (result.isError || (result.effect === "refused" && !result.actionSent)) {
    const code =
      result.refusal?.code ??
      (result.effect === "refused" ? "refused" : "action_failed");
    return errorResult(code, result.refusal?.message ?? result.detail, {
      ...structured,
      ...(result.hint ? { suggested_action: result.hint } : {}),
    });
  }
  const extraContent: CuContentBlock[] = (result.images ?? []).map((img) => ({
    type: "image",
    mimeType: img.mimeType,
    data: img.data,
  }));
  const suffix =
    result.effect && result.effect !== "confirmed" && result.hint
      ? `（effect=${result.effect}；提示：${result.hint}）`
      : label === "click" || label === "type"
        ? `（actionSent=${result.actionSent}）`
        : "";
  return okResult(`${result.detail}${suffix}`, structured, extraContent);
}

interface LatestObservation {
  runId?: string | undefined;
  binding?: string | undefined;
  stateId: string;
  app: AxAppRef;
  window: AxWindowRef;
  elementIndexes: Set<number>;
  elementNodes: Map<number, AxNode>;
  raster?: CuRaster;
  snapshotId?: string | undefined;
  hasDiff?: boolean | undefined;
  zoomActive?: boolean | undefined;
  treeLimits?: import("./executor.js").CuTreeLimits | undefined;
}

export function createComputerUseService(options: {
  executor: ComputerUseExecutor;
  governance: () => CuGovernanceValues;
}): {
  requestAccess(context?: CuRequestContext): Promise<CuToolResult>;
  listApps(context?: CuRequestContext): Promise<CuToolResult>;
  listWindows(
    appRef: unknown,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  getState(
    appRef: unknown,
    input: {
      includeScreenshot?: boolean | undefined;
      query?: string | undefined;
      since?: string | undefined;
      maxElements?: number | undefined;
      maxDepth?: number | undefined;
      maxDimension?: number | undefined;
    },
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  screenshot(
    appRef: unknown,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  click(
    appRef: unknown,
    rawTarget: RawTarget,
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  typeText(
    appRef: unknown,
    text: string,
    rawTarget: RawTarget | undefined,
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  setValue?(
    appRef: unknown,
    params: {
      target?: RawTarget | undefined;
      elementToken?: string | undefined;
      value: string;
      uiTreeRevision?: number | undefined;
    },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  invokeMenu?(
    appRef: unknown,
    params: { path: string[]; deliveryMode?: CuDeliveryMode | undefined },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  zoom?(
    appRef: unknown,
    params: { x1: number; y1: number; x2: number; y2: number },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  verifyState?(
    appRef: unknown,
    params: {
      expect: Array<Record<string, unknown>>;
      includeScreenshot?: boolean | undefined;
    },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  runSteps?(
    appRef: unknown | undefined,
    params: {
      steps: Array<Record<string, unknown>>;
      delayMs?: number | undefined;
      deliveryMode?: CuDeliveryMode | undefined;
      foregroundFallback?: boolean | undefined;
      observe?: Record<string, unknown> | undefined;
    },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  runScript?(
    params: {
      script: string;
      maxCalls?: number | undefined;
      timeoutMs?: number | undefined;
    },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  setCursorOverlay?(
    params: { enabled: boolean },
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  readClipboard(context?: CuRequestContext): Promise<CuToolResult>;
  writeClipboard(
    text: string,
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  stop(runId: string): Promise<CuToolResult>;
  perform(
    appRef: unknown,
    action: CuInputAction,
    runId: string,
    context?: CuRequestContext,
  ): Promise<CuToolResult>;
  listDisplays(context?: CuRequestContext): Promise<CuToolResult>;
  releaseLease(runId: string): Promise<void>;
  setExecutor(executor: ComputerUseExecutor): void;
  replaceExecutor(
    executor: ComputerUseExecutor,
    runId: string,
  ): Promise<CuToolResult>;
  bindRunMeta(
    runId: string,
    meta: { instanceId?: string | undefined; taskId?: string | undefined },
  ): void;
  getControlStatus(filter?: {
    instanceId?: string | undefined;
  }): ComputerUseControlStatusResponse;
  pauseControl(input: {
    instanceId?: string | undefined;
    runId?: string | undefined;
    taskId?: string | undefined;
    reason?: string | undefined;
    fallbackRunId?: string | undefined;
  }): Promise<CuControlResult | CuControlErrorResult>;
  resumeControl(input: {
    instanceId?: string | undefined;
    runId?: string | undefined;
    taskId?: string | undefined;
  }): Promise<CuControlResult | CuControlErrorResult>;
  cancelControl(input: {
    instanceId?: string | undefined;
    runId?: string | undefined;
    taskId?: string | undefined;
    reason?: string | undefined;
    fallbackRunId?: string | undefined;
  }): Promise<CuControlCancelResult | CuControlErrorResult>;
  dispose(): Promise<void>;
} {
  const { executor: initialExecutor, governance } = options;
  let executor = initialExecutor;
  const lease = createCuLease();
  const actionCounts = new Map<string, number>();
  const sessionStartedAt = new Map<string, number>();
  const runMeta = new Map<
    string,
    { instanceId?: string | undefined; taskId?: string | undefined }
  >();
  const cancelledRuns = new Set<string>();
  let pausedState: {
    runId: string;
    reason: string;
    pausedAt: string;
    pausedAtMs: number;
  } | null = null;
  let controlUpdatedAt = new Date().toISOString();
  interface PauseWaiter {
    runId: string;
    resolve: () => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
  }
  const pauseWaiters = new Set<PauseWaiter>();
  let stateSeq = 0;
  const observations = new Map<string, LatestObservation>();
  const active = new Map<
    AbortController,
    { owner: string | undefined; done: Promise<void> }
  >();
  let acting = false;
  let disposed = false;
  let replacing = false;
  const stoppingRuns = new Map<string, Promise<void>>();
  const touchControlUpdatedAt = () => {
    controlUpdatedAt = new Date().toISOString();
  };
  const rejectPauseWaiters = (runId: string, error: unknown) => {
    for (const waiter of [...pauseWaiters]) {
      if (waiter.runId !== runId) continue;
      waiter.cleanup();
      waiter.reject(error);
    }
  };
  const resolvePauseWaiters = (runId: string) => {
    for (const waiter of [...pauseWaiters]) {
      if (waiter.runId !== runId) continue;
      waiter.cleanup();
      waiter.resolve();
    }
  };
  const bindMetaFromContext = (
    runId: string | undefined,
    context?: CuRequestContext,
  ) => {
    if (!runId) return;
    const prev = runMeta.get(runId) ?? {};
    const next = {
      instanceId: context?.instanceId ?? prev.instanceId,
      taskId: context?.taskId ?? prev.taskId,
    };
    if (next.instanceId || next.taskId || !runMeta.has(runId)) {
      runMeta.set(runId, next);
    }
  };
  const findRunIdByTaskId = (
    taskId: string | undefined,
    instanceId: string | undefined,
  ): string | undefined => {
    if (!taskId) return undefined;
    for (const [candidateRunId, meta] of runMeta) {
      if (instanceId && meta.instanceId && meta.instanceId !== instanceId) {
        continue;
      }
      if (meta.taskId === taskId) return candidateRunId;
    }
    return undefined;
  };
  const resolveTargetRunId = (input: {
    instanceId?: string | undefined;
    runId?: string | undefined;
    taskId?: string | undefined;
    fallbackRunId?: string | undefined;
  }):
    | { ok: true; runId: string | undefined }
    | { ok: false; error: CuControlErrorResult } => {
    const currentOwner = lease.current();
    if (currentOwner) {
      const ownerMeta = runMeta.get(currentOwner);
      if (
        input.instanceId &&
        ownerMeta?.instanceId &&
        ownerMeta.instanceId !== input.instanceId
      ) {
        return {
          ok: false,
          error: {
            ok: false,
            statusCode: 403,
            code: "forbidden",
            message: "当前桌面控制会话不属于本实例。",
          },
        };
      }
      if (input.runId && input.runId !== currentOwner) {
        return {
          ok: false,
          error: {
            ok: false,
            statusCode: 409,
            code: "controller_busy",
            message: `桌面控制权正被运行 ${currentOwner} 持有。`,
          },
        };
      }
      if (
        input.taskId &&
        ownerMeta?.taskId &&
        ownerMeta.taskId !== input.taskId
      ) {
        return {
          ok: false,
          error: {
            ok: false,
            statusCode: 409,
            code: "controller_busy",
            message: "当前桌面控制权正被其它任务持有。",
          },
        };
      }
      return { ok: true, runId: currentOwner };
    }
    const resolved =
      input.runId ??
      findRunIdByTaskId(input.taskId, input.instanceId) ??
      input.fallbackRunId;
    return { ok: true, runId: resolved };
  };
  const snapshotControlStatus = (filter?: {
    instanceId?: string | undefined;
  }): ComputerUseControlStatusResponse => {
    const owner = pausedState?.runId ?? lease.current() ?? null;
    if (!owner) {
      return {
        status: "idle",
        runId: null,
        taskId: null,
        pausedReason: null,
        pausedAt: null,
        inFlightAction: false,
        updatedAt: controlUpdatedAt,
      };
    }
    const meta = runMeta.get(owner);
    if (
      filter?.instanceId &&
      meta?.instanceId &&
      meta.instanceId !== filter.instanceId
    ) {
      return {
        status: "idle",
        runId: null,
        taskId: null,
        pausedReason: null,
        pausedAt: null,
        inFlightAction: false,
        updatedAt: controlUpdatedAt,
      };
    }
    const isPaused = pausedState?.runId === owner;
    return {
      status: isPaused ? "paused" : "active",
      runId: owner,
      taskId: meta?.taskId ?? null,
      pausedReason: isPaused ? (pausedState?.reason ?? null) : null,
      pausedAt: isPaused ? (pausedState?.pausedAt ?? null) : null,
      inFlightAction: acting,
      updatedAt: controlUpdatedAt,
    };
  };
  const waitIfPaused = async (
    runId: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!runId) return;
    if (cancelledRuns.has(runId)) {
      throw toActionSentError({
        code: "cancelled",
        message: "桌面控制已由用户取消。",
        actionSent: false,
      });
    }
    if (!pausedState || pausedState.runId !== runId) return;
    if (signal?.aborted) {
      throw toActionSentError({
        code: "cancelled",
        message: "桌面控制已取消。",
        actionSent: false,
      });
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let waiter!: PauseWaiter;
      const onAbort = () => {
        waiter.cleanup();
        rejectPromise(
          toActionSentError({
            code: "cancelled",
            message: "等待人工接管恢复期间操作已取消。",
            actionSent: false,
          }),
        );
      };
      waiter = {
        runId,
        resolve: resolvePromise,
        reject: rejectPromise,
        cleanup: () => {
          pauseWaiters.delete(waiter);
          signal?.removeEventListener("abort", onAbort);
        },
      };
      pauseWaiters.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    if (cancelledRuns.has(runId)) {
      throw toActionSentError({
        code: "cancelled",
        message: "桌面控制已由用户取消。",
        actionSent: false,
      });
    }
    if (signal?.aborted) {
      throw toActionSentError({
        code: "cancelled",
        message: "桌面控制已取消。",
        actionSent: false,
      });
    }
  };
  /**
   * 截图会把目标窗口带回前台：用户接管期间（含其它 Run 发起的暂停）先挂起，
   * 避免截图抢走用户正在使用的焦点。
   */
  const waitBeforeCapture = async (
    runId: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> => {
    const pauseOwner = pausedState?.runId;
    if (pauseOwner && pauseOwner !== runId) {
      await waitIfPaused(pauseOwner, signal);
      return;
    }
    await waitIfPaused(runId, signal);
  };
  /**
   * 暂停只接受服务真实服务过的 Run：HTTP 请求方传入的任意 runId 不能凭空占住租约，
   * 否则后续真实 Run 会一直卡在 controller_busy。
   */
  const isKnownActiveRun = (runId: string): boolean => {
    if (cancelledRuns.has(runId)) return false;
    if (lease.current() === runId) return true;
    if (pausedState?.runId === runId) return true;
    if (sessionStartedAt.has(runId) || runMeta.has(runId)) return true;
    for (const observation of observations.values()) {
      if (observation.runId === runId) return true;
    }
    return false;
  };
  const clearRun = (runId: string, finished: boolean) => {
    for (const [key, observation] of observations)
      if (observation.runId === runId) observations.delete(key);
    if (pausedState?.runId === runId) {
      pausedState = null;
      touchControlUpdatedAt();
    }
    rejectPauseWaiters(
      runId,
      toActionSentError({
        code: "cancelled",
        message: "桌面控制已停止。",
        actionSent: false,
      }),
    );
    lease.release(runId);
    // 手动停止仅释放控制权；同一Run的动作总额不能由模型自行重置。
    if (finished) {
      actionCounts.delete(runId);
      cancelledRuns.delete(runId);
      runMeta.delete(runId);
    }
    sessionStartedAt.delete(runId);
  };
  const joinRun = async (runId: string) => {
    const stopping = [...active].filter(
      ([, operation]) => operation.owner === runId,
    );
    for (const [controller] of stopping) controller.abort();
    await Promise.all(stopping.map(([, operation]) => operation.done));
  };
  const finishRun = (runId: string, stopBackend: boolean, finished = false) => {
    const existing = stoppingRuns.get(runId);
    if (existing) return existing;
    const pending = Promise.resolve()
      .then(async () => {
        await joinRun(runId);
        if (stopBackend) await executor.stop();
        else await executor.releaseRun?.(runId, { aborted: !finished });
        clearRun(runId, finished);
      })
      .finally(() => stoppingRuns.delete(runId));
    stoppingRuns.set(runId, pending);
    return pending;
  };
  const treeLimits = () => {
    const values = governance();
    return {
      maxDepth:
        values.axMaxDepth ?? AGENT_GOVERNANCE_DEFAULTS.computerUseAxMaxDepth,
      maxChildren:
        values.axMaxChildren ??
        AGENT_GOVERNANCE_DEFAULTS.computerUseAxMaxChildren,
      titleMaxChars:
        values.axTitleMaxChars ??
        AGENT_GOVERNANCE_DEFAULTS.computerUseAxTitleMaxChars,
      valueMaxChars:
        values.axValueMaxChars ??
        AGENT_GOVERNANCE_DEFAULTS.computerUseAxValueMaxChars,
      maxActions:
        values.axMaxActions ??
        AGENT_GOVERNANCE_DEFAULTS.computerUseAxMaxActions,
    };
  };
  const observationKey = (app: ParsedAppRef, context?: CuRequestContext) =>
    JSON.stringify([
      context?.runId ?? "",
      app.pid ?? null,
      app.bundleId ?? null,
      app.name ?? null,
      app.windowId ?? 0,
      app.displayId ?? null,
    ]);

  const ensureAvailable = (): CuToolResult | undefined =>
    disposed
      ? errorResult("unavailable", "桌面控制服务已关闭")
      : executor.available
        ? undefined
        : errorResult(
            "unavailable",
            executor.unavailableReason ?? "执行器不可用",
          );

  const checkActionCount = (runId: string): CuToolResult | undefined => {
    const maximum = governance().maxActionsPerRun;
    const count = actionCounts.get(runId) ?? 0;
    return count >= maximum
      ? errorResult(
          "action_limit",
          `本轮 run 已执行 ${count} 个动作，达到上限 ${maximum}（设置可调 computerUseMaxActionsPerRun）。`,
          { retry: "never" },
        )
      : undefined;
  };

  /** 会话与动作治理：租约互斥 + 会话时长 + 单 run 动作上限。 */
  const governAction = (runId: string): CuToolResult | undefined => {
    if (cancelledRuns.has(runId))
      return errorResult("cancelled", "桌面控制已由用户取消。", {
        actionSent: false,
        retry: "never",
      });
    if (replacing || stoppingRuns.has(runId))
      return errorResult("controller_busy", "桌面控制正在停止或切换后端");
    const limited = checkActionCount(runId);
    if (limited) return limited;
    const gov = governance();
    const acquired = lease.acquire(runId);
    if (!acquired.ok) {
      return errorResult("controller_busy", acquired.message, {
        owner: acquired.owner,
        retry: "never",
      });
    }
    touchControlUpdatedAt();
    const now = Date.now();
    const startedAt = sessionStartedAt.get(runId) ?? now;
    sessionStartedAt.set(runId, startedAt);
    if (now - startedAt > gov.sessionMaxMs) {
      return errorResult("session_expired", "控制会话时长超限", {
        retry: "never",
      });
    }
    return undefined;
  };

  const bumpActionCount = (runId: string): CuToolResult | undefined => {
    const limited = checkActionCount(runId);
    if (limited) return limited;
    actionCounts.set(runId, (actionCounts.get(runId) ?? 0) + 1);
    return undefined;
  };

  const withTimeout = async <T>(
    label: string,
    run: (operation: CuOperationContext) => Promise<T>,
    context?: CuRequestContext,
    raster?: CuRaster,
    mayHaveSent = false,
    binding?: string,
    expectedElement?: Pick<AxNode, "role" | "title">,
  ): Promise<T> => {
    if (
      disposed ||
      replacing ||
      (context?.runId && stoppingRuns.has(context.runId))
    )
      throw toActionSentError({
        code: "cancelled",
        message: "桌面控制正在关闭或切换，操作未下发",
        actionSent: false,
      });
    const controller = new AbortController();
    let timedOut = false;
    const cancel = () => controller.abort();
    context?.signal?.addEventListener("abort", cancel, { once: true });
    if (context?.signal?.aborted) cancel();
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    active.set(controller, { owner: context?.runId, done });
    const timeoutMs = governance().actionTimeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      cancel();
    }, timeoutMs);
    let entered = false;
    try {
      controller.signal.throwIfAborted();
      entered = true;
      const result = await run({
        signal: controller.signal,
        timeoutMs,
        raster,
        binding: binding ?? raster?.binding,
        expectedElement,
        treeLimits: treeLimits(),
        maxOutputBytes:
          governance().processMaxOutputBytes ??
          AGENT_GOVERNANCE_DEFAULTS.processMaxOutputBytes,
        screenshotMaxBytes: governance().screenshotMaxBytes,
        inputDelayMs:
          governance().inputDelayMs ??
          AGENT_GOVERNANCE_DEFAULTS.computerUseInputDelayMs,
        ...(context?.runId ? { sessionId: context.runId } : {}),
        ...(context?.deliveryMode
          ? { deliveryMode: context.deliveryMode }
          : {}),
        ...(context?.elementToken
          ? { elementToken: context.elementToken }
          : {}),
        ...(context?.uiTreeRevision !== undefined
          ? { uiTreeRevision: context.uiTreeRevision }
          : {}),
        ...(context?.fromZoom !== undefined
          ? { fromZoom: context.fromZoom }
          : {}),
      });
      controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      if ((error as { code?: string })?.code === "input_cleanup_failed")
        throw error;
      if (!controller.signal.aborted) throw error;
      throw toActionSentError({
        code: timedOut ? "timeout" : "cancelled",
        message: timedOut
          ? `${label} 超时（${timeoutMs}ms）`
          : `${label} 已取消`,
        actionSent: entered && mayHaveSent,
      });
    } finally {
      clearTimeout(timer);
      active.delete(controller);
      finish();
      context?.signal?.removeEventListener("abort", cancel);
    }
  };

  /** 统一的失败 → CallToolResult 映射（含 actionSent 语义）。 */
  const failureOf = (error: unknown): CuToolResult => {
    if (error instanceof Error && "code" in error) {
      const actionError = error as CuActionError;
      return errorResult(actionError.code ?? "internal", error.message, {
        ...(actionError.actionSent !== undefined
          ? {
              actionSent: actionError.actionSent,
              retry: actionError.retry ?? "reobserve",
            }
          : {}),
      });
    }
    return errorResult(
      "internal",
      error instanceof Error ? error.message : String(error),
    );
  };

  /** 校验并解析动作目标（相对最新观察/raster）。 */
  const resolveActionTarget = (
    rawTarget: RawTarget | undefined,
    latest: LatestObservation | undefined,
    context?: CuRequestContext,
  ): {
    target?: ReturnType<typeof parseTarget> | undefined;
    error?: CuToolResult;
  } => {
    let parsed: ReturnType<typeof parseTarget> | undefined;
    try {
      parsed = rawTarget ? parseTarget(rawTarget) : undefined;
    } catch (error) {
      return {
        error: errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
    if (!parsed) return {};
    if (parsed.kind === "element" && context?.elementToken) {
      return { target: parsed };
    }
    if (!latest) {
      return {
        error: errorResult(
          "element_stale",
          "尚无观察基准：先调用 mcp__computer-use__get_app_state 建立观察树。",
        ),
      };
    }
    if (parsed.kind === "element" && latest.hasDiff) {
      return { target: parsed };
    }
    if (
      parsed.kind === "coordinate" &&
      context?.fromZoom &&
      latest.zoomActive
    ) {
      return { target: parsed };
    }
    if (
      parsed.kind === "element" &&
      latest.treeLimits &&
      JSON.stringify(latest.treeLimits) !== JSON.stringify(treeLimits())
    )
      return {
        error: errorResult(
          "element_stale",
          "AX观察限制已修改，请重新观察后使用元素索引",
        ),
      };
    const claimedFrameId =
      typeof rawTarget?.frameId === "string" ? rawTarget.frameId : undefined;
    const raster = latest.raster;
    if (parsed.kind === "coordinate" && !raster) {
      return {
        error: errorResult(
          "element_stale",
          "坐标动作需要先有截图帧：先调用 mcp__computer-use__screenshot。",
        ),
      };
    }
    // 绑定基准 = 最新 raster（无 raster 时以观察态伪帧兜底，元素寻址不受影响）。
    // 目标显式声称 frameId 时以其为准——与最新帧不一致即判过期（element_stale）。
    const baseFrame = {
      frameId: raster?.frameId ?? `state-${latest.stateId}`,
      width: raster?.width ?? Number.POSITIVE_INFINITY,
      height: raster?.height ?? Number.POSITIVE_INFINITY,
      elementIndexes: latest.elementIndexes,
    };
    const claimed = claimedFrameId
      ? { ...baseFrame, frameId: claimedFrameId }
      : baseFrame;
    const verdict = validateTarget(parsed, claimed, baseFrame);
    if (!verdict.ok) {
      return {
        error: errorResult(verdict.code, verdict.message, {
          retry: verdict.retry,
        }),
      };
    }
    return { target: parsed };
  };

  const attachRaster = (
    raster: CuRaster,
    structured: Record<string, unknown>,
  ): {
    structured: Record<string, unknown>;
    content: CuContentBlock[];
    text: string;
  } => {
    return {
      structured: {
        ...structured,
        has_image: true,
        image: {
          mimeType: raster.mimeType,
          width: raster.width,
          height: raster.height,
          frameId: raster.frameId,
          bounds: raster.bounds ?? null,
        },
      },
      content: [
        { type: "image", mimeType: raster.mimeType, data: raster.base64 },
      ],
      text: `（附截图 ${raster.width}x${raster.height}，frameId=${raster.frameId}；坐标只能引用这一帧。）`,
    };
  };

  return {
    async requestAccess(context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      bindMetaFromContext(context?.runId, context);
      try {
        await waitIfPaused(context?.runId, context?.signal);
        const status = await withTimeout(
          "request_access",
          (operation) => executor.accessStatus(operation),
          context,
        );
        const pending =
          status.accessibility !== "granted" ||
          status.screen !== "granted" ||
          status.automation === "denied";
        return okResult(
          `辅助功能：${status.accessibility}；屏幕录制：${status.screen}${
            status.automation ? `；自动化：${status.automation}` : ""
          }。${status.hint}${
            pending
              ? " 仍有权限未授予：若用户正在系统设置里操作，请在 2–3 秒后再次调用 request_access，不要结束回合。"
              : ""
          }`,
          {
            permissionStatus: {
              accessibility: status.accessibility,
              screen: status.screen,
              ...(status.postEvents ? { postEvents: status.postEvents } : {}),
              ...(status.automation ? { automation: status.automation } : {}),
              pending,
            },
            hint: status.hint,
            pending,
          },
        );
      } catch (error) {
        return failureOf(error);
      }
    },

    async listApps(context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      bindMetaFromContext(context?.runId, context);
      try {
        await waitIfPaused(context?.runId, context?.signal);
        const apps = await withTimeout(
          "list_apps",
          (operation) => executor.listApps(operation),
          context,
        );
        const text = apps
          .map(
            (a) =>
              `- ${a.name ?? "(未命名)"}（bundle_id=${a.bundleId ?? "?"}, pid=${a.pid}${a.active ? ", active" : ""}）`,
          )
          .join("\n");
        return okResult(`应用清单（${apps.length}）：\n${text}`, { apps });
      } catch (error) {
        return failureOf(error);
      }
    },

    async listWindows(appRefRaw: unknown, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      bindMetaFromContext(context?.runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        await waitIfPaused(context?.runId, context?.signal);
        const windows = await withTimeout(
          "list_windows",
          (operation) => executor.listWindows(appRef, operation),
          context,
        );
        const text = windows
          .map(
            (w) =>
              `- window_id=${w.windowId} "${w.title ?? ""}"${w.subrole ? ` subrole=${w.subrole}` : "（无 subrole：CoreGraphics 合并行，不可绑定）"}${w.main ? " [main]" : ""}${w.focused ? " [focused]" : ""}`,
          )
          .join("\n");
        return okResult(`窗口清单（${windows.length}）：\n${text}`, {
          windows,
        });
      } catch (error) {
        return failureOf(error);
      }
    },

    async getState(
      appRefRaw: unknown,
      input: {
        includeScreenshot?: boolean | undefined;
        query?: string | undefined;
        since?: string | undefined;
        maxElements?: number | undefined;
        maxDepth?: number | undefined;
        maxDimension?: number | undefined;
      },
      context,
    ) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      bindMetaFromContext(context?.runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        await waitIfPaused(context?.runId, context?.signal);
        const observation = await withTimeout(
          "get_app_state",
          (operation) =>
            executor.observe(appRef, {
              ...operation,
              ...(input.query ? { query: input.query } : {}),
              ...(input.since ? { since: input.since } : {}),
              ...(input.maxElements !== undefined
                ? { maxElements: input.maxElements }
                : {}),
              ...(input.maxDepth !== undefined
                ? { maxDepth: input.maxDepth }
                : {}),
            }),
          context,
        );
        stateSeq += 1;
        const formatted = formatAxTree({
          app: observation.app,
          window: observation.window,
          root: observation.root,
          stateId: observation.snapshotId ?? `s-${stateSeq}`,
          maxBytes: governance().observeMaxBytes,
        });
        const flat = observation.accessibility
          ? []
          : flattenAxTree(observation.root);
        const previous = observations.get(observationKey(appRef, context));
        const hasDiff = Boolean(observation.treeDiff);
        const indexSet = new Set(flat.map((row) => row.index));
        if (hasDiff && previous) {
          for (const idx of previous.elementIndexes) indexSet.add(idx);
        }
        const latest: LatestObservation = {
          runId: context?.runId,
          stateId: formatted.structuredContent.state_id,
          app: observation.app,
          window: observation.window,
          treeLimits: observation.treeLimits,
          binding: observation.binding,
          snapshotId: observation.snapshotId,
          hasDiff,
          elementIndexes: indexSet,
          elementNodes: new Map(flat.map((row) => [row.index, row.node])),
          ...(previous?.raster && hasDiff ? { raster: previous.raster } : {}),
        };
        observations.set(observationKey(appRef, context), latest);
        const observeBudget = governance().observeMaxBytes;
        const cappedTreeMarkdown = observation.treeMarkdown
          ? capObserveText(observation.treeMarkdown, observeBudget)
          : undefined;
        const cappedTreeDiff = observation.treeDiff
          ? capObserveText(observation.treeDiff, observeBudget)
          : undefined;
        let structured: Record<string, unknown> = {
          ...formatted.structuredContent,
          elements: formatted.rows,
          ...(observation.accessibility
            ? { accessibility: observation.accessibility }
            : {}),
          ...(observation.snapshotId
            ? { snapshot_id: observation.snapshotId }
            : {}),
          ...(observation.uiTreeRevision !== undefined
            ? { ui_tree_revision: observation.uiTreeRevision }
            : {}),
          ...(cappedTreeMarkdown ? { tree_markdown: cappedTreeMarkdown } : {}),
          ...(cappedTreeDiff ? { tree_diff: cappedTreeDiff } : {}),
          ...(observation.sinceStatus
            ? { since_status: observation.sinceStatus }
            : {}),
          ...(observation.query ? { query: observation.query } : {}),
          ...(observation.elementCount !== undefined
            ? { element_count: observation.elementCount }
            : {}),
          ...(observation.filteredElementCount !== undefined
            ? { filtered_element_count: observation.filteredElementCount }
            : {}),
          ...(observation.truncated ? { truncated: true } : {}),
          ...(observation.observations
            ? { observations: observation.observations }
            : {}),
        };
        let extraContent: CuContentBlock[] = [];
        let suffix = "";
        if (input.includeScreenshot) {
          try {
            // 观察与截图之间存在暂停窗口：接管用户可能已开始操作，截图前必须重新检查。
            await waitBeforeCapture(context?.runId, context?.signal);
            const raster = await withTimeout(
              "screenshot",
              async (operation) =>
                fitRasterPreview(
                  await executor.capture(appRef, {
                    ...operation,
                    ...(input.maxDimension !== undefined
                      ? { maxDimension: input.maxDimension }
                      : {}),
                  }),
                  governance().screenshotMaxBytes,
                ),
              context,
              undefined,
              false,
              latest.binding,
            );
            if (raster.blackFrame) {
              suffix =
                "（警告：截屏为全黑——本应用可能缺少「屏幕录制」权限；树观察不受影响。）";
            } else {
              latest.raster = raster;
              const attached = attachRaster(raster, structured);
              structured = attached.structured;
              extraContent = attached.content;
              suffix = attached.text;
            }
          } catch (error) {
            const code = (error as { code?: string }).code;
            // 观察以文本为主通路：像素不可信时降级为「只给树」，不让整轮观察失败。
            if (code !== "occluded" && code !== "image_budget_exceeded")
              throw error;
            suffix = `（${error instanceof Error ? error.message : String(error)}；本次仅返回无障碍树。）`;
          }
        }
        const bodyText = cappedTreeDiff
          ? capObserveText(
              `[diff${observation.snapshotId ? ` snapshot=${observation.snapshotId}` : ""}]\n${cappedTreeDiff}`,
              observeBudget,
            )
          : formatted.text;
        return okResult(`${bodyText}\n${suffix}`, structured, extraContent);
      } catch (error) {
        return failureOf(error);
      }
    },

    async screenshot(appRefRaw: unknown, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      bindMetaFromContext(context?.runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        await waitBeforeCapture(context?.runId, context?.signal);
        const raster = await withTimeout(
          "screenshot",
          async (operation) =>
            fitRasterPreview(
              await executor.capture(appRef, operation),
              governance().screenshotMaxBytes,
            ),
          context,
        );
        if (raster.blackFrame) {
          // 内容判定优先于权限查询：黑帧按无「屏幕录制」权限处理并给引导
          return errorResult(
            "permission_denied",
            "截屏内容为全黑：本应用很可能没有「屏幕录制」权限。请在 系统设置 → 隐私与安全性 → 屏幕录制 里勾选本应用后重试。",
          );
        }
        const key = observationKey(appRef, context);
        const latest = observations.get(key) ?? {
          runId: context?.runId,
          stateId: `s-${++stateSeq}`,
          app: appRef,
          window: {},
          elementIndexes: new Set<number>(),
          elementNodes: new Map<number, AxNode>(),
        };
        latest.raster = raster;
        latest.binding = raster.binding;
        observations.set(key, latest);
        const attached = attachRaster(raster, {
          state_id: latest?.stateId ?? null,
          ...(raster.app ? { app: raster.app } : {}),
        });
        return okResult(
          `已截取目标窗口 ${raster.width}x${raster.height}（frameId=${raster.frameId}）。${attached.text}`,
          attached.structured,
          attached.content,
        );
      } catch (error) {
        return failureOf(error);
      }
    },

    async click(
      appRefRaw: unknown,
      rawTarget: RawTarget,
      runId: string,
      context,
    ) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const latest = observations.get(observationKey(appRef, context));
      const resolvedContext: CuRequestContext = {
        ...context,
        runId,
        ...(typeof rawTarget?.element_token === "string"
          ? { elementToken: rawTarget.element_token }
          : {}),
      };
      const { target, error } = resolveActionTarget(
        rawTarget,
        latest,
        resolvedContext,
      );
      if (error) return error;
      if (!target)
        return errorResult("invalid_target", "click 需要有效的目标参数。");
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const reGoverned = governAction(runId);
      if (reGoverned) return reGoverned;
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          "click",
          (operation) => executor.click(appRef, target, operation),
          resolvedContext,
          latest?.raster,
          true,
          latest?.binding,
          target.kind === "element"
            ? latest?.elementNodes.get(target.index)
            : undefined,
        );
        return toDriverActionToolResult(result, "click", latest);
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async typeText(
      appRefRaw: unknown,
      text: string,
      rawTarget: RawTarget | undefined,
      runId: string,
      context?: CuRequestContext,
    ) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const latest = observations.get(observationKey(appRef, context));
      const resolvedContext: CuRequestContext = {
        ...context,
        runId,
        ...(typeof rawTarget?.element_token === "string"
          ? { elementToken: rawTarget.element_token }
          : {}),
      };
      const { target, error } = resolveActionTarget(
        rawTarget,
        latest,
        resolvedContext,
      );
      if (error) return error;
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const reGoverned = governAction(runId);
      if (reGoverned) return reGoverned;
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          "type",
          (operation) => executor.typeText(appRef, text, target, operation),
          resolvedContext,
          latest?.raster,
          true,
          latest?.binding,
          target?.kind === "element"
            ? latest?.elementNodes.get(target.index)
            : undefined,
        );
        return toDriverActionToolResult(result, "type", latest);
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async readClipboard(context?: CuRequestContext) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.readClipboard)
        return errorResult("unavailable", "此后端不提供剪贴板读取");
      bindMetaFromContext(context?.runId, context);
      try {
        await waitIfPaused(context?.runId, context?.signal);
        const result = await withTimeout(
          "clipboard_read",
          (operation) => executor.readClipboard!(operation),
          context,
        );
        return okResult(result.text, { text: result.text });
      } catch (error) {
        return failureOf(error);
      }
    },

    async writeClipboard(
      text: string,
      runId: string,
      context?: CuRequestContext,
    ) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.writeClipboard)
        return errorResult("unavailable", "此后端不提供剪贴板写入");
      if (text.length > 1_000_000)
        return errorResult("invalid_argument", "剪贴板文本超过允许长度");
      bindMetaFromContext(runId, context);
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const reGoverned = governAction(runId);
      if (reGoverned) return reGoverned;
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          "clipboard_write",
          (operation) => executor.writeClipboard!(text, operation),
          { ...context, runId },
        );
        return okResult(result.written ? "已写入剪贴板" : "剪贴板写入失败", {
          written: result.written,
        });
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async listDisplays(context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.listDisplays)
        return errorResult("unavailable", "此后端不提供显示器发现");
      bindMetaFromContext(context?.runId, context);
      try {
        await waitIfPaused(context?.runId, context?.signal);
        const displays = await withTimeout(
          "list_displays",
          (operation) => executor.listDisplays!(operation),
          context,
        );
        return okResult(JSON.stringify(displays), {
          displays,
          backend: executor.id,
        });
      } catch (error) {
        return failureOf(error);
      }
    },

    async perform(appRaw, action, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.perform)
        return errorResult("unavailable", "此后端不提供该输入原语");
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      let app: ParsedAppRef;
      try {
        app = parseAppRef(appRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const latest = observations.get(observationKey(app, context));
      const targets =
        action.kind === "drag"
          ? [action.from, action.to]
          : "target" in action && action.target
            ? [action.target]
            : [];
      const resolvedContext: CuRequestContext = {
        ...context,
        runId,
        ...(action.kind !== "focus" && action.deliveryMode
          ? { deliveryMode: action.deliveryMode }
          : {}),
        ...("fromZoom" in action && action.fromZoom !== undefined
          ? { fromZoom: action.fromZoom }
          : {}),
      };
      for (const target of targets) {
        const raw =
          target.kind === "element"
            ? { type: "element", index: target.index }
            : {
                type: "coordinate",
                x: target.x,
                y: target.y,
                frameId: target.frameId,
              };
        const resolved = resolveActionTarget(raw, latest, resolvedContext);
        if (resolved.error) return resolved.error;
      }
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const reGoverned = governAction(runId);
      if (reGoverned) return reGoverned;
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          action.kind,
          (operation) => executor.perform!(app, action, operation),
          resolvedContext,
          latest?.raster,
          true,
          latest?.binding,
        );
        return toDriverActionToolResult(result, action.kind, latest);
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async setValue(appRefRaw, params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.setValue)
        return errorResult("unavailable", "此后端不提供 set_value");
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const latest = observations.get(observationKey(appRef, context));
      const resolvedContext: CuRequestContext = {
        ...context,
        runId,
        ...(params.elementToken ? { elementToken: params.elementToken } : {}),
        ...(params.uiTreeRevision !== undefined
          ? { uiTreeRevision: params.uiTreeRevision }
          : {}),
      };
      const resolved = params.target
        ? resolveActionTarget(params.target, latest, resolvedContext)
        : {};
      if (resolved.error) return resolved.error;
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          "set_value",
          (operation) =>
            executor.setValue!(
              appRef,
              {
                target: resolved.target,
                elementToken: params.elementToken,
                value: params.value,
                uiTreeRevision: params.uiTreeRevision,
              },
              operation,
            ),
          resolvedContext,
          latest?.raster,
          true,
          latest?.binding,
        );
        return toDriverActionToolResult(result, "set_value", latest);
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async invokeMenu(appRefRaw, params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.invokeMenu)
        return errorResult("unavailable", "此后端不提供 invoke_menu");
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const latest = observations.get(observationKey(appRef, context));
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          "invoke_menu",
          (operation) => executor.invokeMenu!(appRef, params, operation),
          { ...context, runId, deliveryMode: params.deliveryMode },
          latest?.raster,
          true,
          latest?.binding,
        );
        return toDriverActionToolResult(result, "invoke_menu", latest);
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async zoom(appRefRaw, params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.zoom)
        return errorResult("unavailable", "此后端不提供 zoom");
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const key = observationKey(appRef, context);
      const latest = observations.get(key);
      try {
        await waitIfPaused(runId, context?.signal);
        const result = await withTimeout(
          "zoom",
          (operation) => executor.zoom!(appRef, params, operation),
          { ...context, runId },
          latest?.raster,
          false,
          latest?.binding,
        );
        if (latest) latest.zoomActive = true;
        return toDriverActionToolResult(result, "zoom", latest);
      } catch (error) {
        return failureOf(error);
      }
    },

    async verifyState(appRefRaw, params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.verifyState)
        return errorResult("unavailable", "此后端不提供 verify_state");
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef;
      try {
        appRef = parseAppRefSafe(appRefRaw);
      } catch (error) {
        return errorResult(
          "invalid_target",
          error instanceof Error ? error.message : String(error),
        );
      }
      const latest = observations.get(observationKey(appRef, context));
      try {
        await waitIfPaused(runId, context?.signal);
        const result = await withTimeout(
          "verify_state",
          (operation) => executor.verifyState!(appRef, params, operation),
          { ...context, runId },
          latest?.raster,
          false,
          latest?.binding,
        );
        return toDriverActionToolResult(result, "verify_state", latest);
      } catch (error) {
        return failureOf(error);
      }
    },

    async runSteps(appRefRaw, params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.runSteps)
        return errorResult("unavailable", "此后端不提供 run_steps");
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      let appRef: ParsedAppRef | undefined;
      if (appRefRaw !== undefined) {
        try {
          appRef = parseAppRefSafe(appRefRaw);
        } catch (error) {
          return errorResult(
            "invalid_target",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      const latest = appRef
        ? observations.get(observationKey(appRef, context))
        : undefined;
      acting = true;
      try {
        const result = await withTimeout(
          "run_steps",
          (operation) => executor.runSteps!(appRef, params, operation),
          { ...context, runId, deliveryMode: params.deliveryMode },
          latest?.raster,
          true,
          latest?.binding,
        );
        return toDriverActionToolResult(result, "run_steps", latest);
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async runScript(params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.runScript)
        return errorResult("unavailable", "此后端不提供 run_script");
      if (cancelledRuns.has(runId))
        return errorResult("cancelled", "桌面控制已由用户取消。", {
          actionSent: false,
          retry: "never",
        });
      bindMetaFromContext(runId, context);
      if (acting)
        return errorResult("controller_busy", "另一个桌面动作尚未结束");
      const governed = governAction(runId);
      if (governed) return governed;
      try {
        await waitIfPaused(runId, context?.signal);
      } catch (pauseError) {
        return failureOf(pauseError);
      }
      const limited = bumpActionCount(runId);
      if (limited) return limited;
      acting = true;
      try {
        const result = await withTimeout(
          "run_script",
          (operation) => executor.runScript!(params, operation),
          { ...context, runId },
          undefined,
          true,
        );
        return toDriverActionToolResult(result, "run_script");
      } catch (error) {
        return failureOf(error);
      } finally {
        acting = false;
      }
    },

    async setCursorOverlay(params, runId, context) {
      const unavailable = ensureAvailable();
      if (unavailable) return unavailable;
      if (!executor.setCursorOverlay)
        return errorResult("unavailable", "此后端不提供光标覆盖层控制");
      try {
        const result = await withTimeout(
          "set_agent_cursor",
          (operation) => executor.setCursorOverlay!(params, operation),
          { ...context, runId },
        );
        return toDriverActionToolResult(result, "set_agent_cursor");
      } catch (error) {
        return failureOf(error);
      }
    },

    async stop(runId: string) {
      if (lease.current() && lease.current() !== runId)
        return errorResult("controller_busy", "只有持有方可以停止桌面控制");
      try {
        await finishRun(runId, true);
        return okResult("已停止桌面控制并释放租约。");
      } catch (error) {
        return failureOf(error);
      }
    },

    async releaseLease(runId: string) {
      await finishRun(runId, false, true);
    },

    setExecutor(next: ComputerUseExecutor) {
      if (disposed || replacing) return;
      observations.clear();
      executor = next;
    },
    async replaceExecutor(next, runId) {
      if (disposed) return errorResult("unavailable", "桌面控制服务已关闭");
      if (replacing || stoppingRuns.size)
        return errorResult("controller_busy", "桌面控制正在停止或切换后端");
      if (lease.current() && lease.current() !== runId)
        return errorResult(
          "controller_busy",
          "其它Run持有桌面控制权，不能切换后端",
        );
      if (acting)
        return errorResult(
          "controller_busy",
          "输入尚未结束，请先停止控制再切换后端",
        );
      replacing = true;
      try {
        for (const controller of active.keys()) controller.abort();
        await Promise.all(
          [...active.values()].map((operation) => operation.done),
        );
        await executor.stop();
        observations.clear();
        executor = next;
        return okResult(`已选择桌面后端 ${next.id}，请重新观察建立该后端的帧`, {
          backend: next.id,
        });
      } catch (error) {
        return failureOf(error);
      } finally {
        replacing = false;
      }
    },

    bindRunMeta(runId, meta) {
      bindMetaFromContext(runId, meta);
    },

    getControlStatus(filter) {
      return snapshotControlStatus(filter);
    },

    async pauseControl(input) {
      if (disposed) {
        return {
          ok: false,
          statusCode: 503,
          code: "unavailable",
          message: "桌面控制服务已关闭。",
        };
      }
      const resolved = resolveTargetRunId(input);
      if (!resolved.ok) return resolved.error;
      const targetRunId = resolved.runId ?? input.runId;
      if (!targetRunId) {
        return {
          ok: false,
          statusCode: 409,
          code: "not_active",
          message: "当前没有运行中的电脑控制会话。",
        };
      }
      if (!isKnownActiveRun(targetRunId)) {
        return {
          ok: false,
          statusCode: 409,
          code: "not_active",
          message: "该运行没有活动的电脑控制会话，无法暂停。",
        };
      }
      const acquired = lease.acquire(targetRunId);
      if (!acquired.ok) {
        return {
          ok: false,
          statusCode: 409,
          code: "controller_busy",
          message: acquired.message,
        };
      }
      bindMetaFromContext(targetRunId, {
        instanceId: input.instanceId,
        taskId: input.taskId,
      });
      if (!sessionStartedAt.has(targetRunId)) {
        sessionStartedAt.set(targetRunId, Date.now());
      }
      const reason = input.reason?.trim() || "用户暂停并接管桌面";
      if (!pausedState || pausedState.runId !== targetRunId) {
        const nowMs = Date.now();
        pausedState = {
          runId: targetRunId,
          reason,
          pausedAt: new Date(nowMs).toISOString(),
          pausedAtMs: nowMs,
        };
      } else if (input.reason?.trim()) {
        pausedState.reason = reason;
      }
      touchControlUpdatedAt();
      return {
        ok: true,
        state: snapshotControlStatus({ instanceId: input.instanceId }),
      };
    },

    async resumeControl(input) {
      if (disposed) {
        return {
          ok: false,
          statusCode: 503,
          code: "unavailable",
          message: "桌面控制服务已关闭。",
        };
      }
      if (!pausedState) {
        const current = lease.current();
        if (current) {
          const meta = runMeta.get(current);
          if (
            input.instanceId &&
            meta?.instanceId &&
            meta.instanceId !== input.instanceId
          ) {
            return {
              ok: false,
              statusCode: 403,
              code: "forbidden",
              message: "当前桌面控制会话不属于本实例。",
            };
          }
          return {
            ok: true,
            state: snapshotControlStatus({ instanceId: input.instanceId }),
          };
        }
        return {
          ok: false,
          statusCode: 409,
          code: "not_paused",
          message: "当前没有处于暂停状态的电脑控制会话。",
        };
      }
      const pausedRunId = pausedState.runId;
      const meta = runMeta.get(pausedRunId);
      if (
        input.instanceId &&
        meta?.instanceId &&
        meta.instanceId !== input.instanceId
      ) {
        return {
          ok: false,
          statusCode: 403,
          code: "forbidden",
          message: "当前桌面控制会话不属于本实例。",
        };
      }
      if (input.runId && input.runId !== pausedRunId) {
        return {
          ok: false,
          statusCode: 409,
          code: "controller_busy",
          message: `当前暂停的控制会话属于 ${pausedRunId}。`,
        };
      }
      if (input.taskId && meta?.taskId && meta.taskId !== input.taskId) {
        return {
          ok: false,
          statusCode: 409,
          code: "controller_busy",
          message: "当前暂停的控制会话属于其它任务。",
        };
      }
      const pausedDurationMs = Math.max(0, Date.now() - pausedState.pausedAtMs);
      const startedAt = sessionStartedAt.get(pausedRunId);
      if (startedAt !== undefined) {
        sessionStartedAt.set(pausedRunId, startedAt + pausedDurationMs);
      }
      pausedState = null;
      touchControlUpdatedAt();
      resolvePauseWaiters(pausedRunId);
      return {
        ok: true,
        state: snapshotControlStatus({ instanceId: input.instanceId }),
      };
    },

    async cancelControl(input) {
      if (disposed) {
        return {
          ok: false,
          statusCode: 503,
          code: "unavailable",
          message: "桌面控制服务已关闭。",
        };
      }
      const resolved = resolveTargetRunId(input);
      if (!resolved.ok) return resolved.error;
      const targetRunId = resolved.runId;
      if (!targetRunId) {
        return {
          ok: true,
          cancelled: false,
          state: snapshotControlStatus({ instanceId: input.instanceId }),
        };
      }
      const reason = input.reason?.trim() || "桌面控制已由用户取消。";
      cancelledRuns.add(targetRunId);
      pausedState = null;
      touchControlUpdatedAt();
      rejectPauseWaiters(
        targetRunId,
        toActionSentError({
          code: "cancelled",
          message: reason,
          actionSent: false,
        }),
      );
      await finishRun(targetRunId, false);
      return {
        ok: true,
        cancelled: true,
        state: snapshotControlStatus({ instanceId: input.instanceId }),
      };
    },

    async dispose() {
      disposed = true;
      pausedState = null;
      for (const waiter of [...pauseWaiters]) {
        waiter.cleanup();
        waiter.reject(
          toActionSentError({
            code: "cancelled",
            message: "桌面控制服务已关闭。",
            actionSent: false,
          }),
        );
      }
      for (const controller of active.keys()) controller.abort();
      await Promise.all(
        [...active.values()].map((operation) => operation.done),
      );
      observations.clear();
      try {
        await executor.stop();
      } catch {
        // 进程退出路径，吞掉执行器清理错误
      }
    },
  };
}

function parseAppRefSafe(raw: unknown): ParsedAppRef {
  return parseAppRef(raw);
}
