import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

export const CUA_CURSOR_BADGE_MODES = ["minimal", "verbose", "off"] as const;
export const CUA_CURSOR_TOGGLE_MODES = ["on", "off", "default"] as const;
export const CUA_CURSOR_ROTATE_MODES = [
  "heading",
  "lean",
  "off",
  "default",
] as const;
export const CUA_CURSOR_MOTION_STYLES = [
  "signature_arc",
  "spring_settle",
  "magnetic",
  "comet_swoop",
  "adaptive",
  "classic",
  "default",
] as const;
export const CUA_CURSOR_MOTION_TIMINGS = [
  "native",
  "fitts",
  "fixed",
  "relaxed",
  "steady",
  "calm",
  "deliberate",
  "default",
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

export const cuaCursorEffectsSchema = z.object({
  trail: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
  glow: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
  magnet: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
  ripple: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
  squish: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
});

export const cuaDriverConfigSchema = z.object({
  overlayEnabled: z.boolean().default(true),
  cursorBadges: z.enum(CUA_CURSOR_BADGE_MODES).default("minimal"),
  cursorFloat: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
  cursorHalo: z.enum(CUA_CURSOR_TOGGLE_MODES).default("default"),
  cursorRotate: z.enum(CUA_CURSOR_ROTATE_MODES).default("default"),
  cursorMotionStyle: z.enum(CUA_CURSOR_MOTION_STYLES).default("default"),
  cursorMotionTiming: z.enum(CUA_CURSOR_MOTION_TIMINGS).default("default"),
  cursorEffects: cuaCursorEffectsSchema.default({
    trail: "default",
    glow: "default",
    magnet: "default",
    ripple: "default",
    squish: "default",
  }),
  maxImageDimension: z.number().int().min(0).max(16384).default(0),
  maxElements: z.number().int().min(0).max(5000).default(0),
  maxDepth: z.number().int().min(0).max(25).default(0),
  fastPath: z.enum(CUA_FAST_PATH_MODES).default("off"),
  defaultDeliveryMode: z.enum(CUA_DELIVERY_MODES).default("background"),
  allowScreencaptureFallback: z.boolean().default(false),
  keyFocusGuardEnabled: z.boolean().default(true),
  keepDisplayAwakeSec: z.number().int().min(0).max(86400).default(600),
});

export type CuaDriverConfig = z.infer<typeof cuaDriverConfigSchema>;

export const cuaDriverConfigPatchSchema = z
  .object({
    overlayEnabled: z.boolean().optional(),
    cursorBadges: z.enum(CUA_CURSOR_BADGE_MODES).optional(),
    cursorFloat: z.enum(CUA_CURSOR_TOGGLE_MODES).optional(),
    cursorHalo: z.enum(CUA_CURSOR_TOGGLE_MODES).optional(),
    cursorRotate: z.enum(CUA_CURSOR_ROTATE_MODES).optional(),
    cursorMotionStyle: z.enum(CUA_CURSOR_MOTION_STYLES).optional(),
    cursorMotionTiming: z.enum(CUA_CURSOR_MOTION_TIMINGS).optional(),
    cursorEffects: cuaCursorEffectsSchema.partial().optional(),
    maxImageDimension: z.number().int().min(0).max(16384).optional(),
    maxElements: z.number().int().min(0).max(5000).optional(),
    maxDepth: z.number().int().min(0).max(25).optional(),
    fastPath: z.enum(CUA_FAST_PATH_MODES).optional(),
    defaultDeliveryMode: z.enum(CUA_DELIVERY_MODES).optional(),
    allowScreencaptureFallback: z.boolean().optional(),
    keyFocusGuardEnabled: z.boolean().optional(),
    keepDisplayAwakeSec: z.number().int().min(0).max(86400).optional(),
    resetCursorMotion: z.boolean().optional(),
    resetDefaults: z.boolean().optional(),
  })
  .strict();

export type CuaDriverConfigPatch = z.infer<typeof cuaDriverConfigPatchSchema>;

export const DEFAULT_CUA_DRIVER_CONFIG: CuaDriverConfig =
  cuaDriverConfigSchema.parse({});

export function clampMaxElementsForPlatform(
  value: number,
  platform: NodeJS.Platform = process.platform,
): number {
  if (value <= 0) return 0;
  const max = platform === "darwin" ? 2000 : 5000;
  return Math.min(max, Math.max(1, Math.trunc(value)));
}

export function resolveCuaDriverConfigFile(stateFile: string): string {
  if (stateFile.endsWith("cua-cursor-overlay.json")) {
    return join(dirname(stateFile), "cua-driver-config.json");
  }
  return stateFile;
}

export function loadPersistedCuaDriverConfig(
  stateFile: string | undefined,
  legacyOverlayFile?: string | undefined,
): CuaDriverConfig {
  if (stateFile && existsSync(stateFile)) {
    try {
      const parsed = cuaDriverConfigSchema.safeParse(
        JSON.parse(readFileSync(stateFile, "utf8")),
      );
      if (parsed.success) return parsed.data;
    } catch {
      // 配置文件损坏时回退默认值。
    }
  }
  if (legacyOverlayFile && existsSync(legacyOverlayFile)) {
    try {
      const raw = JSON.parse(readFileSync(legacyOverlayFile, "utf8")) as {
        enabled?: unknown;
      };
      if (typeof raw.enabled === "boolean") {
        return cuaDriverConfigSchema.parse({ overlayEnabled: raw.enabled });
      }
    } catch {
      // ignore
    }
  }
  return { ...DEFAULT_CUA_DRIVER_CONFIG };
}

export function savePersistedCuaDriverConfig(
  stateFile: string | undefined,
  config: CuaDriverConfig,
): void {
  if (!stateFile) return;
  try {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(config, null, 2), "utf8");
  } catch {
    // 持久化失败不阻断运行期配置生效。
  }
}

