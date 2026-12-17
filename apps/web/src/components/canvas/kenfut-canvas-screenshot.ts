import type { CanvasNode } from "@kenfut/canvas";
import type { CanvasContent } from "@kenfutwork/shared";

export interface RenderDocumentScreenshotOptions {
  mode?: string;
  region?: { x: number; y: number; width: number; height: number };
  max_dimension?: number;
  selectedIds?: ReadonlySet<string>;
  containerSize?: { width: number; height: number };
  mediaTimeoutMs?: number;
}

interface NodeMediaPreview {
  kind: "image" | "video";
  url: string;
  fallbackImageUrl?: string;
}

type DrawableMedia =
  | { kind: "image"; element: HTMLImageElement; width: number; height: number }
  | {
      kind: "video";
      element: HTMLVideoElement;
      width: number;
      height: number;
      cleanup: () => void;
    };

const DEFAULT_MEDIA_LOAD_TIMEOUT_MS = 1500;

/** 解析节点在画布坐标系中的绝对位置（累加父分组偏移）。 */
export function resolveAbsoluteNodePosition(
  nodes: CanvasNode[],
  node: CanvasNode,
): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const visited = new Set([node.id]);
  while (parentId) {
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const parent = nodes.find((candidate) => candidate.id === parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

function isSameOriginDrawableUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (trimmed.startsWith("data:image/") || trimmed.startsWith("data:video/")) {
    return true;
  }
  if (trimmed.startsWith("blob:")) {
    if (
      trimmed.startsWith("blob:http") &&
      typeof window !== "undefined" &&
      window.location?.origin
    ) {
      return trimmed.startsWith(`blob:${window.location.origin}/`);
    }
    return true;
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    if (typeof window === "undefined" || !window.location?.origin) {
      return false;
    }
    try {
      return new URL(trimmed).origin === window.location.origin;
    } catch {
      return false;
    }
  }
  return false;
}

function pickNodeMediaPreview(node: CanvasNode): NodeMediaPreview | null {
  const outputs = node.data.outputs ?? {};
  const videoUrl = outputs.video?.url;
  const frameFallback = outputs.frame?.url;
  if (typeof videoUrl === "string" && isSameOriginDrawableUrl(videoUrl)) {
    return {
      kind: "video",
      url: videoUrl,
      ...(typeof frameFallback === "string" &&
      isSameOriginDrawableUrl(frameFallback)
        ? { fallbackImageUrl: frameFallback }
        : {}),
    };
  }

  for (const key of ["image", "frames", "frame"]) {
    const candidate = outputs[key];
    if (
      candidate?.kind === "image" &&
      typeof candidate.url === "string" &&
      isSameOriginDrawableUrl(candidate.url)
    ) {
      return { kind: "image", url: candidate.url };
    }
  }

  for (const item of Object.values(outputs)) {
    if (
      item?.kind === "image" &&
      typeof item.url === "string" &&
      isSameOriginDrawableUrl(item.url)
    ) {
      return { kind: "image", url: item.url };
    }
  }

  if (
    typeof node.data.annotatedUrl === "string" &&
    isSameOriginDrawableUrl(node.data.annotatedUrl)
  ) {
    return { kind: "image", url: node.data.annotatedUrl };
  }

  const scenes = Array.isArray(node.data.scenes) ? node.data.scenes : [];
  for (const scene of scenes) {
    if (
      scene &&
      typeof scene === "object" &&
      typeof (scene as { keyframeUrl?: unknown }).keyframeUrl === "string"
    ) {
      const keyframeUrl = (scene as { keyframeUrl: string }).keyframeUrl;
      if (isSameOriginDrawableUrl(keyframeUrl)) {
        return { kind: "image", url: keyframeUrl };
      }
    }
  }
  return null;
}

function loadImageDrawable(
  url: string,
  timeoutMs: number,
): Promise<DrawableMedia | null> {
  if (typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (value: DrawableMedia | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.onload = () => {
      const width = img.naturalWidth || img.width || 1;
      const height = img.naturalHeight || img.height || 1;
      finish({ kind: "image", element: img, width, height });
    };
    img.onerror = () => finish(null);
    img.src = url;
    if (img.complete && img.naturalWidth > 0) {
      finish({
        kind: "image",
        element: img,
        width: img.naturalWidth,
        height: img.naturalHeight || 1,
      });
    }
  });
}

function loadVideoDrawable(
  url: string,
  timeoutMs: number,
): Promise<DrawableMedia | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const cleanup = () => {
      video.onloadeddata = null;
      video.oncanplay = null;
      video.onerror = null;
      video.removeAttribute("src");
      if (typeof video.load === "function") video.load();
    };
    const finish = (value: DrawableMedia | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!value) cleanup();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const capture = () => {
      const width = video.videoWidth || 320;
      const height = video.videoHeight || 180;
      finish({ kind: "video", element: video, width, height, cleanup });
    };
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onloadeddata = capture;
    video.oncanplay = capture;
    video.onerror = () => finish(null);
    video.src = url;
    if (video.readyState >= 2) {
      capture();
    }
  });
}

