"use client";

import {
  type AppearanceSettings,
  parseAppearanceSettings,
  type ThemePreference,
} from "@kenfutwork/shared";
import {
  AppearanceProvider,
  applyAppearanceToDocument,
  findThemeById,
  readCachedAppearance,
  registerLiquidGlassExtendedLoader,
  registerLiquidGlassLoader,
  registerPluginTheme,
  registerWallpaperRemoteSync,
  resolveColorScheme,
  useOptionalAppearance,
  WallpaperBackdrop,
  writeCachedAppearance,
} from "@kenfutwork/ui";
import { useTheme } from "next-themes";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { UI_THEME_CHANGE_EVENT } from "../components/workbench/zcode/lib/uiThemes";
import { useLocalInstance } from "./local-instance-context";
import {
  deleteInstanceWallpaper,
  fetchInstanceSettings,
  fetchPluginThemes,
  updateInstanceSettings,
  uploadInstanceWallpaper,
} from "./server-api";

// 全站按需注册液态玻璃 WebGL2 光学运行时：仅在激活液态玻璃主题时懒加载，其余主题零首屏开销。
registerLiquidGlassLoader(() => import("@kenfutwork/ui/liquid-glass"));
registerLiquidGlassExtendedLoader(
  () => import("@kenfutwork/ui/liquid-glass-lab"),
);
// 将自定义壁纸上传与删除同步至本机实例服务端，跨浏览器与重启保持一致。
registerWallpaperRemoteSync({
  upload: (dataUrl) => uploadInstanceWallpaper(null, dataUrl),
  remove: () => deleteInstanceWallpaper(null),
});

export function toThemePreference(theme: string | undefined): ThemePreference {
  if (theme === "dark") return "zai-dark";
  if (theme === "light") return "zai-light";
  return "system";
}

export function toNextTheme(
  theme: ThemePreference,
): "light" | "dark" | "system" {
  if (theme === "zai-dark") return "dark";
  if (theme === "zai-light") return "light";
  return "system";
}

function invokeTauriWindowMaterial(
  material: "liquid" | "frosted" | "solid",
): Promise<string | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__?: {
        invoke?: (
          cmd: string,
          args?: Record<string, unknown>,
        ) => Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__;
  if (typeof internals?.invoke !== "function") return Promise.resolve(null);
  return internals
    .invoke("set_window_material", { material })
    .then((result) => (typeof result === "string" ? result : null))
    .catch(() => null);
}

/** 桌面端原生窗口材质同步器：随全局外观材质切换 macOS NSGlassEffectView。 */
function DesktopNativeVibrancySync() {
  const appearanceCtx = useOptionalAppearance();
  const activeThemeId = appearanceCtx?.activeThemeId ?? null;
  const customThemes = appearanceCtx?.settings.customThemes;

  useEffect(() => {
    if (typeof document === "undefined") return;
    let cancelled = false;
    let lastTarget: "liquid" | "frosted" | "solid" | null = null;

    const resolveTarget = (): "liquid" | "frosted" | "solid" => {
      const root = document.documentElement;
      const domSurface = root.getAttribute("data-kf-surface");
      if (domSurface === "liquid") return "liquid";
      if (domSurface === "frosted") return "frosted";
      if (domSurface === "solid" || domSurface === "gradient") return "solid";
      const domPack = root.getAttribute("data-kf-pack");
      if (domPack === "liquid-glass") return "liquid";
      if (domPack === "frosted-glass") return "frosted";
      const domLegacy = root.getAttribute("data-ui-theme");
      if (domLegacy === "liquid-glass") return "liquid";
      if (domLegacy === "frosted-glass") return "frosted";
      if (!activeThemeId) return "solid";
      const resolved = findThemeById(activeThemeId, customThemes ?? []);
      const basePackId =
        resolved?.kind === "builtin"
          ? resolved.pack.id
          : (resolved?.theme.basePack ?? "kenfut-studio");
      const explicitSurface =
        resolved && resolved.kind !== "builtin"
          ? resolved.theme.surface
          : undefined;
      if (explicitSurface !== undefined) {
        return explicitSurface === "liquid"
          ? "liquid"
          : explicitSurface === "frosted"
            ? "frosted"
            : "solid";
      }
      return basePackId === "liquid-glass"
        ? "liquid"
        : basePackId === "frosted-glass"
          ? "frosted"
          : "solid";
    };

    const sync = () => {
      const target = resolveTarget();
      if (target === lastTarget) return;
      lastTarget = target;
      void invokeTauriWindowMaterial(target).then((applied) => {
        if (cancelled || typeof document === "undefined") return;
        if (applied === "liquid" || applied === "frosted") {
          document.documentElement.dataset.kfNativeVibrancy = applied;
        } else {
          delete document.documentElement.dataset.kfNativeVibrancy;
        }
      });
    };

    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-kf-pack", "data-kf-surface", "data-ui-theme"],
    });
    return () => {
      cancelled = true;
      mo.disconnect();
    };
  }, [activeThemeId, customThemes]);

  return null;
}

