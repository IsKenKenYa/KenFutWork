import {
  type CanvasContent,
  type CanvasEdge,
  type CanvasNode,
  canvasContentSchema,
  canvasEdgeKindSchema,
  canvasNodeStatusSchema,
  canvasPortDataTypeSchema,
  canvasStyleLockSchema,
} from "@kenfutwork/shared";
import { z } from "zod";
import type { ToolDefinition } from "../../../kernel/types.js";
import type { ConnectionManager } from "../../../ws/connection-manager.js";
import type { LocalInstanceService } from "../../local-instance/types.js";
import { resolveCanvasActor } from "../canvas-actor.js";
import type { CanvasService } from "../canvas-service.js";
import type { CanvasDocumentAccess } from "../document-access.js";
import { canvasElementVersion } from "../goal-evidence.js";
import type { CanvasRpcGrantRegistry } from "../rpc-grant.js";
import {
  compareIncomingEdges,
  computeTopologicalNodePositions,
  defaultSizeForNodeType,
  findNode,
  generateId,
  getAbsoluteNodePosition,
  getNodeBounds,
  type HandlerResult,
  shortNodeLabel,
} from "./canvas-element-helpers.js";
import {
  getDefaultTriggerTool,
  resolveAndValidateConnection,
} from "./canvas-node-ports.js";

export { measureTextWidth } from "./canvas-element-helpers.js";

const GROUP_PADDING = 40;
const DEFAULT_GROUP_GAP = 24;
const DEFAULT_TRIGGER_RPC_TIMEOUT_MS = 30_000;

const operationSchema = z.object({
  action: z
    .enum([
      "add_node",
      "update_node",
      "move",
      "resize",
      "delete",
      "connect",
      "disconnect",
      "reorder_refs",
      "group",
      "ungroup",
      "align",
      "distribute",
      "auto_layout",
      "trigger_node",
      "set_style_lock",
    ])
    .describe("The KenFutCanvas graph operation to perform"),

  ref_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Temporary reference ID assigned on add_node/group so later operations in the same batch can reference the created node",
    ),
  node_id: z
    .string()
    .optional()
    .describe("Target node ID (or alias element_id)"),
  element_id: z.string().optional().describe("Alias of node_id"),
  node_type: z
    .string()
    .optional()
    .describe(
      "Node type for add_node (e.g. group, text, image, video, audio, image-gen, video-gen, audio-gen, frame-analysis, motion, annotation, previs3d)",
    ),
  parent_id: z.string().optional().describe("Optional parent group node ID"),

  x: z.number().optional().describe("X position"),
  y: z.number().optional().describe("Y position"),
  width: z.number().positive().optional().describe("Node width"),
  height: z.number().positive().optional().describe("Node height"),

  label: z.string().optional().describe("Node display label/title"),
  prompt: z
    .string()
    .optional()
    .describe("Prompt text written to data.params.prompt"),
  text: z
    .string()
    .optional()
    .describe("Text content written to data.params.text"),
  status: canvasNodeStatusSchema.optional().describe("Node status"),
  active_history_id: z
    .string()
    .optional()
    .describe("Switch active history version ID on the node"),
  expanded: z.boolean().optional().describe("Dual-state card expanded flag"),
  params: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Additional node parameters merged into data.params"),
  data: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Additional node data fields merged into node.data"),

  edge_id: z.string().optional().describe("Edge ID for disconnect"),
  edge_ids: z
    .array(z.string())
    .optional()
    .describe("Ordered incoming edge IDs for reorder_refs"),
  target_id: z.string().optional().describe("Target node ID for reorder_refs"),
  group_id: z
    .string()
    .optional()
    .describe("Group node ID for scoped auto_layout"),
  source: z
    .string()
    .optional()
    .describe("Source node ID for connect/disconnect"),
  source_handle: z.string().optional().describe("Source port handle ID"),
  target: z
    .string()
    .optional()
    .describe("Target node ID for connect/disconnect"),
  target_handle: z.string().optional().describe("Target port handle ID"),
  order: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Reference order on target input (for {{ref N}})"),
  kind: canvasEdgeKindSchema.optional().describe("Edge kind: data or visual"),
  data_type: canvasPortDataTypeSchema
    .optional()
    .describe("Optional port data type annotation"),

  node_ids: z
    .array(z.string())
    .optional()
    .describe("List of node IDs for group, align, distribute, or auto_layout"),
  alignment: z
    .enum(["left", "right", "center", "top", "bottom", "middle"])
    .optional()
    .describe("Alignment direction (align)"),
  direction: z
    .enum(["horizontal", "vertical"])
    .optional()
    .describe("Distribution direction (distribute)"),
  style_lock: canvasStyleLockSchema
    .nullable()
    .optional()
    .describe(
      "Global canvas style lock configuration to persist, or null to clear (for set_style_lock)",
    ),
});

