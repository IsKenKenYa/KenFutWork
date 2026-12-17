import {
  type CanvasDocument,
  canvasDocumentSchema,
  type NodeOutputItem,
} from "../schema/index.js";
import type {
  CanvasAssetDescriptor,
  CanvasModelDescriptor,
  GenerationJobStatus,
  GenerationSubmitInput,
  KenFutCanvasHostAdapter,
} from "./types.js";

export interface DemoHostAdapterOptions {
  initialDocuments?: Record<string, CanvasDocument>;
  models?: CanvasModelDescriptor[];
  libraryAssets?: CanvasAssetDescriptor[];
}

interface StoredDemoAsset {
  canvasId: string;
  nodeId: string;
  descriptor: CanvasAssetDescriptor;
}

const DEFAULT_DEMO_MODELS: CanvasModelDescriptor[] = [
  {
    id: "demo-text-writer",
    name: "Demo Text Writer",
    provider: "demo",
    modalities: ["text"],
    capabilities: ["expand", "rewrite"],
    source: "provider",
  },
  {
    id: "demo-image-studio",
    name: "Demo Image Studio",
    provider: "demo",
    modalities: ["image"],
    capabilities: ["t2i", "i2i", "inpaint"],
    source: "provider",
    paramsSchema: {
      type: "object",
      properties: {
        aspectRatio: { type: "string", enum: ["1:1", "16:9", "9:16", "4:3"] },
        count: { type: "number", minimum: 1, maximum: 4 },
      },
    },
  },
  {
    id: "demo-video-motion",
    name: "Demo Video Motion",
    provider: "demo",
    modalities: ["video"],
    capabilities: ["t2v", "i2v"],
    source: "provider",
    paramsSchema: {
      type: "object",
      properties: {
        durationSec: { type: "number", enum: [5, 10] },
        aspectRatio: { type: "string", enum: ["16:9", "9:16", "1:1"] },
        withAudio: { type: "boolean" },
      },
    },
  },
  {
    id: "demo-audio-synth",
    name: "Demo Audio Synth",
    provider: "demo",
    modalities: ["audio"],
    capabilities: ["tts", "music"],
    source: "provider",
  },
  {
    id: "demo-3d-stage",
    name: "Demo 3D Stage",
    provider: "demo",
    modalities: ["3d"],
    capabilities: ["previs"],
    source: "provider",
  },
];

