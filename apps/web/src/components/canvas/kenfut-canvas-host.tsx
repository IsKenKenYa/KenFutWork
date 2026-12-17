"use client";

import "@kenfut/canvas/styles.css";

import {
  type CanvasAssetDescriptor,
  type CanvasAssetsAdapter,
  type CanvasGenerationAdapter,
  type CanvasMediaProcessAdapter,
  type CanvasModality,
  type CanvasModelDescriptor,
  type CanvasModelsAdapter,
  type CanvasNode,
  type CanvasStorageAdapter,
  type CanvasStoreApi,
  computeDagreLayout,
  createCanvasStore,
  createNodeRegistry,
  findOpenPosition,
  type GenerationJobStatus,
  type GenerationSubmitInput,
  KenFutCanvas,
  type KenFutCanvasHostAdapter,
  type NodeOutputItem,
  registerBuiltinNodes,
  type UploadAssetInput,
} from "@kenfut/canvas";
import type {
  BackgroundJob,
  CanvasContent,
  WsJobStatus,
} from "@kenfutwork/shared";
import { createEmptyCanvasDocument } from "@kenfutwork/shared";
import {
  Box,
  Film,
  FolderKanban,
  ImagePlus,
  Maximize2,
  Music,
  Redo2,
  Sparkles,
  StickyNote,
  Type,
  Undo2,
  Video,
  Workflow,
} from "lucide-react";
import {
  type ComponentProps,
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCanvasDrafts } from "../../hooks/use-canvas-drafts";
import {
  mapBackgroundJobToNodeOutputs,
  useCanvasGenerationJobs,
} from "../../hooks/use-canvas-generation-jobs";
import type { WebSocketHandle } from "../../hooks/use-websocket";
import { recoverCanvasDrafts } from "../../lib/canvas-draft-recovery";
import type { CanvasSelectedElement } from "../../lib/canvas-editor-bridge";
import { shouldRefuseEmptySave } from "../../lib/canvas-save-guard";
import {
  createCanvasSaveSession,
  initialCanvasFileReferences,
} from "../../lib/canvas-save-session";
import {
  canvasSceneKey,
  createCanvasSceneState,
  ensureParentOrder,
} from "../../lib/canvas-scene-state";
import { getServerBaseUrl } from "../../lib/env";
import { serverFetch } from "../../lib/local-access";
import {
  cancelBackgroundJob,
  detectMediaScenes,
  extractMediaAudio,
  extractMediaFrame,
  fetchCanvas,
  fetchGenerationRequest,
  fetchImageModels,
  fetchJob,
  fetchMediaProcessCapabilities,
  fetchModels,
  fetchVideoModels,
  generateImageDirect,
  generateVideoDirect,
  saveCanvas,
  uploadCanvasNodeAsset,
} from "../../lib/server-api";

export type { CanvasSelectedElement };

export interface KenFutCanvasHostActions {
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  duplicateSelected: () => void;
  fitView: () => void;
  autoLayout: () => void;
  importImageFile: (file: File) => Promise<void>;
  exportDocument: () => CanvasContent;
}

export interface CreateKenFutCanvasHostAdapterOptions {
  canvasId: string;
  projectId: string;
  accessToken: string | null;
  getRevision: () => string;
  onRevisionChanged: (revision: string) => void;
  onJobStatus?: ((cb: (status: WsJobStatus) => void) => () => void) | undefined;
  activeAwaitedJobIds?: Set<string> | undefined;
  sessionId?: string | undefined;
  mediaProcessEnabled?: boolean | undefined;
  saveDocumentOverride?:
    | ((canvasId: string, doc: CanvasContent) => Promise<void>)
    | undefined;
}

const PREVIS3D_NODE_TYPE = "previs3d";