const manipulateCanvasSchema = z.object({
  canvas_id: z
    .uuid({ error: "画布引用无效，请从项目画布列表重新选择。" })
    .optional()
    .describe(
      "Canvas document ID in the current project; defaults to the input canvas.",
    ),
  operations: z
    .array(operationSchema)
    .min(1)
    .describe("List of KenFutCanvas graph operations to apply atomically"),
});

type Operation = z.infer<typeof operationSchema>;

function targetNodeId(op: Operation): string | undefined {
  return op.node_id ?? op.element_id;
}

function resolveNodeId(
  id: string | undefined,
  refMap: ReadonlyMap<string, string>,
): string | undefined {
  if (id === undefined) return undefined;
  return refMap.get(id) ?? id;
}

/** 将同批操作中的临时 `ref_id` 替换为真实节点 ID。 */
function resolveOperationRefs(
  op: Operation,
  refMap: ReadonlyMap<string, string>,
): Operation {
  if (refMap.size === 0) return op;
  const resolved: Operation = { ...op };
  if (op.node_id !== undefined) {
    resolved.node_id = resolveNodeId(op.node_id, refMap);
  }
  if (op.element_id !== undefined) {
    resolved.element_id = resolveNodeId(op.element_id, refMap);
  }
  if (op.parent_id !== undefined) {
    resolved.parent_id = resolveNodeId(op.parent_id, refMap);
  }
  if (op.group_id !== undefined) {
    resolved.group_id = resolveNodeId(op.group_id, refMap);
  }
  if (op.source !== undefined) {
    resolved.source = resolveNodeId(op.source, refMap);
  }
  if (op.target !== undefined) {
    resolved.target = resolveNodeId(op.target, refMap);
  }
  if (op.target_id !== undefined) {
    resolved.target_id = resolveNodeId(op.target_id, refMap);
  }
  if (op.node_ids !== undefined) {
    resolved.node_ids = op.node_ids.map((id) => refMap.get(id) ?? id);
  }
  return resolved;
}

function applyAddNode(nodes: CanvasNode[], op: Operation): HandlerResult {
  const type = op.node_type ?? "text";
  const id = targetNodeId(op) ?? generateId();
  if (nodes.some((n) => n.id === id)) {
    return { description: `[skip] node ${id} already exists` };
  }
  const defaultSize = defaultSizeForNodeType(type);
  const size = {
    width: op.width ?? defaultSize.width,
    height: op.height ?? defaultSize.height,
  };
  const params: Record<string, unknown> = {
    ...(op.params ?? {}),
    ...(op.prompt !== undefined ? { prompt: op.prompt } : {}),
    ...(op.text !== undefined ? { text: op.text } : {}),
  };
  const node: CanvasNode = {
    id,
    type,
    position: { x: op.x ?? 0, y: op.y ?? 0 },
    size,
    ...(op.parent_id
      ? { parentId: op.parent_id, extent: "parent" as const }
      : {}),
    data: {
      ...(op.data ?? {}),
      ...(op.label !== undefined ? { label: op.label } : {}),
      status: op.status ?? "idle",
      ...(op.expanded !== undefined ? { expanded: op.expanded } : {}),
      ...(Object.keys(params).length > 0 ? { params } : {}),
    },
  };
  nodes.push(node);
  return {
    description: `added ${shortNodeLabel(node)} at (${node.position.x}, ${node.position.y})`,
    createdId: id,
  };
}

