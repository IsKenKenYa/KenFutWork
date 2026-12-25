import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import {
  type DEFAULT_APPEARANCE_SETTINGS,
  type InstanceSettings,
  instanceSettingsSchema,
  mergeAppearanceSettings,
} from "@kenfutwork/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolExecutionContext } from "../../kernel/types.js";
import { createAppearanceThemeToolEntries } from "./appearance-tools.js";
import {
  createWallpaperStorageService,
  WallpaperStorageError,
} from "./wallpaper-storage.js";

// 1x1 有效 PNG 像素（最小真实 PNG 报文，供壁纸魔数与读写测试使用）
const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function createInMemorySettings(initial?: Partial<InstanceSettings>) {
  let current: InstanceSettings = instanceSettingsSchema.parse({
    defaultModel: "",
    ...initial,
  });
  return {
    getInstanceSettings: async () => current,
    updateInstanceSettings: async (
      _actor: unknown,
      _instanceId: string,
      patch: Record<string, unknown>,
    ) => {
      if (patch.appearance && typeof patch.appearance === "object") {
        current = {
          ...current,
          appearance: mergeAppearanceSettings(
            current.appearance,
            patch.appearance as Parameters<typeof mergeAppearanceSettings>[1],
          ),
        };
      }
      return current;
    },
  };
}

const dummyCtx: ToolExecutionContext = {
  instanceId: "inst-test-appearance",
  actor: { instanceId: "inst-test-appearance", accessClientId: "test-client" },
};

describe("appearance-tools (Agent 外观管理工具)", () => {
  it("支持读取当前外观、校验 WCAG AA 对比度、创建启用并删除自定义主题", async () => {
    const settings = createInMemorySettings();
    const entries = createAppearanceThemeToolEntries({ settings });
    const readTool = entries
      .find((entry) => entry.id === "appearance_read")
      ?.resolve({} as never);
    const updateTool = entries
      .find((entry) => entry.id === "appearance_update")
      ?.resolve({} as never);
    expect(readTool).toBeDefined();
    expect(updateTool).toBeDefined();

    const initial = (await readTool?.execute({}, dummyCtx)) as {
      appearance: typeof DEFAULT_APPEARANCE_SETTINGS;
      options: { builtinStylePacks: readonly string[] };
    };
    expect(initial.appearance.lightThemeId).toBe("kenfut-studio");
    expect(initial.options.builtinStylePacks).toContain("liquid-glass");

    // 低对比度主题必须被拒绝，不写入实例配置
    const lowContrastResult = (await updateTool?.execute(
      {
        reason: "测试低对比度拦截",
        upsertTheme: {
          schemaVersion: 1,
          id: "low-contrast-agent",
          name: "低对比测试",
          tagline: "正文与背景接近",
          basePack: "kenfut-studio",
          swatches: {
            light: ["#111318", "#15181f", "#1b2029", "#111318"],
            dark: ["#111317", "#15181f", "#1b2029", "#7ea2ff"],
          },
          tokens: {
            light: { "--kf-fg": "#181a20" },
          },
        },
      },
      dummyCtx,
    )) as { ok: boolean; code?: string; failures?: string[] };
    expect(lowContrastResult.ok).toBe(false);
    expect(lowContrastResult.code).toBe("contrast_check_failed");
    expect(lowContrastResult.failures?.length).toBeGreaterThan(0);

    // 合规主题写入、激活并同步支持分区混搭
    const created = (await updateTool?.execute(
      {
        reason: "生成松烟青液态玻璃主题",
        upsertTheme: {
          schemaVersion: 1,
          id: "pine-glass-agent",
          name: "松烟青玻璃",
          tagline: "Agent 创建的合规液态玻璃主题",
          basePack: "liquid-glass",
          surface: "liquid",
          swatches: {
            light: ["#eef3f4", "#e4ecef", "#ffffff", "#0e7490"],
            dark: ["#0d1417", "#121c20", "#19262c", "#22d3ee"],
          },
        },
        patch: {
          zonePacks: { sidebar: "swiss-grid" },
          layout: { chatFlow: "cards" },
        },
      },
      dummyCtx,
    )) as { ok: boolean; appearance: typeof DEFAULT_APPEARANCE_SETTINGS };
    expect(created.ok).toBe(true);
    expect(created.appearance.lightThemeId).toBe("pine-glass-agent");
    expect(created.appearance.darkThemeId).toBe("pine-glass-agent");
    expect(created.appearance.zonePacks.sidebar).toBe("swiss-grid");
    expect(created.appearance.layout.chatFlow).toBe("cards");
    expect(created.appearance.customThemes).toHaveLength(1);

    // 删除当前激活的自定义主题时自动回退至默认风格包
    const deleted = (await updateTool?.execute(
      {
        reason: "清理临时主题",
        deleteThemeId: "pine-glass-agent",
      },
      dummyCtx,
    )) as { ok: boolean; appearance: typeof DEFAULT_APPEARANCE_SETTINGS };
    expect(deleted.ok).toBe(true);
    expect(deleted.appearance.customThemes).toHaveLength(0);
    expect(deleted.appearance.lightThemeId).toBe("kenfut-studio");
    expect(deleted.appearance.darkThemeId).toBe("kenfut-studio");
  });
});

describe("wallpaper-storage (服务端壁纸持久化)", () => {
  let tempDir = "";

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("保存真实 PNG 壁纸、支持 ETag 读取与删除，并拒绝伪造魔数或非图片数据", async () => {
    const scratchBase = path.resolve(process.cwd(), ".scratch");
    await mkdir(scratchBase, { recursive: true });
    tempDir = await mkdtemp(path.join(scratchBase, "wallpaper-test-"));
    const storage = createWallpaperStorageService({ wallpapersDir: tempDir });

    expect(await storage.read("inst-1")).toBeNull();

    const saved = await storage.saveFromDataUrl("inst-1", VALID_PNG_DATA_URL);
    expect(saved.url).toMatch(/^\/api\/instance\/settings\/wallpaper\?v=/);
    expect(saved.contentType).toBe("image/png");
    expect(saved.bytes).toBeGreaterThan(0);

    const loaded = await storage.read("inst-1");
    expect(loaded?.contentType).toBe("image/png");
    expect(loaded?.etag).toMatch(/^"[a-f0-9]{12}"$/);
    expect(loaded?.content.length).toBe(saved.bytes);

    await expect(
      storage.saveFromDataUrl(
        "inst-1",
        "data:image/png;base64,bm90LWEtcG5nLWZpbGUtYm9keQ==",
      ),
    ).rejects.toBeInstanceOf(WallpaperStorageError);

    await expect(
      storage.saveFromDataUrl("inst-1", "javascript:alert(1)"),
    ).rejects.toBeInstanceOf(WallpaperStorageError);

    await storage.remove("inst-1");
    expect(await storage.read("inst-1")).toBeNull();
  });
});