function createDemoSvgDataUrl(label: string, accent: string): string {
  const safeLabel = label.replace(/[<>&"']/g, "").slice(0, 48) || "Preview";
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="320" viewBox="0 0 512 320">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0%" stop-color="#141824"/><stop offset="100%" stop-color="${accent}"/>`,
    `</linearGradient></defs>`,
    `<rect width="512" height="320" rx="16" fill="url(#g)"/>`,
    `<text x="256" y="164" fill="#f8fafc" font-family="sans-serif" font-size="22" text-anchor="middle">${safeLabel}</text>`,
    `</svg>`,
  ].join("");
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildDemoOutputs(
  jobId: string,
  input: GenerationSubmitInput,
): Record<string, NodeOutputItem> {
  const now = new Date().toISOString();
  const promptPreview = input.prompt.trim() || input.modelId;

  if (input.modality === "text") {
    return {
      text: {
        id: `${jobId}-text`,
        kind: "text",
        text: `[Demo ${input.modelId}] ${promptPreview}`,
        createdAt: now,
      },
    };
  }
  if (input.modality === "image") {
    const rawCount =
      typeof input.params?.count === "number" ? input.params.count : 1;
    const count = Math.max(1, Math.min(4, Math.floor(rawCount)));
    const outputs: Record<string, NodeOutputItem> = {};
    for (let idx = 0; idx < count; idx += 1) {
      const key = idx === 0 ? "image" : `image_${idx}`;
      const suffix = count > 1 ? ` #${idx + 1}` : "";
      outputs[key] = {
        id: `${jobId}-image-${idx}`,
        kind: "image",
        url: createDemoSvgDataUrl(`${promptPreview}${suffix}`, "#2563eb"),
        mimeType: "image/svg+xml",
        label: `${promptPreview}${suffix}`,
        createdAt: now,
      };
    }
    return outputs;
  }
  if (input.modality === "video") {
    return {
      video: {
        id: `${jobId}-video`,
        kind: "video",
        url: `demo://video/${jobId}.mp4`,
        mimeType: "video/mp4",
        label: promptPreview,
        createdAt: now,
      },
    };
  }
  if (input.modality === "audio") {
    return {
      audio: {
        id: `${jobId}-audio`,
        kind: "audio",
        url: `demo://audio/${jobId}.wav`,
        mimeType: "audio/wav",
        label: promptPreview,
        createdAt: now,
      },
    };
  }
  return {
    scene3d: {
      id: `${jobId}-scene3d`,
      kind: "scene3d",
      url: `demo://scene3d/${jobId}.json`,
      mimeType: "application/json",
      label: promptPreview,
      createdAt: now,
    },
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("操作已取消");
  }
}

export function createDemoHostAdapter(
  options: DemoHostAdapterOptions = {},
): KenFutCanvasHostAdapter {
  const documents = new Map<string, CanvasDocument>();
  const documentRevisions = new Map<string, string>();
  const documentUpdatedAt = new Map<string, string>();
  const assets = new Map<string, StoredDemoAsset>();
  const libraryAssets = options.libraryAssets
    ? options.libraryAssets.map((item) => ({ ...item }))
    : [];
  const jobs = new Map<string, GenerationJobStatus>();
  const models = options.models
    ? [...options.models]
    : [...DEFAULT_DEMO_MODELS];
  let seq = 0;

  if (options.initialDocuments) {
    for (const [id, doc] of Object.entries(options.initialDocuments)) {
      const parsed = canvasDocumentSchema.parse(doc);
      documents.set(id, structuredClone(parsed));
      documentRevisions.set(id, "rev-1");
      documentUpdatedAt.set(id, new Date().toISOString());
    }
  }

  return {
    storage: {
      async loadDocument(canvasId, loadOptions) {
        throwIfAborted(loadOptions?.signal);
        const doc = documents.get(canvasId);
        return doc ? structuredClone(doc) : null;
      },
      async saveDocument(canvasId, doc, saveOptions) {
        throwIfAborted(saveOptions?.signal);
        const currentRev = documentRevisions.get(canvasId);
        if (
          saveOptions?.expectedRevision !== undefined &&
          currentRev !== undefined &&
          saveOptions.expectedRevision !== currentRev
        ) {
          throw new Error("文档版本冲突");
        }
        const parsed = canvasDocumentSchema.parse(doc);
        seq += 1;
        documents.set(canvasId, structuredClone(parsed));
        documentRevisions.set(canvasId, `rev-${seq}`);
        documentUpdatedAt.set(canvasId, new Date().toISOString());
      },
      async loadGraph(canvasId, loadOptions) {
        throwIfAborted(loadOptions?.signal);
        const doc = documents.get(canvasId);
        if (!doc) return null;
        const revision = documentRevisions.get(canvasId);
        return {
          document: structuredClone(doc),
          ...(revision ? { revision } : {}),
        };
      },
      async saveGraph(canvasId, doc, saveOptions) {
        throwIfAborted(saveOptions?.signal);
        const currentRev = documentRevisions.get(canvasId);
        if (
          saveOptions?.expectedRevision !== undefined &&
          currentRev !== undefined &&
          saveOptions.expectedRevision !== currentRev
        ) {
          throw new Error("文档版本冲突");
        }
        const parsed = canvasDocumentSchema.parse(doc);
        seq += 1;
        const nextRevision = `rev-${seq}`;
        documents.set(canvasId, structuredClone(parsed));
        documentRevisions.set(canvasId, nextRevision);
        documentUpdatedAt.set(canvasId, new Date().toISOString());
        return { revision: nextRevision };
      },
      async listDocuments() {
        return Array.from(documents.entries()).map(([id, doc]) => ({
          id,
          title: doc.title ?? id,
          updatedAt: documentUpdatedAt.get(id) ?? new Date().toISOString(),
        }));
      },
    },
    assets: {
      async uploadAsset(input) {
        seq += 1;
        const assetId = `demo-asset-${seq}`;
        const url =
          typeof input.data === "string" &&
          (input.data.startsWith("data:") ||
            input.data.startsWith("http://") ||
            input.data.startsWith("https://") ||
            input.data.startsWith("demo://"))
            ? input.data
            : `demo://assets/${encodeURIComponent(input.canvasId)}/${encodeURIComponent(input.nodeId)}/${assetId}-${encodeURIComponent(input.fileName)}`;
        const sizeBytes =
          typeof input.data === "string"
            ? input.data.length
            : input.data instanceof Uint8Array
              ? input.data.byteLength
              : input.data.size;
        const descriptor: CanvasAssetDescriptor = {
          assetId,
          url,
          mimeType: input.mimeType,
          name: input.fileName,
          sizeBytes,
        };
        assets.set(assetId, {
          canvasId: input.canvasId,
          nodeId: input.nodeId,
          descriptor,
        });
        return { ...descriptor };
      },
      async resolveAssetUrl(assetId) {
        const entry = assets.get(assetId);
        if (!entry) {
          throw new Error(`Demo asset not found: ${assetId}`);
        }
        return entry.descriptor.url;
      },
      async deleteAsset(assetId) {
        assets.delete(assetId);
      },
      async listNodeAssets(canvasId, nodeId) {
        const matched: CanvasAssetDescriptor[] = [];
        for (const entry of assets.values()) {
          if (entry.canvasId === canvasId && entry.nodeId === nodeId) {
            matched.push({ ...entry.descriptor });
          }
        }
        return matched;
      },
      async deleteNodeAsset(canvasId, nodeId, assetName) {
        for (const [assetId, entry] of assets.entries()) {
          if (
            entry.canvasId === canvasId &&
            entry.nodeId === nodeId &&
            (entry.descriptor.name === assetName ||
              entry.descriptor.assetId === assetName)
          ) {
            assets.delete(assetId);
          }
        }
      },
      async listLibraryAssets() {
        return libraryAssets.map((item) => ({ ...item }));
      },
    },
    models: {
      async listModels(modality) {
        if (!modality) {
          return models.map((item) => ({ ...item }));
        }
        return models
          .filter((item) => item.modalities.includes(modality))
          .map((item) => ({ ...item }));
      },
      async getModelSchema(modelId) {
        const model = models.find((item) => item.id === modelId);
        return model?.paramsSchema ? structuredClone(model.paramsSchema) : null;
      },
    },
    generation: {
      async submitGeneration(input) {
        seq += 1;
        const jobId = `demo-job-${seq}`;
        const outputs = buildDemoOutputs(jobId, input);
        jobs.set(jobId, {
          jobId,
          status: "succeeded",
          progress: 100,
          outputs,
        });
        return { jobId };
      },
      async getGenerationStatus(jobId) {
        const job = jobs.get(jobId);
        if (!job) {
          throw new Error(`Demo generation job not found: ${jobId}`);
        }
        return structuredClone(job);
      },
      async cancelGeneration(jobId) {
        const job = jobs.get(jobId);
        if (job && (job.status === "queued" || job.status === "running")) {
          jobs.set(jobId, { ...job, status: "cancelled" });
        }
      },
    },
    aiText: {
      async complete(input) {
        const prompt = input.prompt.trim();
        const imageSuffix =
          input.images && input.images.length > 0
            ? ` (${input.images.length} images)`
            : "";
        return {
          text: prompt
            ? `Refined prompt: ${prompt}${imageSuffix}`
            : `Refined prompt${imageSuffix}`,
        };
      },
    },
    mediaProcess: {
      async getCapabilities() {
        return {
          available: true,
          ffmpeg: true,
          ffprobe: true,
          operations: [
            "extractFrame",
            "detectScenes",
            "extractAudio",
            "trimAndConcat",
          ],
        };
      },
      async extractFrame(input) {
        seq += 1;
        const assetId = `demo-frame-${seq}`;
        const descriptor: CanvasAssetDescriptor = {
          assetId,
          url: createDemoSvgDataUrl(
            `Frame ${input.position ?? "first"}`,
            "#0f766e",
          ),
          mimeType: "image/svg+xml",
          name: `${assetId}.svg`,
        };
        assets.set(assetId, {
          canvasId: "demo",
          nodeId: "media",
          descriptor,
        });
        return descriptor;
      },
      async detectScenes(input) {
        return [
          {
            startSec: 0,
            endSec: 4,
            keyframeUrl: createDemoSvgDataUrl(
              `Scene 1 (${input.sourceUrl})`,
              "#7c3aed",
            ),
          },
          {
            startSec: 4,
            endSec: 8,
            keyframeUrl: createDemoSvgDataUrl(
              `Scene 2 (${input.sourceUrl})`,
              "#db2777",
            ),
          },
        ];
      },
      async extractAudio(input) {
        seq += 1;
        const assetId = `demo-audio-${seq}`;
        const descriptor: CanvasAssetDescriptor = {
          assetId,
          url: `demo://audio/${assetId}.wav?src=${encodeURIComponent(input.sourceUrl)}`,
          mimeType: "audio/wav",
          name: `${assetId}.wav`,
        };
        assets.set(assetId, {
          canvasId: "demo",
          nodeId: "media",
          descriptor,
        });
        return descriptor;
      },
      async trimAndConcat(input) {
        seq += 1;
        const assetId = `demo-concat-${seq}`;
        const fileName = input.outputFileName ?? `${assetId}.mp4`;
        const descriptor: CanvasAssetDescriptor = {
          assetId,
          url: `demo://video/${fileName}?clips=${input.clips.length}`,
          mimeType: "video/mp4",
          name: fileName,
        };
        assets.set(assetId, {
          canvasId: "demo",
          nodeId: "media",
          descriptor,
        });
        return descriptor;
      },
    },
  };
}