function applyUpdateNode(nodes: CanvasNode[], op: Operation): HandlerResult {
  const id = targetNodeId(op);
  const node = findNode(nodes, id);
  if (!node) return { description: `[skip] node ${id} not found` };

  const currentParams = (node.data.params ?? {}) as Record<string, unknown>;
  const nextParams = {
    ...currentParams,
    ...(op.params ?? {}),
    ...(op.prompt !== undefined ? { prompt: op.prompt } : {}),
    ...(op.text !== undefined ? { text: op.text } : {}),
  };

  node.data = {
    ...node.data,
    ...(op.data ?? {}),
    ...(op.label !== undefined ? { label: op.label } : {}),
    ...(op.status !== undefined ? { status: op.status } : {}),
    ...(op.expanded !== undefined ? { expanded: op.expanded } : {}),
    ...(op.active_history_id !== undefined
      ? { activeHistoryId: op.active_history_id }
      : {}),
    ...(Object.keys(nextParams).length > 0 ? { params: nextParams } : {}),
  };

  if (op.active_history_id !== undefined && Array.isArray(node.data.history)) {
    const entry = node.data.history.find((h) => h.id === op.active_history_id);
    if (entry) {
      node.data.outputs = structuredClone(entry.outputs);
    }
  }

  return { description: `updated ${shortNodeLabel(node)}` };
}

function applyMove(nodes: CanvasNode[], op: Operation): HandlerResult {
  const id = targetNodeId(op);
  const node = findNode(nodes, id);
  if (!node) return { description: `[skip] node ${id} not found` };
  node.position = {
    x: op.x ?? node.position.x,
    y: op.y ?? node.position.y,
  };
  return {
    description: `moved ${shortNodeLabel(node)} to (${node.position.x}, ${node.position.y})`,
  };
}

function applyResize(nodes: CanvasNode[], op: Operation): HandlerResult {
  const id = targetNodeId(op);
  const node = findNode(nodes, id);
  if (!node) return { description: `[skip] node ${id} not found` };
  const current = getNodeBounds(node);
  node.size = {
    width: op.width ?? current.width,
    height: op.height ?? current.height,
  };
  return {
    description: `resized ${shortNodeLabel(node)} to ${node.size.width}x${node.size.height}`,
  };
}

function applyDelete(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  op: Operation,
): HandlerResult {
  const id = targetNodeId(op);
  const index = nodes.findIndex((node) => node.id === id && !node.hidden);
  if (index === -1) return { description: `[skip] node ${id} not found` };
  const target = nodes[index];
  if (!target) return { description: `[skip] node ${id} not found` };

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  nodes.splice(index, 1);

  for (const child of nodes) {
    if (child.parentId === target.id) {
      const abs = getAbsoluteNodePosition(child, nodeMap);
      child.position = abs;
      delete child.parentId;
      delete child.extent;
    }
  }

  for (let i = edges.length - 1; i >= 0; i -= 1) {
    const edge = edges[i];
    if (edge && (edge.source === target.id || edge.target === target.id)) {
      edges.splice(i, 1);
    }
  }

  return { description: `deleted ${shortNodeLabel(target)}` };
}

function applyConnect(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  op: Operation,
): HandlerResult {
  if (!op.source || !op.target) {
    return { description: "[skip] connect requires source and target" };
  }
  const sourceNode = findNode(nodes, op.source);
  const targetNode = findNode(nodes, op.target);
  if (!sourceNode || !targetNode) {
    return {
      description: `[skip] connect node not found (${op.source} -> ${op.target})`,
    };
  }
  const kind = op.kind ?? "data";
  const validation = resolveAndValidateConnection({
    edges,
    sourceNode,
    targetNode,
    ...(op.source_handle ? { sourceHandle: op.source_handle } : {}),
    ...(op.target_handle ? { targetHandle: op.target_handle } : {}),
    kind,
  });
  if (!validation.ok) {
    return { description: validation.reason };
  }

  const edgeId = op.edge_id ?? `edge-${generateId()}`;
  const incomingCount = edges.filter(
    (e) => e.target === op.target && e.targetHandle === validation.targetHandle,
  ).length;
  const resolvedDataType = op.data_type ?? validation.dataType;
  const edge: CanvasEdge = {
    id: edgeId,
    source: op.source,
    sourceHandle: validation.sourceHandle,
    target: op.target,
    targetHandle: validation.targetHandle,
    order: op.order ?? incomingCount,
    kind,
    ...(resolvedDataType ? { dataType: resolvedDataType } : {}),
    ...(op.label ? { label: op.label } : {}),
  };
  edges.push(edge);
  return {
    description: `connected ${op.source}:${edge.sourceHandle} -> ${op.target}:${edge.targetHandle}`,
    createdId: edge.id,
  };
}