export function applyCuaDriverConfigPatch(
  current: CuaDriverConfig,
  patch: CuaDriverConfigPatch,
  platform: NodeJS.Platform = process.platform,
): CuaDriverConfig {
  if (patch.resetDefaults) {
    return {
      ...DEFAULT_CUA_DRIVER_CONFIG,
      cursorEffects: { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects },
    };
  }
  const mergedEffects: CuaDriverConfig["cursorEffects"] =
    patch.resetCursorMotion
      ? { ...DEFAULT_CUA_DRIVER_CONFIG.cursorEffects }
      : {
          trail: patch.cursorEffects?.trail ?? current.cursorEffects.trail,
          glow: patch.cursorEffects?.glow ?? current.cursorEffects.glow,
          magnet: patch.cursorEffects?.magnet ?? current.cursorEffects.magnet,
          ripple: patch.cursorEffects?.ripple ?? current.cursorEffects.ripple,
          squish: patch.cursorEffects?.squish ?? current.cursorEffects.squish,
        };
  const nextRaw: CuaDriverConfig = {
    overlayEnabled: patch.overlayEnabled ?? current.overlayEnabled,
    cursorBadges: patch.resetCursorMotion
      ? DEFAULT_CUA_DRIVER_CONFIG.cursorBadges
      : (patch.cursorBadges ?? current.cursorBadges),
    cursorFloat: patch.resetCursorMotion
      ? DEFAULT_CUA_DRIVER_CONFIG.cursorFloat
      : (patch.cursorFloat ?? current.cursorFloat),
    cursorHalo: patch.resetCursorMotion
      ? DEFAULT_CUA_DRIVER_CONFIG.cursorHalo
      : (patch.cursorHalo ?? current.cursorHalo),
    cursorRotate: patch.resetCursorMotion
      ? DEFAULT_CUA_DRIVER_CONFIG.cursorRotate
      : (patch.cursorRotate ?? current.cursorRotate),
    cursorMotionStyle: patch.resetCursorMotion
      ? DEFAULT_CUA_DRIVER_CONFIG.cursorMotionStyle
      : (patch.cursorMotionStyle ?? current.cursorMotionStyle),
    cursorMotionTiming: patch.resetCursorMotion
      ? DEFAULT_CUA_DRIVER_CONFIG.cursorMotionTiming
      : (patch.cursorMotionTiming ?? current.cursorMotionTiming),
    cursorEffects: mergedEffects,
    maxImageDimension: patch.maxImageDimension ?? current.maxImageDimension,
    maxElements: clampMaxElementsForPlatform(
      patch.maxElements ?? current.maxElements,
      platform,
    ),
    maxDepth: patch.maxDepth ?? current.maxDepth,
    fastPath: patch.fastPath ?? current.fastPath,
    defaultDeliveryMode:
      patch.defaultDeliveryMode ?? current.defaultDeliveryMode,
    allowScreencaptureFallback:
      patch.allowScreencaptureFallback ?? current.allowScreencaptureFallback,
    keyFocusGuardEnabled:
      patch.keyFocusGuardEnabled ?? current.keyFocusGuardEnabled,
    keepDisplayAwakeSec:
      patch.keepDisplayAwakeSec ?? current.keepDisplayAwakeSec,
  };
  return cuaDriverConfigSchema.parse(nextRaw);
}

