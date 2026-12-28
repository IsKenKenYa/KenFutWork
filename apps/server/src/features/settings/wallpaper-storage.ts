import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  resolveDesktopDataDir,
  resolveDesktopPaths,
} from "../../desktop/paths.js";

const MAX_WALLPAPER_BYTES = 8 * 1024 * 1024;
const DATA_URL_RE =
  /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

type WallpaperExt = "png" | "jpg" | "webp" | "gif";

const EXT_TO_CONTENT_TYPE: Record<WallpaperExt, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const ALL_EXTS: readonly WallpaperExt[] = ["png", "jpg", "webp", "gif"];

export class WallpaperStorageError extends Error {
  constructor(
    readonly code: "invalid_request",
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "WallpaperStorageError";
  }
}

export interface StoredWallpaper {
  content: Buffer;
  contentType: string;
  etag: string;
}

export interface SavedWallpaperMetadata {
  url: string;
  contentType: string;
  bytes: number;
}

export interface WallpaperStorageService {
  saveFromDataUrl(
    instanceId: string,
    dataUrl: string,
  ): Promise<SavedWallpaperMetadata>;
  read(instanceId: string): Promise<StoredWallpaper | null>;
  remove(instanceId: string): Promise<void>;
}

function detectImageExt(buffer: Buffer): WallpaperExt | null {
  if (buffer.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "png";
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg";
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  // GIF: GIF87a / GIF89a
  const gifSig = buffer.subarray(0, 6).toString("ascii");
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    return "gif";
  }
  return null;
}

function instanceFileStem(instanceId: string): string {
  return createHash("sha256").update(instanceId).digest("hex").slice(0, 24);
}

export function resolveDefaultWallpapersDir(desktopDataDir?: string): string {
  const dataDir = resolveDesktopPaths(
    resolveDesktopDataDir({
      env: desktopDataDir ? { KENFUTWORK_DATA_DIR: desktopDataDir } : {},
    }),
  ).dataDir;
  return path.join(dataDir, "wallpapers");
}

/** 实例自定义壁纸持久化存储：落盘至实例数据目录 wallpapers/，支持跨浏览器与多端同步读取。 */
export function createWallpaperStorageService(options?: {
  wallpapersDir?: string | undefined;
  desktopDataDir?: string | undefined;
}): WallpaperStorageService {
  const rootDir =
    options?.wallpapersDir ??
    resolveDefaultWallpapersDir(options?.desktopDataDir);

  async function removeExisting(stem: string, keepExt?: WallpaperExt) {
    await Promise.all(
      ALL_EXTS.filter((ext) => ext !== keepExt).map(async (ext) => {
        try {
          await unlink(path.join(rootDir, `${stem}.${ext}`));
        } catch {
          // 文件不存在时静默跳过。
        }
      }),
    );
  }

  return {
    async saveFromDataUrl(instanceId, dataUrl) {
      const match = DATA_URL_RE.exec(dataUrl.trim());
      if (!match) {
        throw new WallpaperStorageError(
          "invalid_request",
          "壁纸格式仅支持 PNG、JPEG、WebP 或 GIF 的 Base64 数据链接。",
          400,
        );
      }
      const base64Body = (match[2] ?? "").replace(/\s+/g, "");
      const buffer = Buffer.from(base64Body, "base64");
      if (buffer.length === 0) {
        throw new WallpaperStorageError(
          "invalid_request",
          "壁纸图片内容为空。",
          400,
        );
      }
      if (buffer.length > MAX_WALLPAPER_BYTES) {
        throw new WallpaperStorageError(
          "invalid_request",
          "壁纸图片超过 8 MB 体积上限，请压缩后重试。",
          413,
        );
      }
      const detectedExt = detectImageExt(buffer);
      if (!detectedExt) {
        throw new WallpaperStorageError(
          "invalid_request",
          "壁纸文件内容与支持的图片格式（PNG/JPEG/WebP/GIF）不符。",
          400,
        );
      }

      const stem = instanceFileStem(instanceId);
      const etag = createHash("sha256")
        .update(buffer)
        .digest("hex")
        .slice(0, 12);
      await mkdir(rootDir, { recursive: true });
      const finalPath = path.join(rootDir, `${stem}.${detectedExt}`);
      const tempPath = path.join(
        rootDir,
        `.${stem}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`,
      );
      await writeFile(tempPath, buffer);
      await rename(tempPath, finalPath);
      await removeExisting(stem, detectedExt);

      return {
        url: `/api/instance/settings/wallpaper?v=${etag}`,
        contentType: EXT_TO_CONTENT_TYPE[detectedExt],
        bytes: buffer.length,
      };
    },

    async read(instanceId) {
      const stem = instanceFileStem(instanceId);
      for (const ext of ALL_EXTS) {
        const filePath = path.join(rootDir, `${stem}.${ext}`);
        try {
          const content = await readFile(filePath);
          const etag = createHash("sha256")
            .update(content)
            .digest("hex")
            .slice(0, 12);
          return {
            content,
            contentType: EXT_TO_CONTENT_TYPE[ext],
            etag: `"${etag}"`,
          };
        } catch {
          // 继续检查下一个扩展名。
        }
      }
      return null;
    },

    async remove(instanceId) {
      await removeExisting(instanceFileStem(instanceId));
    },
  };
}