function applyDisconnect(edges: CanvasEdge[], op: Operation): HandlerResult {
  const before = edges.length;
  if (op.edge_id) {
    const idx = edges.findIndex((e) => e.id === op.edge_id);
    if (idx === -1)
      return { description: `[skip] edge ${op.edge_id} not found` };
    edges.splice(idx, 1);
    return { description: `disconnected edge ${op.edge_id}` };
  }
  if (!op.source || !op.target) {
    return {
      description: "[skip] disconnect requires edge_id or source+target",
    };
  }
  for (let i = edges.length - 1; i >= 0; i -= 1) {
    const edge = edges[i];
    if (edge && edge.source === op.source && edge.target === op.target) {
      edges.splice(i, 1);
    }
  }
  const removed = before - edges.length;
  if (removed === 0) {
    return {
      description: `[skip] no edge between ${op.source} and ${op.target}`,
    };
  }
  return {
    description: `disconnected ${removed} edge(s) ${op.source} -> ${op.target}`,
  };
}

function applyGroup(nodes: CanvasNode[], op: Operation): HandlerResult {
  const ids = op.node_ids ?? [];
  const members = ids
    .map((id) => findNode(nodes, id))
    .filter((n): n is CanvasNode => Boolean(n));
  if (members.length === 0) {
    return { description: "[skip] group requires valid node_ids" };
  }
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const m of members) {
    const abs = getAbsoluteNodePosition(m, nodeMap);
    const b = getNodeBounds(m);
    if (abs.x < minX) minX = abs.x;
    if (abs.y < minY) minY = abs.y;
    if (abs.x + b.width > maxX) maxX = abs.x + b.width;
    if (abs.y + b.height > maxY) maxY = abs.y + b.height;
  }

  const groupX = minX - GROUP_PADDING;
  const groupY = minY - GROUP_PADDING;
  const groupId = targetNodeId(op) ?? `group-${generateId()}`;
  const groupNode: CanvasNode = {
    id: groupId,
    type: "group",
    position: { x: groupX, y: groupY },
    size: {
      width: Math.max(240, maxX - minX + GROUP_PADDING * 2),
      height: Math.max(160, maxY - minY + GROUP_PADDING * 2),
    },
    data: {
      label: op.label ?? "分组",
      status: "idle",
    },
  };

  for (const m of members) {
    const abs = getAbsoluteNodePosition(m, nodeMap);
    m.parentId = groupId;
    m.extent = "parent";
    m.position = {
      x: abs.x - groupX,
      y: abs.y - groupY,
    };
  }
  nodes.unshift(groupNode);
  return {
    description: `grouped ${members.length} nodes into ${groupId}`,
    createdId: groupId,
  };
}

function applyUngroup(nodes: CanvasNode[], op: Operation): HandlerResult {
  const id = targetNodeId(op);
  const idx = nodes.findIndex((n) => n.id === id && n.type === "group");
  if (idx === -1) return { description: `[skip] group node ${id} not found` };
  const group = nodes[idx];
  if (!group) return { description: `[skip] group node ${id} not found` };
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  let released = 0;
  for (const child of nodes) {
    if (child.parentId !== group.id) continue;
    if (group.parentId) {
      child.parentId = group.parentId;
      child.extent = group.extent;
      child.position = {
        x: group.position.x + child.position.x,
        y: group.position.y + child.position.y,
      };
    } else {
      child.position = getAbsoluteNodePosition(child, nodeMap);
      delete child.parentId;
      delete child.extent;
    }
    released++;
  }
  nodes.splice(idx, 1);
  return { description: `ungrouped ${group.id} (${released} children)` };
}

function applyAlign(nodes: CanvasNode[], op: Operation): HandlerResult {
  const targets = (op.node_ids ?? [])
    .map((id) => findNode(nodes, id))
    .filter((n): n is CanvasNode => Boolean(n));
  if (targets.length < 2) {
    return { description: "[skip] align requires at least 2 valid node_ids" };
  }
  const direction = op.alignment ?? "left";
  const bounds = targets.map((n) => ({ node: n, ...getNodeBounds(n) }));

  if (direction === "left") {
    const anchor = Math.min(...bounds.map((b) => b.x));
    for (const b of bounds) b.node.position.x = anchor;
  } else if (direction === "right") {
    const anchor = Math.max(...bounds.map((b) => b.x + b.width));
    for (const b of bounds) b.node.position.x = anchor - b.width;
  } else if (direction === "center") {
    const anchor =
      bounds.reduce((acc, b) => acc + b.x + b.width / 2, 0) / bounds.length;
    for (const b of bounds) b.node.position.x = anchor - b.width / 2;
  } else if (direction === "top") {
    const anchor = Math.min(...bounds.map((b) => b.y));
    for (const b of bounds) b.node.position.y = anchor;
  } else if (direction === "bottom") {
    const anchor = Math.max(...bounds.map((b) => b.y + b.height));
    for (const b of bounds) b.node.position.y = anchor - b.height;
  } else if (direction === "middle") {
    const anchor =
      bounds.reduce((acc, b) => acc + b.y + b.height / 2, 0) / bounds.length;
    for (const b of bounds) b.node.position.y = anchor - b.height / 2;
  }

  return { description: `aligned ${targets.length} nodes (${direction})` };
}

