"use client";

import {
  APPEARANCE_WALLPAPER_LIMITS,
  type AppearanceWallpaper,
  type AppearanceWallpaperPresetId,
  isSafeAppearanceWallpaperUrl,
} from "@kenfutwork/shared";
import {
  CheckIcon,
  ImageIcon,
  LinkIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import * as React from "react";
import { Button } from "../primitives/actions.js";
import { Input, Slider } from "../primitives/fields.js";
import { useOptionalAppearance } from "./appearance-context.js";
import type { ResolvedColorScheme } from "./style-packs.js";

export interface WallpaperRemoteSyncAdapter {
  upload: (dataUrl: string) => Promise<{ url: string }>;
  remove?: () => Promise<void>;
}

let remoteWallpaperAdapter: WallpaperRemoteSyncAdapter | null = null;

/** 注册可选的服务端壁纸持久化适配器；上传图片后优先写入服务端并回传站内相对 URL，实现跨浏览器与多端同步。 */
export function registerWallpaperRemoteSync(
  adapter: WallpaperRemoteSyncAdapter | null,
): () => void {
  remoteWallpaperAdapter = adapter;
  return () => {
    if (remoteWallpaperAdapter === adapter) {
      remoteWallpaperAdapter = null;
    }
  };
}

export interface WallpaperPresetDefinition {
  id: Exclude<AppearanceWallpaperPresetId, "none">;
  name: string;
  tagline: string;
  /** 浅色与深色两套多层光学 CSS 渐变，零外链且可被 WebGL2 dom-snapshot 直接采样折射。 */
  background: {
    light: string;
    dark: string;
  };
  /** 紧凑缩略卡片的预览色样。 */
  preview: {
    light: string;
    dark: string;
  };
}

/** 五套面向液态玻璃与高阶工作台调优的内置光学壁纸。 */
export const BUILTIN_WALLPAPERS: readonly WallpaperPresetDefinition[] =
  Object.freeze([
    {
      id: "prism-silk",
      name: "棱镜丝绸",
      tagline: "冰白蓝青斜向光带",
      background: {
        light:
          "radial-gradient(ellipse 68% 58% at 14% 12%, rgba(92, 168, 255, 0.42), transparent 62%), radial-gradient(ellipse 64% 56% at 86% 20%, rgba(164, 146, 255, 0.34), transparent 60%), radial-gradient(ellipse 72% 54% at 52% 90%, rgba(72, 206, 218, 0.3), transparent 64%), linear-gradient(128deg, #edf3fb 0%, #f6f8fc 42%, #e6eef9 74%, #f2effa 100%)",
        dark: "radial-gradient(ellipse 66% 56% at 16% 16%, rgba(62, 132, 255, 0.36), transparent 62%), radial-gradient(ellipse 62% 52% at 84% 22%, rgba(132, 98, 245, 0.3), transparent 60%), radial-gradient(ellipse 70% 54% at 50% 88%, rgba(44, 182, 198, 0.28), transparent 64%), linear-gradient(132deg, #090e18 0%, #101829 45%, #0c1424 76%, #141226 100%)",
      },
      preview: {
        light: "linear-gradient(135deg, #c6dffc 0%, #eef4fc 48%, #d4d7fc 100%)",
        dark: "linear-gradient(135deg, #163058 0%, #0d1626 52%, #291f4d 100%)",
      },
    },
    {
      id: "aurora-mist",
      name: "极光雾岚",
      tagline: "冷调青蓝低饱和光幕",
      background: {
        light:
          "radial-gradient(ellipse 74% 48% at 22% 18%, rgba(68, 184, 178, 0.36), transparent 64%), radial-gradient(ellipse 66% 52% at 78% 36%, rgba(86, 138, 232, 0.34), transparent 62%), radial-gradient(ellipse 64% 48% at 32% 86%, rgba(142, 166, 212, 0.28), transparent 60%), linear-gradient(145deg, #eaf2f4 0%, #f3f7fa 50%, #e5edf6 100%)",
        dark: "radial-gradient(ellipse 72% 48% at 20% 18%, rgba(42, 178, 168, 0.34), transparent 64%), radial-gradient(ellipse 66% 52% at 80% 34%, rgba(64, 122, 230, 0.32), transparent 62%), radial-gradient(ellipse 64% 48% at 36% 86%, rgba(92, 114, 168, 0.26), transparent 60%), linear-gradient(145deg, #081217 0%, #0d1722 50%, #0b1320 100%)",
      },
      preview: {
        light: "linear-gradient(135deg, #bfe4e2 0%, #edf4f7 52%, #c7daf5 100%)",
        dark: "linear-gradient(135deg, #133c40 0%, #0d1722 52%, #192d52 100%)",
      },
    },
    {
      id: "warm-dunes",
      name: "暖沙丘陵",
      tagline: "暖砂岩与琥珀漫射层",
      background: {
        light:
          "radial-gradient(ellipse 70% 56% at 18% 22%, rgba(224, 152, 86, 0.34), transparent 64%), radial-gradient(ellipse 66% 52% at 82% 76%, rgba(196, 122, 84, 0.28), transparent 62%), linear-gradient(150deg, #f5efe5 0%, #faf6ef 46%, #ede3d3 100%)",
        dark: "radial-gradient(ellipse 70% 56% at 18% 22%, rgba(212, 134, 62, 0.3), transparent 64%), radial-gradient(ellipse 66% 52% at 82% 76%, rgba(178, 92, 58, 0.26), transparent 62%), linear-gradient(150deg, #171310 0%, #201914 48%, #14100d 100%)",
      },
      preview: {
        light: "linear-gradient(135deg, #eed3b2 0%, #f8f2e8 50%, #e4c4a2 100%)",
        dark: "linear-gradient(135deg, #4b311b 0%, #1d1713 52%, #3f2419 100%)",
      },
    },
    {
      id: "studio-glass",
      name: "工坊光影",
      tagline: "建筑斜切光束与灰阶层次",
      background: {
        light:
          "linear-gradient(118deg, rgba(255, 255, 255, 0.85) 0%, rgba(255, 255, 255, 0) 36%, rgba(46, 99, 250, 0.14) 52%, rgba(255, 255, 255, 0) 68%, rgba(15, 23, 42, 0.08) 100%), linear-gradient(28deg, rgba(30, 41, 59, 0.08) 0%, transparent 45%, rgba(99, 132, 210, 0.16) 72%, transparent 100%), linear-gradient(180deg, #eef1f6 0%, #e3e8f0 100%)",
        dark: "linear-gradient(118deg, rgba(148, 178, 235, 0.2) 0%, rgba(15, 23, 42, 0) 34%, rgba(78, 128, 255, 0.22) 52%, rgba(15, 23, 42, 0) 68%, rgba(255, 255, 255, 0.08) 100%), linear-gradient(28deg, rgba(255, 255, 255, 0.05) 0%, transparent 45%, rgba(102, 146, 240, 0.16) 72%, transparent 100%), linear-gradient(180deg, #0d1118 0%, #161d2a 100%)",
      },
      preview: {
        light: "linear-gradient(120deg, #ffffff 0%, #dbe4f5 48%, #cbd4e2 100%)",
        dark: "linear-gradient(120deg, #24324c 0%, #111722 50%, #2a364d 100%)",
      },
    },
    {
      id: "deep-ocean",
      name: "深海微澜",
      tagline: "靛青景深与银蓝折射波纹",
      background: {
        light:
          "radial-gradient(ellipse 68% 58% at 78% 16%, rgba(56, 132, 224, 0.36), transparent 62%), radial-gradient(ellipse 72% 54% at 18% 82%, rgba(44, 158, 188, 0.32), transparent 64%), linear-gradient(160deg, #e5eef8 0%, #edf4fb 48%, #dce9f5 100%)",
        dark: "radial-gradient(ellipse 68% 58% at 78% 16%, rgba(38, 118, 228, 0.38), transparent 62%), radial-gradient(ellipse 72% 54% at 18% 82%, rgba(28, 152, 182, 0.32), transparent 64%), linear-gradient(160deg, #060d19 0%, #0b182c 50%, #071321 100%)",
      },
      preview: {
        light: "linear-gradient(145deg, #c6def5 0%, #eaf2fb 50%, #b5d9ea 100%)",
        dark: "linear-gradient(145deg, #0d2a56 0%, #081324 52%, #0e384b 100%)",
      },
    },
  ]);

export function getBuiltinWallpaper(
  id: string | undefined,
): WallpaperPresetDefinition | undefined {
  if (!id || id === "none") return undefined;
  return BUILTIN_WALLPAPERS.find((item) => item.id === id);
}

const SAFE_LOCAL_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export function isSafeLocalWallpaperDataUrl(value: string): boolean {
  return SAFE_LOCAL_DATA_URL_RE.test(value.trim());
}

/** 判定给定壁纸配置是否存在可渲染的真实背景源（避免本地图片缺失时出现孤儿透底）。 */
export function isWallpaperActive(
  wallpaper: AppearanceWallpaper | undefined,
  localDataUrl?: string | null,
): boolean {
  if (!wallpaper || wallpaper.kind === "none") return false;
  if (wallpaper.kind === "preset") {
    return Boolean(getBuiltinWallpaper(wallpaper.presetId));
  }
  if (wallpaper.hasLocalImage) {
    const resolved =
      localDataUrl !== undefined
        ? localDataUrl
        : getCachedLocalWallpaperDataUrl();
    return Boolean(resolved && isSafeLocalWallpaperDataUrl(resolved));
  }
  return Boolean(
    wallpaper.customUrl && isSafeAppearanceWallpaperUrl(wallpaper.customUrl),
  );
}

/** 解析壁纸当前生效的 CSS 背景值（预设渐变或安全图片地址）。 */
export function resolveWallpaperBackgroundCss(
  wallpaper: AppearanceWallpaper | undefined,
  scheme: ResolvedColorScheme,
  localDataUrl?: string | null,
): string | null {
  if (!wallpaper || wallpaper.kind === "none") return null;
  if (wallpaper.kind === "preset") {
    return getBuiltinWallpaper(wallpaper.presetId)?.background[scheme] ?? null;
  }
  if (
    wallpaper.hasLocalImage &&
    localDataUrl &&
    isSafeLocalWallpaperDataUrl(localDataUrl)
  ) {
    return `url("${localDataUrl}")`;
  }
  if (
    wallpaper.customUrl &&
    isSafeAppearanceWallpaperUrl(wallpaper.customUrl)
  ) {
    return `url("${wallpaper.customUrl.trim()}")`;
  }
  return null;
}

/* ── 本地自定义壁纸缓存（IndexedDB 为主，小图回退内存与 localStorage，避免膨胀实例 JSON） ── */

const WALLPAPER_DB_NAME = "kenfutwork-appearance-wallpapers";
const WALLPAPER_STORE_NAME = "images";
const WALLPAPER_KEY = "active-custom";
const WALLPAPER_LOCAL_FALLBACK_KEY = "kenfutwork-appearance-wallpaper-data";
const WALLPAPER_REV_STORAGE_KEY = "kenfutwork-appearance-wallpaper-rev";
const WALLPAPER_CHANNEL_NAME = "kenfutwork-appearance-wallpaper-sync";
const WALLPAPER_MAX_FILE_BYTES = 20 * 1024 * 1024;
const WALLPAPER_MAX_EDGE_PX = 1920;
const WALLPAPER_FALLBACK_STORAGE_MAX_CHARS = 1_400_000;

export const WALLPAPER_LOCAL_CHANGE_EVENT = "kenfutwork:wallpaper-local-change";

let cachedLocalWallpaper: string | null = null;
let loadedLocalWallpaperOnce = false;
const localWallpaperListeners = new Set<() => void>();
let wallpaperSyncChannel: BroadcastChannel | null = null;
let crossTabSyncBound = false;

function handleRemoteWallpaperInvalidate(): void {
  loadedLocalWallpaperOnce = false;
  cachedLocalWallpaper = null;
  void loadLocalWallpaperDataUrl().then(() => {
    for (const listener of localWallpaperListeners) {
      listener();
    }
  });
}

function ensureCrossTabSyncBound(): void {
  if (crossTabSyncBound || typeof window === "undefined") return;
  crossTabSyncBound = true;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      wallpaperSyncChannel = new BroadcastChannel(WALLPAPER_CHANNEL_NAME);
      wallpaperSyncChannel.onmessage = () => handleRemoteWallpaperInvalidate();
    } catch {
      wallpaperSyncChannel = null;
    }
  }
  window.addEventListener("storage", (event) => {
    if (
      event.key === WALLPAPER_REV_STORAGE_KEY ||
      event.key === WALLPAPER_LOCAL_FALLBACK_KEY
    ) {
      handleRemoteWallpaperInvalidate();
    }
  });
}

