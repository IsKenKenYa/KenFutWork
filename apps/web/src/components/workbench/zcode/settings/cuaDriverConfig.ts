import {
  AGENT_GOVERNANCE_DEFAULTS,
  AGENT_GOVERNANCE_LIMITS,
  type InstanceSettings,
} from "@kenfutwork/shared";
import type {
  CuaPermissionStatusResult,
  IPluginManagementService,
} from "@zcode/services";
import { findCuaOfficialPlugin } from "@zcode/shared";
import type { PluginManagementState } from "@zui/store/pluginManagementStore.js";

export const CUA_CURSOR_BADGE_MODES = ["minimal", "verbose", "off"] as const;
export const CUA_CURSOR_TOGGLE_MODES = ["on", "off", "default"] as const;
export const CUA_CURSOR_ROTATE_MODES = [
  "heading",
  "lean",
  "off",
  "default",
] as const;
export const CUA_CURSOR_MOTION_STYLES = [
  "default",
  "signature_arc",
  "spring_settle",
  "magnetic",
  "comet_swoop",
  "adaptive",
  "classic",
] as const;
export const CUA_CURSOR_MOTION_TIMINGS = [
  "default",
  "native",
  "fitts",
  "fixed",
  "relaxed",
  "steady",
  "calm",
  "deliberate",
] as const;
export const CUA_FAST_PATH_MODES = ["off", "shadow", "guard", "on"] as const;
export const CUA_DELIVERY_MODES = ["background", "foreground"] as const;
export const CUA_CURSOR_EFFECT_NAMES = [
  "trail",
  "glow",
  "magnet",
  "ripple",
  "squish",
] as const;

export type CuaCursorBadgeMode = (typeof CUA_CURSOR_BADGE_MODES)[number];
export type CuaCursorToggleMode = (typeof CUA_CURSOR_TOGGLE_MODES)[number];
export type CuaCursorRotateMode = (typeof CUA_CURSOR_ROTATE_MODES)[number];
export type CuaCursorMotionStyle = (typeof CUA_CURSOR_MOTION_STYLES)[number];
export type CuaCursorMotionTiming = (typeof CUA_CURSOR_MOTION_TIMINGS)[number];
export type CuaFastPathMode = (typeof CUA_FAST_PATH_MODES)[number];
export type CuaDeliveryMode = (typeof CUA_DELIVERY_MODES)[number];
export type CuaCursorEffectName = (typeof CUA_CURSOR_EFFECT_NAMES)[number];

export interface CuaDriverConfig {
  overlayEnabled: boolean;
  cursorBadges: CuaCursorBadgeMode;
  cursorFloat: CuaCursorToggleMode;
  cursorHalo: CuaCursorToggleMode;
  cursorRotate: CuaCursorRotateMode;
  cursorMotionStyle: CuaCursorMotionStyle;
  cursorMotionTiming: CuaCursorMotionTiming;
  cursorEffects: Record<CuaCursorEffectName, CuaCursorToggleMode>;
  maxImageDimension: number | null;
  maxElements: number;
  maxDepth: number;
  fastPath: CuaFastPathMode;
  defaultDeliveryMode: CuaDeliveryMode;
  allowScreencaptureFallback: boolean;
  keyFocusGuardEnabled: boolean;
  keepDisplayAwakeSec: number;
}

export type CuaDriverConfigPatch = Partial<
  Omit<CuaDriverConfig, "cursorEffects">
> & {
  cursorEffects?: Partial<CuaDriverConfig["cursorEffects"]>;
  resetCursorMotion?: boolean;
  resetDefaults?: boolean;
};

export const DEFAULT_CUA_DRIVER_CONFIG: CuaDriverConfig = {
  overlayEnabled: true,
  cursorBadges: "minimal",
  cursorFloat: "default",
  cursorHalo: "default",
  cursorRotate: "default",
  cursorMotionStyle: "default",
  cursorMotionTiming: "default",
  cursorEffects: {
    trail: "default",
    glow: "default",
    magnet: "default",
    ripple: "default",
    squish: "default",
  },
  maxImageDimension: null,
  maxElements: 0,
  maxDepth: 0,
  fastPath: "off",
  defaultDeliveryMode: "background",
  allowScreencaptureFallback: false,
  keyFocusGuardEnabled: true,
  keepDisplayAwakeSec: 600,
};

type CuaDriverRpcExtension = {
  getConfig?: (options?: { live?: boolean }) => Promise<{
    available?: boolean;
    config?: CuaDriverConfig;
    reason?: string;
  }>;
  updateConfig?: (patch: CuaDriverConfigPatch) => Promise<{
    ok?: boolean;
    config?: CuaDriverConfig;
    reason?: string;
  }>;
  probeDirectCapture?: () => Promise<{
    ok?: boolean;
    directCaptureStatus?: string;
    capturable?: boolean;
    reason?: string;
    status?: CuaPermissionStatusResult;
  }>;
};

