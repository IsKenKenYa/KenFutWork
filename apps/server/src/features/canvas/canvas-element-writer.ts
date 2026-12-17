import { createHash } from "node:crypto";
import type { CanvasContent, CanvasEdge, CanvasNode } from "@kenfutwork/shared";

type ImageInsertOpts = {
  insertionId?: string;
  canvasId: string;
  objectPath: string; // Storage path for oss:// marker (already uploaded by worker)
  width: number;
  height: number;
  mimeType: string;
  title?: string;
};

type VideoInsertOpts = {
  insertionId?: string;
  canvasId: string;
  assetId?: string;
  relativePath?: string;
  assetVersion?: string;
  signedUrl: string;
  width: number;
  height: number;
  mimeType: string;
  durationSeconds?: number;
  title?: string;
  prompt?: string;
};

type Placement = { x: number; y: number; width: number; height: number };
type InsertResult = { elementId: string };

/**
 * 画布内容读写缝（由 canvas 服务的实现绑定工作区作用域）。
 * 落画布只能走原子追加，不能「读-改-写」，防止并发任务互相覆盖。
 */
export type CanvasContentStore = {
  readContent(canvasId: string): Promise<CanvasContent | null>;
  appendContent(
    canvasId: string,
    input: {
      nodes?: readonly CanvasNode[] | undefined;
      edges?: readonly CanvasEdge[] | undefined;
    },
  ): Promise<void>;
};

const IMAGE_MAX_SIZE = 600;
const VIDEO_MAX_SIZE = 800;
const DEFAULT_NODE_WIDTH = 280;
const DEFAULT_NODE_HEIGHT = 200;
const AUTO_PLACEMENT_GAP = 40;

function scaleToFit(
  width: number,
  height: number,
  maxSize: number,
): { width: number; height: number } {
  if (width <= maxSize && height <= maxSize) return { width, height };
  const ratio = Math.min(maxSize / width, maxSize / height);
  return {
    width: Math.round(width * ratio),
    height: Math.round(height * ratio),
  };
}

function calculateAutoPlacement(
  nodes: readonly CanvasNode[],
  assetWidth: number,
  assetHeight: number,
  maxSize: number,
): Placement {
  const scaled = scaleToFit(assetWidth, assetHeight, maxSize);
  const visible = nodes.filter((node) => !node.hidden);

  if (visible.length === 0) {
    return {
      x: -scaled.width / 2,
      y: -scaled.height / 2,
      width: scaled.width,
      height: scaled.height,
    };
  }

  let maxRight = -Infinity;
  let rightEdgeY = 0;
  for (const node of visible) {
    const nodeW = node.size?.width ?? DEFAULT_NODE_WIDTH;
    const nodeH = node.size?.height ?? DEFAULT_NODE_HEIGHT;
    const right = node.position.x + nodeW;
    if (right > maxRight) {
      maxRight = right;
      rightEdgeY = node.position.y + nodeH / 2;
    }
  }
  return {
    x: maxRight + AUTO_PLACEMENT_GAP,
    y: rightEdgeY - scaled.height / 2,
    width: scaled.width,
    height: scaled.height,
  };
}

function generateId(): string {
  return (
    Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  ).slice(0, 20);
}

function insertionIdentity(
  canvasId: string,
  insertionId: string | undefined,
  kind: "image" | "video",
  source: unknown,
) {
  if (!insertionId) return null;
  const id = createHash("sha256")
    .update(`${canvasId}/${kind}/${insertionId}`)
    .digest("hex")
    .slice(0, 20);
  return {
    id,
    fingerprint: createHash("sha256")
      .update(JSON.stringify(source))
      .digest("hex"),
  };
}

function existingInsertion(
  nodes: readonly CanvasNode[],
  identity: ReturnType<typeof insertionIdentity>,
): InsertResult | undefined {
  if (!identity) return undefined;
  const previous = nodes.find((node) => node.id === identity.id);
  if (!previous) return undefined;
  const params = previous.data.params as Record<string, unknown> | undefined;
  if (params?.generationFingerprint !== identity.fingerprint) {
    throw new Error("生成结果发布身份冲突，请重新生成。");
  }
  return { elementId: identity.id };
}

