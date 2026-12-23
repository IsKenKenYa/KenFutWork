import type {
  CanvasDocument,
  NodeOutputItem,
  PortDataType,
} from "../schema/index.js";

export type CanvasModality = "text" | "image" | "video" | "audio" | "3d";

export interface CanvasDocumentSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface CanvasStorageLoadOptions {
  signal?: AbortSignal;
}

export interface CanvasStorageSaveOptions {
  expectedRevision?: string;
  signal?: AbortSignal;
}

export interface CanvasStorageGraphResult {
  document: CanvasDocument;
  revision?: string;
}

export interface CanvasStorageAdapter {
  loadDocument(
    canvasId: string,
    options?: CanvasStorageLoadOptions,
  ): Promise<CanvasDocument | null>;
  saveDocument(
    canvasId: string,
    doc: CanvasDocument,
    options?: CanvasStorageSaveOptions,
  ): Promise<void>;
  listDocuments?(): Promise<CanvasDocumentSummary[]>;
  loadGraph?(
    canvasId: string,
    options?: CanvasStorageLoadOptions,
  ): Promise<CanvasStorageGraphResult | null>;
  saveGraph?(
    canvasId: string,
    doc: CanvasDocument,
    options?: CanvasStorageSaveOptions,
  ): Promise<{ revision?: string }>;
}

export interface CanvasAssetDescriptor {
  assetId: string;
  url: string;
  mimeType: string;
  name?: string;
  label?: string;
  kind?: PortDataType;
  width?: number;
  height?: number;
  durationMs?: number;
  sizeBytes?: number;
}

export interface UploadAssetInput {
  canvasId: string;
  nodeId: string;
  fileName: string;
  mimeType: string;
  data: Blob | Uint8Array | string;
}

export interface CanvasAssetsAdapter {
  uploadAsset(input: UploadAssetInput): Promise<CanvasAssetDescriptor>;
  resolveAssetUrl(assetId: string): Promise<string>;
  deleteAsset?(assetId: string): Promise<void>;
  listNodeAssets?(
    canvasId: string,
    nodeId: string,
  ): Promise<CanvasAssetDescriptor[]>;
  deleteNodeAsset?(
    canvasId: string,
    nodeId: string,
    assetName: string,
  ): Promise<void>;
  listLibraryAssets?(): Promise<CanvasAssetDescriptor[]>;
}

export interface CanvasModelDescriptor {
  id: string;
  name: string;
  provider: string;
  modalities: CanvasModality[];
  capabilities?: string[];
  paramsSchema?: Record<string, unknown>;
  mediaDriverId?: string;
  source?: "provider" | "driver";
}

export interface CanvasModelsAdapter {
  listModels(modality?: CanvasModality): Promise<CanvasModelDescriptor[]>;
  getModelSchema?(modelId: string): Promise<Record<string, unknown> | null>;
}

export interface GenerationReferenceInput {
  kind: PortDataType;
  order: number;
  url?: string;
  text?: string;
  assetId?: string;
}

export type CanvasMaskFormat = "canvas-strokes" | "openai-alpha";

export interface GenerationSubmitInput {
  canvasId: string;
  nodeId: string;
  modality: CanvasModality;
  modelId: string;
  prompt: string;
  params?: Record<string, unknown>;
  references?: GenerationReferenceInput[];
  maskUrl?: string;
  maskFormat?: CanvasMaskFormat;
  mediaDriverId?: string;
  driverParameters?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface GenerationJobStatus {
  jobId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress?: number;
  outputs?: Record<string, NodeOutputItem>;
  error?: string;
}

export interface CanvasGenerationAdapter {
  submitGeneration(input: GenerationSubmitInput): Promise<{ jobId: string }>;
  getGenerationStatus(jobId: string): Promise<GenerationJobStatus>;
  cancelGeneration?(jobId: string): Promise<void>;
  subscribeGeneration?(
    jobId: string,
    onEvent: (status: GenerationJobStatus) => void,
  ): () => void;
}

export interface CanvasAiTextAdapter {
  complete(input: {
    prompt: string;
    systemPrompt?: string;
    modelId?: string;
    images?: string[];
    signal?: AbortSignal;
  }): Promise<{ text: string }>;
}

export interface MediaProcessCapabilities {
  available: boolean;
  ffmpeg?: boolean;
  ffprobe?: boolean;
  operations?: string[];
}

export interface TrimAndConcatClipInput {
  sourceUrl: string;
  startSec?: number;
  endSec?: number;
  kind?: "video" | "image";
  durationSec?: number;
}

export interface CanvasMediaProcessAdapter {
  getCapabilities?(): Promise<MediaProcessCapabilities>;
  extractFrame?(input: {
    sourceUrl: string;
    timestampSec?: number;
    position?: "first" | "last" | "timestamp";
  }): Promise<CanvasAssetDescriptor>;
  detectScenes?(input: {
    sourceUrl: string;
    threshold?: number;
  }): Promise<
    Array<{ startSec: number; endSec: number; keyframeUrl?: string }>
  >;
  extractAudio?(input: { sourceUrl: string }): Promise<CanvasAssetDescriptor>;
  trimAndConcat?(input: {
    clips: TrimAndConcatClipInput[];
    audioClips?: TrimAndConcatClipInput[];
    aspectRatio?: "16:9" | "9:16" | "1:1";
    outputFileName?: string;
  }): Promise<CanvasAssetDescriptor>;
}

export interface KenFutCanvasHostAdapter {
  storage: CanvasStorageAdapter;
  assets: CanvasAssetsAdapter;
  models: CanvasModelsAdapter;
  generation: CanvasGenerationAdapter;
  aiText?: CanvasAiTextAdapter;
  mediaProcess?: CanvasMediaProcessAdapter;
}