export async function fetchCuaDriverConfig(
  service: unknown,
  options?: { live?: boolean },
): Promise<{
  available: boolean;
  config?: CuaDriverConfig;
  reason?: string;
}> {
  const rpc = service as CuaDriverRpcExtension | undefined;
  if (!rpc || typeof rpc.getConfig !== "function") {
    return { available: false, reason: "当前宿主未接入驱动配置接口。" };
  }
  const res = options ? await rpc.getConfig(options) : await rpc.getConfig();
  if (!res || res.available === false || !res.config) {
    return {
      available: false,
      reason: res?.reason ?? "驱动配置暂不可用。",
    };
  }
  return { available: true, config: res.config };
}

export async function saveCuaDriverConfig(
  service: unknown,
  patch: CuaDriverConfigPatch,
): Promise<CuaDriverConfig> {
  const rpc = service as CuaDriverRpcExtension | undefined;
  if (!rpc || typeof rpc.updateConfig !== "function") {
    throw new Error("当前宿主不支持更新驱动配置。");
  }
  const res = await rpc.updateConfig(patch);
  if (!res || res.ok === false || !res.config) {
    throw new Error(res?.reason ?? "更新驱动配置失败。");
  }
  return res.config;
}

export async function probeCuaDriverDirectCapture(service: unknown): Promise<{
  ok: boolean;
  directCaptureStatus?: string;
  capturable?: boolean;
  reason?: string;
  status?: CuaPermissionStatusResult;
}> {
  const rpc = service as CuaDriverRpcExtension | undefined;
  if (!rpc || typeof rpc.probeDirectCapture !== "function") {
    return { ok: false, reason: "当前宿主不支持驱动实采探测。" };
  }
  const res = await rpc.probeDirectCapture();
  return {
    ok: res?.ok === true,
    ...(res?.directCaptureStatus
      ? { directCaptureStatus: res.directCaptureStatus }
      : {}),
    ...(typeof res?.capturable === "boolean"
      ? { capturable: res.capturable }
      : {}),
    ...(res?.reason ? { reason: res.reason } : {}),
    ...(res?.status ? { status: res.status } : {}),
  };
}

export type CuaGovernanceNumericKey =
  | "computerUseMaxActionsPerRun"
  | "computerUseSessionMaxMs"
  | "computerUseActionTimeoutMs"
  | "computerUseInputDelayMs"
  | "computerUseObserveMaxBytes"
  | "computerUseScreenshotMaxBytes"
  | "computerUseAxMaxDepth"
  | "computerUseAxMaxChildren"
  | "computerUseAxTitleMaxChars"
  | "computerUseAxValueMaxChars"
  | "computerUseAxMaxActions"
  | "computerUseMcpKeepAliveMs";

export const CUA_GOVERNANCE_FIELDS: ReadonlyArray<{
  key: CuaGovernanceNumericKey;
  label: string;
}> = [
  { key: "computerUseMaxActionsPerRun", label: "单轮动作上限" },
  { key: "computerUseSessionMaxMs", label: "控制会话时长上限 (ms)" },
  { key: "computerUseActionTimeoutMs", label: "单个动作超时 (ms)" },
  { key: "computerUseInputDelayMs", label: "输入事件间隔 (ms)" },
  { key: "computerUseObserveMaxBytes", label: "观察文本上限 (bytes)" },
  { key: "computerUseScreenshotMaxBytes", label: "截图内联上限 (bytes)" },
  { key: "computerUseAxMaxDepth", label: "AX 遍历深度上限" },
  { key: "computerUseAxMaxChildren", label: "AX 单节点子项上限" },
  { key: "computerUseAxTitleMaxChars", label: "AX 标题截断长度" },
  { key: "computerUseAxValueMaxChars", label: "AX 值截断长度" },
  { key: "computerUseAxMaxActions", label: "AX 动作列表上限" },
  { key: "computerUseMcpKeepAliveMs", label: "MCP SSE 心跳 (ms)" },
];

export type CuaGovernanceInputs = Record<CuaGovernanceNumericKey, string>;

export function readCuaGovernanceInputs(
  settings: Partial<InstanceSettings> | null | undefined,
): CuaGovernanceInputs {
  return Object.fromEntries(
    CUA_GOVERNANCE_FIELDS.map(({ key }) => {
      const value = settings?.[key] ?? AGENT_GOVERNANCE_DEFAULTS[key];
      return [key, String(value)];
    }),
  ) as CuaGovernanceInputs;
}

export function validateCuaGovernanceInputs(
  inputs: CuaGovernanceInputs,
): string | null {
  for (const field of CUA_GOVERNANCE_FIELDS) {
    const raw = inputs[field.key].trim();
    if (!/^\d+$/u.test(raw)) {
      return `${field.label}须为整数。`;
    }
    const value = Number(raw);
    const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      return `${field.label}需在 ${min} 到 ${max} 之间。`;
    }
  }
  return null;
}