/** 将 next-themes 的解析明暗桥接到全局 AppearanceProvider，作为全站唯一外观真相源。 */
export function AppearanceBridge({
  children,
  applyToDocument = true,
}: {
  children: ReactNode;
  applyToDocument?: boolean;
}) {
  const { resolvedTheme } = useTheme();
  const overrideScheme =
    resolvedTheme === "dark"
      ? "dark"
      : resolvedTheme === "light"
        ? "light"
        : undefined;
  return (
    <AppearanceProvider
      overrideScheme={overrideScheme}
      applyToDocument={applyToDocument}
    >
      {applyToDocument ? <DesktopNativeVibrancySync /> : null}
      {applyToDocument ? <WallpaperBackdrop /> : null}
      {children}
    </AppearanceProvider>
  );
}

/** 实例主题与五维外观为权威来源；localStorage 只保留首屏缓存。 */
export function InstanceThemeSync() {
  const { instance } = useLocalInstance();
  const { theme, setTheme } = useTheme();
  const appearanceCtx = useOptionalAppearance();
  const [error, setError] = useState<string | null>(null);
  const [hydrationVersion, setHydrationVersion] = useState(0);
  const [fallbackAppearance, setFallbackAppearance] =
    useState<AppearanceSettings | null>(() =>
      typeof window === "undefined"
        ? null
        : readCachedAppearance(window.localStorage),
    );
  const hydrated = useRef(false);
  const currentTheme = useRef(theme);
  const setThemeRef = useRef(setTheme);
  const appearanceCtxRef = useRef(appearanceCtx);
  appearanceCtxRef.current = appearanceCtx;
  const persisted = useRef<ThemePreference | null>(null);
  const lastQueuedAppearance = useRef<string | null>(null);
  const prevAppearanceColorMode = useRef<
    AppearanceSettings["colorMode"] | null
  >(appearanceCtx?.settings.colorMode ?? null);
  const writeVersion = useRef(0);
  const appearanceWriteVersion = useRef(0);
  const writeQueue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    currentTheme.current = theme;
    setThemeRef.current = setTheme;
    appearanceCtxRef.current = appearanceCtx;
  }, [theme, setTheme, appearanceCtx]);

  useEffect(() => {
    if (!instance) return;
    let cancelled = false;
    const requestedTheme = currentTheme.current;
    const requestedLocalEditSeq = appearanceCtxRef.current?.localEditSeq ?? 0;
    void fetchInstanceSettings(null)
      .then(({ settings }) => {
        if (cancelled) return;
        hydrated.current = true;
        setHydrationVersion((version) => version + 1);
        persisted.current = settings.theme;
        const editedDuringFetch =
          (appearanceCtxRef.current?.localEditSeq ?? 0) !==
          requestedLocalEditSeq;
        if (editedDuringFetch) {
          // 读取期间用户已修改本机外观：保留本机修改并触发后续串行写回。
          lastQueuedAppearance.current = null;
        } else if ("appearance" in settings && settings.appearance) {
          const parsedAppearance = parseAppearanceSettings(settings.appearance);
          const serialized = JSON.stringify(parsedAppearance);
          lastQueuedAppearance.current = serialized;
          prevAppearanceColorMode.current = parsedAppearance.colorMode;
          if (appearanceCtxRef.current) {
            appearanceCtxRef.current.replaceAppearance(parsedAppearance);
          } else {
            setFallbackAppearance(parsedAppearance);
            if (typeof window !== "undefined") {
              writeCachedAppearance(window.localStorage, parsedAppearance);
            }
          }
        } else {
          lastQueuedAppearance.current = appearanceCtxRef.current
            ? JSON.stringify(appearanceCtxRef.current.settings)
            : null;
          prevAppearanceColorMode.current =
            appearanceCtxRef.current?.settings.colorMode ?? null;
        }
        const next = toNextTheme(settings.theme);
        // 本机已显式选过 light/dark 时，以本机为准：实例设置只作为跨端同步目标，
        // 不能用库里的 system/旧值把刷新后的用户选择覆盖掉（原「刷新就丢」根因）。
        // 写回 effect 会因为 persisted !== preference 把本机值同步到实例设置。
        const localTheme =
          typeof window === "undefined" ? null : localStorage.getItem("theme");
        const hasExplicitLocalTheme =
          localTheme === "dark" || localTheme === "light";
        // 读取期间用户已换档时，旧响应不能覆盖新选择；随后按新选择串行写回。
        if (
          !hasExplicitLocalTheme &&
          currentTheme.current === requestedTheme &&
          next !== currentTheme.current
        ) {
          currentTheme.current = next;
          setThemeRef.current(next);
        }
        setError(null);
      })
      .catch(() => {
        if (cancelled) return;
        hydrated.current = true;
        setHydrationVersion((version) => version + 1);
        // 读不到权威值时保留本机外观，但不在用户未操作时覆盖库里的未知值。
        persisted.current = toThemePreference(currentTheme.current);
        lastQueuedAppearance.current = appearanceCtxRef.current
          ? JSON.stringify(appearanceCtxRef.current.settings)
          : null;
        setError("主题读取失败");
      });
    return () => {
      cancelled = true;
    };
  }, [instance]);

  // 启动后拉取已启用插件声明的主题包，自动注册到全局主题引擎并触发刷新。
  useEffect(() => {
    if (!instance) return;
    let cancelled = false;
    const disposers: Array<() => void> = [];
    void fetchPluginThemes(null)
      .then(({ themes }) => {
        if (cancelled) return;
        for (const theme of themes) {
          try {
            disposers.push(registerPluginTheme(theme));
          } catch {
            // 忽略单个损坏或冲突的插件主题条目。
          }
        }
        if (themes.length > 0 && typeof window !== "undefined") {
          window.dispatchEvent(new Event(UI_THEME_CHANGE_EVENT));
          if (appearanceCtxRef.current) {
            applyAppearanceToDocument(
              appearanceCtxRef.current.settings,
              appearanceCtxRef.current.resolvedScheme,
            );
          }
        }
      })
      .catch(() => {
        // 插件主题拉取失败不阻断核心工作台启动。
      });
    return () => {
      cancelled = true;
      for (const dispose of disposers) {
        dispose();
      }
    };
  }, [instance]);

  useEffect(() => {
    // 水合完成本身也要触发一次后续 effect（同值恢复与慢读取都不遗漏）。
    void hydrationVersion;
    if (!instance || !hydrated.current || !theme) return;
    const preference = toThemePreference(currentTheme.current ?? theme);
    localStorage.setItem("zcode-theme", preference);
    if (persisted.current === preference) return;
    const version = ++writeVersion.current;
    writeQueue.current = writeQueue.current
      .catch(() => undefined)
      .then(async () => {
        await updateInstanceSettings(null, {
          theme: preference,
        });
        if (version === writeVersion.current) {
          persisted.current = preference;
          setError(null);
        }
      })
      .catch(() => {
        if (version === writeVersion.current) {
          persisted.current = null;
          setError("主题保存失败");
        }
      });
  }, [instance, theme, hydrationVersion]);

  const contextAppearance = appearanceCtx?.settings ?? null;

  useEffect(() => {
    void hydrationVersion;
    if (!instance || !hydrated.current || !contextAppearance) return;
    const prevMode = prevAppearanceColorMode.current;
    prevAppearanceColorMode.current = contextAppearance.colorMode;
    // 仅当用户显式改动 appearance.colorMode 本身时同步 next-themes，避免改画布预设重置深浅色。
    if (
      prevMode !== null &&
      prevMode !== contextAppearance.colorMode &&
      contextAppearance.colorMode !== currentTheme.current
    ) {
      currentTheme.current = contextAppearance.colorMode;
      setThemeRef.current(contextAppearance.colorMode);
    }
    const serialized = JSON.stringify(contextAppearance);
    // 按队列最新目标去重，确保在途 B 未返回时切回 A 仍能排队落库最终值 A。
    if (lastQueuedAppearance.current === serialized) return;
    lastQueuedAppearance.current = serialized;
    const version = ++appearanceWriteVersion.current;
    writeQueue.current = writeQueue.current
      .catch(() => undefined)
      .then(async () => {
        await updateInstanceSettings(null, {
          appearance: contextAppearance,
        });
        if (version === appearanceWriteVersion.current) {
          setError(null);
        }
      })
      .catch(() => {
        if (version === appearanceWriteVersion.current) {
          lastQueuedAppearance.current = null;
          setError("外观保存失败");
        }
      });
  }, [instance, contextAppearance, hydrationVersion]);

  useEffect(() => {
    if (appearanceCtx || !fallbackAppearance || typeof window === "undefined") {
      return;
    }
    const prefersDark =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
        : false;
    const mode =
      theme === "dark"
        ? "dark"
        : theme === "light"
          ? "light"
          : fallbackAppearance.colorMode;
    const resolved = resolveColorScheme(mode, prefersDark);
    applyAppearanceToDocument(fallbackAppearance, resolved);
  }, [appearanceCtx, fallbackAppearance, theme]);

  return error ? (
    <p
      role="alert"
      className="fixed right-3 bottom-3 z-100 rounded-md border bg-background px-3 py-2 text-sm text-destructive shadow-md"
    >
      {error}
    </p>
  ) : null;
}
