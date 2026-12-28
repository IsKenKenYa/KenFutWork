"use client";

import {
  getCanvasTheme,
  type KenFutCanvasHostTheme,
  type KenFutCanvasThemeId,
  type KenFutCanvasThemeSurface,
  type KenFutCanvasThemeTokens,
  ToolRail,
  type ToolRailGroup,
} from "@kenfut/canvas";
import {
  findThemeById,
  getCachedLocalWallpaperDataUrl,
  isWallpaperActive,
  subscribeLocalWallpaper,
  useOptionalAppearance,
} from "@kenfutwork/ui";
import {
  Box,
  Clapperboard,
  FolderKanban,
  Layers,
  Redo2,
  Sparkles,
  StickyNote,
  Undo2,
  Workflow,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DEFAULT_UI_THEME_ID,
  getActiveUiThemeId,
  getUiTheme,
  KENFUT_BRIDGE_THEME_IDS,
  subscribeUiThemes,
  UI_THEME_STORAGE_KEY,
} from "../workbench/zcode/lib/uiThemes";

const THEME_STORAGE_KEY = "kenfut-canvas:theme";
const THEME_CHANGE_EVENT = "kenfut-canvas:theme-change";

function inferSurfaceFromTheme(params: {
  themeId: string;
  explicitSurface?: KenFutCanvasThemeSurface | undefined;
  basePack?: string | undefined;
}): KenFutCanvasThemeSurface {
  if (params.explicitSurface) return params.explicitSurface;
  const target = params.basePack ?? params.themeId;
  if (target === "liquid-glass") return "liquid";
  if (target === "frosted-glass") return "frosted";
  if (target === "kenfut-studio") return "gradient";
  return "solid";
}

function buildHostSwatch(
  fourSwatch: readonly [string, string, string, string] | undefined,
  scheme: "light" | "dark",
): readonly [string, string, string, string, string] {
  if (fourSwatch) {
    return [
      fourSwatch[0],
      fourSwatch[2],
      fourSwatch[3],
      fourSwatch[1],
      scheme === "dark" ? "#7fa7a0" : "#3f6f8f",
    ];
  }
  return scheme === "light"
    ? ["#f7f8fa", "#ffffff", "#2e63fa", "#eff1f5", "#3f6f8f"]
    : ["#111317", "#1b2029", "#7ea2ff", "#15181f", "#7fa7a0"];
}

/**
 * 将 KenFutWork 工作台当前主题转换为独立组件 @kenfut/canvas 的宿主联动令牌协议，
 * 避免 @kenfut/canvas 对工作台或 @kenfutwork/ui 产生任何耦合。
 */