export function parseCuaGovernanceInputs(
  inputs: CuaGovernanceInputs,
): Record<CuaGovernanceNumericKey, number> | null {
  if (validateCuaGovernanceInputs(inputs)) return null;
  return Object.fromEntries(
    CUA_GOVERNANCE_FIELDS.map(({ key }) => [key, Number(inputs[key].trim())]),
  ) as Record<CuaGovernanceNumericKey, number>;
}

export const CUA_TOGGLE_LABELS = {
  default: "跟随系统默认",
  on: "开启",
  off: "关闭",
} as const;

export const CUA_BADGE_LABELS = {
  minimal: "极简",
  verbose: "详细",
  off: "隐藏",
} as const;

export const CUA_ROTATE_LABELS = {
  default: "跟随默认",
  heading: "随路径指向",
  lean: "移动倾斜",
  off: "保持端正",
} as const;

export const CUA_MOTION_STYLE_LABELS = {
  default: "跟随默认",
  signature_arc: "招牌弧线",
  spring_settle: "弹性落位",
  magnetic: "磁吸追踪",
  comet_swoop: "彗星掠过",
  adaptive: "自适应",
  classic: "经典直线",
} as const;

export const CUA_MOTION_TIMING_LABELS = {
  default: "跟随默认",
  native: "原生节奏",
  fitts: "费茨定律",
  fixed: "固定时长",
  relaxed: "舒缓",
  steady: "平稳",
  calm: "沉静",
  deliberate: "审慎",
} as const;

export const CUA_FAST_PATH_LABELS = {
  off: "关闭",
  shadow: "影子观测",
  guard: "安全校验",
  on: "全量启用",
} as const;

export const CUA_DELIVERY_LABELS = {
  background: "后台静默",
  foreground: "前景激活",
} as const;

export const CUA_EFFECT_LABELS: Record<CuaCursorEffectName, string> = {
  trail: "轨迹拖尾",
  glow: "柔光",
  magnet: "磁吸提示",
  ripple: "点击涟漪",
  squish: "按压形变",
};

export type DriverNumericKey =
  | "maxImageDimension"
  | "maxElements"
  | "maxDepth"
  | "keepDisplayAwakeSec";
export type DriverNumericInputs = Record<DriverNumericKey, string>;

export const DEFAULT_DRIVER_NUMERIC_INPUTS: DriverNumericInputs = {
  maxImageDimension: "",
  maxElements: "0",
  maxDepth: "0",
  keepDisplayAwakeSec: "600",
};

export function formatDriverNumericInputs(
  cfg: CuaDriverConfig,
): DriverNumericInputs {
  return {
    maxImageDimension:
      cfg.maxImageDimension === null ? "" : String(cfg.maxImageDimension),
    maxElements: String(cfg.maxElements),
    maxDepth: String(cfg.maxDepth),
    keepDisplayAwakeSec: String(cfg.keepDisplayAwakeSec),
  };
}

/** 切换电脑控制官方插件：已安装直接启停，未安装时自动从内置清单安装或恢复并启用。 */
export async function submitCuaOfficialPluginToggle(params: {
  nextEnabled: boolean;
  fallbackPluginId: string;
  pluginService: IPluginManagementService;
  getStore: () => PluginManagementState;
}): Promise<boolean> {
  const { nextEnabled, fallbackPluginId, pluginService, getStore } = params;
  const current = findCuaOfficialPlugin(getStore().plugins);
  if (current) {
    return getStore().setEnabled(current.id, nextEnabled, pluginService);
  }
  if (!nextEnabled) return false;
  const restorable = findCuaOfficialPlugin(getStore().restorableBuiltins);
  let installedEntry:
    | { id?: string | null; name?: string | null; enabled?: boolean }
    | undefined;
  if (restorable) {
    await getStore().restoreBuiltin(restorable.id, pluginService);
    installedEntry = findCuaOfficialPlugin(getStore().plugins);
  } else {
    const available = findCuaOfficialPlugin(getStore().availablePlugins);
    if (!available) {
      return getStore().setEnabled(fallbackPluginId, true, pluginService);
    }
    const installResult = await getStore().installPlugin(
      available.name,
      available.marketplace,
      pluginService,
      "user",
    );
    installedEntry = installResult?.installedPlugins
      ? findCuaOfficialPlugin(installResult.installedPlugins)
      : findCuaOfficialPlugin(getStore().plugins);
  }
  const storeAfter = getStore();
  if (storeAfter.error) return false;
  // 服务端 activation="preserve" 在重装已有停用记录时会返回 enabled=false，需补发显式启用；
  // 若安装结果已是启用态而刷新后变为停用，说明安装后被并发停用，仅如实返回未启用，不覆盖新状态。
  if (installedEntry?.enabled === false) {
    const targetId =
      installedEntry.id ?? findCuaOfficialPlugin(storeAfter.plugins)?.id;
    return targetId
      ? getStore().setEnabled(targetId, true, pluginService)
      : false;
  }
  return Boolean(findCuaOfficialPlugin(storeAfter.plugins)?.enabled);
}
