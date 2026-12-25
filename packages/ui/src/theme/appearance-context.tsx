"use client";

import {
  type AppearanceSettings,
  type AppearanceSettingsPatch,
  DEFAULT_APPEARANCE_SETTINGS,
  mergeAppearanceSettings,
  parseAppearanceSettings,
} from "@kenfutwork/shared";
import * as React from "react";
import {
  applyAppearanceToDocument,
  readCachedAppearance,
  resolveActiveThemeId,
  resolveCanvasThemeId,
  resolveColorScheme,
  writeCachedAppearance,
} from "./engine.js";
import type { ResolvedColorScheme } from "./style-packs.js";
import {
  clearLocalWallpaperDataUrl,
  getCachedLocalWallpaperDataUrl,
  loadLocalWallpaperDataUrl,
  subscribeLocalWallpaper,
} from "./wallpapers.js";

export interface AppearanceActionsValue {
  updateAppearance: (patch: AppearanceSettingsPatch) => void;
  replaceAppearance: (next: AppearanceSettings) => void;
  resetAppearance: () => void;
}

export interface AppearanceContextValue extends AppearanceActionsValue {
  settings: AppearanceSettings;
  resolvedScheme: ResolvedColorScheme;
  activeThemeId: string;
  canvasThemeId: string;
  /** 本机主动编辑计数（不含服务端水合 replaceAppearance），供宿主避免旧响应覆盖读取期编辑。 */
  localEditSeq: number;
}

const AppearanceContext = React.createContext<AppearanceContextValue | null>(
  null,
);
const AppearanceActionsContext =
  React.createContext<AppearanceActionsValue | null>(null);