export function buildWorkbenchCanvasHostTheme(params: {
  scheme: "light" | "dark";
  label: string;
  themeId: string;
  basePack?: string | undefined;
  explicitSurface?: KenFutCanvasThemeSurface | undefined;
  zoneCanvasPreset?: KenFutCanvasThemeId | undefined;
  swatches?: readonly [string, string, string, string] | undefined;
  wallpaperActive?: boolean | undefined;
}): KenFutCanvasHostTheme {
  const {
    scheme,
    label,
    themeId,
    basePack,
    explicitSurface,
    zoneCanvasPreset,
    swatches,
    wallpaperActive = false,
  } = params;
  const surface = inferSurfaceFromTheme({
    themeId,
    explicitSurface,
    basePack,
  });
  const isSwiss = themeId === "swiss-grid" || basePack === "swiss-grid";
  const isGlass = surface === "frosted" || surface === "liquid";
  const basePreset: KenFutCanvasThemeId =
    zoneCanvasPreset ??
    (isSwiss && scheme === "light"
      ? "swiss"
      : scheme === "light"
        ? "paper"
        : "graphite");

  const tokens: KenFutCanvasThemeTokens = {
    bg: wallpaperActive
      ? scheme === "dark"
        ? "color-mix(in oklab, var(--kf-bg) 42%, transparent)"
        : "color-mix(in oklab, var(--kf-bg) 46%, transparent)"
      : "var(--kf-bg)",
    bgImage: wallpaperActive
      ? "none"
      : surface === "solid"
        ? "none"
        : "var(--kf-bg-gradient, none)",
    grid:
      scheme === "dark"
        ? "color-mix(in oklab, var(--kf-fg) 9%, transparent)"
        : "color-mix(in oklab, var(--kf-fg) 12%, transparent)",
    surface: isGlass
      ? scheme === "dark"
        ? "color-mix(in oklab, var(--kf-card) 66%, transparent)"
        : "color-mix(in oklab, var(--kf-card) 76%, transparent)"
      : "var(--kf-card)",
    surfaceElevated: isGlass
      ? scheme === "dark"
        ? "color-mix(in oklab, var(--kf-popover) 78%, transparent)"
        : "color-mix(in oklab, var(--kf-popover) 84%, transparent)"
      : "var(--kf-popover)",
    fieldBg: isGlass
      ? "color-mix(in oklab, var(--kf-bg-alt) 62%, transparent)"
      : "var(--kf-bg-alt)",
    chromeBg: isGlass
      ? scheme === "dark"
        ? "color-mix(in oklab, var(--kf-popover) 72%, transparent)"
        : "color-mix(in oklab, var(--kf-popover) 80%, transparent)"
      : "color-mix(in oklab, var(--kf-popover) 92%, transparent)",
    border: "var(--kf-border)",
    borderSubtle: "color-mix(in oklab, var(--kf-border) 65%, transparent)",
    borderHover: "var(--kf-border-strong)",
    borderActive: "var(--kf-primary)",
    text: "var(--kf-fg)",
    textMuted: "var(--kf-fg-muted)",
    accent: "var(--kf-primary)",
    accentRing: "color-mix(in oklab, var(--kf-primary) 26%, transparent)",
    primaryBg: "var(--kf-primary)",
    primaryText: "var(--kf-primary-fg)",
    danger: "var(--kf-destructive)",
    success: "var(--kf-success)",
    warning: "var(--kf-warning)",
    groupBg: "color-mix(in oklab, var(--kf-fg) 3%, transparent)",
    groupBorder: "var(--kf-border-strong)",
    edge: "color-mix(in oklab, var(--kf-fg-muted) 58%, transparent)",
    radius: isSwiss ? "0px" : "var(--kf-radius-lg)",
    radiusSm: isSwiss ? "0px" : "var(--kf-radius-md)",
    ...(isSwiss ? { chromeRadius: "0px" } : {}),
    blur:
      surface === "liquid"
        ? "20px"
        : surface === "frosted"
          ? "16px"
          : isSwiss
            ? "0px"
            : "8px",
    shadow: isSwiss ? "none" : "var(--kf-shadow-sm)",
    shadowFloat: isSwiss ? "none" : "var(--kf-shadow-md)",
    fontUi: "var(--kf-font-sans)",
    fontMono: "var(--kf-font-mono)",
  };

  return {
    label,
    scheme,
    basePreset,
    surface,
    grid: isSwiss ? "lines" : "dots",
    gridGap: isSwiss ? 32 : 24,
    swatch: buildHostSwatch(swatches, scheme),
    tokens,
  };
}

/**
 * 画布主题偏好与工作台联动桥接：
 * - 默认跟随全局工作台主题（包含全部内置风格包、DeepSeek 蓝灰、极光石板及自定义/插件主题）；
 * - 用户在画布工具栏或外观设置切选独立预设后，自动转为独立画布覆写，随时可一键恢复跟随宿主。
 */