function applyDistribute(nodes: CanvasNode[], op: Operation): HandlerResult {
  const targets = (op.node_ids ?? [])
    .map((id) => findNode(nodes, id))
    .filter((n): n is CanvasNode => Boolean(n));
  if (targets.length < 3) {
    return {
      description: "[skip] distribute requires at least 3 valid node_ids",
    };
  }
  const direction = op.direction ?? "horizontal";
  if (direction === "horizontal") {
    targets.sort((a, b) => a.position.x - b.position.x);
    let cursorX = targets[0]?.position.x ?? 0;
    const totalWidths = targets.reduce(
      (sum, n) => sum + getNodeBounds(n).width,
      0,
    );
    const last = targets.at(-1);
    const totalSpan = last
      ? last.position.x + getNodeBounds(last).width - cursorX
      : totalWidths;
    const gap = Math.max(
      DEFAULT_GROUP_GAP,
      (totalSpan - totalWidths) / (targets.length - 1),
    );
    for (const node of targets) {
      node.position.x = cursorX;
      cursorX += getNodeBounds(node).width + gap;
    }
  } else {
    targets.sort((a, b) => a.position.y - b.position.y);
    let cursorY = targets[0]?.position.y ?? 0;
    const totalHeights = targets.reduce(
      (sum, n) => sum + getNodeBounds(n).height,
      0,
    );
    const last = targets.at(-1);
    const totalSpan = last
      ? last.position.y + getNodeBounds(last).height - cursorY
      : totalHeights;
    const gap = Math.max(
      DEFAULT_GROUP_GAP,
      (totalSpan - totalHeights) / (targets.length - 1),
    );
    for (const node of targets) {
      node.position.y = cursorY;
      cursorY += getNodeBounds(node).height + gap;
    }
  }
  return { description: `distributed ${targets.length} nodes (${direction})` };
}

function applyReorderRefs(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  op: Operation,
): HandlerResult {
  const targetId = op.target_id ?? op.target ?? targetNodeId(op);
  const target = findNode(nodes, targetId);
  if (!target) {
    return { description: `[skip] node ${targetId} not found` };
  }
  if (!op.edge_ids) {
    return { description: "[skip] reorder_refs requires edge_ids" };
  }

  const incoming = edges.filter((edge) => edge.target === target.id);
  const incomingById = new Map(incoming.map((edge) => [edge.id, edge]));
  for (const edgeId of op.edge_ids) {
    if (!incomingById.has(edgeId)) {
      return {
        description: `[skip] reorder_refs: edge not found on target (${edgeId})`,
      };
    }
  }
  const ordered: CanvasEdge[] = [];
  const seen = new Set<string>();
  for (const edgeId of op.edge_ids) {
    if (seen.has(edgeId)) continue;
    const edge = incomingById.get(edgeId);
    if (!edge) continue;
    seen.add(edgeId);
    ordered.push(edge);
  }
  // 未列出的入边紧随其后，保持与画布一致的稳定相对顺序。
  const remaining = incoming
    .filter((edge) => !seen.has(edge.id))
    .sort(compareIncomingEdges);
  const finalOrder = [...ordered, ...remaining];
  for (const [idx, edge] of finalOrder.entries()) {
    edge.order = idx;
  }

  return {
    description: `reordered ${finalOrder.length} incoming edge(s) on ${shortNodeLabel(target)}`,
  };
}

