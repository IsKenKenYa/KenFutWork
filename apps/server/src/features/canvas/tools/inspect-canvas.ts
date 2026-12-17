import type { CanvasContent, CanvasEdge, CanvasNode } from "@kenfutwork/shared";
import { z } from "zod";
import type { ToolDefinition } from "../../../kernel/types.js";
import type { LocalInstanceService } from "../../local-instance/types.js";
import { resolveCanvasActor } from "../canvas-actor.js";
import type { CanvasService } from "../canvas-service.js";
import type { CanvasDocumentAccess } from "../document-access.js";
import { getNodeBounds } from "./canvas-element-helpers.js";
import { CANVAS_NODE_PORTS, getNodePorts } from "./canvas-node-ports.js";

const inspectCanvasSchema = z.object({
  canvas_id: z
    .uuid({ error: "画布引用无效，请从项目画布列表重新选择。" })
    .optional()
    .describe(
      "Canvas document ID in the current project; defaults to the input canvas.",
    ),
  detail_level: z
    .enum(["summary", "full"])
    .default("summary")
    .describe(
      "Level of detail: summary (id, type, position, size, label, status, ports/outputs summary) or full (complete node & edge objects)",
    ),
  node_id: z.string().optional().describe("Query a specific node by ID"),
  element_id: z
    .string()
    .optional()
    .describe("Alias of node_id for backwards compatibility"),
  filter_type: z
    .array(z.string())
    .optional()
    .describe(
      "Filter by node type(s), e.g. ['text', 'image', 'video', 'audio', 'image-gen', 'video-gen', 'group', 'previs3d'].",
    ),
  filter_region: z
    .object({
      min_x: z.number(),
      min_y: z.number(),
      max_x: z.number(),
      max_y: z.number(),
    })
    .optional()
    .describe("Filter to nodes overlapping a bounding box region"),
});

