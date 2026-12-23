import { z } from "zod";

export const CANVAS_PORT_DATA_TYPES = [
  "text",
  "image",
  "video",
  "audio",
  "scene3d",
  "file",
  "any",
] as const;

export const canvasPortDataTypeSchema = z.enum(CANVAS_PORT_DATA_TYPES);
export type CanvasPortDataType = z.infer<typeof canvasPortDataTypeSchema>;

export const canvasPositionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type CanvasPosition = z.infer<typeof canvasPositionSchema>;

export const canvasSizeSchema = z.object({
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});
export type CanvasSize = z.infer<typeof canvasSizeSchema>;

export const canvasViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().finite().positive(),
});
export type CanvasViewport = z.infer<typeof canvasViewportSchema>;

export const CANVAS_NODE_STATUSES = [
  "idle",
  "queued",
  "running",
  "succeeded",
  "failed",
  "stale",
] as const;

export const canvasNodeStatusSchema = z.enum(CANVAS_NODE_STATUSES);
export type CanvasNodeStatus = z.infer<typeof canvasNodeStatusSchema>;

export const canvasNodeOutputItemSchema = z.object({
  id: z.string().min(1),
  kind: canvasPortDataTypeSchema,
  url: z.string().min(1).optional(),
  text: z.string().optional(),
  mimeType: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  label: z.string().optional(),
  data: z.unknown().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string().optional(),
});
export type CanvasNodeOutputItem = z.infer<typeof canvasNodeOutputItemSchema>;

export const canvasNodeHistoryEntrySchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  label: z.string().optional(),
  prompt: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  outputs: z.record(z.string(), canvasNodeOutputItemSchema),
});
export type CanvasNodeHistoryEntry = z.infer<
  typeof canvasNodeHistoryEntrySchema
>;

export const canvasNodeDataSchema = z
  .object({
    label: z.string().optional(),
    status: canvasNodeStatusSchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    inputs: z.record(z.string(), z.unknown()).optional(),
    outputs: z.record(z.string(), canvasNodeOutputItemSchema).optional(),
    history: z.array(canvasNodeHistoryEntrySchema).optional(),
    activeHistoryId: z.string().min(1).optional(),
    expanded: z.boolean().optional(),
    error: z.string().optional(),
  })
  .catchall(z.unknown());
export type CanvasNodeData = z.infer<typeof canvasNodeDataSchema>;

export const canvasNodeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  position: canvasPositionSchema,
  size: canvasSizeSchema.optional(),
  parentId: z.string().min(1).optional(),
  extent: z.literal("parent").optional(),
  zIndex: z.number().finite().optional(),
  selected: z.boolean().optional(),
  hidden: z.boolean().optional(),
  data: canvasNodeDataSchema.default({}),
});
export type CanvasNode = z.infer<typeof canvasNodeSchema>;

export const canvasEdgeKindSchema = z.enum(["data", "visual"]);
export type CanvasEdgeKind = z.infer<typeof canvasEdgeKindSchema>;

export const canvasEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  sourceHandle: z.string().min(1),
  target: z.string().min(1),
  targetHandle: z.string().min(1),
  /** 入边 `@` 引用排序索引（`{{ref 1}}`、`{{ref 2}}`）。 */
  order: z.number().int().nonnegative().default(0),
  dataType: canvasPortDataTypeSchema.optional(),
  kind: canvasEdgeKindSchema.default("data"),
  label: z.string().optional(),
  animated: z.boolean().optional(),
});
export type CanvasEdge = z.infer<typeof canvasEdgeSchema>;

export const canvasStyleLockAspectRatioSchema = z.enum([
  "16:9",
  "9:16",
  "1:1",
  "4:3",
  "3:4",
]);
export type CanvasStyleLockAspectRatio = z.infer<
  typeof canvasStyleLockAspectRatioSchema
>;

/** 画布级全局画风锁定配置。 */
export const canvasStyleLockSchema = z.object({
  stylePrompt: z.string().min(1).max(2000),
  negativePrompt: z.string().max(1000).optional(),
  aspectRatio: canvasStyleLockAspectRatioSchema.optional(),
  referenceNodeId: z.string().min(1).optional(),
  presetName: z.string().max(64).optional(),
});
export type CanvasStyleLock = z.infer<typeof canvasStyleLockSchema>;

/** KenFutCanvas 统一画布文档契约（零前端渲染库依赖）。 */
export const canvasDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1).optional(),
  title: z.string().optional(),
  viewport: canvasViewportSchema,
  nodes: z.array(canvasNodeSchema),
  edges: z.array(canvasEdgeSchema),
  styleLock: canvasStyleLockSchema.optional(),
});
export type CanvasDocument = z.infer<typeof canvasDocumentSchema>;

export const canvasContentSchema = canvasDocumentSchema;
export type CanvasContent = CanvasDocument;

export function createEmptyCanvasDocument(options?: {
  id?: string | undefined;
  title?: string | undefined;
}): CanvasDocument {
  return {
    schemaVersion: 1,
    ...(options?.id !== undefined ? { id: options.id } : {}),
    ...(options?.title !== undefined ? { title: options.title } : {}),
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
}

/** 节点级独立资产元数据（落在 `.kenfutwork/canvases/<canvasId>.assets/<nodeId>/`）。 */
export const canvasNodeAssetSummarySchema = z.object({
  assetName: z.string().min(1),
  nodeId: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  url: z.string().min(1),
  historyId: z.string().min(1).optional(),
});
export type CanvasNodeAssetSummary = z.infer<
  typeof canvasNodeAssetSummarySchema
>;

export const canvasNodeAssetListResponseSchema = z.object({
  canvasId: z.string().min(1),
  nodeId: z.string().min(1),
  assets: z.array(canvasNodeAssetSummarySchema),
});
export type CanvasNodeAssetListResponse = z.infer<
  typeof canvasNodeAssetListResponseSchema
>;

export const canvasNodeAssetUploadRequestSchema = z.object({
  mimeType: z.string().trim().min(1),
  contentBase64: z.string().min(1),
  filename: z.string().trim().min(1).max(200).optional(),
  historyId: z.string().trim().min(1).max(128).optional(),
});
export type CanvasNodeAssetUploadRequest = z.infer<
  typeof canvasNodeAssetUploadRequestSchema
>;

export const canvasNodeAssetUploadResponseSchema = z.object({
  asset: canvasNodeAssetSummarySchema,
});
export type CanvasNodeAssetUploadResponse = z.infer<
  typeof canvasNodeAssetUploadResponseSchema
>;

export const canvasStorageDriverSchema = z.enum([
  "local-folder",
  "cloud-object",
]);
export type CanvasStorageDriver = z.infer<typeof canvasStorageDriverSchema>;

export const canvasNodeAssetDeleteResponseSchema = z.object({
  ok: z.literal(true),
  assetName: z.string().min(1),
});
export type CanvasNodeAssetDeleteResponse = z.infer<
  typeof canvasNodeAssetDeleteResponseSchema
>;