function applyAutoLayout(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  op: Operation,
): HandlerResult {
  if (op.group_id) {
    const group = findNode(nodes, op.group_id);
    if (group?.type !== "group") {
      return { description: `[skip] group node ${op.group_id} not found` };
    }
    const children = nodes.filter(
      (node) => !node.hidden && node.parentId === group.id,
    );
    if (children.length === 0) {
      return { description: `auto-laid out 0 nodes in group ${group.id}` };
    }
    const positions = computeTopologicalNodePositions(children, edges, {
      includeChildren: true,
      originX: GROUP_PADDING,
      originY: GROUP_PADDING,
    });
    let maxRight = 0;
    let maxBottom = 0;
    for (const child of children) {
      const nextPos = positions.get(child.id);
      if (nextPos) {
        child.position = nextPos;
      }
      const bounds = getNodeBounds(child);
      if (child.position.x + bounds.width > maxRight) {
        maxRight = child.position.x + bounds.width;
      }
      if (child.position.y + bounds.height > maxBottom) {
        maxBottom = child.position.y + bounds.height;
      }
    }
    group.size = {
      width: Math.max(group.size?.width ?? 0, maxRight + GROUP_PADDING),
      height: Math.max(group.size?.height ?? 0, maxBottom + GROUP_PADDING),
    };
    return {
      description: `auto-laid out ${positions.size} nodes in group ${group.id}`,
    };
  }

  if (op.node_ids !== undefined) {
    if (op.node_ids.length === 0) {
      return { description: "[skip] auto_layout: empty node_ids" };
    }
    const idSet = new Set(op.node_ids);
    const subset = nodes.filter((node) => !node.hidden && idSet.has(node.id));
    if (subset.length === 0) {
      return { description: "[skip] auto_layout requires valid node_ids" };
    }
    const sharedParentId = subset[0]?.parentId;
    if (subset.some((node) => node.parentId !== sharedParentId)) {
      return {
        description:
          "[skip] auto_layout: node_ids must share the same parentId",
      };
    }
    const originX = Math.min(...subset.map((node) => node.position.x));
    const originY = Math.min(...subset.map((node) => node.position.y));
    const positions = computeTopologicalNodePositions(subset, edges, {
      includeChildren: true,
      originX,
      originY,
    });
    for (const node of subset) {
      const nextPos = positions.get(node.id);
      if (nextPos) {
        node.position = nextPos;
      }
    }
    return { description: `auto-laid out ${positions.size} selected nodes` };
  }

  const positions = computeTopologicalNodePositions(nodes, edges);
  for (const node of nodes) {
    const nextPos = positions.get(node.id);
    if (nextPos) {
      node.position = nextPos;
    }
  }
  return { description: `auto-laid out ${positions.size} top-level nodes` };
}

type PendingNodeTrigger = {
  nodeId: string;
  nodeType: string;
  toolName: string;
  args: Record<string, unknown>;
};

function prepareTriggerNode(
  nodes: CanvasNode[],
  op: Operation,
): { ok: true; trigger: PendingNodeTrigger } | { ok: false; reason: string } {
  const id = targetNodeId(op);
  const node = findNode(nodes, id);
  if (!node) return { ok: false, reason: `[skip] node ${id} not found` };
  const explicitTool =
    typeof op.params?.toolName === "string" && op.params.toolName.trim()
      ? op.params.toolName.trim()
      : undefined;
  const toolName = explicitTool ?? getDefaultTriggerTool(node.type);
  if (!toolName) {
    return {
      ok: false,
      reason: `[skip] node ${node.id} (${node.type}) has no triggerable tool`,
    };
  }
  const args: Record<string, unknown> = {
    ...(op.params ?? {}),
    ...(op.prompt !== undefined ? { prompt: op.prompt } : {}),
  };
  delete args.toolName;
  return {
    ok: true,
    trigger: {
      nodeId: node.id,
      nodeType: node.type,
      toolName,
      args,
    },
  };
}

/**
 * `manipulate_canvas`（design preset）：原生操作 KenFutCanvas 节点、连边、分组与排版。
 */