function notifyLocalWallpaperChange(broadcast = true): void {
  for (const listener of localWallpaperListeners) {
    listener();
  }
  if (!broadcast || typeof window === "undefined") return;
  try {
    wallpaperSyncChannel?.postMessage({ rev: Date.now() });
  } catch {
    // 忽略跨标签广播不可用。
  }
  try {
    window.localStorage.setItem(WALLPAPER_REV_STORAGE_KEY, String(Date.now()));
  } catch {
    // 忽略受限存储环境。
  }
}

function openWallpaperDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(WALLPAPER_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(WALLPAPER_STORE_NAME)) {
          db.createObjectStore(WALLPAPER_STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function getCachedLocalWallpaperDataUrl(): string | null {
  if (cachedLocalWallpaper) return cachedLocalWallpaper;
  if (typeof window !== "undefined") {
    try {
      const fallback = window.localStorage.getItem(
        WALLPAPER_LOCAL_FALLBACK_KEY,
      );
      if (fallback && isSafeLocalWallpaperDataUrl(fallback)) {
        cachedLocalWallpaper = fallback;
        return fallback;
      }
    } catch {
      // 忽略受限存储环境。
    }
  }
  return null;
}

export async function loadLocalWallpaperDataUrl(): Promise<string | null> {
  if (loadedLocalWallpaperOnce && cachedLocalWallpaper !== null) {
    return cachedLocalWallpaper;
  }
  const db = await openWallpaperDb();
  if (db) {
    const value = await new Promise<string | null>((resolve) => {
      try {
        const tx = db.transaction(WALLPAPER_STORE_NAME, "readonly");
        const req = tx.objectStore(WALLPAPER_STORE_NAME).get(WALLPAPER_KEY);
        req.onsuccess = () => {
          const raw = typeof req.result === "string" ? req.result : null;
          resolve(raw && isSafeLocalWallpaperDataUrl(raw) ? raw : null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    db.close();
    const prevLoaded = loadedLocalWallpaperOnce;
    const prevValue = cachedLocalWallpaper;
    loadedLocalWallpaperOnce = true;
    cachedLocalWallpaper = value;
    if (value !== prevValue || !prevLoaded) {
      notifyLocalWallpaperChange(false);
    }
    if (value) return value;
  }
  const fallback = getCachedLocalWallpaperDataUrl();
  const prevLoaded = loadedLocalWallpaperOnce;
  loadedLocalWallpaperOnce = true;
  if (!prevLoaded) {
    notifyLocalWallpaperChange(false);
  }
  return fallback;
}

export async function saveLocalWallpaperDataUrl(
  dataUrl: string,
): Promise<void> {
  if (!isSafeLocalWallpaperDataUrl(dataUrl)) {
    throw new Error("壁纸图片格式不受支持，请选择 PNG、JPEG、WebP 或 GIF 图片");
  }
  const db = await openWallpaperDb();
  let persisted = false;
  if (db) {
    persisted = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(WALLPAPER_STORE_NAME, "readwrite");
        tx.objectStore(WALLPAPER_STORE_NAME).put(dataUrl, WALLPAPER_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    db.close();
  }
  if (typeof window !== "undefined") {
    try {
      if (
        !persisted &&
        dataUrl.length <= WALLPAPER_FALLBACK_STORAGE_MAX_CHARS
      ) {
        window.localStorage.setItem(WALLPAPER_LOCAL_FALLBACK_KEY, dataUrl);
        persisted = true;
      } else if (persisted) {
        window.localStorage.removeItem(WALLPAPER_LOCAL_FALLBACK_KEY);
      }
    } catch {
      // 忽略本地配额不足，交由下方持久化校验显式报错。
    }
  }
  if (!persisted) {
    throw new Error(
      "本地存储空间不足或已禁用，无法保存壁纸，请换用更小图片或图片链接",
    );
  }
  cachedLocalWallpaper = dataUrl;
  loadedLocalWallpaperOnce = true;
  notifyLocalWallpaperChange(true);
}

export async function clearLocalWallpaperDataUrl(): Promise<void> {
  cachedLocalWallpaper = null;
  loadedLocalWallpaperOnce = true;
  const db = await openWallpaperDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(WALLPAPER_STORE_NAME, "readwrite");
        tx.objectStore(WALLPAPER_STORE_NAME).delete(WALLPAPER_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(WALLPAPER_LOCAL_FALLBACK_KEY);
    } catch {
      // 忽略受限存储环境。
    }
  }
  notifyLocalWallpaperChange();
}

export function subscribeLocalWallpaper(listener: () => void): () => void {
  ensureCrossTabSyncBound();
  localWallpaperListeners.add(listener);
  return () => {
    localWallpaperListeners.delete(listener);
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (isSafeLocalWallpaperDataUrl(result)) {
        resolve(result);
      } else {
        reject(new Error("仅支持 PNG、JPEG、WebP 或 GIF 图片作为壁纸"));
      }
    };
    reader.onerror = () => reject(new Error("读取壁纸图片失败，请重试"));
    reader.readAsDataURL(file);
  });
}

/** 将用户选择的本地图片按 Retina 清晰度压缩为适中体积 data URL（最长边 <= 1920px）。 */
export async function compressWallpaperImageFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("请选择图片文件作为壁纸");
  }
  if (file.size > WALLPAPER_MAX_FILE_BYTES) {
    throw new Error("壁纸文件不能超过 20MB，请选择更小的图片");
  }
  const rawDataUrl = await readFileAsDataUrl(file);
  if (
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    file.type === "image/gif"
  ) {
    return rawDataUrl;
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const longest = Math.max(img.naturalWidth, img.naturalHeight);
        if (!longest) {
          resolve(rawDataUrl);
          return;
        }
        const scale =
          longest > WALLPAPER_MAX_EDGE_PX ? WALLPAPER_MAX_EDGE_PX / longest : 1;
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL("image/webp", 0.86);
        if (
          isSafeLocalWallpaperDataUrl(compressed) &&
          compressed.length < rawDataUrl.length
        ) {
          resolve(compressed);
          return;
        }
        const jpeg = canvas.toDataURL("image/jpeg", 0.86);
        resolve(
          isSafeLocalWallpaperDataUrl(jpeg) && jpeg.length < rawDataUrl.length
            ? jpeg
            : rawDataUrl,
        );
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

export interface WallpaperBackdropProps {
  /** 可选显式壁纸配置覆盖（用于 /design-system 独立预览页）；省略时消费 AppearanceProvider。 */
  wallpaper?: AppearanceWallpaper | undefined;
  /** 可选显式明暗覆盖；省略时消费 AppearanceProvider.resolvedScheme。 */
  scheme?: ResolvedColorScheme | undefined;
  /** 可选隔离本地图片数据 URL（传入时不读取全局 IndexedDB，适用于独立预览页）。 */
  localDataUrl?: string | null | undefined;
}

/**
 * 全站壁纸背景层：挂载于窗口最底层（-z-10，不拦截交互、不遮挡静态流或固定定位页面），
 * 既作为视觉背景也作为 WebGL2 液态玻璃 dom-snapshot 的真实折射底图。
 * 未启用壁纸时返回 null，保持零 DOM 与零 GPU 合成层开销。
 */
export function WallpaperBackdrop({
  wallpaper: wallpaperProp,
  scheme: schemeProp,
  localDataUrl: isolatedLocalDataUrl,
}: WallpaperBackdropProps) {
  const appearanceCtx = useOptionalAppearance();
  const wallpaper = wallpaperProp ?? appearanceCtx?.settings.wallpaper;
  const scheme = schemeProp ?? appearanceCtx?.resolvedScheme ?? "dark";
  const isIsolated = isolatedLocalDataUrl !== undefined;
  const [sharedLocalDataUrl, setSharedLocalDataUrl] = React.useState<
    string | null
  >(() => (isIsolated ? null : getCachedLocalWallpaperDataUrl()));

  React.useEffect(() => {
    if (isIsolated) return;
    let cancelled = false;
    const sync = () => {
      if (!cancelled) {
        setSharedLocalDataUrl(getCachedLocalWallpaperDataUrl());
      }
    };
    const unsub = subscribeLocalWallpaper(sync);
    if (wallpaper?.kind === "custom" && wallpaper.hasLocalImage) {
      void loadLocalWallpaperDataUrl().then((loaded) => {
        if (!cancelled) setSharedLocalDataUrl(loaded);
      });
    }
    return () => {
      cancelled = true;
      unsub();
    };
  }, [isIsolated, wallpaper?.kind, wallpaper?.hasLocalImage]);

  const localDataUrl = isIsolated ? isolatedLocalDataUrl : sharedLocalDataUrl;

  if (!wallpaper || wallpaper.kind === "none") return null;

  const opacity =
    Math.min(
      APPEARANCE_WALLPAPER_LIMITS.maxOpacity,
      Math.max(APPEARANCE_WALLPAPER_LIMITS.minOpacity, wallpaper.opacity),
    ) / 100;
  const blurPx = Math.min(
    APPEARANCE_WALLPAPER_LIMITS.maxBlurPx,
    Math.max(APPEARANCE_WALLPAPER_LIMITS.minBlurPx, wallpaper.blurPx),
  );
  const filterStyle = blurPx > 0 ? `blur(${blurPx}px)` : undefined;

  if (wallpaper.kind === "preset") {
    const preset = getBuiltinWallpaper(wallpaper.presetId);
    if (!preset) return null;
    return (
      <div
        data-slot="wallpaper-backdrop"
        data-glass-backdrop=""
        data-kf-wallpaper-layer="preset"
        data-kf-wallpaper-preset={preset.id}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[var(--kf-bg)]"
      >
        <div
          className="absolute -inset-6 bg-cover bg-center"
          style={{
            backgroundImage: preset.background[scheme],
            opacity,
            filter: filterStyle,
          }}
        />
      </div>
    );
  }

  const imageSrc =
    wallpaper.hasLocalImage &&
    localDataUrl &&
    isSafeLocalWallpaperDataUrl(localDataUrl)
      ? localDataUrl
      : wallpaper.customUrl && isSafeAppearanceWallpaperUrl(wallpaper.customUrl)
        ? wallpaper.customUrl.trim()
        : null;

  if (!imageSrc) return null;

  return (
    <div
      data-slot="wallpaper-backdrop"
      data-glass-backdrop=""
      data-kf-wallpaper-layer="custom"
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[var(--kf-bg)]"
    >
      <img
        src={imageSrc}
        alt=""
        decoding="async"
        className="absolute -inset-6 h-[calc(100%+3rem)] w-[calc(100%+3rem)] max-w-none object-cover select-none"
        style={{
          opacity,
          filter: filterStyle,
        }}
      />
    </div>
  );
}

export interface WallpaperSelectorProps {
  wallpaper: AppearanceWallpaper;
  scheme: ResolvedColorScheme;
  onChange: (patch: Partial<AppearanceWallpaper>) => void;
  /** 紧凑模式（用于设置卡片内嵌），省略外层标题时可设 compact。 */
  compact?: boolean;
  /** 可选隔离本地图片数据（用于独立预览页，不读写工作台全局 IndexedDB）。 */
  localDataUrl?: string | null | undefined;
  /** 与 localDataUrl 配对使用，本地上传或清除时仅更新调用方局部状态。 */
  onLocalImageChange?: ((dataUrl: string | null) => void) | undefined;
}

/** 统一壁纸选择器：内置光学壁纸、本机上传压缩、安全 URL 接入与强度/模糊调节。 */
export function WallpaperSelector({
  wallpaper,
  scheme,
  onChange,
  compact = false,
  localDataUrl: isolatedLocalDataUrl,
  onLocalImageChange,
}: WallpaperSelectorProps) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const isIsolated = onLocalImageChange !== undefined;
  const [urlEditorOpen, setUrlEditorOpen] = React.useState(false);
  const [urlDraft, setUrlDraft] = React.useState(wallpaper.customUrl ?? "");
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [sharedLocalDataUrl, setSharedLocalDataUrl] = React.useState<
    string | null
  >(() => (isIsolated ? null : getCachedLocalWallpaperDataUrl()));
  const [sharedLoaded, setSharedLoaded] = React.useState<boolean>(
    () => isIsolated || loadedLocalWallpaperOnce,
  );

  React.useEffect(() => {
    if (isIsolated) return;
    let cancelled = false;
    const sync = () => {
      if (!cancelled) {
        setSharedLocalDataUrl(getCachedLocalWallpaperDataUrl());
        setSharedLoaded(true);
      }
    };
    const unsub = subscribeLocalWallpaper(sync);
    if (wallpaper.kind === "custom" && wallpaper.hasLocalImage) {
      void loadLocalWallpaperDataUrl().then((loaded) => {
        if (!cancelled) {
          setSharedLocalDataUrl(loaded);
          setSharedLoaded(true);
        }
      });
    }
    return () => {
      cancelled = true;
      unsub();
    };
  }, [isIsolated, wallpaper.kind, wallpaper.hasLocalImage]);

  const localDataUrl = isIsolated
    ? (isolatedLocalDataUrl ?? null)
    : sharedLocalDataUrl;

  React.useEffect(() => {
    if (!urlEditorOpen) {
      setUrlDraft(wallpaper.customUrl ?? "");
    }
  }, [wallpaper.customUrl, urlEditorOpen]);

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploading(true);
    setErrorText(null);
    try {
      const dataUrl = await compressWallpaperImageFile(file);
      if (isIsolated) {
        onLocalImageChange(dataUrl);
        onChange({
          kind: "custom",
          presetId: "none",
          hasLocalImage: true,
          customUrl: null,
        });
        setUrlEditorOpen(false);
        return;
      }

      await saveLocalWallpaperDataUrl(dataUrl);
      setSharedLocalDataUrl(dataUrl);
      setSharedLoaded(true);

      if (remoteWallpaperAdapter) {
        try {
          const uploaded = await remoteWallpaperAdapter.upload(dataUrl);
          if (uploaded?.url && isSafeAppearanceWallpaperUrl(uploaded.url)) {
            onChange({
              kind: "custom",
              presetId: "none",
              hasLocalImage: false,
              customUrl: uploaded.url,
            });
            setUrlEditorOpen(false);
            return;
          }
        } catch {
          // 服务端未连接或离线时保留本机 IndexedDB 缓存，不阻断立即可见效果。
        }
      }

      onChange({
        kind: "custom",
        presetId: "none",
        hasLocalImage: true,
        customUrl: null,
      });
      setUrlEditorOpen(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "上传壁纸失败");
    } finally {
      setUploading(false);
    }
  };

  const handleApplyUrl = () => {
    const trimmed = urlDraft.trim();
    if (!isSafeAppearanceWallpaperUrl(trimmed)) {
      setErrorText("请输入有效的 http(s) 图片链接或站内相对路径");
      return;
    }
    setErrorText(null);
    onChange({
      kind: "custom",
      presetId: "none",
      customUrl: trimmed,
      hasLocalImage: false,
    });
    setUrlEditorOpen(false);
  };

  const handleClear = () => {
    setErrorText(null);
    setUrlEditorOpen(false);
    if (isIsolated) {
      onLocalImageChange(null);
    } else {
      void clearLocalWallpaperDataUrl();
      setSharedLocalDataUrl(null);
      if (remoteWallpaperAdapter?.remove) {
        void remoteWallpaperAdapter.remove().catch(() => {});
      }
    }
    onChange({
      kind: "none",
      presetId: "none",
      customUrl: null,
      hasLocalImage: false,
    });
  };

  const active = isWallpaperActive(wallpaper, localDataUrl);
  const missingLocalImage =
    wallpaper.kind === "custom" &&
    wallpaper.hasLocalImage &&
    (isIsolated || sharedLoaded) &&
    !localDataUrl;
  const customPreviewSrc =
    wallpaper.kind === "custom"
      ? wallpaper.hasLocalImage && localDataUrl
        ? localDataUrl
        : wallpaper.customUrl
      : null;

  return (
    <div data-slot="wallpaper-selector" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ImageIcon
            aria-hidden="true"
            className="size-3.5 text-[var(--kf-fg-muted)]"
          />
          <span
            className={
              compact
                ? "text-sm font-medium text-[var(--kf-fg)]"
                : "text-sm font-semibold text-[var(--kf-fg)]"
            }
          >
            工作台壁纸
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            aria-label="上传壁纸图片"
            className="sr-only"
            onChange={(event) => void handleFileChange(event)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon aria-hidden="true" className="size-3.5" />
            <span>{uploading ? "处理中" : "上传图片"}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={urlEditorOpen}
            onClick={() => {
              setErrorText(null);
              setUrlEditorOpen((prev) => !prev);
            }}
          >
            <LinkIcon aria-hidden="true" className="size-3.5" />
            <span>图片链接</span>
          </Button>
          {active || wallpaper.kind !== "none" ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClear}
            >
              <XIcon aria-hidden="true" className="size-3.5" />
              <span>清除</span>
            </Button>
          ) : null}
        </div>
      </div>

      {urlEditorOpen ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            value={urlDraft}
            onChange={(event) => setUrlDraft(event.target.value)}
            placeholder="https://example.test/wallpaper.jpg"
            aria-label="壁纸图片链接"
            className="min-w-0 flex-1"
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleApplyUrl();
              }
            }}
          />
          <Button type="button" size="sm" onClick={handleApplyUrl}>
            应用
          </Button>
        </div>
      ) : null}

      {errorText ? (
        <p role="alert" className="text-xs text-[var(--kf-destructive)]">
          {errorText}
        </p>
      ) : missingLocalImage ? (
        <p role="status" className="text-xs text-[var(--kf-fg-muted)]">
          本机壁纸文件已失效，请重新上传图片或改选预设
        </p>
      ) : null}

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <button
          type="button"
          aria-pressed={wallpaper.kind === "none"}
          onClick={() => {
            setErrorText(null);
            onChange({
              kind: "none",
              presetId: "none",
              customUrl: null,
              hasLocalImage: false,
            });
          }}
          className={`flex cursor-pointer flex-col gap-1.5 rounded-[var(--kf-radius-md)] border p-1.5 text-left transition-[border-color,background-color] duration-[var(--kf-duration-fast)] ${
            wallpaper.kind === "none"
              ? "border-[var(--kf-primary)] bg-[var(--kf-card)]"
              : "border-[var(--kf-border)] bg-[var(--kf-card)]/80 hover:border-[var(--kf-border-strong)]"
          }`}
        >
          <span
            aria-hidden="true"
            className="relative flex h-10 w-full items-center justify-center rounded-[var(--kf-radius-xs)] border border-dashed border-[var(--kf-border-strong)] bg-[var(--kf-bg)] text-[10px] text-[var(--kf-fg-muted)]"
          >
            纯底
            {wallpaper.kind === "none" ? (
              <CheckIcon className="absolute top-1 right-1 size-3 text-[var(--kf-primary)]" />
            ) : null}
          </span>
          <span className="truncate text-[11px] font-medium text-[var(--kf-fg)]">
            无壁纸
          </span>
        </button>

        {BUILTIN_WALLPAPERS.map((preset) => {
          const selected =
            wallpaper.kind === "preset" && wallpaper.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                setErrorText(null);
                onChange({
                  kind: "preset",
                  presetId: preset.id,
                  customUrl: null,
                  hasLocalImage: false,
                });
              }}
              className={`flex cursor-pointer flex-col gap-1.5 rounded-[var(--kf-radius-md)] border p-1.5 text-left transition-[border-color,background-color] duration-[var(--kf-duration-fast)] ${
                selected
                  ? "border-[var(--kf-primary)] bg-[var(--kf-card)]"
                  : "border-[var(--kf-border)] bg-[var(--kf-card)]/80 hover:border-[var(--kf-border-strong)]"
              }`}
            >
              <span
                aria-hidden="true"
                className="relative block h-10 w-full rounded-[var(--kf-radius-xs)] border border-[var(--kf-border)]"
                style={{ backgroundImage: preset.preview[scheme] }}
              >
                {selected ? (
                  <CheckIcon className="absolute top-1 right-1 size-3 text-[var(--kf-primary)]" />
                ) : null}
              </span>
              <span className="truncate text-[11px] font-medium text-[var(--kf-fg)]">
                {preset.name}
              </span>
            </button>
          );
        })}

        {customPreviewSrc ? (
          <button
            type="button"
            aria-pressed={wallpaper.kind === "custom"}
            onClick={() => setErrorText(null)}
            className="flex cursor-pointer flex-col gap-1.5 rounded-[var(--kf-radius-md)] border border-[var(--kf-primary)] bg-[var(--kf-card)] p-1.5 text-left"
          >
            <span
              aria-hidden="true"
              className="relative block h-10 w-full overflow-hidden rounded-[var(--kf-radius-xs)] border border-[var(--kf-border)] bg-[var(--kf-bg)]"
            >
              <img
                src={customPreviewSrc}
                alt=""
                className="size-full object-cover"
              />
              <CheckIcon className="absolute top-1 right-1 size-3 text-[var(--kf-primary)]" />
            </span>
            <span className="truncate text-[11px] font-medium text-[var(--kf-fg)]">
              自定义图片
            </span>
          </button>
        ) : null}
      </div>

      {active ? (
        <div className="grid gap-3 pt-1 sm:grid-cols-2">
          <div className="flex items-center gap-3 text-xs text-[var(--kf-fg-muted)]">
            <span className="shrink-0 font-medium text-[var(--kf-fg)]">
              壁纸强度
            </span>
            <Slider
              aria-label="壁纸强度"
              min={APPEARANCE_WALLPAPER_LIMITS.minOpacity}
              max={APPEARANCE_WALLPAPER_LIMITS.maxOpacity}
              step={5}
              value={wallpaper.opacity}
              onValueChange={(opacity) => onChange({ opacity })}
              size="sm"
              className="flex-1"
            />
            <span className="w-9 shrink-0 text-right font-mono tabular-nums">
              {wallpaper.opacity}%
            </span>
          </div>
          <div className="flex items-center gap-3 text-xs text-[var(--kf-fg-muted)]">
            <span className="shrink-0 font-medium text-[var(--kf-fg)]">
              壁纸模糊
            </span>
            <Slider
              aria-label="壁纸模糊"
              min={APPEARANCE_WALLPAPER_LIMITS.minBlurPx}
              max={APPEARANCE_WALLPAPER_LIMITS.maxBlurPx}
              step={2}
              value={wallpaper.blurPx}
              onValueChange={(blurPx) => onChange({ blurPx })}
              size="sm"
              className="flex-1"
            />
            <span className="w-9 shrink-0 text-right font-mono tabular-nums">
              {wallpaper.blurPx}px
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
