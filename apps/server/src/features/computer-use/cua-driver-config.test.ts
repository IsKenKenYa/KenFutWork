import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyCuaDriverConfigPatch,
  applyCuaDriverEnvConfig,
  buildDriverSetConfigArgs,
  DEFAULT_CUA_DRIVER_CONFIG,
  hasDriverSetConfigOverrides,
  loadPersistedCuaDriverConfig,
  mergeLiveDriverConfigSnapshot,
  requiresDriverRestartForConfigPatch,
  savePersistedCuaDriverConfig,
} from "./cua-driver-config.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("cua-driver 配置映射与持久化", () => {
  it("兼容迁移旧 cua-cursor-overlay.json 并持久化完整配置", () => {
    const dir = mkdtempSync(join(tmpdir(), "kfw-cua-cfg-"));
    tempDirs.push(dir);
    const legacy = join(dir, "cua-cursor-overlay.json");
    const target = join(dir, "cua-driver-config.json");
    writeFileSync(legacy, JSON.stringify({ enabled: false }), "utf8");

    expect(loadPersistedCuaDriverConfig(target, legacy).overlayEnabled).toBe(
      false,
    );

    const updated = applyCuaDriverConfigPatch(DEFAULT_CUA_DRIVER_CONFIG, {
      overlayEnabled: true,
      cursorBadges: "verbose",
      cursorMotionStyle: "spring_settle",
      cursorMotionTiming: "calm",
      cursorEffects: { trail: "on", glow: "off" },
      maxImageDimension: 1440,
      maxElements: 800,
      maxDepth: 12,
      fastPath: "guard",
      defaultDeliveryMode: "foreground",
      allowScreencaptureFallback: true,
      keyFocusGuardEnabled: false,
      keepDisplayAwakeSec: 300,
    });
    savePersistedCuaDriverConfig(target, updated);
    expect(loadPersistedCuaDriverConfig(target, legacy)).toEqual(updated);
  });

  it("按平台上限裁剪 walk 默认值并生成精确 set_config 参数与重启判定", () => {
    const darwin = applyCuaDriverConfigPatch(
      DEFAULT_CUA_DRIVER_CONFIG,
      { maxElements: 4500, maxDepth: 10 },
      "darwin",
    );
    expect(darwin.maxElements).toBe(2000);
    expect(
      buildDriverSetConfigArgs(darwin, "darwin", { resetMotion: false }),
    ).toMatchObject({
      "get_window_state.max_elements": 2000,
      "get_window_state.max_depth": 10,
      fast_path: "off",
    });

    const resetArgs = buildDriverSetConfigArgs(darwin, "darwin", {
      resetMotion: true,
    });
    expect(resetArgs["cursor.motion"]).toBe("default");
    expect(hasDriverSetConfigOverrides(DEFAULT_CUA_DRIVER_CONFIG)).toBe(false);
    expect(hasDriverSetConfigOverrides(darwin)).toBe(true);

    expect(
      requiresDriverRestartForConfigPatch(DEFAULT_CUA_DRIVER_CONFIG, {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        fastPath: "guard",
      }),
    ).toBe(false);
    expect(
      requiresDriverRestartForConfigPatch(DEFAULT_CUA_DRIVER_CONFIG, {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        keyFocusGuardEnabled: false,
      }),
    ).toBe(true);
  });

  it("keyFocusGuardEnabled 为 true 时必须删除禁用环境变量，为 false 时才注入", () => {
    const enabledEnv = applyCuaDriverEnvConfig(
      { CUA_DRIVER_DISABLE_KEY_FOCUS_GUARD: "1" },
      {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        keyFocusGuardEnabled: true,
        allowScreencaptureFallback: true,
        keepDisplayAwakeSec: 120,
        fastPath: "shadow",
      },
    );
    expect(enabledEnv.CUA_DRIVER_DISABLE_KEY_FOCUS_GUARD).toBeUndefined();
    expect(enabledEnv.CUA_DRIVER_DISABLE_SCREENCAPTURE).toBe("0");
    expect(enabledEnv.CUA_DRIVER_KEEP_DISPLAY_AWAKE).toBe("120");
    expect(enabledEnv.CUA_DRIVER_FAST_PATH).toBe("shadow");

    const disabledEnv = applyCuaDriverEnvConfig(
      {},
      { ...DEFAULT_CUA_DRIVER_CONFIG, keyFocusGuardEnabled: false },
    );
    expect(disabledEnv.CUA_DRIVER_DISABLE_KEY_FOCUS_GUARD).toBe("1");
    expect(disabledEnv.CUA_DRIVER_DISABLE_SCREENCAPTURE).toBe("1");
  });

  it("合并 get_config 实时快照时保留未显式覆盖的 default 项并更新实时值", () => {
    const merged = mergeLiveDriverConfigSnapshot(
      {
        ...DEFAULT_CUA_DRIVER_CONFIG,
        cursorFloat: "default",
        cursorMotionStyle: "spring_settle",
      },
      {
        agent_cursor: { enabled: false },
        cursor: {
          badges: "verbose",
          float: true,
          halo: false,
          rotate: "lean",
          motion: {
            style: "magnetic",
            timing: "fitts",
            effects: { trail: true },
          },
        },
        max_image_dimension: 1280,
        get_window_state: { saved: { max_elements: 400, max_depth: 9 } },
        fast_path: "guard",
      },
    );
    expect(merged).toMatchObject({
      overlayEnabled: false,
      cursorBadges: "verbose",
      cursorFloat: "default",
      cursorMotionStyle: "magnetic",
      maxImageDimension: 1280,
      maxElements: 400,
      maxDepth: 9,
      fastPath: "guard",
    });
  });
});