export function createManipulateCanvasToolDefinition(deps: {
  canvasService?: Pick<CanvasService, "getCanvas" | "saveCanvasContent">;
  connectionManager?: ConnectionManager;
  rpcGrantRegistry?: Pick<CanvasRpcGrantRegistry, "issue"> | undefined;
  rpcTimeoutMs?: number;
  localInstance: LocalInstanceService;
  documentAccess: Pick<CanvasDocumentAccess, "authorize">;
}): ToolDefinition {
  const rpcTimeout = deps.rpcTimeoutMs ?? DEFAULT_TRIGGER_RPC_TIMEOUT_MS;
  return {
    name: "manipulate_canvas",
    description:
      "Manipulate KenFutCanvas nodes and edges. Supports: add_node (optional ref_id for same-batch references), update_node (prompt/params/status/history), move, resize, delete, connect (validates ports, types, single-input limits, and acyclic data edges), disconnect, reorder_refs (reorders incoming edge order for {{ref N}}), group (optional ref_id), ungroup, align, distribute, auto_layout (optional group_id or node_ids for scoped layout), set_style_lock (writes or clears global styleLock on canvas document), and trigger_node (dispatches real node tool execution via connected canvas RPC). Returns created node IDs, refMap, and versions.",
    scope: "design",
    access: "write",
    zodSchema: manipulateCanvasSchema,
    parameters: z.toJSONSchema(manipulateCanvasSchema),
    execute: async (args, execCtx) => {
      const input = manipulateCanvasSchema.parse(args);
      const canvasId = input.canvas_id ?? execCtx.canvasId;

      if (typeof canvasId !== "string" || !canvasId) {
        return JSON.stringify({
          error: "no_canvas_context",
          message:
            "This tool requires a canvas context. Ensure the conversation is linked to a canvas.",
        });
      }

      const actor = await resolveCanvasActor(
        deps.localInstance,
        execCtx,
        deps.documentAccess,
        "write",
        canvasId,
      );
      const service = deps.canvasService;
      const canvasRow = await service?.getCanvas(actor, canvasId);

      if (!canvasRow || !service) {
        return JSON.stringify({
          error: "canvas_not_found",
          message: "Canvas not found or access denied.",
        });
      }

      const content: CanvasContent = structuredClone(canvasRow.content);
      const previousNodeIds = new Set(content.nodes.map((n) => n.id));
      const descriptions: string[] = [];
      const errors: string[] = [];
      const createdIds: Record<string, string> = {};
      const refMap = new Map<string, string>();
      const pendingTriggers: PendingNodeTrigger[] = [];
      let hasGraphMutations = false;

      for (const [i, rawOp] of input.operations.entries()) {
        const op = resolveOperationRefs(rawOp, refMap);
        try {
          if (
            op.ref_id &&
            (op.action === "add_node" || op.action === "group") &&
            refMap.has(op.ref_id)
          ) {
            errors.push(`[skip] duplicate ref_id "${op.ref_id}"`);
            continue;
          }

          if (op.action === "trigger_node") {
            const prepared = prepareTriggerNode(content.nodes, op);
            if (!prepared.ok) {
              errors.push(prepared.reason);
            } else {
              pendingTriggers.push(prepared.trigger);
            }
            continue;
          }

          let result: HandlerResult;
          switch (op.action) {
            case "add_node":
              result = applyAddNode(content.nodes, op);
              break;
            case "update_node":
              result = applyUpdateNode(content.nodes, op);
              break;
            case "move":
              result = applyMove(content.nodes, op);
              break;
            case "resize":
              result = applyResize(content.nodes, op);
              break;
            case "delete":
              result = applyDelete(content.nodes, content.edges, op);
              break;
            case "connect":
              result = applyConnect(content.nodes, content.edges, op);
              break;
            case "disconnect":
              result = applyDisconnect(content.edges, op);
              break;
            case "reorder_refs":
              result = applyReorderRefs(content.nodes, content.edges, op);
              break;
            case "group":
              result = applyGroup(content.nodes, op);
              break;
            case "ungroup":
              result = applyUngroup(content.nodes, op);
              break;
            case "align":
              result = applyAlign(content.nodes, op);
              break;
            case "distribute":
              result = applyDistribute(content.nodes, op);
              break;
            case "auto_layout":
              result = applyAutoLayout(content.nodes, content.edges, op);
              break;
            case "set_style_lock": {
              if (op.style_lock === undefined) {
                result = {
                  description: "[skip] set_style_lock requires style_lock",
                };
              } else if (op.style_lock === null) {
                delete content.styleLock;
                result = { description: "cleared global style lock" };
              } else {
                content.styleLock = structuredClone(op.style_lock);
                result = {
                  description: `set global style lock${op.style_lock.presetName ? ` (${op.style_lock.presetName})` : ""}`,
                };
              }
              break;
            }
          }

          if (result.description.startsWith("[skip]")) {
            errors.push(result.description);
          } else {
            hasGraphMutations = true;
            descriptions.push(result.description);
            if (result.createdId) {
              createdIds[`op_${i}`] = result.createdId;
              if (
                op.ref_id &&
                (op.action === "add_node" || op.action === "group")
              ) {
                refMap.set(op.ref_id, result.createdId);
              }
            }
          }
        } catch (error) {
          errors.push(
            `[error] ${op.action}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      let revision = canvasRow.revision;
      const parsedContent = canvasContentSchema.parse(content);
      if (hasGraphMutations || pendingTriggers.length === 0) {
        try {
          await resolveCanvasActor(
            deps.localInstance,
            execCtx,
            deps.documentAccess,
            "write",
            canvasId,
          );
          const saved = await service.saveCanvasContent(
            actor,
            canvasId,
            parsedContent,
            canvasRow.revision,
            async () => {
              await resolveCanvasActor(
                deps.localInstance,
                execCtx,
                deps.documentAccess,
                "write",
                canvasId,
              );
            },
          );
          revision = saved.revision;
        } catch (error) {
          return JSON.stringify({
            error: "write_failed",
            message: error instanceof Error ? error.message : "画布保存失败。",
          });
        }
      }

      const taskId = execCtx.scopeHandle?.describe().taskId;
      const triggerResults: Array<{
        nodeId: string;
        toolName: string;
        result: unknown;
      }> = [];
      for (const trigger of pendingTriggers) {
        if (!deps.connectionManager) {
          return JSON.stringify({
            error: "trigger_failed",
            message: "目标画布未连接，请打开该画布。",
          });
        }
        const issued =
          execCtx.scopeHandle && deps.rpcGrantRegistry
            ? deps.rpcGrantRegistry.issue({
                actor,
                instanceId: actor.instanceId,
                scopeHandle: execCtx.scopeHandle,
                runId: execCtx.runId,
                signal: execCtx.signal,
              })
            : undefined;
        try {
          const effectiveArgs =
            trigger.toolName === "generate"
              ? { ...trigger.args, enqueueOnly: true }
              : trigger.args;
          const rpcResult = await deps.connectionManager.rpcCanvas(
            actor.instanceId,
            canvasId,
            "canvas.invoke_node_tool",
            {
              nodeId: trigger.nodeId,
              toolName: trigger.toolName,
              ...(taskId ? { taskId } : {}),
              ...(issued ? { rpcGrantId: issued.grant.grantId } : {}),
              ...(revision !== undefined ? { expectedRevision: revision } : {}),
              enqueueOnly: true,
              ...(Object.keys(effectiveArgs).length > 0
                ? { args: effectiveArgs }
                : {}),
            },
            rpcTimeout,
          );
          if (
            rpcResult &&
            typeof rpcResult === "object" &&
            "ok" in rpcResult &&
            (rpcResult as { ok?: unknown }).ok === false
          ) {
            const rpcError = (rpcResult as { error?: unknown }).error;
            throw new Error(
              typeof rpcError === "string" && rpcError
                ? rpcError
                : "节点工具执行失败。",
            );
          }
          descriptions.push(
            `triggered ${trigger.nodeType}(${trigger.nodeId}).${trigger.toolName}`,
          );
          triggerResults.push({
            nodeId: trigger.nodeId,
            toolName: trigger.toolName,
            result: rpcResult,
          });
        } catch (error) {
          return JSON.stringify({
            error: "trigger_failed",
            message:
              error instanceof Error ? error.message : "节点触发执行失败。",
          });
        } finally {
          issued?.revoke();
        }
      }

      const createdNodes = parsedContent.nodes.flatMap((node) =>
        !node.hidden && !previousNodeIds.has(node.id)
          ? [
              {
                id: node.id,
                version: canvasElementVersion(node as Record<string, unknown>),
              },
            ]
          : [],
      );

      const output: Record<string, unknown> = {
        success: true,
        applied: descriptions.length,
        summary: descriptions.join("; "),
        canvasId,
        revision,
        createdNodes,
        createdElements: createdNodes,
      };
      if (Object.keys(createdIds).length > 0) {
        output.createdIds = createdIds;
      }
      if (refMap.size > 0) {
        output.refMap = Object.fromEntries(refMap);
      }
      if (triggerResults.length > 0) {
        output.triggerResults = triggerResults;
      }
      if (errors.length > 0) {
        output.errors = errors;
      }
      return JSON.stringify(output);
    },
  };
}
