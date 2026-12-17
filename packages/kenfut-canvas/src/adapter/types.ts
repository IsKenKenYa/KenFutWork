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

export interface CanvasStorageAdapter {
  loadDocument(canvasId: string): Promise<CanvasDocument | null>;
  saveDocument(canvasId: string, doc: CanvasDocument): Promise<void>;
  listDocuments?(): Promise<CanvasDocumentSummary[]>;
}

export interface CanvasAssetDescriptor {
  assetId: string;
  url: string;
  mimeType: string;
  name?: string;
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
}

export interface CanvasModelDescriptor {
  id: string;
  name: string;
  provider: string;
  modalities: CanvasModality[];
  capabilities?: string[];
  paramsSchema?: Record<string, unknown>;
}

export interface CanvasModelsAdapter {
  listModels(modality?: CanvasModality): Promise<CanvasModelDescriptor[]>;
}

export interface GenerationReferenceInput {
  kind: PortDataType;
  order: number;
  url?: string;
  text?: string;
  assetId?: string;
}

export interface GenerationSubmitInput {
  canvasId: string;
  nodeId: string;
  modality: CanvasModality;
  modelId: string;
  prompt: string;
  params?: Record<string, unknown>;
  references?: GenerationReferenceInput[];
  maskUrl?: string;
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
    signal?: AbortSignal;
  }): Promise<{ text: string }>;
}

export interface CanvasMediaProcessAdapter {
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
}

export interface KenFutCanvasHostAdapter {
  storage: CanvasStorageAdapter;
  assets: CanvasAssetsAdapter;
  models: CanvasModelsAdapter;
  generation: CanvasGenerationAdapter;
  aiText?: CanvasAiTextAdapter;
  mediaProcess?: CanvasMediaProcessAdapter;
}
