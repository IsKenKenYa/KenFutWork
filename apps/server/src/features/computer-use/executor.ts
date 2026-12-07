/**
 * Computer Use 执行器缝（A→B 档换实现不换协议）。
 *
 * 里程碑 1 的 A 档：macOS = nut-js（截屏/输入注入）+ JXA（AX 树读取）；
 * 其余平台 = unavailable 执行器（工具显式报不可用，fail loud 不摆空壳）。
 * P3 的 B 档（独立 helper 进程 + unix socket broker）实现同一接口即可替换。
 */

import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import type { AxAppRef, AxNode, AxWindowRef } from "./ax-tree.js";
import type { CuTarget, ParsedAppRef } from "./target.js";

export interface CuAppInfo {
  pid: number | null;
  name: string | null;
  bundleId: string | null;
  active: boolean;
  running?: boolean;
  launchPath?: string | null;
}

export interface CuWindowRow {
  windowId: number;
  title: string | null;
  /** 存在与否区分「AX 真窗口」与「CoreGraphics 合并行」（macOS）。 */
  subrole: string | null;
  bounds: [number, number, number, number] | null;
  main: boolean;
  focused: boolean;
  pid?: number;
  appName?: string | null;
  isOnScreen?: boolean;
}

export interface CuObservation {
  /** 平台持有的进程/窗口身份，下一动作必须仍对应该观察。 */
  binding?: string;
  app: AxAppRef;
  window: AxWindowRef;
  root: AxNode;
  accessibility?: { state: "unavailable"; reason: string };
  treeLimits?: CuTreeLimits | undefined;
  /** cua-driver 快照与差量观察元数据。 */
  snapshotId?: string;
  uiTreeRevision?: number;
  treeMarkdown?: string;
  treeDiff?: string;
  sinceStatus?: string;
  query?: string;
  elementCount?: number;
  filteredElementCount?: number;
  truncated?: boolean;
  elementTokens?: Record<number, string>;
  observations?: unknown[];
}

export interface CuTreeLimits {
  maxDepth: number;
  maxChildren: number;
  titleMaxChars: number;
  valueMaxChars: number;
  maxActions: number;
}

export const CU_AX_DEFAULT_LIMITS: CuTreeLimits = {
  maxDepth: AGENT_GOVERNANCE_DEFAULTS.computerUseAxMaxDepth,
  maxChildren: AGENT_GOVERNANCE_DEFAULTS.computerUseAxMaxChildren,
  titleMaxChars: AGENT_GOVERNANCE_DEFAULTS.computerUseAxTitleMaxChars,
  valueMaxChars: AGENT_GOVERNANCE_DEFAULTS.computerUseAxValueMaxChars,
  maxActions: AGENT_GOVERNANCE_DEFAULTS.computerUseAxMaxActions,
};

export interface CuRaster {
  /** 执行器在捕获时确认的应用身份；不得从请求参数回填。 */
  app?: AxAppRef;
  frameId: string;
  mimeType: "image/png";
  width: number;
  height: number;
  sourceWidth?: number | undefined;
  sourceHeight?: number | undefined;
  base64: string;
  /** 捕获内容黑帧检测结果（内容判定，不信权限查询单边结论）。 */
  blackFrame: boolean;
  /** 捕获时的全局逻辑坐标；像素与桌面坐标的映射依据，支持负坐标副屏。 */
  bounds?: [number, number, number, number];
  binding?: string;
  captureId?: string;
  snapshotId?: string;
}

export interface CuDisplay {
  id: string;
  name: string;
  bounds: [number, number, number, number];
  scaleFactor: number;
  primary: boolean;
}

export type CuEffectStatus =
  | "confirmed"
  | "partial"
  | "unverifiable"
  | "suspected_noop"
  | "refused";

export type CuDeliveryMode = "background" | "foreground";

export interface CuInputActionDeliveryOptions {
  deliveryMode?: CuDeliveryMode | undefined;
  fromZoom?: boolean | undefined;
  modifiers?: string[] | undefined;
}