function detectSystemPrefersDark(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export interface AppearanceProviderProps {
  children: React.ReactNode;
  initialSettings?: AppearanceSettings | undefined;
  /** 外部明暗覆盖（如接入 next-themes 时由宿主同步）。 */
  overrideScheme?: ResolvedColorScheme | undefined;
  /** 是否直接写入 document.documentElement（默认 true；局部隔离预览可设 false）。 */
  applyToDocument?: boolean | undefined;
  /** 是否读写浏览器 localStorage 首屏缓存（默认 true）。 */
  persistCache?: boolean | undefined;
  /** 外观变更时的服务端持久化回调。 */
  onPersist?:
    | ((
        next: AppearanceSettings,
        patch: AppearanceSettingsPatch,
      ) => void | Promise<void>)
    | undefined;
}

/**
 * 全站唯一外观上下文：
 * - 单帧写入根元素 data-kf-* 与动态令牌；
 * - 维护 localStorage 首屏缓存并对外提供服务端持久化扩展点；
 * - 统一输出 resolvedScheme / activeThemeId / canvasThemeId 供工作台、Flow、画布与插件宿主消费。
 */
export function AppearanceProvider({
  children,
  initialSettings,
  overrideScheme,
  applyToDocument = true,
  persistCache = true,
  onPersist,
}: AppearanceProviderProps) {
  const [settings, setSettings] = React.useState<AppearanceSettings>(() => {
    if (initialSettings) return parseAppearanceSettings(initialSettings);
    if (persistCache && typeof window !== "undefined") {
      return (
        readCachedAppearance(window.localStorage) ?? DEFAULT_APPEARANCE_SETTINGS
      );
    }
    return DEFAULT_APPEARANCE_SETTINGS;
  });
  const [localEditSeq, setLocalEditSeq] = React.useState(0);
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  const [systemPrefersDark, setSystemPrefersDark] = React.useState<boolean>(
    detectSystemPrefersDark,
  );

  React.useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemPrefersDark(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const resolvedScheme = React.useMemo<ResolvedColorScheme>(
    () =>
      overrideScheme ??
      resolveColorScheme(settings.colorMode, systemPrefersDark),
    [overrideScheme, settings.colorMode, systemPrefersDark],
  );

  const activeThemeId = React.useMemo(
    () => resolveActiveThemeId(settings, resolvedScheme),
    [settings, resolvedScheme],
  );

  const canvasThemeId = React.useMemo(
    () => resolveCanvasThemeId(settings, resolvedScheme),
    [settings, resolvedScheme],
  );

  const [localWallpaperRev, setLocalWallpaperRev] = React.useState(0);

  React.useEffect(() => {
    const unsub = subscribeLocalWallpaper(() => {
      setLocalWallpaperRev((rev) => rev + 1);
    });
    if (
      settings.wallpaper.kind === "custom" &&
      settings.wallpaper.hasLocalImage
    ) {
      void loadLocalWallpaperDataUrl();
    }
    return unsub;
  }, [settings.wallpaper.kind, settings.wallpaper.hasLocalImage]);

  React.useEffect(() => {
    if (!applyToDocument || typeof document === "undefined") return;
    void localWallpaperRev;
    applyAppearanceToDocument(
      settings,
      resolvedScheme,
      undefined,
      getCachedLocalWallpaperDataUrl(),
    );
  }, [applyToDocument, localWallpaperRev, resolvedScheme, settings]);

  const onPersistRef = React.useRef(onPersist);
  onPersistRef.current = onPersist;

  const updateAppearance = React.useCallback(
    (patch: AppearanceSettingsPatch) => {
      const next = mergeAppearanceSettings(settingsRef.current, patch);
      settingsRef.current = next;
      setSettings(next);
      setLocalEditSeq((seq) => seq + 1);
      if (persistCache && typeof window !== "undefined") {
        writeCachedAppearance(window.localStorage, next);
      }
      void onPersistRef.current?.(next, patch);
    },
    [persistCache],
  );

  const replaceAppearance = React.useCallback(
    (next: AppearanceSettings) => {
      const parsed = parseAppearanceSettings(next);
      settingsRef.current = parsed;
      setSettings(parsed);
      if (persistCache && typeof window !== "undefined") {
        writeCachedAppearance(window.localStorage, parsed);
      }
    },
    [persistCache],
  );

  const resetAppearance = React.useCallback(() => {
    const resetPatch: AppearanceSettingsPatch = {
      colorMode: DEFAULT_APPEARANCE_SETTINGS.colorMode,
      lightThemeId: DEFAULT_APPEARANCE_SETTINGS.lightThemeId,
      darkThemeId: DEFAULT_APPEARANCE_SETTINGS.darkThemeId,
      neutralPalette: DEFAULT_APPEARANCE_SETTINGS.neutralPalette,
      accentOverride: null,
      typography: { ...DEFAULT_APPEARANCE_SETTINGS.typography },
      geometry: { ...DEFAULT_APPEARANCE_SETTINGS.geometry },
      layout: { ...DEFAULT_APPEARANCE_SETTINGS.layout },
      canvasSync: { ...DEFAULT_APPEARANCE_SETTINGS.canvasSync },
      wallpaper: { ...DEFAULT_APPEARANCE_SETTINGS.wallpaper },
    };
    void clearLocalWallpaperDataUrl();
    updateAppearance(resetPatch);
  }, [updateAppearance]);

  const actionsValue = React.useMemo<AppearanceActionsValue>(
    () => ({
      updateAppearance,
      replaceAppearance,
      resetAppearance,
    }),
    [replaceAppearance, resetAppearance, updateAppearance],
  );

  const value = React.useMemo<AppearanceContextValue>(
    () => ({
      settings,
      resolvedScheme,
      activeThemeId,
      canvasThemeId,
      localEditSeq,
      ...actionsValue,
    }),
    [
      actionsValue,
      activeThemeId,
      canvasThemeId,
      localEditSeq,
      resolvedScheme,
      settings,
    ],
  );

  return (
    <AppearanceActionsContext.Provider value={actionsValue}>
      <AppearanceContext.Provider value={value}>
        {children}
      </AppearanceContext.Provider>
    </AppearanceActionsContext.Provider>
  );
}

/** 仅读取稳定引用外观写操作，避免只触发修改的控件随主题状态变化重渲染。 */
export function useAppearanceActions(): AppearanceActionsValue {
  const ctx = React.useContext(AppearanceActionsContext);
  if (!ctx) {
    throw new Error("useAppearanceActions 必须在 AppearanceProvider 内使用");
  }
  return ctx;
}

/** 读取统一外观上下文；未挂载在 AppearanceProvider 内时立即抛出错误。 */
export function useAppearance(): AppearanceContextValue {
  const ctx = React.useContext(AppearanceContext);
  if (!ctx) {
    throw new Error("useAppearance 必须在 AppearanceProvider 内使用");
  }
  return ctx;
}

/** 可选读取统一外观上下文（用于独立渲染或旧宿主兼容场景）。 */
export function useOptionalAppearance(): AppearanceContextValue | null {
  return React.useContext(AppearanceContext);
}