/** 转为 cua-driver `set_config` 工具入参；只含需要同步的键。 */
export function buildDriverSetConfigArgs(
  config: CuaDriverConfig,
  platform: NodeJS.Platform = process.platform,
  options?: { resetMotion?: boolean },
): Record<string, unknown> {
  const args: Record<string, unknown> = {
    "cursor.badges": config.cursorBadges,
    "cursor.float": config.cursorFloat,
    "cursor.halo": config.cursorHalo,
    "cursor.rotate": config.cursorRotate,
    max_image_dimension: config.maxImageDimension,
    "get_window_state.max_elements": clampMaxElementsForPlatform(
      config.maxElements,
      platform,
    ),
    "get_window_state.max_depth": config.maxDepth,
    fast_path: config.fastPath,
  };
  if (options?.resetMotion) {
    args["cursor.motion"] = "default";
    return args;
  }
  args["cursor.motion.style"] = config.cursorMotionStyle;
  args["cursor.motion.timing"] = config.cursorMotionTiming;
  for (const name of CUA_CURSOR_EFFECT_NAMES) {
    args[`cursor.motion.effects.${name}`] = config.cursorEffects[name];
  }
  return args;
}

/** 为子进程构造环境变量（与 `platform-macos` 的存在性检查一致）。 */
export function applyCuaDriverEnvConfig(
  baseEnv: NodeJS.ProcessEnv,
  config: CuaDriverConfig,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    CUA_DRIVER_FAST_PATH: config.fastPath,
    CUA_DRIVER_DISABLE_SCREENCAPTURE: config.allowScreencaptureFallback
      ? "0"
      : "1",
    CUA_DRIVER_KEEP_DISPLAY_AWAKE: String(config.keepDisplayAwakeSec),
  };
  // `platform-macos` 仅判断变量是否存在，存在即禁用保护。
  if (config.keyFocusGuardEnabled) {
    delete env.CUA_DRIVER_DISABLE_KEY_FOCUS_GUARD;
  } else {
    env.CUA_DRIVER_DISABLE_KEY_FOCUS_GUARD = "1";
  }
  return env;
}