function createNodeId(prefix: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}-${suffix}`;
}

function normalizeCanvasDocument(
  content: CanvasContent,
  canvasId: string,
): CanvasContent {
  const base = createEmptyCanvasDocument({ id: canvasId });
  return {
    ...base,
    ...content,
    id: content.id ?? canvasId,
    viewport: content.viewport ?? base.viewport,
    nodes: ensureParentOrder(content.nodes ?? []),
    edges: content.edges ?? [],
  };
}

function stripDataUrlPrefix(input: string): string {
  const comma = input.indexOf(",");
  if (input.startsWith("data:") && comma >= 0) {
    return input.slice(comma + 1);
  }
  return input;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function encodeAssetBase64(
  data: UploadAssetInput["data"],
): Promise<string> {
  if (typeof data === "string") {
    return stripDataUrlPrefix(data);
  }
  if (data instanceof Uint8Array) {
    return uint8ToBase64(data);
  }
  const buffer = await data.arrayBuffer();
  return uint8ToBase64(new Uint8Array(buffer));
}

function splitModelSpecifier(
  specifier: string,
): { providerInstanceId: string; model: string } | null {
  const colon = specifier.indexOf(":");
  if (colon <= 0 || colon === specifier.length - 1) return null;
  return {
    providerInstanceId: specifier.slice(0, colon),
    model: specifier.slice(colon + 1),
  };
}

function mapJobStatus(
  status: BackgroundJob["status"],
): GenerationJobStatus["status"] {
  if (status === "canceled") return "cancelled";
  if (status === "dead_letter") return "failed";
  return status;
}

function resolveAbsoluteNodePosition(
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

function toSelectedCanvasElement(node: CanvasNode): CanvasSelectedElement {
  const outputs = node.data.outputs
    ? Object.fromEntries(
        Object.entries(node.data.outputs).map(([key, item]) => [
          key,
          {
            id: item.id,
            kind: item.kind,
            ...(item.assetId ? { assetId: item.assetId } : {}),
            ...(item.label ? { label: item.label } : {}),
            ...(item.text ? { text: item.text.slice(0, 200) } : {}),
            ...(item.url && !item.url.startsWith("data:")
              ? { url: item.url }
              : {}),
          },
        ]),
      )
    : undefined;
  return {
    id: node.id,
    type: node.type,
    position: node.position,
    ...(node.size ? { size: node.size } : {}),
    ...(node.parentId ? { parentId: node.parentId } : {}),
    data: {
      ...(typeof node.data.label === "string"
        ? { label: node.data.label }
        : {}),
      ...(node.data.status ? { status: node.data.status } : {}),
      ...(node.data.params ? { params: node.data.params } : {}),
      ...(outputs ? { outputs } : {}),
    },
  };
}

function renderDocumentScreenshot(
  doc: CanvasContent,
  options: {
    mode?: string;
    region?: { x: number; y: number; width: number; height: number };
    max_dimension?: number;
    selectedIds?: ReadonlySet<string>;
    containerSize?: { width: number; height: number };
  },
): { url: string; width: number; height: number } {
  const maxDimension = Math.max(
    128,
    Math.min(2048, options.max_dimension ?? 1024),
  );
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

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { url: "data:image/png;base64,", width, height };
  }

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

  for (const item of filtered) {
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
  }

  return {
    url: canvas.toDataURL("image/png"),
    width,
    height,
  };
}

/** 构造绑定 KenFutWork 服务端与本地草稿存储的 KenFutCanvas 宿主适配器。 */
export function createKenFutCanvasHostAdapter(
  options: CreateKenFutCanvasHostAdapterOptions,
): KenFutCanvasHostAdapter {
  const assetUrlCache = new Map<string, string>();
  const modelCache = new Map<
    CanvasModality | "all",
    Promise<CanvasModelDescriptor[]>
  >();
  const trackedSubmissions = new Map<
    string,
    {
      requestId: string;
      jobIds: string[];
      modality: CanvasModality;
    }
  >();

  const storage: CanvasStorageAdapter = {
    async loadDocument(targetCanvasId: string) {
      const { canvas } = await fetchCanvas(options.accessToken, targetCanvasId);
      if (targetCanvasId === options.canvasId) {
        options.onRevisionChanged(canvas.revision);
      }
      return normalizeCanvasDocument(canvas.content, targetCanvasId);
    },
    async saveDocument(targetCanvasId: string, doc: CanvasContent) {
      const normalized = normalizeCanvasDocument(doc, targetCanvasId);
      if (options.saveDocumentOverride) {
        await options.saveDocumentOverride(targetCanvasId, normalized);
        return;
      }
      const result = await saveCanvas(
        options.accessToken,
        targetCanvasId,
        normalized,
        options.getRevision(),
      );
      options.onRevisionChanged(result.revision);
    },
  };

  const assets: CanvasAssetsAdapter = {
    async uploadAsset(input: UploadAssetInput): Promise<CanvasAssetDescriptor> {
      const targetCanvasId = input.canvasId || options.canvasId;
      const contentBase64 = await encodeAssetBase64(input.data);
      const { asset } = await uploadCanvasNodeAsset(
        options.accessToken,
        targetCanvasId,
        input.nodeId,
        {
          mimeType: input.mimeType,
          contentBase64,
          ...(input.fileName ? { filename: input.fileName } : {}),
        },
      );
      assetUrlCache.set(asset.assetName, asset.url);
      return {
        assetId: asset.assetName,
        url: asset.url,
        mimeType: asset.mimeType,
        name: asset.assetName,
        sizeBytes: asset.sizeBytes,
      };
    },
    async resolveAssetUrl(assetId: string): Promise<string> {
      const cached = assetUrlCache.get(assetId);
      if (cached) return cached;
      return `/api/canvases/${encodeURIComponent(options.canvasId)}/assets/${encodeURIComponent(assetId)}`;
    },
  };

  async function fetchAllModelsForModality(
    modality?: CanvasModality,
  ): Promise<CanvasModelDescriptor[]> {
    const key = modality ?? "all";
    const cached = modelCache.get(key);
    if (cached) return cached;

    const load = (async (): Promise<CanvasModelDescriptor[]> => {
      const results: CanvasModelDescriptor[] = [];
      if (!modality || modality === "text") {
        const res = await fetchModels(options.accessToken).catch(() => ({
          models: [],
        }));
        for (const model of res.models) {
          results.push({
            id: model.id,
            name: model.name,
            provider: model.providerName ?? model.provider,
            modalities: ["text"],
          });
        }
      }
      if (!modality || modality === "image") {
        const res = await fetchImageModels().catch(() => ({ models: [] }));
        for (const model of res.models) {
          results.push({
            id: model.id,
            name: model.displayName,
            provider: model.provider,
            modalities: ["image"],
            capabilities: ["image-gen"],
          });
        }
      }
      if (!modality || modality === "video") {
        const res = await fetchVideoModels().catch(() => ({ models: [] }));
        for (const model of res.models) {
          const capabilities: string[] = [];
          if (model.capabilities?.textToVideo)
            capabilities.push("text-to-video");
          if (model.capabilities?.imageToVideo) {
            capabilities.push("image-to-video");
          }
          if (model.capabilities?.audio) capabilities.push("audio");
          results.push({
            id: model.id,
            name: model.displayName,
            provider: model.provider,
            modalities: ["video"],
            ...(capabilities.length > 0 ? { capabilities } : {}),
          });
        }
      }
      return results;
    })();

    modelCache.set(key, load);
    try {
      return await load;
    } catch (err) {
      modelCache.delete(key);
      throw err;
    }
  }

  const models: CanvasModelsAdapter = {
    async listModels(modality?: CanvasModality) {
      const list = await fetchAllModelsForModality(modality);
      if (!modality) return list;
      return list.filter((item) => item.modalities.includes(modality));
    },
  };

  async function resolveSubmissionModel(
    modality: CanvasModality,
    requestedModelId: string,
  ): Promise<{ providerInstanceId: string; model: string }> {
    const direct = splitModelSpecifier(requestedModelId);
    if (direct) return direct;
    const available = await models.listModels(modality);
    const matched = available.find(
      (item) => item.id === requestedModelId || item.name === requestedModelId,
    );
    const candidate =
      matched ??
      (requestedModelId.startsWith("demo-") ? available[0] : undefined);
    if (candidate) {
      const parsed = splitModelSpecifier(candidate.id);
      if (parsed) return parsed;
    }
    throw new Error("请先配置并选择模型");
  }

  async function readSubmissionJobs(
    jobId: string,
  ): Promise<{ jobs: BackgroundJob[]; modality: "image" | "video" }> {
    const tracked = trackedSubmissions.get(jobId);
    const modality = tracked?.modality === "video" ? "video" : "image";
    if (tracked && tracked.jobIds.length > 1) {
      const res = await fetchGenerationRequest(
        options.accessToken,
        tracked.requestId,
      );
      if (res.jobs.length > 0) {
        return { jobs: res.jobs, modality };
      }
    }
    const { job } = await fetchJob(options.accessToken, jobId);
    return {
      jobs: [job],
      modality: job.job_type === "video_generation" ? "video" : modality,
    };
  }

  function isTerminalJob(job: BackgroundJob): boolean {
    return (
      job.status === "succeeded" ||
      job.status === "failed" ||
      job.status === "dead_letter" ||
      job.status === "canceled"
    );
  }

  const generation: CanvasGenerationAdapter = {
    async submitGeneration(
      input: GenerationSubmitInput,
    ): Promise<{ jobId: string }> {
      if (input.modality !== "image" && input.modality !== "video") {
        throw new Error("暂不支持该模态生成");
      }
      const { providerInstanceId, model } = await resolveSubmissionModel(
        input.modality,
        input.modelId,
      );
      const inputImages: string[] = [];
      let inputVideo: string | undefined;
      for (const ref of input.references ?? []) {
        if (ref.kind === "image" && ref.url) {
          inputImages.push(ref.url);
        } else if (ref.kind === "video" && ref.url && !inputVideo) {
          inputVideo = ref.url;
        }
      }
      if (input.maskUrl) {
        inputImages.push(input.maskUrl);
      }

      const targetCanvasId = input.canvasId || options.canvasId;
      const params = input.params ?? {};

      const submission =
        input.modality === "image"
          ? await generateImageDirect(options.accessToken, input.prompt, {
              canvasId: targetCanvasId,
              projectId: options.projectId,
              generatorId: input.nodeId,
              providerInstanceId,
              model,
              ...(typeof params.count === "number"
                ? { count: params.count }
                : {}),
              ...(typeof params.aspectRatio === "string"
                ? { aspectRatio: params.aspectRatio }
                : {}),
              ...(typeof params.quality === "string"
                ? { quality: params.quality }
                : {}),
              ...(typeof params.width === "number"
                ? { width: params.width }
                : {}),
              ...(typeof params.height === "number"
                ? { height: params.height }
                : {}),
              ...(inputImages.length > 0 ? { inputImages } : {}),
              ...(options.sessionId ? { sessionId: options.sessionId } : {}),
            })
          : await generateVideoDirect(options.accessToken, input.prompt, {
              canvasId: targetCanvasId,
              projectId: options.projectId,
              generatorId: input.nodeId,
              providerInstanceId,
              model,
              ...(typeof params.durationSec === "number"
                ? { duration: params.durationSec }
                : typeof params.duration === "number"
                  ? { duration: params.duration }
                  : {}),
              ...(typeof params.resolution === "string"
                ? { resolution: params.resolution }
                : {}),
              ...(typeof params.aspectRatio === "string"
                ? { aspectRatio: params.aspectRatio }
                : {}),
              ...(typeof params.withAudio === "boolean"
                ? { enableAudio: params.withAudio }
                : {}),
              ...(inputImages.length > 0 ? { inputImages } : {}),
              ...(inputVideo ? { inputVideo } : {}),
              ...(options.sessionId ? { sessionId: options.sessionId } : {}),
            });

      const jobIds = submission.jobs.map((job) => job.job_id);
      const primaryJobId = jobIds[0] ?? submission.request_id;
      trackedSubmissions.set(primaryJobId, {
        requestId: submission.request_id,
        jobIds: jobIds.length > 0 ? jobIds : [primaryJobId],
        modality: input.modality,
      });
      return { jobId: primaryJobId };
    },

    async getGenerationStatus(jobId: string): Promise<GenerationJobStatus> {
      const tracked = trackedSubmissions.get(jobId);
      const watchedIds = new Set(tracked?.jobIds ?? [jobId]);
      for (const id of watchedIds) {
        options.activeAwaitedJobIds?.add(id);
      }

      try {
        while (true) {
          const { jobs, modality } = await readSubmissionJobs(jobId);
          if (jobs.length > 0 && jobs.every(isTerminalJob)) {
            if (jobs.every((job) => job.status === "succeeded")) {
              const outputs: Record<string, NodeOutputItem> =
                mapBackgroundJobToNodeOutputs(jobs, modality);
              return { jobId, status: "succeeded", progress: 100, outputs };
            }
            if (jobs.some((job) => job.status === "canceled")) {
              return { jobId, status: "cancelled" };
            }
            const error =
              jobs.find((job) => job.error_message)?.error_message ??
              "生成任务失败";
            return { jobId, status: "failed", error };
          }

          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              unsubscribe?.();
              resolve();
            };
            const timer = setTimeout(finish, 1500);
            const unsubscribe = options.onJobStatus?.((wsStatus) => {
              if (!watchedIds.has(wsStatus.jobId)) return;
              if (
                wsStatus.status === "succeeded" ||
                wsStatus.status === "failed" ||
                wsStatus.status === "dead_letter" ||
                wsStatus.status === "canceled"
              ) {
                finish();
              }
            });
          });
        }
      } finally {
        for (const id of watchedIds) {
          options.activeAwaitedJobIds?.delete(id);
        }
      }
    },

    async cancelGeneration(jobId: string): Promise<void> {
      const tracked = trackedSubmissions.get(jobId);
      const ids = tracked?.jobIds ?? [jobId];
      await Promise.all(
        ids.map((id) => cancelBackgroundJob(options.accessToken, id)),
      );
    },

    subscribeGeneration(
      jobId: string,
      onEvent: (s: GenerationJobStatus) => void,
    ) {
      const tracked = trackedSubmissions.get(jobId);
      const watchedIds = new Set(tracked?.jobIds ?? [jobId]);
      const unsubscribe = options.onJobStatus?.((wsStatus) => {
        if (!watchedIds.has(wsStatus.jobId)) return;
        onEvent({
          jobId,
          status: mapJobStatus(wsStatus.status),
          ...(wsStatus.progress !== undefined
            ? { progress: wsStatus.progress }
            : {}),
          ...(wsStatus.error ? { error: wsStatus.error } : {}),
        });
      });
      return () => {
        unsubscribe?.();
      };
    },
  };

  const SAFE_MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
  const NODE_ASSET_URL_PATTERN =
    /^\/api\/canvases\/([^/]+)\/nodes\/([^/]+)\/assets\/([^/?#]+)$/;

  function makeMediaStamp(): string {
    const suffix =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    return `${Date.now().toString(36)}-${suffix}`;
  }

  function nodeAssetHttpUrl(
    canvasId: string,
    nodeId: string,
    fileName: string,
  ): string {
    return `/api/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/assets/${encodeURIComponent(fileName)}`;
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
    if (!response.ok) {
      throw new Error("读取媒体输入失败");
    }
    const blob = await response.blob();
    const mimeType = blob.type || "video/mp4";
    const uploaded = await assets.uploadAsset({
      canvasId: options.canvasId,
      nodeId: "_media-input",
      fileName: `media-${makeMediaStamp()}`,
      mimeType,
      data: blob,
    });
    return `.kenfutwork/canvases/${options.canvasId}.assets/_media-input/${uploaded.assetId}`;
  }

  const mediaProcess: CanvasMediaProcessAdapter | undefined =
    options.mediaProcessEnabled === false
      ? undefined
      : {
          async extractFrame(input) {
            const stamp = makeMediaStamp();
            const fileName = `frame-${stamp}.png`;
            const inputPath = await resolveMediaInputPath(input.sourceUrl);
            const res = await extractMediaFrame(options.accessToken, {
              projectId: options.projectId,
              ...(options.sessionId ? { taskId: options.sessionId } : {}),
              inputPath,
              outputPath: `.kenfutwork/canvases/${options.canvasId}.assets/_media-extract/${fileName}`,
              mode: input.position ?? "first",
              ...(input.timestampSec !== undefined
                ? { timestampSeconds: input.timestampSec }
                : {}),
              overwrite: true,
            });
            return {
              assetId: fileName,
              url: nodeAssetHttpUrl(
                options.canvasId,
                "_media-extract",
                fileName,
              ),
              mimeType: "image/png",
              sizeBytes: res.sizeBytes,
            };
          },
          async detectScenes(input) {
            const stamp = makeMediaStamp();
            const scenesNodeId = `_media-scenes-${stamp}`;
            const inputPath = await resolveMediaInputPath(input.sourceUrl);
            const res = await detectMediaScenes(options.accessToken, {
              projectId: options.projectId,
              ...(options.sessionId ? { taskId: options.sessionId } : {}),
              inputPath,
              outputDir: `.kenfutwork/canvases/${options.canvasId}.assets/${scenesNodeId}`,
              ...(input.threshold !== undefined
                ? { threshold: input.threshold }
                : {}),
              overwrite: true,
            });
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
            const stamp = makeMediaStamp();
            const fileName = `audio-${stamp}.mp3`;
            const inputPath = await resolveMediaInputPath(input.sourceUrl);
            const res = await extractMediaAudio(options.accessToken, {
              projectId: options.projectId,
              ...(options.sessionId ? { taskId: options.sessionId } : {}),
              inputPath,
              outputPath: `.kenfutwork/canvases/${options.canvasId}.assets/_media-audio/${fileName}`,
              format: "mp3",
              overwrite: true,
            });
            return {
              assetId: fileName,
              url: nodeAssetHttpUrl(options.canvasId, "_media-audio", fileName),
              mimeType: "audio/mpeg",
              sizeBytes: res.sizeBytes,
            };
          },
        };

  return {
    storage,
    assets,
    models,
    generation,
    ...(mediaProcess ? { mediaProcess } : {}),
  };
}

export interface KenFutCanvasHostProps {
  canvasId: string;
  projectId: string;
  revision: string;
  accessToken: string | null;
  initialContent: CanvasContent;
  remoteSnapshot: { revision: string; content: CanvasContent } | null;
  onRemoteSnapshotHandled: (revision: string) => void;
  onRevisionChanged: (revision: string) => void;
  onPrepareAssetOperation: (prepare: () => Promise<string | null>) => void;
  onStoreReady?: ((store: CanvasStoreApi | null) => void) | undefined;
  onHostActionsReady?:
    | ((actions: KenFutCanvasHostActions | null) => void)
    | undefined;
  onSelectionIdsChange?: ((nodeIds: string[]) => void) | undefined;
  ws: WebSocketHandle;
  onSelectionChange?: ((elements: CanvasSelectedElement[]) => void) | undefined;
  sessionId?: string | undefined;
}

/**
 * KenFutWork 统一画布宿主：集成节点引擎、Previs3D 懒注册、
 * CAS 持久化、离线草稿恢复与多模态异步任务跟踪。
 */
export function KenFutCanvasHost(props: KenFutCanvasHostProps) {
  const {
    canvasId,
    projectId,
    revision,
    accessToken,
    initialContent,
    remoteSnapshot,
    onRemoteSnapshotHandled,
    onRevisionChanged,
    onPrepareAssetOperation,
    onStoreReady,
    onHostActionsReady,
    onSelectionIdsChange,
    ws,
    onSelectionChange,
    sessionId,
  } = props;

  const containerRef = useRef<HTMLElement>(null);
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const onRevisionChangedRef = useRef(onRevisionChanged);
  onRevisionChangedRef.current = onRevisionChanged;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onSelectionIdsChangeRef = useRef(onSelectionIdsChange);
  onSelectionIdsChangeRef.current = onSelectionIdsChange;

  const activeAwaitedJobIdsRef = useRef(new Set<string>());
  const selectedNodeIdsRef = useRef<string[]>([]);
  const [previsNodeCard, setPrevisNodeCard] = useState<
    ComponentProps<typeof KenFutCanvas>["nodeTypes"] | undefined
  >(undefined);
  const previsLoadedRef = useRef(false);
  const previsPromiseRef = useRef<Promise<void> | null>(null);
  const [mediaProcessAvailable, setMediaProcessAvailable] = useState(false);
  const [guardError, setGuardError] = useState<string | null>(null);

  const registry = useMemo(
    () => registerBuiltinNodes(createNodeRegistry()),
    [],
  );

  const normalizedInitial = useMemo(
    () => normalizeCanvasDocument(initialContent, canvasId),
    [canvasId, initialContent],
  );

  const store = useMemo(
    () =>
      createCanvasStore({
        initialDocument: normalizedInitial,
        registry,
      }),
    [normalizedInitial, registry],
  );

  const drafts = useCanvasDrafts(projectId, canvasId);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  const sceneStateRef = useRef<ReturnType<
    typeof createCanvasSceneState
  > | null>(null);
  if (!sceneStateRef.current) {
    sceneStateRef.current = createCanvasSceneState({
      revision,
      content: normalizedInitial,
    });
  }
  const sceneState = sceneStateRef.current;

  const saveSessionRef = useRef<ReturnType<
    typeof createCanvasSaveSession
  > | null>(null);
  if (!saveSessionRef.current) {
    saveSessionRef.current = createCanvasSaveSession({
      revision,
      fileReferences: initialCanvasFileReferences(normalizedInitial),
      content: normalizedInitial,
    });
  }
  const saveSession = saveSessionRef.current;

  const lastObservedKeyRef = useRef(canvasSceneKey(normalizedInitial));
  const suppressSaveKeyRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredAppliedRef = useRef(false);

  const performSave = useCallback(
    async (doc: CanvasContent) => {
      const deletedCount = Math.max(
        0,
        sceneState.confirmedNodeCount - doc.nodes.length,
      );
      if (
        shouldRefuseEmptySave({
          incomingCount: doc.nodes.length,
          deletedCount,
        })
      ) {
        setGuardError("已阻止清空整张画布");
        return;
      }
      setGuardError(null);

      const snapshot = sceneState.captureSave(doc);
      const receipt = draftsRef.current.write({
        content: doc,
        base: {
          revision: saveSession.revision ?? revisionRef.current,
          content: sceneState.baseline.confirmed,
          localContent: sceneState.baseline.local,
        },
        submitted: saveSession.revision
          ? { revision: saveSession.revision, sceneKey: snapshot.key }
          : null,
      });

      const result = await saveSession.save(
        doc,
        (payload, expectedRevision) =>
          saveCanvas(
            accessTokenRef.current,
            canvasId,
            payload,
            expectedRevision,
          ),
        () => {
          setGuardError("画布版本冲突请刷新");
        },
      );
      sceneState.acknowledgeSave(snapshot, result.revision);
      revisionRef.current = result.revision;
      onRevisionChangedRef.current(result.revision);
      await receipt.acknowledge(result);
    },
    [canvasId, saveSession, sceneState],
  );

  const flushPendingSave = useCallback(async () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (sceneState.isDirty) {
      await performSave(store.getState().document);
    }
    await saveSession.waitForIdle();
  }, [performSave, saveSession, sceneState, store]);

  const queueSceneSave = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void performSave(store.getState().document).catch(() => {});
    }, 800);
  }, [performSave, store]);

  useEffect(() => {
    onStoreReady?.(store);
    return () => {
      onStoreReady?.(null);
    };
  }, [onStoreReady, store]);

  const ensurePrevis3D = useCallback(async () => {
    if (previsLoadedRef.current) return;
    if (!previsPromiseRef.current) {
      previsPromiseRef.current = import("@kenfut/canvas-previs3d")
        .then((mod) => {
          mod.registerPrevis3DNode(registry, { override: true });
          previsLoadedRef.current = true;
          setPrevisNodeCard({
            [PREVIS3D_NODE_TYPE]: mod.Previs3DNodeCard,
          });
        })
        .catch(() => {
          previsPromiseRef.current = null;
        });
    }
    await previsPromiseRef.current;
  }, [registry]);

  useEffect(() => {
    const hasPrevis = store
      .getState()
      .document.nodes.some((node) => node.type === PREVIS3D_NODE_TYPE);
    if (hasPrevis) {
      void ensurePrevis3D();
      return;
    }
    if (typeof window === "undefined") return;
    const idleApi = window as unknown as {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleApi.requestIdleCallback === "function") {
      const id = idleApi.requestIdleCallback(() => {
        void ensurePrevis3D();
      });
      return () => idleApi.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(() => {
      void ensurePrevis3D();
    }, 50);
    return () => clearTimeout(timer);
  }, [ensurePrevis3D, store]);

  useEffect(() => {
    let active = true;
    void fetchMediaProcessCapabilities(accessToken)
      .then((res) => {
        if (active) setMediaProcessAvailable(res.available);
      })
      .catch(() => {
        if (active) setMediaProcessAvailable(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken]);

  const adapter = useMemo(
    () =>
      createKenFutCanvasHostAdapter({
        canvasId,
        projectId,
        accessToken,
        getRevision: () => saveSession.revision ?? revisionRef.current,
        onRevisionChanged: (nextRevision) => {
          revisionRef.current = nextRevision;
          onRevisionChangedRef.current(nextRevision);
        },
        onJobStatus: ws.onJobStatus,
        activeAwaitedJobIds: activeAwaitedJobIdsRef.current,
        sessionId,
        mediaProcessEnabled: mediaProcessAvailable,
        saveDocumentOverride: async (_id, doc) => {
          await performSave(doc);
        },
      }),
    [
      accessToken,
      canvasId,
      mediaProcessAvailable,
      performSave,
      projectId,
      saveSession,
      sessionId,
      ws.onJobStatus,
    ],
  );

  useCanvasGenerationJobs({
    store,
    canvasId,
    projectId,
    accessToken,
    activeAwaitedJobIds: activeAwaitedJobIdsRef.current,
    onJobStatus: ws.onJobStatus,
    refresh: async () => {},
  });

  // 订阅 store 变更：写入本地草稿并防抖触发 CAS 保存。
  useEffect(() => {
    const unsubscribe = store.subscribe((state, prevState) => {
      if (state.document === prevState.document) return;
      const doc = state.document;
      const nextKey = canvasSceneKey(doc);
      if (nextKey === lastObservedKeyRef.current) return;
      lastObservedKeyRef.current = nextKey;

      if (suppressSaveKeyRef.current === nextKey) {
        suppressSaveKeyRef.current = null;
        return;
      }

      const deletedCount = Math.max(
        0,
        sceneState.confirmedNodeCount - doc.nodes.length,
      );
      if (
        shouldRefuseEmptySave({
          incomingCount: doc.nodes.length,
          deletedCount,
        })
      ) {
        setGuardError("已阻止清空整张画布");
        return;
      }
      setGuardError(null);

      sceneState.observe(doc);
      draftsRef.current.write({
        content: doc,
        base: {
          revision: saveSession.revision ?? revisionRef.current,
          content: sceneState.baseline.confirmed,
          localContent: sceneState.baseline.local,
        },
        submitted: null,
      });
      queueSceneSave();
    });
    return unsubscribe;
  }, [queueSceneSave, saveSession, sceneState, store]);

  // 恢复未确认的离线草稿（三方合并）。
  useEffect(() => {
    if (!drafts.loaded || restoredAppliedRef.current) return;
    restoredAppliedRef.current = true;
    if (drafts.drafts.length === 0) return;

    const merged = recoverCanvasDrafts(
      store.getState().document,
      drafts.drafts,
    );
    if (!merged) {
      setGuardError("离线草稿冲突请检查");
      return;
    }

    const currentKey = canvasSceneKey(store.getState().document);
    const mergedKey = canvasSceneKey(merged);
    if (mergedKey === currentKey) {
      void drafts.confirmRestored(drafts.drafts);
      return;
    }

    drafts.restored(drafts.drafts);
    const normalized = normalizeCanvasDocument(merged, canvasId);
    suppressSaveKeyRef.current = canvasSceneKey(normalized);
    lastObservedKeyRef.current = suppressSaveKeyRef.current;
    store.getState().loadDocument(normalized, { resetHistory: false });
    void performSave(normalized)
      .then(() => drafts.confirmRestored(drafts.drafts))
      .catch(() => {});
  }, [canvasId, drafts, performSave, store]);

  // 应用服务端推送的远端快照（三方合并保护本地未保存节点）。
  useEffect(() => {
    if (!remoteSnapshot) return;
    const endRemote = saveSession.beginRemoteSnapshot();
    try {
      const normalizedRemote = normalizeCanvasDocument(
        remoteSnapshot.content,
        canvasId,
      );
      if (
        normalizedRemote.nodes.some((node) => node.type === PREVIS3D_NODE_TYPE)
      ) {
        void ensurePrevis3D();
      }
      const localDoc = store.getState().document;
      const reconciled = sceneState.reconcileRemote(localDoc, normalizedRemote);
      if (!reconciled) {
        setGuardError("远端更新存在冲突");
        onRemoteSnapshotHandled(remoteSnapshot.revision);
        return;
      }

      const accepted = saveSession.acceptRemoteSnapshot({
        revision: remoteSnapshot.revision,
        fileReferences: initialCanvasFileReferences(reconciled.remote),
        content: reconciled.remote,
      });
      if (accepted) {
        sceneState.acceptRemote(
          reconciled.merged,
          remoteSnapshot.revision,
          reconciled.remote,
        );
        revisionRef.current = remoteSnapshot.revision;
        onRevisionChangedRef.current(remoteSnapshot.revision);
      }

      const nextDoc: CanvasContent = {
        ...reconciled.merged,
        viewport: localDoc.viewport,
      };
      const nextKey = canvasSceneKey(nextDoc);
      suppressSaveKeyRef.current = nextKey;
      lastObservedKeyRef.current = nextKey;
      store.getState().loadDocument(nextDoc, { resetHistory: false });
      onRemoteSnapshotHandled(remoteSnapshot.revision);

      if (nextKey !== canvasSceneKey(reconciled.remote)) {
        queueSceneSave();
      }
    } finally {
      endRemote();
    }
  }, [
    canvasId,
    ensurePrevis3D,
    onRemoteSnapshotHandled,
    queueSceneSave,
    remoteSnapshot,
    saveSession,
    sceneState,
    store,
  ]);

  useEffect(() => {
    onPrepareAssetOperation(async () => {
      await flushPendingSave();
      return saveSession.revision;
    });
  }, [flushPendingSave, onPrepareAssetOperation, saveSession]);

  // 注册浏览器关闭/隐藏时的 keepalive 刷新与 Cmd/Ctrl+S 立即保存。
  useEffect(() => {
    const flushKeepalive = () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (!sceneState.isDirty) return;
      const doc = store.getState().document;
      saveSession.saveKeepalive(doc, (payload, expectedRevision) =>
        saveCanvas(
          accessTokenRef.current,
          canvasId,
          payload,
          expectedRevision,
          {
            keepalive: true,
          },
        ),
      );
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushKeepalive();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushPendingSave().catch(() => {});
      }
    };
    window.addEventListener("beforeunload", flushKeepalive);
    window.addEventListener("pagehide", flushKeepalive);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      window.removeEventListener("beforeunload", flushKeepalive);
      window.removeEventListener("pagehide", flushKeepalive);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [canvasId, flushPendingSave, saveSession, sceneState, store]);

  // 注册画布截图 RPC。
  useEffect(() => {
    return ws.registerRPC("canvas.screenshot", async (params) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const typed = params as {
        mode?: string;
        region?: { x: number; y: number; width: number; height: number };
        max_dimension?: number;
      };
      return renderDocumentScreenshot(store.getState().document, {
        ...(typed.mode ? { mode: typed.mode } : {}),
        ...(typed.region ? { region: typed.region } : {}),
        ...(typed.max_dimension !== undefined
          ? { max_dimension: typed.max_dimension }
          : {}),
        selectedIds: new Set(selectedNodeIdsRef.current),
        ...(rect
          ? { containerSize: { width: rect.width, height: rect.height } }
          : {}),
      });
    });
  }, [store, ws]);

  const addCanvasNode = useCallback(
    async (type: string) => {
      if (type === PREVIS3D_NODE_TYPE) {
        await ensurePrevis3D();
      }
      const doc = store.getState().document;
      const def = registry.getNodeType(type);
      const size = def?.defaultSize ?? { width: 280, height: 220 };
      const position = findOpenPosition(doc, size);
      const nodeId = createNodeId(type);
      const label = def?.label ?? type;
      store.getState().dispatch({
        type: "addNode",
        node: {
          id: nodeId,
          type,
          position,
          size,
          data: {
            label,
            status: "idle",
            expanded: true,
          },
        },
      });
    },
    [ensurePrevis3D, registry, store],
  );

  const fitView = useCallback(() => {
    const doc = store.getState().document;
    const rect = containerRef.current?.getBoundingClientRect();
    const viewW = rect?.width || 1200;
    const viewH = rect?.height || 760;
    if (doc.nodes.length === 0) {
      store.getState().setViewport({ x: 0, y: 0, zoom: 1 });
      return;
    }
    const boxes = doc.nodes.map((node) => {
      const pos = resolveAbsoluteNodePosition(doc.nodes, node);
      return {
        x: pos.x,
        y: pos.y,
        w: node.size?.width ?? 280,
        h: node.size?.height ?? 200,
      };
    });
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    const contentW = Math.max(100, maxX - minX);
    const contentH = Math.max(100, maxY - minY);
    const zoom = Math.max(
      0.2,
      Math.min(
        1.2,
        Math.min((viewW - 120) / contentW, (viewH - 120) / contentH),
      ),
    );
    const x = (viewW - contentW * zoom) / 2 - minX * zoom;
    const y = (viewH - contentH * zoom) / 2 - minY * zoom;
    store.getState().setViewport({ x, y, zoom });
  }, [store]);

  const autoLayout = useCallback(() => {
    const doc = store.getState().document;
    if (doc.nodes.length === 0) return;
    const updates = computeDagreLayout(doc);
    if (updates.length > 0) {
      store.getState().dispatch({ type: "moveNodes", updates });
    }
  }, [store]);

  const duplicateSelected = useCallback(() => {
    const selectedIds = new Set(selectedNodeIdsRef.current);
    if (selectedIds.size === 0) return;
    const doc = store.getState().document;
    const commands = doc.nodes
      .filter((node) => selectedIds.has(node.id))
      .map((node) => ({
        type: "addNode" as const,
        node: {
          ...structuredClone(node),
          id: createNodeId(node.type),
          position: {
            x: node.position.x + 36,
            y: node.position.y + 36,
          },
          selected: false,
        },
      }));
    if (commands.length > 0) {
      store.getState().dispatchBatch(commands);
    }
  }, [store]);

  const importImageFile = useCallback(
    async (file: File) => {
      const nodeId = createNodeId("image");
      const doc = store.getState().document;
      const position = findOpenPosition(doc, { width: 270, height: 220 });
      const uploaded = await adapter.assets.uploadAsset({
        canvasId,
        nodeId,
        fileName: file.name,
        mimeType: file.type || "image/png",
        data: file,
      });
      const outputItem: NodeOutputItem = {
        id: uploaded.assetId,
        kind: "image",
        url: uploaded.url,
        mimeType: uploaded.mimeType,
        assetId: uploaded.assetId,
        label: file.name,
      };
      store.getState().dispatch({
        type: "addNode",
        node: {
          id: nodeId,
          type: "image",
          position,
          size: { width: 270, height: 220 },
          data: {
            label: file.name || "图像",
            status: "succeeded",
            outputs: { image: outputItem },
          },
        },
      });
    },
    [adapter.assets, canvasId, store],
  );

  useEffect(() => {
    if (!onHostActionsReady) return;
    const actions: KenFutCanvasHostActions = {
      undo: () => {
        store.getState().undo();
      },
      redo: () => {
        store.getState().redo();
      },
      canUndo: () => store.getState().canUndo(),
      canRedo: () => store.getState().canRedo(),
      duplicateSelected,
      fitView,
      autoLayout,
      importImageFile,
      exportDocument: () => store.getState().document,
    };
    onHostActionsReady(actions);
    return () => {
      onHostActionsReady(null);
    };
  }, [
    autoLayout,
    duplicateSelected,
    fitView,
    importImageFile,
    onHostActionsReady,
    store,
  ]);

  const handleSelectionChange = useCallback(
    (selection: { nodeIds: string[]; edgeIds: string[] }) => {
      selectedNodeIdsRef.current = selection.nodeIds;
      onSelectionIdsChangeRef.current?.(selection.nodeIds);
      const selectedSet = new Set(selection.nodeIds);
      const nodes = store
        .getState()
        .document.nodes.filter((node) => selectedSet.has(node.id))
        .map(toSelectedCanvasElement);
      onSelectionChangeRef.current?.(nodes);
    },
    [store],
  );

  const handleDrop = useCallback(
    async (event: DragEvent<HTMLElement>) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      const mediaFiles = files.filter(
        (file) =>
          file.type.startsWith("image/") ||
          file.type.startsWith("video/") ||
          file.type.startsWith("audio/"),
      );
      if (mediaFiles.length === 0) return;
      event.preventDefault();
      for (const file of mediaFiles) {
        if (file.type.startsWith("image/")) {
          await importImageFile(file);
        } else {
          const isVideo = file.type.startsWith("video/");
          const nodeType = isVideo ? "video" : "audio";
          const nodeId = createNodeId(nodeType);
          const position = findOpenPosition(store.getState().document, {
            width: 280,
            height: 220,
          });
          const uploaded = await adapter.assets.uploadAsset({
            canvasId,
            nodeId,
            fileName: file.name,
            mimeType: file.type,
            data: file,
          });
          const kind = isVideo ? "video" : "audio";
          store.getState().dispatch({
            type: "addNode",
            node: {
              id: nodeId,
              type: nodeType,
              position,
              size: { width: 280, height: 220 },
              data: {
                label: file.name || (isVideo ? "视频" : "音频"),
                status: "succeeded",
                outputs: {
                  [kind]: {
                    id: uploaded.assetId,
                    kind,
                    url: uploaded.url,
                    mimeType: uploaded.mimeType,
                    assetId: uploaded.assetId,
                    label: file.name,
                  },
                },
              },
            },
          });
        }
      }
    },
    [adapter.assets, canvasId, importImageFile, store],
  );

  return (
    <section
      ref={containerRef}
      aria-label="画布工作区"
      data-testid="kenfut-canvas-host"
      className="relative h-full w-full overflow-hidden bg-background"
      onDragOver={(event) => {
        if (event.dataTransfer?.types.includes("Files")) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        void handleDrop(event);
      }}
    >
      <KenFutCanvas
        store={store}
        registry={registry}
        adapter={adapter}
        {...(previsNodeCard ? { nodeTypes: previsNodeCard } : {})}
        onSelectionChange={handleSelectionChange}
      >
        <div
          role="toolbar"
          aria-label="画布节点工具栏"
          className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-border bg-card/95 px-2 py-1.5 text-xs shadow-lg backdrop-blur"
        >
          <ToolbarButton
            label="文本"
            icon={<Type className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("text")}
          />
          <ToolbarButton
            label="图像"
            icon={<ImagePlus className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("image")}
          />
          <ToolbarButton
            label="视频"
            icon={<Film className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("video")}
          />
          <ToolbarButton
            label="音频"
            icon={<Music className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("audio")}
          />
          <span className="mx-0.5 h-4 w-px bg-border" />
          <ToolbarButton
            label="生图"
            icon={<Sparkles className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("image-gen")}
          />
          <ToolbarButton
            label="生视频"
            icon={<Video className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("video-gen")}
          />
          <ToolbarButton
            label="3D 预演"
            icon={<Box className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode(PREVIS3D_NODE_TYPE)}
          />
          <ToolbarButton
            label="批注"
            icon={<StickyNote className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("annotation")}
          />
          <ToolbarButton
            label="分组"
            icon={<FolderKanban className="h-3.5 w-3.5" />}
            onClick={() => void addCanvasNode("group")}
          />
          <span className="mx-0.5 h-4 w-px bg-border" />
          <ToolbarButton
            label="整理"
            icon={<Workflow className="h-3.5 w-3.5" />}
            onClick={autoLayout}
          />
          <ToolbarButton
            label="适配"
            icon={<Maximize2 className="h-3.5 w-3.5" />}
            onClick={fitView}
          />
          <ToolbarButton
            label="撤销"
            icon={<Undo2 className="h-3.5 w-3.5" />}
            onClick={() => store.getState().undo()}
          />
          <ToolbarButton
            label="重做"
            icon={<Redo2 className="h-3.5 w-3.5" />}
            onClick={() => store.getState().redo()}
          />
        </div>
      </KenFutCanvas>
      {guardError && (
        <p
          role="alert"
          className="absolute bottom-16 left-1/2 z-30 -translate-x-1/2 rounded-md bg-card px-3 py-1.5 text-xs text-destructive shadow"
        >
          {guardError}
        </p>
      )}
    </section>
  );
}

function ToolbarButton(props: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex items-center gap-1 rounded-lg px-2 py-1 text-foreground transition-colors hover:bg-muted"
    >
      {props.icon}
      <span>{props.label}</span>
    </button>
  );
}