export function useKenFutCanvasTheme(): [
  KenFutCanvasThemeId,
  (theme: KenFutCanvasThemeId) => void,
  boolean,
  (follow: boolean) => void,
  KenFutCanvasHostTheme,
] {
  const { resolvedTheme } = useTheme();
  const appearanceCtx = useOptionalAppearance();
  const [picked, setPicked] = useState<KenFutCanvasThemeId | null>(null);
  const [uiThemeId, setUiThemeId] = useState<string>(() =>
    getActiveUiThemeId(),
  );

  useEffect(() => {
    const readStored = () => {
      const stored =
        window.localStorage.getItem(THEME_STORAGE_KEY) ?? undefined;
      const meta = getCanvasTheme(stored);
      setPicked(meta ? meta.id : null);
    };
    readStored();

    const handleThemeChange = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (detail === null) {
        setPicked(null);
        return;
      }
      const meta =
        typeof detail === "string" ? getCanvasTheme(detail) : undefined;
      if (meta) setPicked(meta.id);
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) {
        readStored();
      }
      if (event.key === UI_THEME_STORAGE_KEY || event.key === null) {
        setUiThemeId(getActiveUiThemeId());
      }
    };

    const unsubUiThemes = subscribeUiThemes(() => {
      setUiThemeId(getActiveUiThemeId());
    });

    window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    window.addEventListener("storage", handleStorage);
    return () => {
      unsubUiThemes();
      window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const choose = useCallback(
    (theme: KenFutCanvasThemeId) => {
      setPicked(theme);
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      window.dispatchEvent(
        new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }),
      );
      appearanceCtx?.updateAppearance({
        canvasSync: {
          followWorkbench: false,
          overrideThemeId: theme,
        },
      });
    },
    [appearanceCtx],
  );

  const setFollowWorkbench = useCallback(
    (follow: boolean) => {
      if (follow) {
        setPicked(null);
        window.localStorage.removeItem(THEME_STORAGE_KEY);
        window.dispatchEvent(
          new CustomEvent(THEME_CHANGE_EVENT, { detail: null }),
        );
        appearanceCtx?.updateAppearance({
          canvasSync: {
            followWorkbench: true,
          },
        });
        return;
      }
      const fallbackPreset: KenFutCanvasThemeId =
        picked ??
        getCanvasTheme(appearanceCtx?.canvasThemeId)?.id ??
        (resolvedTheme === "light" ? "paper" : "graphite");
      choose(fallbackPreset);
    },
    [appearanceCtx, choose, picked, resolvedTheme],
  );

  const scheme: "light" | "dark" =
    appearanceCtx?.resolvedScheme ??
    (resolvedTheme === "light" ? "light" : "dark");
  const followWorkbench =
    appearanceCtx?.settings.canvasSync.followWorkbench ?? picked === null;
  const fromAppearance = appearanceCtx
    ? getCanvasTheme(appearanceCtx.canvasThemeId)?.id
    : undefined;
  const activeTheme: KenFutCanvasThemeId = followWorkbench
    ? (fromAppearance ?? (scheme === "light" ? "paper" : "graphite"))
    : (fromAppearance ?? picked ?? (scheme === "light" ? "paper" : "graphite"));

  const [localWallpaperRev, setLocalWallpaperRev] = useState(0);

  useEffect(() => {
    return subscribeLocalWallpaper(() => {
      setLocalWallpaperRev((rev) => rev + 1);
    });
  }, []);

  const hostTheme = useMemo<KenFutCanvasHostTheme>(() => {
    void localWallpaperRev;
    const wallpaperActive = isWallpaperActive(
      appearanceCtx?.settings.wallpaper,
      getCachedLocalWallpaperDataUrl(),
    );
    const activeUiTheme = getUiTheme(uiThemeId);
    const appearanceFound = appearanceCtx
      ? findThemeById(
          appearanceCtx.activeThemeId,
          appearanceCtx.settings.customThemes,
        )
      : undefined;
    // DeepSeek 蓝灰、极光石板与插件/自定义皮肤走 uiThemes 优先，内置风格包与自定义主题包走 AppearanceProvider。
    const preferUiTheme =
      Boolean(activeUiTheme) &&
      uiThemeId !== DEFAULT_UI_THEME_ID &&
      !KENFUT_BRIDGE_THEME_IDS.has(uiThemeId);

    if (preferUiTheme && activeUiTheme) {
      const zoneCanvasId =
        scheme === "dark"
          ? activeUiTheme.zones?.canvas?.darkThemeId
          : activeUiTheme.zones?.canvas?.lightThemeId;
      return buildWorkbenchCanvasHostTheme({
        scheme,
        label: activeUiTheme.name,
        themeId: activeUiTheme.id,
        basePack: activeUiTheme.basePack,
        explicitSurface: activeUiTheme.surface,
        zoneCanvasPreset: getCanvasTheme(zoneCanvasId)?.id,
        swatches: activeUiTheme.swatches[scheme],
        wallpaperActive,
      });
    }

    if (appearanceFound?.kind === "builtin") {
      return buildWorkbenchCanvasHostTheme({
        scheme,
        label: appearanceFound.pack.name,
        themeId: appearanceFound.pack.id,
        swatches: appearanceFound.pack.swatches[scheme],
        wallpaperActive,
      });
    }

    if (appearanceFound) {
      const zoneCanvasId =
        scheme === "dark"
          ? appearanceFound.theme.zones?.canvas?.darkThemeId
          : appearanceFound.theme.zones?.canvas?.lightThemeId;
      return buildWorkbenchCanvasHostTheme({
        scheme,
        label: appearanceFound.theme.name,
        themeId: appearanceFound.theme.id,
        basePack: appearanceFound.theme.basePack,
        explicitSurface: appearanceFound.theme.surface,
        zoneCanvasPreset: getCanvasTheme(zoneCanvasId)?.id,
        swatches: appearanceFound.theme.swatches[scheme],
        wallpaperActive,
      });
    }

    return buildWorkbenchCanvasHostTheme({
      scheme,
      label: activeUiTheme?.name ?? "工作台主题",
      themeId: activeUiTheme?.id ?? DEFAULT_UI_THEME_ID,
      basePack: activeUiTheme?.basePack,
      explicitSurface: activeUiTheme?.surface,
      swatches: activeUiTheme?.swatches[scheme],
      wallpaperActive,
    });
  }, [appearanceCtx, localWallpaperRev, scheme, uiThemeId]);

  return [activeTheme, choose, followWorkbench, setFollowWorkbench, hostTheme];
}

