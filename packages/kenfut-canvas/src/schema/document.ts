import { z } from "zod";
import { portDataTypeSchema } from "./ports.js";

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

export const NODE_STATUSES = [
  "idle",
  "queued",
  "running",
  "succeeded",
  "failed",
  "stale",
] as const;

export const nodeStatusSchema = z.enum(NODE_STATUSES);
export type NodeStatus = z.infer<typeof nodeStatusSchema>;

export const nodeOutputItemSchema = z.object({
  id: z.string().min(1),
  kind: portDataTypeSchema,
  url: z.string().min(1).optional(),
  text: z.string().optional(),
  mimeType: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  label: z.string().optional(),
  data: z.unknown().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string().optional(),
});
export type NodeOutputItem = z.infer<typeof nodeOutputItemSchema>;

export const nodeHistoryEntrySchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  label: z.string().optional(),
  prompt: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  outputs: z.record(z.string(), nodeOutputItemSchema),
});
export type NodeHistoryEntry = z.infer<typeof nodeHistoryEntrySchema>;

export const canvasNodeDataSchema = z
  .object({
    label: z.string().optional(),
    status: nodeStatusSchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    inputs: z.record(z.string(), z.unknown()).optional(),
    outputs: z.record(z.string(), nodeOutputItemSchema).optional(),
    history: z.array(nodeHistoryEntrySchema).optional(),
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
  /** 用于入边 `@` 引用排序（例如 `{{ref 1}}`、`{{ref 2}}`）。 */
  order: z.number().int().nonnegative().default(0),
  dataType: portDataTypeSchema.optional(),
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

export function createEmptyCanvasDocument(options?: {
  id?: string;
  title?: string;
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