async function resolveNodeDrawable(
  node: CanvasNode,
  timeoutMs: number,
): Promise<DrawableMedia | null> {
  const preview = pickNodeMediaPreview(node);
  if (!preview) return null;
  if (preview.kind === "image") {
    return loadImageDrawable(preview.url, timeoutMs);
  }
  const videoDrawable = await loadVideoDrawable(preview.url, timeoutMs);
  if (videoDrawable) return videoDrawable;
  if (preview.fallbackImageUrl) {
    return loadImageDrawable(preview.fallbackImageUrl, timeoutMs);
  }
  return null;
}

function drawMediaContain(
  ctx: CanvasRenderingContext2D,
  drawable: DrawableMedia,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (typeof ctx.drawImage !== "function" || w <= 0 || h <= 0) return;
  const aspect = drawable.width / Math.max(1, drawable.height);
  let drawW = w;
  let drawH = w / Math.max(0.01, aspect);
  if (drawH > h) {
    drawH = h;
    drawW = h * aspect;
  }
  const drawX = x + (w - drawW) / 2;
  const drawY = y + (h - drawH) / 2;
  ctx.drawImage(drawable.element, drawX, drawY, drawW, drawH);
}

/** 渲染含真实同源图像/视频帧预览、节点边框与连线的画布 PNG 截图。 */
export async function renderDocumentScreenshot(
  doc: CanvasContent,
  options: RenderDocumentScreenshotOptions,
): Promise<{ url: string; width: number; height: number }> {
  const maxDimension = Math.max(
    128,
    Math.min(2048, options.max_dimension ?? 1024),
  );
  const timeoutMs = options.mediaTimeoutMs ?? DEFAULT_MEDIA_LOAD_TIMEOUT_MS;

  const resolvedNodes = doc.nodes
    .filter((node) => !node.hidden)
    .map((node) => {
      const pos = resolveAbsoluteNodePosition(doc.nodes, node);
      const width = node.size?.width ?? (node.type === "group" ? 420 : 260);
      const height = node.size?.height ?? (node.type === "group" ? 260 : 180);
      return { node, x: pos.x, y: pos.y, width, height };
    });

  let filtered = resolvedNodes;
  if (options.mode === "region" && options.region) {
    const r = options.region;
    filtered = resolvedNodes.filter(
      (item) =>
        !(
          item.x + item.width < r.x ||
          item.x > r.x + r.width ||
          item.y + item.height < r.y ||
          item.y > r.y + r.height
        ),
    );
  } else if (options.mode === "viewport" && options.containerSize) {
    const zoom = doc.viewport.zoom || 1;
    const vx = -doc.viewport.x / zoom;
    const vy = -doc.viewport.y / zoom;
    const vw = options.containerSize.width / zoom;
    const vh = options.containerSize.height / zoom;
    filtered = resolvedNodes.filter(
      (item) =>
        !(
          item.x + item.width < vx ||
          item.x > vx + vw ||
          item.y + item.height < vy ||
          item.y > vy + vh
        ),
    );
  }

  let minX = 0;
  let minY = 0;
  let maxX = 800;
  let maxY = 500;
  if (options.mode === "region" && options.region) {
    minX = options.region.x;
    minY = options.region.y;
    maxX = options.region.x + Math.max(100, options.region.width);
    maxY = options.region.y + Math.max(100, options.region.height);
  } else if (filtered.length > 0) {
    minX = Math.min(...filtered.map((n) => n.x)) - 40;
    minY = Math.min(...filtered.map((n) => n.y)) - 40;
    maxX = Math.max(...filtered.map((n) => n.x + n.width)) + 40;
    maxY = Math.max(...filtered.map((n) => n.y + n.height)) + 40;
  }

  const worldWidth = Math.max(200, maxX - minX);
  const worldHeight = Math.max(160, maxY - minY);
  const scale = Math.min(1, maxDimension / Math.max(worldWidth, worldHeight));
  const width = Math.max(1, Math.round(worldWidth * scale));
  const height = Math.max(1, Math.round(worldHeight * scale));

  const drawables = await Promise.all(
    filtered.map((item) => resolveNodeDrawable(item.node, timeoutMs)),
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    for (const d of drawables) {
      if (d?.kind === "video") d.cleanup();
    }
    return { url: "data:image/png;base64,", width, height };
  }

  try {
    ctx.fillStyle = "#0f1117";
    ctx.fillRect(0, 0, width, height);
    ctx.scale(scale, scale);
    ctx.translate(-minX, -minY);

    const nodeMap = new Map(filtered.map((item) => [item.node.id, item]));
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 2;
    for (const edge of doc.edges) {
      const src = nodeMap.get(edge.source);
      const dst = nodeMap.get(edge.target);
      if (!src || !dst) continue;
      ctx.beginPath();
      ctx.moveTo(src.x + src.width, src.y + src.height / 2);
      ctx.lineTo(dst.x, dst.y + dst.height / 2);
      ctx.stroke();
    }

    filtered.forEach((item, index) => {
      const selected = options.selectedIds?.has(item.node.id) ?? false;
      ctx.fillStyle =
        item.node.type === "group" ? "rgba(59, 130, 246, 0.1)" : "#181b24";
      ctx.strokeStyle = selected ? "#60a5fa" : "#2c3347";
      ctx.lineWidth = selected ? 2.5 : 1.5;
      ctx.fillRect(item.x, item.y, item.width, item.height);
      ctx.strokeRect(item.x, item.y, item.width, item.height);

      ctx.fillStyle = "#f1f5f9";
      ctx.font = "13px sans-serif";
      const title =
        typeof item.node.data.label === "string" && item.node.data.label
          ? item.node.data.label
          : item.node.type;
      ctx.fillText(
        title,
        item.x + 12,
        item.y + 24,
        Math.max(40, item.width - 24),
      );

      const promptText =
        typeof item.node.data.params?.prompt === "string"
          ? item.node.data.params.prompt
          : typeof item.node.data.params?.text === "string"
            ? item.node.data.params.text
            : "";
      if (promptText) {
        ctx.fillStyle = "#94a3b8";
        ctx.font = "11px sans-serif";
        ctx.fillText(
          promptText.slice(0, 48),
          item.x + 12,
          item.y + 46,
          Math.max(40, item.width - 24),
        );
      }

      const drawable = drawables[index];
      if (drawable) {
        const topOffset = promptText ? 56 : 34;
        const previewW = item.width - 20;
        const previewH = item.height - topOffset - 10;
        drawMediaContain(
          ctx,
          drawable,
          item.x + 10,
          item.y + topOffset,
          previewW,
          previewH,
        );
      }
    });

    return {
      url: canvas.toDataURL("image/png"),
      width,
      height,
    };
  } finally {
    for (const d of drawables) {
      if (d?.kind === "video") d.cleanup();
    }
  }
}