function summarizeNode(node: CanvasNode) {
  const bounds = getNodeBounds(node);
  const data = node.data;
  const params = (data.params ?? {}) as Record<string, unknown>;
  const outputs = data.outputs ?? {};

  const summary: Record<string, unknown> = {
    id: node.id,
    type: node.type,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  };

  if (typeof data.label === "string" && data.label) {
    summary.label =
      data.label.length > 60 ? `${data.label.slice(0, 57)}...` : data.label;
  }
  if (typeof data.status === "string") summary.status = data.status;
  if (node.parentId) summary.parentId = node.parentId;
  if (typeof params.prompt === "string" && params.prompt) {
    summary.prompt =
      params.prompt.length > 120
        ? `${params.prompt.slice(0, 117)}...`
        : params.prompt;
  }
  if (typeof params.text === "string" && params.text) {
    summary.text =
      params.text.length > 80 ? `${params.text.slice(0, 77)}...` : params.text;
  }
  const outputEntries = Object.entries(outputs);
  if (outputEntries.length > 0) {
    summary.outputs = outputEntries.map(([key, item]) => ({
      key,
      kind: item.kind,
      ...(item.assetId ? { assetId: item.assetId } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
    }));
  }
  if (Array.isArray(data.history) && data.history.length > 0) {
    summary.historyCount = data.history.length;
    if (data.activeHistoryId) summary.activeHistoryId = data.activeHistoryId;
  }
  return summary;
}

function summarizeEdge(edge: CanvasEdge) {
  return {
    id: edge.id,
    source: edge.source,
    sourceHandle: edge.sourceHandle,
    target: edge.target,
    targetHandle: edge.targetHandle,
    order: edge.order,
    kind: edge.kind,
    ...(edge.dataType ? { dataType: edge.dataType } : {}),
  };
}

function computeBoundingBox(nodes: readonly CanvasNode[]) {
  if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const node of nodes) {
    const b = getNodeBounds(node);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return { minX, minY, maxX, maxY };
}

/** 生成紧凑的 KenFutCanvas 节点上下文摘要，注入设计模式对话。 */
export function buildCanvasSummaryForContext(
  nodesInput: ReadonlyArray<CanvasNode | Record<string, unknown>>,
): string | null {
  const nodes = nodesInput.filter(
    (item) => !(item as Partial<CanvasNode>).hidden,
  ) as CanvasNode[];
  if (nodes.length === 0) return null;

  const bbox = computeBoundingBox(nodes);
  const summaries = nodes.map(summarizeNode);
  const lines: string[] = [
    `Canvas: ${nodes.length} nodes, bounds (${Math.round(bbox.minX)},${Math.round(bbox.minY)})→(${Math.round(bbox.maxX)},${Math.round(bbox.maxY)})`,
  ];

  const toShow = summaries.slice(0, 30);
  for (const s of toShow) {
    const parts = [
      `${s.type}#${s.id}`,
      `@(${Math.round(s.x as number)},${Math.round(s.y as number)})`,
      `${Math.round(s.width as number)}x${Math.round(s.height as number)}`,
    ];
    if (s.status) parts.push(`status=${s.status}`);
    if (s.label) parts.push(`"${s.label}"`);
    if (s.prompt) parts.push(`prompt="${s.prompt}"`);
    if (s.text) parts.push(`text="${s.text}"`);
    lines.push(`  ${parts.join(" ")}`);
  }
  if (summaries.length > 30) {
    lines.push(`  ... and ${summaries.length - 30} more nodes`);
  }
  return lines.join("\n");
}

/**
 * `inspect_canvas`（design preset）：读取 KenFutCanvas 节点、连边与视口状态。
 */
export function createInspectCanvasToolDefinition(deps: {
  canvasService?: Pick<CanvasService, "getCanvas" | "saveCanvasContent">;
  localInstance: LocalInstanceService;
  documentAccess: Pick<CanvasDocumentAccess, "authorize">;
}): ToolDefinition {
  return {
    name: "inspect_canvas",
    description:
      "Inspect the current KenFutCanvas document (nodes, edges, viewport, outputs, and history count). Use before placing or connecting nodes. Set detail_level='full' for complete properties, or query a specific node_id.",
    scope: "design",
    access: "read",
    zodSchema: inspectCanvasSchema,
    parameters: z.toJSONSchema(inspectCanvasSchema),
    execute: async (args, execCtx) => {
      const input = inspectCanvasSchema.parse(args);
      const canvasId = input.canvas_id ?? execCtx.canvasId;

      if (typeof canvasId !== "string" || !canvasId) {
        return JSON.stringify({
          error: "no_canvas_context",
          message:
            "This tool requires a canvas context. Ensure the conversation is linked to a canvas.",
        });
      }

      if (!deps.canvasService) {
        return JSON.stringify({
          error: "canvas_context_unavailable",
          message:
            "Canvas data access is not wired into this agent runtime (canvasService missing).",
        });
      }

      const actor = await resolveCanvasActor(
        deps.localInstance,
        execCtx,
        deps.documentAccess,
        "read",
        canvasId,
      );
      const canvasRow = await deps.canvasService.getCanvas(actor, canvasId);

      if (!canvasRow) {
        return JSON.stringify({
          error: "canvas_not_found",
          message: "Canvas not found or access denied.",
        });
      }

      const content: CanvasContent = canvasRow.content;
      const visibleNodes = content.nodes.filter((node) => !node.hidden);
      const targetNodeId = input.node_id ?? input.element_id;

      if (targetNodeId) {
        const found = visibleNodes.find((node) => node.id === targetNodeId);
        if (!found) {
          return JSON.stringify({
            error: "node_not_found",
            message: `Node ${targetNodeId} not found on canvas.`,
          });
        }
        return JSON.stringify(
          input.detail_level === "full"
            ? {
                ...found,
                ports: getNodePorts(found.type) ?? null,
                incomingEdges: content.edges.filter(
                  (e) => e.target === found.id,
                ),
                outgoingEdges: content.edges.filter(
                  (e) => e.source === found.id,
                ),
              }
            : {
                ...summarizeNode(found),
                ...(getNodePorts(found.type)
                  ? { ports: getNodePorts(found.type) }
                  : {}),
              },
        );
      }

      let filtered = visibleNodes;
      if (input.filter_type && input.filter_type.length > 0) {
        const filterTypes = new Set(input.filter_type);
        filtered = filtered.filter((node) => filterTypes.has(node.type));
      }

      if (input.filter_region) {
        const r = input.filter_region;
        filtered = filtered.filter((node) => {
          const b = getNodeBounds(node);
          return !(
            b.x + b.width < r.min_x ||
            b.x > r.max_x ||
            b.y + b.height < r.min_y ||
            b.y > r.max_y
          );
        });
      }

      const filteredIds = new Set(filtered.map((n) => n.id));
      const matchedEdges = content.edges.filter(
        (edge) => filteredIds.has(edge.source) || filteredIds.has(edge.target),
      );

      const nodePorts = Object.fromEntries(
        [...new Set(filtered.map((n) => n.type))]
          .map((type) => [type, getNodePorts(type)])
          .filter((entry) => entry[1] !== undefined),
      );

      return JSON.stringify({
        canvasId,
        schemaVersion: content.schemaVersion,
        nodeCount: visibleNodes.length,
        edgeCount: content.edges.length,
        matchedCount: filtered.length,
        boundingBox: computeBoundingBox(filtered),
        viewport: content.viewport,
        nodePorts:
          Object.keys(nodePorts).length > 0 ? nodePorts : CANVAS_NODE_PORTS,
        nodes:
          input.detail_level === "full"
            ? filtered
            : filtered.map(summarizeNode),
        edges:
          input.detail_level === "full"
            ? matchedEdges
            : matchedEdges.map(summarizeEdge),
      });
    },
  };
}