export type CuInputAction =
  | {
      kind: "click";
      target: CuTarget;
      button: "left" | "right" | "middle";
      count: 1 | 2;
      deliveryMode?: CuDeliveryMode | undefined;
      fromZoom?: boolean | undefined;
      modifiers?: string[] | undefined;
    }
  | {
      kind: "move";
      target: CuTarget;
      deliveryMode?: CuDeliveryMode | undefined;
    }
  | {
      kind: "drag";
      from: CuTarget;
      to: CuTarget;
      deliveryMode?: CuDeliveryMode | undefined;
      fromZoom?: boolean | undefined;
      modifiers?: string[] | undefined;
    }
  | {
      kind: "scroll";
      direction: "up" | "down" | "left" | "right";
      amount: number;
      target?: CuTarget;
      deliveryMode?: CuDeliveryMode | undefined;
    }
  | {
      kind: "keys";
      keys: string[];
      deliveryMode?: CuDeliveryMode | undefined;
    }
  | { kind: "focus" };

export interface CuOperationContext {
  binding?: string | undefined;
  expectedElement?: Pick<AxNode, "role" | "title"> | undefined;
  signal: AbortSignal;
  timeoutMs?: number | undefined;
  treeLimits?: CuTreeLimits | undefined;
  maxOutputBytes?: number | undefined;
  /** 截图内联预算（字节）；截图 action 必须用它，不能复用进程输出预算。 */
  screenshotMaxBytes?: number | undefined;
  inputDelayMs?: number | undefined;
  raster?: CuRaster | undefined;
  sessionId?: string | undefined;
  deliveryMode?: CuDeliveryMode | undefined;
  elementToken?: string | undefined;
  uiTreeRevision?: number | undefined;
  captureId?: string | undefined;
  fromZoom?: boolean | undefined;
  query?: string | undefined;
  since?: string | undefined;
  maxElements?: number | undefined;
  maxDepth?: number | undefined;
  maxDimension?: number | undefined;
}

export interface CuActionResult {
  /** 动作是否已（可能已）到达目标 app。 */
  actionSent: boolean;
  detail: string;
  isError?: boolean | undefined;
  effect?: CuEffectStatus | undefined;
  route?: string | undefined;
  delivery?:
    | {
        mode: "background" | "foreground" | "not_applicable" | "unknown";
        deliveredCount?: number | null | undefined;
      }
    | undefined;
  committed?: "committed" | "not_committed" | "unproven" | null | undefined;
  evidence?:
    | Array<{ kind: string; detail?: string | null | undefined }>
    | undefined;
  escalation?: { target: string; reason: string } | null | undefined;
  hint?: string | null | undefined;
  nextCall?:
    | { tool: string; arguments: Record<string, unknown> }
    | null
    | undefined;
  refusal?: { code: string; message?: string | undefined } | null | undefined;
  images?: Array<{ mimeType: string; data: string }> | undefined;
  structured?: Record<string, unknown> | undefined;
}

export interface CuAccessSource {
  attribution?: string | undefined;
  embedded?: boolean | undefined;
  hostBundleId?: string | null | undefined;
  responsibleBundleId?: string | null | undefined;
  responsibleExecutable?: string | null | undefined;
  executable?: string | null | undefined;
  responsiblePid?: number | null | undefined;
  note?: string | undefined;
}

export interface CuAccessStatus {
  accessibility: "granted" | "denied" | "not_determined";
  screen: "granted" | "denied" | "not_determined";
  postEvents?: "granted" | "denied" | "not_determined";
  /** 自动化（AppleEvent → System Events）：JXA/AppleEvent 路径的授权状态。 */
  automation?: "granted" | "denied" | "not_determined";
  directCaptureStatus?: string | undefined;
  source?: CuAccessSource | undefined;
  hint: string;
}

