import type {
  CanvasAssetDescriptor,
  CanvasMediaProcessAdapter,
  UploadAssetInput,
} from "@kenfut/canvas";
import { getServerBaseUrl } from "../../lib/env";
import { serverFetch } from "../../lib/local-access";
import {
  clipMedia,
  detectMediaScenes,
  extractMediaAudio,
  extractMediaFrame,
  fetchMediaProcessCapabilities,
} from "../../lib/server-api";

const SAFE_MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const NODE_ASSET_URL_PATTERN =
  /^\/api\/canvases\/([^/]+)\/nodes\/([^/]+)\/assets\/([^/?#]+)$/;

export function makeMediaStamp(): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${suffix}`;
}

export function nodeAssetHttpUrl(
  canvasId: string,
  nodeId: string,
  fileName: string,
): string {
  return `/api/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/assets/${encodeURIComponent(fileName)}`;
}

export function encodeNodeAssetId(
  nodeId: string,
  assetName: string,
  targetCanvasId?: string,
  hostCanvasId?: string,
): string {
  const encodedNode = encodeURIComponent(nodeId);
  const encodedName = encodeURIComponent(assetName);
  if (targetCanvasId && hostCanvasId && targetCanvasId !== hostCanvasId) {
    return `${encodeURIComponent(targetCanvasId)}/${encodedNode}/${encodedName}`;
  }
  return `${encodedNode}/${encodedName}`;
}

export function parseNodeAssetRef(
  assetId: string,
  defaultCanvasId: string,
): { canvasId: string; nodeId: string; assetName: string } | null {
  const parts = assetId.split("/");
  if (parts.length === 2 && parts[0] && parts[1]) {
    return {
      canvasId: defaultCanvasId,
      nodeId: decodeURIComponent(parts[0]),
      assetName: decodeURIComponent(parts[1]),
    };
  }
  if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
    return {
      canvasId: decodeURIComponent(parts[0]),
      nodeId: decodeURIComponent(parts[1]),
      assetName: decodeURIComponent(parts[2]),
    };
  }
  return null;
}

function stripKnownOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const origins: string[] = [];
  const serverBase = getServerBaseUrl();
  if (serverBase) origins.push(serverBase.replace(/\/+$/, ""));
  if (typeof window !== "undefined" && window.location?.origin) {
    origins.push(window.location.origin.replace(/\/+$/, ""));
  }
  for (const origin of origins) {
    if (trimmed.startsWith(`${origin}/`)) {
      return trimmed.slice(origin.length);
    }
  }
  return trimmed;
}

function sanitizeClipFileName(raw?: string): string {
  const cleaned = raw?.trim().replace(/[^A-Za-z0-9._-]/gu, "-");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return `clip-${makeMediaStamp()}.mp4`;
  }
  return cleaned.endsWith(".mp4") ? cleaned : `${cleaned}.mp4`;
}

/** 构造基于服务端 ffmpeg 媒体处理接口的 CanvasMediaProcessAdapter。 */
export function createKenFutMediaProcessAdapter(options: {
  canvasId: string;
  projectId: string;
  accessToken: string | null;
  sessionId?: string | undefined;
  rpcGrantId?: string | undefined;
  uploadAsset: (input: UploadAssetInput) => Promise<CanvasAssetDescriptor>;
  cacheAssetUrl: (assetId: string, url: string) => void;
}): CanvasMediaProcessAdapter {
  const rpcRequestOptions = options.rpcGrantId
    ? ({ rpcGrantId: options.rpcGrantId } as const)
    : undefined;
  async function resolveMediaInputPath(sourceUrl: string): Promise<string> {
    const candidate = stripKnownOrigin(sourceUrl);
    const assetMatch = NODE_ASSET_URL_PATTERN.exec(candidate);
    if (assetMatch) {
      const cid = decodeURIComponent(assetMatch[1] ?? "");
      const nid = decodeURIComponent(assetMatch[2] ?? "");
      const fileName = decodeURIComponent(assetMatch[3] ?? "");
      if (
        SAFE_MEDIA_ID_PATTERN.test(cid) &&
        SAFE_MEDIA_ID_PATTERN.test(nid) &&
        fileName.length > 0 &&
        !fileName.includes("/") &&
        !fileName.includes("\\") &&
        !fileName.includes("..")
      ) {
        return `.kenfutwork/canvases/${cid}.assets/${nid}/${fileName}`;
      }
    }

    const lower = candidate.toLowerCase();
    const hasSchemeOrRoot =
      candidate.startsWith("/") ||
      lower.startsWith("http:") ||
      lower.startsWith("https:") ||
      lower.startsWith("data:") ||
      lower.startsWith("blob:") ||
      lower.startsWith("oss:");
    if (
      candidate.length > 0 &&
      !hasSchemeOrRoot &&
      !candidate.includes("..") &&
      !candidate.includes("\\")
    ) {
      return candidate;
    }

    const response = candidate.startsWith("/")
      ? await serverFetch(`${getServerBaseUrl()}${candidate}`, {
          headers: options.accessToken
            ? { Authorization: `Bearer ${options.accessToken}` }
            : {},
        })
      : await fetch(sourceUrl);
    if (!response.ok) throw new Error("读取媒体输入失败");
    const blob = await response.blob();
    const uploaded = await options.uploadAsset({
      canvasId: options.canvasId,
      nodeId: "_media-input",
      fileName: `media-${makeMediaStamp()}`,
      mimeType: blob.type || "video/mp4",
      data: blob,
    });
    const fileName =
      uploaded.name ||
      parseNodeAssetRef(uploaded.assetId, options.canvasId)?.assetName ||
      uploaded.assetId;
    return `.kenfutwork/canvases/${options.canvasId}.assets/_media-input/${fileName}`;
  }

  return {
    async getCapabilities() {
      const res = await fetchMediaProcessCapabilities(options.accessToken);
      return {
        available: res.available,
        ffmpeg: Boolean(res.ffmpegPath),
        ffprobe: Boolean(res.ffprobePath),
        operations: res.available
          ? ["extractFrame", "detectScenes", "extractAudio", "trimAndConcat"]
          : [],
      };
    },

    async extractFrame(input) {
      const fileName = `frame-${makeMediaStamp()}.png`;
      const inputPath = await resolveMediaInputPath(input.sourceUrl);
      const res = await extractMediaFrame(
        options.accessToken,
        {
          projectId: options.projectId,
          ...(options.sessionId ? { taskId: options.sessionId } : {}),
          inputPath,
          outputPath: `.kenfutwork/canvases/${options.canvasId}.assets/_media-extract/${fileName}`,
          mode: input.position ?? "first",
          ...(input.timestampSec !== undefined
            ? { timestampSeconds: input.timestampSec }
            : {}),
          overwrite: true,
        },
        ...(rpcRequestOptions ? [rpcRequestOptions] : []),
      );
      const url = nodeAssetHttpUrl(
        options.canvasId,
        "_media-extract",
        fileName,
      );
      const assetId = encodeNodeAssetId("_media-extract", fileName);
      options.cacheAssetUrl(assetId, url);
      return {
        assetId,
        url,
        mimeType: "image/png",
        name: fileName,
        sizeBytes: res.sizeBytes,
      };
    },

    async detectScenes(input) {
      const scenesNodeId = `_media-scenes-${makeMediaStamp()}`;
      const inputPath = await resolveMediaInputPath(input.sourceUrl);
      const res = await detectMediaScenes(
        options.accessToken,
        {
          projectId: options.projectId,
          ...(options.sessionId ? { taskId: options.sessionId } : {}),
          inputPath,
          outputDir: `.kenfutwork/canvases/${options.canvasId}.assets/${scenesNodeId}`,
          ...(input.threshold !== undefined
            ? { threshold: input.threshold }
            : {}),
          overwrite: true,
        },
        ...(rpcRequestOptions ? [rpcRequestOptions] : []),
      );
      return res.shots.map((shot) => {
        const fileName =
          shot.imagePath.split(/[\\/]/).pop() || `shot-${shot.index}.png`;
        return {
          startSec: shot.startSeconds,
          endSec: shot.endSeconds ?? shot.timestampSeconds,
          keyframeUrl: nodeAssetHttpUrl(
            options.canvasId,
            scenesNodeId,
            fileName,
          ),
        };
      });
    },

    async extractAudio(input) {
      const fileName = `audio-${makeMediaStamp()}.mp3`;
      const inputPath = await resolveMediaInputPath(input.sourceUrl);
      const res = await extractMediaAudio(
        options.accessToken,
        {
          projectId: options.projectId,
          ...(options.sessionId ? { taskId: options.sessionId } : {}),
          inputPath,
          outputPath: `.kenfutwork/canvases/${options.canvasId}.assets/_media-audio/${fileName}`,
          format: "mp3",
          overwrite: true,
        },
        ...(rpcRequestOptions ? [rpcRequestOptions] : []),
      );
      const url = nodeAssetHttpUrl(options.canvasId, "_media-audio", fileName);
      const assetId = encodeNodeAssetId("_media-audio", fileName);
      options.cacheAssetUrl(assetId, url);
      return {
        assetId,
        url,
        mimeType: "audio/mpeg",
        name: fileName,
        sizeBytes: res.sizeBytes,
      };
    },

    async trimAndConcat(input) {
      const fileName = sanitizeClipFileName(input.outputFileName);
      const clips = await Promise.all(
        input.clips.map(async (clip) => ({
          inputPath: await resolveMediaInputPath(clip.sourceUrl),
          ...(clip.kind ? { kind: clip.kind } : {}),
          ...(clip.durationSec !== undefined
            ? { durationSec: clip.durationSec }
            : {}),
          ...(clip.startSec !== undefined
            ? { startSeconds: clip.startSec }
            : {}),
          ...(clip.endSec !== undefined ? { endSeconds: clip.endSec } : {}),
        })),
      );
      const audioSegments =
        input.audioClips && input.audioClips.length > 0
          ? await Promise.all(
              input.audioClips.map(async (clip) => ({
                inputPath: await resolveMediaInputPath(clip.sourceUrl),
                ...(clip.startSec !== undefined
                  ? { startSeconds: clip.startSec }
                  : {}),
                ...(clip.endSec !== undefined
                  ? { endSeconds: clip.endSec }
                  : {}),
              })),
            )
          : undefined;
      const res = await clipMedia(
        options.accessToken,
        {
          projectId: options.projectId,
          ...(options.sessionId ? { taskId: options.sessionId } : {}),
          clips,
          ...(audioSegments ? { audioSegments } : {}),
          ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
          outputPath: `.kenfutwork/canvases/${options.canvasId}.assets/_media-clip/${fileName}`,
          overwrite: true,
        },
        ...(rpcRequestOptions ? [rpcRequestOptions] : []),
      );
      const url = nodeAssetHttpUrl(options.canvasId, "_media-clip", fileName);
      const assetId = encodeNodeAssetId("_media-clip", fileName);
      options.cacheAssetUrl(assetId, url);
      return {
        assetId,
        url,
        mimeType: "video/mp4",
        name: fileName,
        sizeBytes: res.sizeBytes,
      };
    },
  };
}