function buildImageNode(
  nodeId: string,
  placement: Placement,
  opts: ImageInsertOpts,
  fingerprint?: string,
): CanvasNode {
  const storageRef = `oss://project-assets/${opts.objectPath}`;
  return {
    id: nodeId,
    type: "image",
    position: { x: placement.x, y: placement.y },
    size: { width: placement.width, height: placement.height },
    data: {
      label: opts.title ?? "生成图片",
      status: "succeeded",
      params: {
        source: "generated",
        ...(fingerprint ? { generationFingerprint: fingerprint } : {}),
      },
      outputs: {
        image: {
          id: "image",
          kind: "image",
          url: storageRef,
          mimeType: opts.mimeType,
          ...(opts.title ? { label: opts.title } : {}),
          metadata: {
            storageRef,
            width: opts.width,
            height: opts.height,
          },
        },
      },
    },
  };
}

function buildVideoNode(
  nodeId: string,
  placement: Placement,
  opts: VideoInsertOpts,
  fingerprint?: string,
): CanvasNode {
  return {
    id: nodeId,
    type: "video",
    position: { x: placement.x, y: placement.y },
    size: { width: placement.width, height: placement.height },
    data: {
      label: opts.title ?? "生成视频",
      status: "succeeded",
      params: {
        source: "generated",
        ...(opts.prompt ? { prompt: opts.prompt } : {}),
        ...(fingerprint ? { generationFingerprint: fingerprint } : {}),
      },
      outputs: {
        video: {
          id: "video",
          kind: "video",
          url: opts.signedUrl,
          ...(opts.assetId ? { assetId: opts.assetId } : {}),
          mimeType: opts.mimeType,
          ...(opts.title ? { label: opts.title } : {}),
          metadata: {
            isVideo: true,
            width: opts.width,
            height: opts.height,
            ...(opts.assetId ? { assetId: opts.assetId } : {}),
            ...(opts.relativePath ? { relativePath: opts.relativePath } : {}),
            ...(opts.assetVersion ? { version: opts.assetVersion } : {}),
            ...(opts.durationSeconds !== undefined
              ? { durationSeconds: opts.durationSeconds }
              : {}),
          },
        },
      },
    },
  };
}

/** 将后台生成的图片节点原子追加到 KenFutCanvas 画布。 */
export async function insertImageElement(
  store: CanvasContentStore,
  opts: ImageInsertOpts,
  explicitPlacement?: Placement,
): Promise<InsertResult> {
  const content = await store.readContent(opts.canvasId);
  if (!content) {
    throw new Error(`Canvas not found: ${opts.canvasId}`);
  }

  const identity = insertionIdentity(opts.canvasId, opts.insertionId, "image", {
    objectPath: opts.objectPath,
    width: opts.width,
    height: opts.height,
    mimeType: opts.mimeType,
    title: opts.title,
    placement: explicitPlacement,
  });
  const existing = existingInsertion(content.nodes, identity);
  if (existing) return existing;

  const placement =
    explicitPlacement ??
    calculateAutoPlacement(
      content.nodes,
      opts.width,
      opts.height,
      IMAGE_MAX_SIZE,
    );
  const nodeId = identity ? identity.id : generateId();
  const node = buildImageNode(nodeId, placement, opts, identity?.fingerprint);

  await store.appendContent(opts.canvasId, { nodes: [node] });
  return { elementId: node.id };
}

/** 将后台生成的视频节点原子追加到 KenFutCanvas 画布。 */
export async function insertVideoElement(
  store: CanvasContentStore,
  opts: VideoInsertOpts,
  explicitPlacement?: Placement,
): Promise<InsertResult> {
  const content = await store.readContent(opts.canvasId);
  if (!content) {
    throw new Error(`Canvas not found: ${opts.canvasId}`);
  }

  const identity = insertionIdentity(opts.canvasId, opts.insertionId, "video", {
    source: opts.assetId ?? opts.signedUrl,
    width: opts.width,
    height: opts.height,
    mimeType: opts.mimeType,
    title: opts.title,
    prompt: opts.prompt,
    durationSeconds: opts.durationSeconds,
    placement: explicitPlacement,
  });
  const existing = existingInsertion(content.nodes, identity);
  if (existing) return existing;

  const placement =
    explicitPlacement ??
    calculateAutoPlacement(
      content.nodes,
      opts.width,
      opts.height,
      VIDEO_MAX_SIZE,
    );
  const nodeId = identity ? identity.id : generateId();
  const node = buildVideoNode(nodeId, placement, opts, identity?.fingerprint);

  await store.appendContent(opts.canvasId, { nodes: [node] });
  return { elementId: node.id };
}