export interface ComputerUseExecutor {
  /** 执行器标识（"macos-nutjs-jxa" / "unavailable"）。 */
  readonly id: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
  listApps(context?: CuOperationContext): Promise<CuAppInfo[]>;
  listWindows(
    appRef: ParsedAppRef,
    context?: CuOperationContext,
  ): Promise<CuWindowRow[]>;
  observe(
    appRef: ParsedAppRef,
    context?: CuOperationContext,
  ): Promise<CuObservation>;
  capture(
    appRef: ParsedAppRef,
    context?: CuOperationContext,
  ): Promise<CuRaster>;
  click(
    appRef: ParsedAppRef,
    target: CuTarget,
    context?: CuOperationContext,
  ): Promise<CuActionResult>;
  typeText(
    appRef: ParsedAppRef,
    text: string,
    target?: CuTarget,
    context?: CuOperationContext,
  ): Promise<CuActionResult>;
  readClipboard?(context?: CuOperationContext): Promise<{ text: string }>;
  writeClipboard?(
    text: string,
    context?: CuOperationContext,
  ): Promise<{ written: boolean }>;
  accessStatus(context?: CuOperationContext): Promise<CuAccessStatus>;
  listDisplays?(context: CuOperationContext): Promise<CuDisplay[]>;
  perform?(
    appRef: ParsedAppRef,
    action: CuInputAction,
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  setValue?(
    appRef: ParsedAppRef,
    params: {
      target?: CuTarget | undefined;
      elementToken?: string | undefined;
      value: string;
      uiTreeRevision?: number | undefined;
    },
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  invokeMenu?(
    appRef: ParsedAppRef,
    params: {
      path: string[];
      deliveryMode?: CuDeliveryMode | undefined;
    },
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  zoom?(
    appRef: ParsedAppRef,
    params: { x1: number; y1: number; x2: number; y2: number },
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  verifyState?(
    appRef: ParsedAppRef,
    params: {
      expect: Array<Record<string, unknown>>;
      includeScreenshot?: boolean | undefined;
    },
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  runSteps?(
    appRef: ParsedAppRef | undefined,
    params: {
      steps: Array<Record<string, unknown>>;
      delayMs?: number | undefined;
      deliveryMode?: CuDeliveryMode | undefined;
      foregroundFallback?: boolean | undefined;
      observe?: Record<string, unknown> | undefined;
    },
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  runScript?(
    params: {
      script: string;
      maxCalls?: number | undefined;
      timeoutMs?: number | undefined;
    },
    context: CuOperationContext,
  ): Promise<CuActionResult>;
  setCursorOverlay?(
    params: {
      enabled: boolean;
      theme?: string | undefined;
      badge?: string | undefined;
    },
    context?: CuOperationContext,
  ): Promise<CuActionResult>;
  releaseRun?(
    runId: string,
    options?: { aborted?: boolean | undefined },
  ): Promise<void>;
  stop(): Promise<void>;
}

export function createUnavailableExecutor(reason: string): ComputerUseExecutor {
  const refuse = async (): Promise<never> => {
    throw new Error(`Computer Use 在此环境不可用：${reason}`);
  };
  return {
    id: "unavailable",
    available: false,
    unavailableReason: reason,
    listApps: refuse,
    listWindows: refuse,
    observe: refuse,
    capture: refuse,
    click: refuse,
    typeText: refuse,
    accessStatus: refuse,
    stop: async () => {},
  };
}

/**
 * 平台分派：全平台统一基于 MIT `cua-driver` 原生守护执行，避免独立维护三套执行器。
 */
export async function createExecutorForPlatform(options: {
  platform?: NodeJS.Platform;
  actionTimeoutMs?: number;
  dataDir?: string;
  log?: (message: string) => void;
}): Promise<ComputerUseExecutor> {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") {
    return createUnavailableExecutor(
      `当前平台 ${platform} 尚未支持 Computer Use 执行器。`,
    );
  }
  try {
    const { resolveCuaDriverBinary, resolveCuaDriverEndpoint } = await import(
      "./cua-driver-location.js"
    );
    const { CuaDriverManager } = await import("./cua-driver-manager.js");
    const { createCuaDriverExecutor } = await import(
      "./executor-cua-driver.js"
    );
    const resolved = resolveCuaDriverBinary({ platform });
    if (!resolved.available) {
      return createUnavailableExecutor(resolved.reason);
    }
    const baseDir = options.dataDir ?? process.cwd();
    const manager = new CuaDriverManager({
      binaryPath: resolved.binaryPath,
      endpoint: resolveCuaDriverEndpoint(baseDir, platform),
      requestTimeoutMs: options.actionTimeoutMs,
    });
    return createCuaDriverExecutor({ manager, ownsManager: true });
  } catch (error) {
    options.log?.(
      `[computer-use] cua-driver 执行器加载失败：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return createUnavailableExecutor(
      `cua-driver 执行器加载失败（${
        error instanceof Error ? error.message : String(error)
      }）`,
    );
  }
}
