import {
  APPEARANCE_BORDER_STYLES,
  APPEARANCE_CANVAS_PRESET_IDS,
  APPEARANCE_CHAT_FLOW_VARIANTS,
  APPEARANCE_COLOR_MODES,
  APPEARANCE_DENSITY_LEVELS,
  APPEARANCE_FONT_SIZE_LIMITS,
  APPEARANCE_MOTION_LEVELS,
  APPEARANCE_NEUTRAL_PALETTES,
  APPEARANCE_PANEL_CHROME_VARIANTS,
  APPEARANCE_RADIUS_SCALES,
  APPEARANCE_SIDEBAR_VARIANTS,
  APPEARANCE_THEME_SURFACES,
  APPEARANCE_WALLPAPER_PRESET_IDS,
  type AppearanceCustomTheme,
  appearanceCustomThemeSchema,
  appearanceSettingsPatchSchema,
  BUILTIN_STYLE_PACK_IDS,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_STYLE_PACK_ID,
  normalizeAppearanceHexColor,
} from "@kenfutwork/shared";
import { z } from "zod";
import type {
  DynamicToolEntry,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { SettingsService } from "./settings-service.js";

const WCAG_TEXT_MIN = 4.5;
const WCAG_UI_MIN = 3.0;
const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u;

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const normalized = normalizeAppearanceHexColor(hex, "#000000").slice(1);
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  return (
    0.2126 * srgbToLinear(r) +
    0.7152 * srgbToLinear(g) +
    0.0722 * srgbToLinear(b)
  );
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function validateThemeContrast(theme: AppearanceCustomTheme): string[] {
  const failures: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    const [swatchBg, swatchSidebar, swatchCard, swatchPrimary] =
      theme.swatches[scheme];
    const tokenMap: Record<string, string> = {
      ...(theme.tokens?.[scheme] ?? {}),
      ...(theme.zones?.global?.[scheme] ?? {}),
    };
    const pick = (key: string, fallback: string) => {
      const candidate = tokenMap[key]?.trim();
      return candidate && HEX_RE.test(candidate)
        ? normalizeAppearanceHexColor(candidate, fallback)
        : fallback;
    };
    const bg = pick("--kf-bg", swatchBg);
    const sidebar = pick("--kf-sidebar", swatchSidebar);
    const card = pick("--kf-card", swatchCard);
    const fg = pick("--kf-fg", scheme === "dark" ? "#eef1f6" : "#111318");
    const primary = pick("--kf-primary", swatchPrimary);

    const textBg = contrastRatio(fg, bg);
    if (textBg < WCAG_TEXT_MIN) {
      failures.push(
        `${scheme} 正文/主背景对比度为 ${textBg}:1（要求 >= ${WCAG_TEXT_MIN}:1）`,
      );
    }
    const textCard = contrastRatio(fg, card);
    if (textCard < WCAG_TEXT_MIN) {
      failures.push(
        `${scheme} 正文/卡片对比度为 ${textCard}:1（要求 >= ${WCAG_TEXT_MIN}:1）`,
      );
    }
    const textSidebar = contrastRatio(fg, sidebar);
    if (textSidebar < WCAG_TEXT_MIN) {
      failures.push(
        `${scheme} 正文/侧栏对比度为 ${textSidebar}:1（要求 >= ${WCAG_TEXT_MIN}:1）`,
      );
    }
    const primaryBg = contrastRatio(primary, bg);
    if (primaryBg < WCAG_UI_MIN) {
      failures.push(
        `${scheme} 强调色/主背景对比度为 ${primaryBg}:1（要求 >= ${WCAG_UI_MIN}:1）`,
      );
    }
  }
  return failures;
}

const appearanceReadArgsSchema = z.object({}).strict();

const appearanceUpdateArgsSchema = z
  .object({
    patch: appearanceSettingsPatchSchema.optional(),
    upsertTheme: appearanceCustomThemeSchema.optional(),
    activateTheme: z.boolean().default(true).optional(),
    deleteThemeId: z.string().trim().min(1).max(48).optional(),
    reset: z.boolean().optional(),
    reason: z.string().trim().min(1).max(200),
  })
  .strict()
  .refine(
    (value) =>
      value.reset === true ||
      value.patch !== undefined ||
      value.upsertTheme !== undefined ||
      value.deleteThemeId !== undefined,
    {
      message: "请提供 patch、upsertTheme、deleteThemeId 或 reset: true 之一。",
    },
  );

function resolveActor(execCtx: ToolExecutionContext): LocalActor | null {
  if (execCtx.actor) return execCtx.actor;
  const instanceId =
    execCtx.instanceId ?? execCtx.scopeHandle?.describe().instanceId;
  if (!instanceId) return null;
  return { instanceId, accessClientId: "agent-runtime" };
}

async function resolveActorAndInstance(
  execCtx: ToolExecutionContext,
  localInstance?: Pick<LocalInstanceService, "resolve">,
): Promise<{ actor: LocalActor; instanceId: string }> {
  const actor = resolveActor(execCtx);
  if (!actor) {
    throw new Error("缺少本机实例上下文，无法读写外观主题配置。");
  }
  const instanceId =
    execCtx.instanceId ??
    execCtx.scopeHandle?.describe().instanceId ??
    (localInstance
      ? (await localInstance.resolve(actor)).instanceId
      : actor.instanceId);
  return { actor, instanceId };
}