export interface KenFutCanvasToolbarProps {
  onAddNode: (type: string) => void;
  onAutoLayout: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const PREVIS3D_NODE_TYPE = "previs3d";

const TOOL_GROUPS: ToolRailGroup[] = [
  {
    id: "basic",
    label: "通用基础",
    icon: Layers,
    items: [
      { type: "text", label: "文本" },
      { type: "image", label: "图像" },
      { type: "video", label: "视频" },
      { type: "audio", label: "音频" },
    ],
  },
  {
    id: "generate",
    label: "AI 生成",
    icon: Sparkles,
    items: [
      { type: "image-gen", label: "图像生成" },
      { type: "video-gen", label: "视频生成" },
      { type: "audio-gen", label: "音频生成" },
    ],
  },
  {
    id: "studio",
    label: "分析与预演",
    icon: Clapperboard,
    items: [
      { type: "motion", label: "动效图形" },
      { type: "frame-analysis", label: "拉片分析" },
      { type: PREVIS3D_NODE_TYPE, label: "3D 预演", icon: Box },
    ],
  },
  {
    id: "organize",
    label: "组织与批注",
    icon: StickyNote,
    items: [
      { type: "annotation", label: "批注" },
      { type: "group", label: "分组", icon: FolderKanban },
    ],
  },
];

/**
 * KenFutWork 画布左侧工具栏：节点分组与常用操作，外观由 @kenfut/canvas 主题决定。
 */
export function KenFutCanvasToolbar(props: KenFutCanvasToolbarProps) {
  return (
    <ToolRail
      ariaLabel="画布节点工具栏"
      groups={TOOL_GROUPS}
      onAddNode={props.onAddNode}
      actions={[
        {
          id: "layout",
          label: "自动整理",
          icon: Workflow,
          onClick: props.onAutoLayout,
        },
        {
          id: "undo",
          label: "撤销",
          shortcut: "⌘Z",
          icon: Undo2,
          onClick: props.onUndo,
        },
        {
          id: "redo",
          label: "重做",
          shortcut: "⇧⌘Z",
          icon: Redo2,
          onClick: props.onRedo,
        },
      ]}
    />
  );
}
