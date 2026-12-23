import type {
  CanvasAssetDescriptor,
  CanvasAssetsAdapter,
  CanvasStorageAdapter,
  CanvasStorageLoadOptions,
  CanvasStorageSaveOptions,
  KenFutCanvasHostAdapter,
  UploadAssetInput,
} from "@kenfut/canvas";
import type { CanvasContent, WsJobStatus } from "@kenfutwork/shared";
import { createEmptyCanvasDocument } from "@kenfutwork/shared";
import { fetchBrandKit } from "../../lib/brand-kit-api";
import { ensureParentOrder } from "../../lib/canvas-scene-state";
import {
  ApiApplicationError,
  deleteNodeAsset as deleteNodeAssetApi,
  fetchCanvas,
  fetchProject,
  generateTextDirect,
  getAssetUrl,
  listCanvasNodeAssets,
  saveCanvas,
  uploadCanvasNodeAsset,
} from "../../lib/server-api";
import {
  createKenFutModelsAndGenerationAdapters,
  type TrackedGenerationSubmission,
} from "./kenfut-canvas-generation";
import {
  createKenFutMediaProcessAdapter,
  encodeNodeAssetId,
  nodeAssetHttpUrl,
  parseNodeAssetRef,
} from "./kenfut-canvas-media-process";

export { encodeNodeAssetId };

export interface CreateKenFutCanvasHostAdapterOptions {
  canvasId: string;
  projectId: string;
  accessToken: string | null;
  getRevision: () => string;
  onRevisionChanged: (revision: string) => void;
  getDocument?: (() => CanvasContent) | undefined;
  brandKitId?: string | null | undefined;
  onJobStatus?: ((cb: (status: WsJobStatus) => void) => () => void) | undefined;
  activeAwaitedJobIds?: Set<string> | undefined;
  trackedSubmissions?: Map<string, TrackedGenerationSubmission> | undefined;
  sessionId?: string | undefined;
  rpcGrantId?: string | undefined;
  mediaProcessEnabled?: boolean | undefined;
  saveDocumentOverride?:
    | ((
        canvasId: string,
        doc: CanvasContent,
        options?: CanvasStorageSaveOptions,
      ) => Promise<void>)
    | undefined;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIBRARY_ASSETS_TTL_MS = 15_000;

const MEDIA_NODE_KIND_BY_TYPE: Record<string, "image" | "video" | "audio"> = {
  image: "image",
  "image-gen": "image",
  video: "video",
  "video-gen": "video",
  audio: "audio",
  "audio-gen": "audio",
};

const MEDIA_KIND_PREFIX: Record<"image" | "video" | "audio", string> = {
  image: "[图像]",
  video: "[视频]",
  audio: "[音频]",
};

function formatCanvasMediaAssetName(
  kind: "image" | "video" | "audio",
  rawLabel: string,
): string {
  const prefix = MEDIA_KIND_PREFIX[kind];
  const trimmed = rawLabel.trim();
  if (!trimmed) return prefix;
  return trimmed.startsWith(prefix) ? trimmed : `${prefix} ${trimmed}`;
}

export function normalizeCanvasDocument(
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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("操作已取消", "AbortError");
  }
}

