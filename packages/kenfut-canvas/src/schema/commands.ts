import { z } from "zod";
import {
  canvasEdgeSchema,
  canvasNodeSchema,
  canvasPositionSchema,
  canvasSizeSchema,
  canvasStyleLockSchema,
  nodeHistoryEntrySchema,
  nodeOutputItemSchema,
  nodeStatusSchema,
} from "./document.js";

export const nodeToolDescriptorSchema = z.object({
  nodeType: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  parameters: z.record(z.string(), z.unknown()).default({
    type: "object",
    properties: {},
  }),
  mutatesOutputs: z.boolean().optional(),
});
export type NodeToolDescriptor = z.infer<typeof nodeToolDescriptorSchema>;

export const addNodeCommandSchema = z.object({
  type: z.literal("addNode"),
  node: canvasNodeSchema,
});

export const updateNodePatchSchema = z.object({
  type: z.string().min(1).optional(),
  label: z.string().optional(),
  status: nodeStatusSchema.optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  expanded: z.boolean().optional(),
  error: z.string().nullable().optional(),
  parentId: z.string().min(1).nullable().optional(),
  extent: z.literal("parent").nullable().optional(),
  selected: z.boolean().optional(),
  hidden: z.boolean().optional(),
});

export const updateNodeCommandSchema = z.object({
  type: z.literal("updateNode"),
  nodeId: z.string().min(1),
  patch: updateNodePatchSchema,
});

export const moveNodesCommandSchema = z.object({
  type: z.literal("moveNodes"),
  updates: z.array(
    z.object({
      nodeId: z.string().min(1),
      position: canvasPositionSchema,
      parentId: z.string().min(1).nullable().optional(),
    }),
  ),
});

export const resizeNodeCommandSchema = z.object({
  type: z.literal("resizeNode"),
  nodeId: z.string().min(1),
  size: canvasSizeSchema,
});

export const deleteNodesCommandSchema = z.object({
  type: z.literal("deleteNodes"),
  nodeIds: z.array(z.string().min(1)),
});

export const connectEdgeCommandSchema = z.object({
  type: z.literal("connectEdge"),
  edge: canvasEdgeSchema,
});

export const disconnectEdgeCommandSchema = z.object({
  type: z.literal("disconnectEdge"),
  edgeId: z.string().min(1),
});

export const reorderIncomingEdgesCommandSchema = z.object({
  type: z.literal("reorderIncomingEdges"),
  targetNodeId: z.string().min(1),
  targetHandle: z.string().min(1).optional(),
  orderedEdgeIds: z.array(z.string().min(1)),
});

export const groupNodesCommandSchema = z.object({
  type: z.literal("groupNodes"),
  groupId: z.string().min(1),
  nodeIds: z.array(z.string().min(1)).min(1),
  label: z.string().optional(),
  padding: z.number().finite().nonnegative().optional(),
});

export const ungroupNodesCommandSchema = z.object({
  type: z.literal("ungroupNodes"),
  groupId: z.string().min(1),
});

export const arrangeNodesCommandSchema = z.object({
  type: z.literal("arrangeNodes"),
  positions: z.array(
    z.object({
      nodeId: z.string().min(1),
      position: canvasPositionSchema,
    }),
  ),
});

export const setNodeOutputCommandSchema = z.object({
  type: z.literal("setNodeOutput"),
  nodeId: z.string().min(1),
  outputs: z.record(z.string(), nodeOutputItemSchema),
  status: nodeStatusSchema.optional(),
  error: z.string().nullable().optional(),
  appendHistory: nodeHistoryEntrySchema.optional(),
});

export const selectNodeHistoryCommandSchema = z.object({
  type: z.literal("selectNodeHistory"),
  nodeId: z.string().min(1),
  historyId: z.string().min(1),
});

export const setStyleLockCommandSchema = z.object({
  type: z.literal("setStyleLock"),
  styleLock: canvasStyleLockSchema.nullable(),
});

export const canvasCommandSchema = z.discriminatedUnion("type", [
  addNodeCommandSchema,
  updateNodeCommandSchema,
  moveNodesCommandSchema,
  resizeNodeCommandSchema,
  deleteNodesCommandSchema,
  connectEdgeCommandSchema,
  disconnectEdgeCommandSchema,
  reorderIncomingEdgesCommandSchema,
  groupNodesCommandSchema,
  ungroupNodesCommandSchema,
  arrangeNodesCommandSchema,
  setNodeOutputCommandSchema,
  selectNodeHistoryCommandSchema,
  setStyleLockCommandSchema,
]);

export type CanvasCommand = z.infer<typeof canvasCommandSchema>;
export type UpdateNodePatch = z.infer<typeof updateNodePatchSchema>;