/**
 * 面向 Agent 的 KenFut DesignSystem 外观与主题包管理工具：
 * - `appearance_read`：读取当前外观配置、内置风格包、自定义主题列表与支持的可选枚举；
 * - `appearance_update`：经 Zod 与 WCAG 2.1 AA 对比度校验后创建/修改/启用/删除自定义主题，
 *   或局部调整明暗模式、壳层布局、分区混搭、字体字号与壁纸预设，并持久化到实例设置。
 */
export function createAppearanceThemeToolEntries(deps: {
  settings: Pick<
    SettingsService,
    "getInstanceSettings" | "updateInstanceSettings"
  >;
  localInstance?: Pick<LocalInstanceService, "resolve">;
}): DynamicToolEntry[] {
  const readTool = (): ToolDefinition => ({
    name: "appearance_read",
    scope: "shared",
    exposure: "deferred",
    access: "read",
    description:
      "读取当前工作台的外观与主题配置（含明暗模式、内置风格包、自定义主题包、壳层布局、分区混搭、字体字号、画布联动与壁纸）。",
    parameters: z.toJSONSchema(appearanceReadArgsSchema),
    zodSchema: appearanceReadArgsSchema,
    async execute(_args, execCtx) {
      const { actor, instanceId } = await resolveActorAndInstance(
        execCtx,
        deps.localInstance,
      );
      const current = await deps.settings.getInstanceSettings(
        actor,
        instanceId,
      );
      return {
        appearance: current.appearance,
        options: {
          builtinStylePacks: BUILTIN_STYLE_PACK_IDS,
          colorModes: APPEARANCE_COLOR_MODES,
          neutralPalettes: APPEARANCE_NEUTRAL_PALETTES,
          surfaces: APPEARANCE_THEME_SURFACES,
          radiusScales: APPEARANCE_RADIUS_SCALES,
          borderStyles: APPEARANCE_BORDER_STYLES,
          motionLevels: APPEARANCE_MOTION_LEVELS,
          densityLevels: APPEARANCE_DENSITY_LEVELS,
          sidebarVariants: APPEARANCE_SIDEBAR_VARIANTS,
          chatFlowVariants: APPEARANCE_CHAT_FLOW_VARIANTS,
          panelChromeVariants: APPEARANCE_PANEL_CHROME_VARIANTS,
          canvasPresets: APPEARANCE_CANVAS_PRESET_IDS,
          wallpaperPresets: APPEARANCE_WALLPAPER_PRESET_IDS,
          fontSizeLimits: APPEARANCE_FONT_SIZE_LIMITS,
        },
      };
    },
  });

  const updateTool = (): ToolDefinition => ({
    name: "appearance_update",
    scope: "shared",
    exposure: "deferred",
    access: "write",
    description:
      "更新工作台外观配置或创建/修改/删除符合 KenFut DesignSystem 规范的自定义主题包（自动校验 WCAG AA 对比度并持久化到实例设置）。",
    parameters: z.toJSONSchema(appearanceUpdateArgsSchema),
    zodSchema: appearanceUpdateArgsSchema,
    async execute(rawArgs, execCtx) {
      const input = appearanceUpdateArgsSchema.parse(rawArgs);
      const { actor, instanceId } = await resolveActorAndInstance(
        execCtx,
        deps.localInstance,
      );
      const current = await deps.settings.getInstanceSettings(
        actor,
        instanceId,
      );

      if (input.reset) {
        const updated = await deps.settings.updateInstanceSettings(
          actor,
          instanceId,
          {
            appearance: {
              ...DEFAULT_APPEARANCE_SETTINGS,
              customThemes: current.appearance.customThemes,
            },
          },
        );
        return {
          ok: true,
          reset: true,
          reason: input.reason,
          appearance: updated.appearance,
        };
      }

      let nextCustomThemes = [...current.appearance.customThemes];
      const nextPatch: Record<string, unknown> = { ...(input.patch ?? {}) };

      if (input.upsertTheme) {
        const contrastFailures = validateThemeContrast(input.upsertTheme);
        if (contrastFailures.length > 0) {
          return {
            ok: false,
            code: "contrast_check_failed",
            message:
              "自定义主题未通过 WCAG 2.1 AA 对比度校验，请提高前景色与背景色对比度后重试。",
            failures: contrastFailures,
          };
        }
        nextCustomThemes = [
          ...nextCustomThemes.filter(
            (item) => item.id !== input.upsertTheme?.id,
          ),
          input.upsertTheme,
        ];
        nextPatch.customThemes = nextCustomThemes;
        if (input.activateTheme !== false) {
          nextPatch.lightThemeId = input.upsertTheme.id;
          nextPatch.darkThemeId = input.upsertTheme.id;
          nextPatch.accentOverride = null;
          nextPatch.neutralPalette = "auto";
        }
      }

      if (input.deleteThemeId) {
        nextCustomThemes = nextCustomThemes.filter(
          (item) => item.id !== input.deleteThemeId,
        );
        nextPatch.customThemes = nextCustomThemes;
        if (current.appearance.lightThemeId === input.deleteThemeId) {
          nextPatch.lightThemeId = DEFAULT_STYLE_PACK_ID;
        }
        if (current.appearance.darkThemeId === input.deleteThemeId) {
          nextPatch.darkThemeId = DEFAULT_STYLE_PACK_ID;
        }
      }

      const validatedPatch = appearanceSettingsPatchSchema.parse(nextPatch);
      const updated = await deps.settings.updateInstanceSettings(
        actor,
        instanceId,
        { appearance: validatedPatch },
      );

      return {
        ok: true,
        reason: input.reason,
        appearance: updated.appearance,
      };
    },
  });

  return [
    { id: "appearance_read", scope: "shared", resolve: readTool },
    { id: "appearance_update", scope: "shared", resolve: updateTool },
  ];
}