function stripDataUrlPrefix(input: string): string {
  const comma = input.indexOf(",");
  return input.startsWith("data:") && comma >= 0
    ? input.slice(comma + 1)
    : input;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function encodeAssetBase64(
  data: UploadAssetInput["data"],
): Promise<string> {
  if (typeof data === "string") return stripDataUrlPrefix(data);
  if (data instanceof Uint8Array) return uint8ToBase64(data);
  return uint8ToBase64(new Uint8Array(await data.arrayBuffer()));
}

/** 构造绑定 KenFutWork 服务端与多模态任务的 KenFutCanvas 宿主适配器。 */
export function createKenFutCanvasHostAdapter(
  options: CreateKenFutCanvasHostAdapterOptions,
): KenFutCanvasHostAdapter {
  const assetUrlCache = new Map<string, string>();
  let libraryRemoteCache: {
    expiresAt: number;
    items: CanvasAssetDescriptor[];
  } | null = null;
  let libraryRemoteInflight: Promise<CanvasAssetDescriptor[]> | null = null;
  let libraryCacheVersion = 0;

  const invalidateLibraryAssetsCache = () => {
    libraryCacheVersion += 1;
    libraryRemoteCache = null;
    libraryRemoteInflight = null;
  };

  const loadGraphInternal = async (
    targetCanvasId: string,
    loadOptions?: CanvasStorageLoadOptions,
  ) => {
    throwIfAborted(loadOptions?.signal);
    try {
      const { canvas } = await fetchCanvas(
        options.accessToken,
        targetCanvasId,
        loadOptions?.signal ? { signal: loadOptions.signal } : undefined,
      );
      if (targetCanvasId === options.canvasId) {
        options.onRevisionChanged(canvas.revision);
      }
      return {
        document: normalizeCanvasDocument(canvas.content, targetCanvasId),
        revision: canvas.revision,
      };
    } catch (error) {
      if (
        error instanceof ApiApplicationError &&
        error.code === "canvas_not_found"
      ) {
        return null;
      }
      throw error;
    }
  };

  const saveGraphInternal = async (
    targetCanvasId: string,
    doc: CanvasContent,
    saveOptions?: CanvasStorageSaveOptions,
  ): Promise<{ revision?: string }> => {
    throwIfAborted(saveOptions?.signal);
    const normalized = normalizeCanvasDocument(doc, targetCanvasId);
    if (options.saveDocumentOverride) {
      await options.saveDocumentOverride(
        targetCanvasId,
        normalized,
        saveOptions,
      );
      return { revision: options.getRevision() };
    }
    const expectedRevision =
      saveOptions?.expectedRevision ?? options.getRevision();
    const result = await saveCanvas(
      options.accessToken,
      targetCanvasId,
      normalized,
      expectedRevision,
      saveOptions?.signal ? { signal: saveOptions.signal } : undefined,
    );
    if (targetCanvasId === options.canvasId) {
      options.onRevisionChanged(result.revision);
    }
    return { revision: result.revision };
  };

  const storage: CanvasStorageAdapter = {
    async loadDocument(targetCanvasId, loadOptions) {
      return (
        (await loadGraphInternal(targetCanvasId, loadOptions))?.document ?? null
      );
    },
    async saveDocument(targetCanvasId, doc, saveOptions) {
      await saveGraphInternal(targetCanvasId, doc, saveOptions);
    },
    loadGraph: loadGraphInternal,
    saveGraph: saveGraphInternal,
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
      const assetId = encodeNodeAssetId(
        asset.nodeId,
        asset.assetName,
        targetCanvasId,
        options.canvasId,
      );
      assetUrlCache.set(assetId, asset.url);
      invalidateLibraryAssetsCache();
      return {
        assetId,
        url: asset.url,
        mimeType: asset.mimeType,
        name: asset.assetName,
        sizeBytes: asset.sizeBytes,
      };
    },

    async resolveAssetUrl(assetId: string): Promise<string> {
      const cached = assetUrlCache.get(assetId);
      if (cached) return cached;
      if (
        assetId.startsWith("/api/") ||
        assetId.startsWith("http://") ||
        assetId.startsWith("https://") ||
        assetId.startsWith("data:") ||
        assetId.startsWith("blob:")
      ) {
        return assetId;
      }
      const parsed = parseNodeAssetRef(assetId, options.canvasId);
      if (parsed) {
        const url = nodeAssetHttpUrl(
          parsed.canvasId,
          parsed.nodeId,
          parsed.assetName,
        );
        assetUrlCache.set(assetId, url);
        return url;
      }
      for (const node of options.getDocument?.().nodes ?? []) {
        for (const item of Object.values(node.data.outputs ?? {})) {
          if (item.assetId === assetId && item.url) {
            assetUrlCache.set(assetId, item.url);
            return item.url;
          }
        }
      }
      if (UUID_PATTERN.test(assetId)) {
        const signed = await getAssetUrl(options.accessToken, assetId);
        assetUrlCache.set(assetId, signed.url);
        return signed.url;
      }
      throw new Error(`无法解析画布节点资产引用: ${assetId}`);
    },

    async listNodeAssets(
      targetCanvasId: string,
      nodeId: string,
    ): Promise<CanvasAssetDescriptor[]> {
      const resolvedCanvasId = targetCanvasId || options.canvasId;
      const res = await listCanvasNodeAssets(
        options.accessToken,
        resolvedCanvasId,
        nodeId,
      );
      return res.assets.map((item) => {
        const assetId = encodeNodeAssetId(
          item.nodeId,
          item.assetName,
          resolvedCanvasId,
          options.canvasId,
        );
        assetUrlCache.set(assetId, item.url);
        return {
          assetId,
          url: item.url,
          mimeType: item.mimeType,
          name: item.assetName,
          sizeBytes: item.sizeBytes,
        };
      });
    },

    async deleteNodeAsset(
      targetCanvasId: string,
      nodeId: string,
      assetName: string,
    ): Promise<void> {
      const resolvedCanvasId = targetCanvasId || options.canvasId;
      await deleteNodeAssetApi(
        options.accessToken,
        resolvedCanvasId,
        nodeId,
        assetName,
      );
      assetUrlCache.delete(
        encodeNodeAssetId(
          nodeId,
          assetName,
          resolvedCanvasId,
          options.canvasId,
        ),
      );
      assetUrlCache.delete(encodeNodeAssetId(nodeId, assetName));
      invalidateLibraryAssetsCache();
    },

    async deleteAsset(assetId: string): Promise<void> {
      const parsed = parseNodeAssetRef(assetId, options.canvasId);
      if (!parsed) {
        throw new Error(`无效的画布节点资产标识: ${assetId}`);
      }
      await assets.deleteNodeAsset?.(
        parsed.canvasId,
        parsed.nodeId,
        parsed.assetName,
      );
    },

    async listLibraryAssets(): Promise<CanvasAssetDescriptor[]> {
      const loadRemoteLibraryAssets = async (): Promise<
        CanvasAssetDescriptor[]
      > => {
        const now = Date.now();
        if (libraryRemoteCache && libraryRemoteCache.expiresAt > now) {
          return libraryRemoteCache.items;
        }
        if (libraryRemoteInflight) {
          return libraryRemoteInflight;
        }
        const versionAtStart = libraryCacheVersion;
        const load = (async (): Promise<CanvasAssetDescriptor[]> => {
          const remote: CanvasAssetDescriptor[] = [];
          const kitId =
            options.brandKitId ??
            (options.projectId
              ? await fetchProject(options.accessToken, options.projectId)
                  .then((res) => res.project.brand_kit_id)
                  .catch(() => null)
              : null);
          if (kitId) {
            const kit = await fetchBrandKit(options.accessToken, kitId).catch(
              () => null,
            );
            for (const item of kit?.assets ?? []) {
              if (!item.file_url) continue;
              remote.push({
                assetId: `brand-kit:${item.id}`,
                url: item.file_url,
                mimeType:
                  typeof item.metadata?.mimeType === "string"
                    ? item.metadata.mimeType
                    : "image/png",
                name: item.display_name,
                label: item.display_name,
                kind: "image",
              });
            }
          }
          const [mediaInputs, libraryUploads] = await Promise.all([
            assets
              .listNodeAssets?.(options.canvasId, "_media-input")
              .catch(() => []),
            assets
              .listNodeAssets?.(options.canvasId, "_library")
              .catch(() => []),
          ]);
          for (const item of [
            ...(mediaInputs ?? []),
            ...(libraryUploads ?? []),
          ]) {
            remote.push(item);
          }
          // 若请求期间发生上传或删除导致版本变更，丢弃陈旧写入避免覆盖失效态。
          if (versionAtStart === libraryCacheVersion) {
            libraryRemoteCache = {
              expiresAt: Date.now() + LIBRARY_ASSETS_TTL_MS,
              items: remote,
            };
          }
          return remote;
        })();

        libraryRemoteInflight = load;
        try {
          return await load;
        } finally {
          if (libraryRemoteInflight === load) {
            libraryRemoteInflight = null;
          }
        }
      };

      const collected = new Map<string, CanvasAssetDescriptor>();
      const pushUnique = (item: CanvasAssetDescriptor) => {
        if (item.url && !collected.has(item.url)) collected.set(item.url, item);
      };
      const remoteItems = await loadRemoteLibraryAssets();
      for (const item of remoteItems) {
        pushUnique(item);
      }
      for (const node of options.getDocument?.().nodes ?? []) {
        const nodeFallbackKind = MEDIA_NODE_KIND_BY_TYPE[node.type];
        const nodeLabel =
          typeof node.data.label === "string" && node.data.label.trim()
            ? node.data.label.trim()
            : node.id;
        for (const item of Object.values(node.data.outputs ?? {})) {
          if (!item.url || item.url.startsWith("data:")) continue;
          const kind =
            item.kind === "image" ||
            item.kind === "video" ||
            item.kind === "audio"
              ? item.kind
              : nodeFallbackKind;
          if (!kind) continue;
          const displayName = formatCanvasMediaAssetName(
            kind,
            item.label?.trim() || nodeLabel,
          );
          pushUnique({
            assetId: `canvas-node:${item.assetId ?? item.id}`,
            url: item.url,
            mimeType:
              item.mimeType ??
              (kind === "video"
                ? "video/mp4"
                : kind === "audio"
                  ? "audio/mpeg"
                  : "image/png"),
            name: displayName,
            label: displayName,
            kind,
          });
        }
      }
      return Array.from(collected.values());
    },
  };

  const { models, generation } = createKenFutModelsAndGenerationAdapters({
    canvasId: options.canvasId,
    projectId: options.projectId,
    accessToken: options.accessToken,
    sessionId: options.sessionId,
    rpcGrantId: options.rpcGrantId,
    onJobStatus: options.onJobStatus,
    activeAwaitedJobIds: options.activeAwaitedJobIds,
    trackedSubmissions: options.trackedSubmissions,
  });

  const mediaProcess =
    options.mediaProcessEnabled === false
      ? undefined
      : createKenFutMediaProcessAdapter({
          canvasId: options.canvasId,
          projectId: options.projectId,
          accessToken: options.accessToken,
          sessionId: options.sessionId,
          rpcGrantId: options.rpcGrantId,
          uploadAsset: assets.uploadAsset,
          cacheAssetUrl: (assetId, url) => {
            assetUrlCache.set(assetId, url);
          },
        });

  const aiText: NonNullable<KenFutCanvasHostAdapter["aiText"]> = {
    complete: async ({ prompt, systemPrompt, modelId, signal }) =>
      generateTextDirect(options.accessToken, {
        prompt,
        ...(systemPrompt !== undefined ? { systemPrompt } : {}),
        ...(modelId !== undefined ? { modelId } : {}),
        ...(signal !== undefined ? { signal } : {}),
      }),
  };

  return {
    storage,
    assets,
    models,
    generation,
    aiText,
    ...(mediaProcess ? { mediaProcess } : {}),
  };
}