export function requiresDriverRestartForConfigPatch(
  prev: CuaDriverConfig,
  next: CuaDriverConfig,
): boolean {
  return (
    prev.overlayEnabled !== next.overlayEnabled ||
    prev.allowScreencaptureFallback !== next.allowScreencaptureFallback ||
    prev.keyFocusGuardEnabled !== next.keyFocusGuardEnabled ||
    prev.keepDisplayAwakeSec !== next.keepDisplayAwakeSec
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 是否存在需要在启动 handshake 后显式下发给 `cua-driver` 的 `set_config` 覆盖项。 */
export function hasDriverSetConfigOverrides(config: CuaDriverConfig): boolean {
  if (
    config.cursorBadges !== DEFAULT_CUA_DRIVER_CONFIG.cursorBadges ||
    config.cursorFloat !== DEFAULT_CUA_DRIVER_CONFIG.cursorFloat ||
    config.cursorHalo !== DEFAULT_CUA_DRIVER_CONFIG.cursorHalo ||
    config.cursorRotate !== DEFAULT_CUA_DRIVER_CONFIG.cursorRotate ||
    config.cursorMotionStyle !== DEFAULT_CUA_DRIVER_CONFIG.cursorMotionStyle ||
    config.cursorMotionTiming !==
      DEFAULT_CUA_DRIVER_CONFIG.cursorMotionTiming ||
    config.maxImageDimension !== DEFAULT_CUA_DRIVER_CONFIG.maxImageDimension ||
    config.maxElements !== DEFAULT_CUA_DRIVER_CONFIG.maxElements ||
    config.maxDepth !== DEFAULT_CUA_DRIVER_CONFIG.maxDepth ||
    config.fastPath !== DEFAULT_CUA_DRIVER_CONFIG.fastPath
  ) {
    return true;
  }
  return CUA_CURSOR_EFFECT_NAMES.some(
    (name) => config.cursorEffects[name] !== "default",
  );
}

/** 将 `get_config` 返回的 structuredContent 叠合并到宿主保存的配置视图上。 */
export function mergeLiveDriverConfigSnapshot(
  saved: CuaDriverConfig,
  structured: unknown,
): CuaDriverConfig {
  const rec = asRecord(structured);
  if (!rec) return saved;
  const agentCursor = asRecord(rec.agent_cursor);
  const cursor = asRecord(rec.cursor);
  const cursorMotion = asRecord(cursor?.motion);
  const cursorEffectsRaw = asRecord(cursorMotion?.effects);
  const walk = asRecord(rec.get_window_state);
  const walkSaved = asRecord(walk?.saved);
  const patch: CuaDriverConfigPatch = {};
  if (typeof agentCursor?.enabled === "boolean") {
    patch.overlayEnabled = agentCursor.enabled;
  }
  if (
    typeof cursor?.badges === "string" &&
    (CUA_CURSOR_BADGE_MODES as readonly string[]).includes(cursor.badges)
  ) {
    patch.cursorBadges = cursor.badges as CuaDriverConfig["cursorBadges"];
  }
  if (typeof cursor?.float === "boolean" && saved.cursorFloat !== "default") {
    patch.cursorFloat = cursor.float ? "on" : "off";
  }
  if (typeof cursor?.halo === "boolean" && saved.cursorHalo !== "default") {
    patch.cursorHalo = cursor.halo ? "on" : "off";
  }
  if (
    typeof cursor?.rotate === "string" &&
    saved.cursorRotate !== "default" &&
    (CUA_CURSOR_ROTATE_MODES as readonly string[]).includes(cursor.rotate)
  ) {
    patch.cursorRotate = cursor.rotate as CuaDriverConfig["cursorRotate"];
  }
  if (
    typeof cursorMotion?.style === "string" &&
    saved.cursorMotionStyle !== "default" &&
    (CUA_CURSOR_MOTION_STYLES as readonly string[]).includes(cursorMotion.style)
  ) {
    patch.cursorMotionStyle =
      cursorMotion.style as CuaDriverConfig["cursorMotionStyle"];
  }
  if (
    typeof cursorMotion?.timing === "string" &&
    saved.cursorMotionTiming !== "default" &&
    (CUA_CURSOR_MOTION_TIMINGS as readonly string[]).includes(
      cursorMotion.timing,
    )
  ) {
    patch.cursorMotionTiming =
      cursorMotion.timing as CuaDriverConfig["cursorMotionTiming"];
  }
  if (cursorEffectsRaw) {
    const effectsPatch: Partial<CuaDriverConfig["cursorEffects"]> = {};
    for (const name of CUA_CURSOR_EFFECT_NAMES) {
      if (
        typeof cursorEffectsRaw[name] === "boolean" &&
        saved.cursorEffects[name] !== "default"
      ) {
        effectsPatch[name] = cursorEffectsRaw[name] ? "on" : "off";
      }
    }
    if (Object.keys(effectsPatch).length > 0) {
      patch.cursorEffects = effectsPatch;
    }
  }
  if (typeof rec.max_image_dimension === "number") {
    patch.maxImageDimension = Math.max(0, Math.trunc(rec.max_image_dimension));
  }
  if (typeof walkSaved?.max_elements === "number") {
    patch.maxElements = Math.max(0, Math.trunc(walkSaved.max_elements));
  }
  if (typeof walkSaved?.max_depth === "number") {
    patch.maxDepth = Math.max(0, Math.trunc(walkSaved.max_depth));
  }
  if (
    typeof rec.fast_path === "string" &&
    (CUA_FAST_PATH_MODES as readonly string[]).includes(rec.fast_path)
  ) {
    patch.fastPath = rec.fast_path as CuaDriverConfig["fastPath"];
  }
  return applyCuaDriverConfigPatch(saved, patch);
}
