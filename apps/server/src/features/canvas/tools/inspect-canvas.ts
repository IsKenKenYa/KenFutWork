import type { CanvasContent, CanvasEdge, CanvasNode } from "@kenfutwork/shared";
import { z } from "zod";
import type { ToolDefinition } from "../../../kernel/types.js";
import type { LocalInstanceService } from "../../local-instance/types.js";
import { resolveCanvasActor } from "../canvas-actor.js";
import type { CanvasService } from "../canvas-service.js";
import type { CanvasDocumentAccess } from "../document-access.js";
import {
  compareIncomingEdges,
  getNodeBounds,
} from "./canvas-element-helpers.js";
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
  text_offset: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe("Character offset for paginating long text/prompt fields"),
  text_limit: z
    .number()
    .int()
    .positive()
    .max(4000)
    .default(800)
    .describe("Maximum characters returned per text/prompt field (max 4000)"),
});

type TextPagination = {
  offset: number;
  limit: number;
  totalLength: number;
  hasMore: boolean;
  nextOffset: number | null;
};

type ReferenceBinding = {
  ref: string;
  order: number;
  edgeId: string;
  sourceId: string;
  sourceLabel: string | null;
  sourceType: string | null;
};

type AssetInventoryEntry = {
  id: string;
  type: string;
  label: string | null;
};

type AssetInventoryBucket = {
  count: number;
  items: AssetInventoryEntry[];
};

type CategorizedAssetInventory = {
  roles: AssetInventoryEntry[];
  scenes: AssetInventoryEntry[];
  items: AssetInventoryEntry[];
  styles: AssetInventoryEntry[];
};

function paginateText(
  value: string,
  offset: number,
  limit: number,
): { value: string; pagination?: TextPagination } {
  const totalLength = value.length;
  const safeOffset = Math.min(offset, totalLength);
  if (safeOffset === 0 && totalLength <= limit) {
    return { value };
  }
  const sliced = value.slice(safeOffset, safeOffset + limit);
  const nextEnd = safeOffset + sliced.length;
  const hasMore = nextEnd < totalLength;
  return {
    value: sliced,
    pagination: {
      offset: safeOffset,
      limit,
      totalLength,
      hasMore,
      nextOffset: hasMore ? nextEnd : null,
    },
  };
}

function paginateNodeFields(
  node: CanvasNode,
  offset: number,
  limit: number,
): { node: CanvasNode; textPagination?: TextPagination } {
  const params = node.data.params;
  if (!params || typeof params !== "object") {
    return { node };
  }
  const rawParams = params as Record<string, unknown>;
  let nextParams: Record<string, unknown> | undefined;
  let textPagination: TextPagination | undefined;

  for (const field of ["text", "prompt"] as const) {
    const raw = rawParams[field];
    if (typeof raw !== "string") continue;
    const paged = paginateText(raw, offset, limit);
    if (paged.pagination) {
      nextParams ??= { ...rawParams };
      nextParams[field] = paged.value;
      textPagination ??= paged.pagination;
    }
  }

  if (!nextParams) {
    return { node };
  }
  const rawTextOutput = node.data.outputs?.text;
  const nextOutputs =
    typeof nextParams.text === "string" &&
    rawTextOutput &&
    typeof rawTextOutput.text === "string"
      ? {
          ...node.data.outputs,
          text: {
            ...rawTextOutput,
            text: paginateText(rawTextOutput.text, offset, limit).value,
          },
        }
      : undefined;
  return {
    node: {
      ...node,
      data: {
        ...node.data,
        params: nextParams,
        ...(nextOutputs ? { outputs: nextOutputs } : {}),
      },
    },
    ...(textPagination ? { textPagination } : {}),
  };
}

function buildReferenceBindings(
  targetId: string,
  edges: readonly CanvasEdge[],
  nodeById: ReadonlyMap<string, CanvasNode>,
): ReferenceBinding[] {
  const incoming = edges
    .filter((edge) => edge.target === targetId)
    .sort(compareIncomingEdges);
  return incoming.map((edge, idx) => {
    const source = nodeById.get(edge.source);
    return {
      ref: `{{ref ${idx + 1}}}`,
      order: edge.order ?? idx,
      edgeId: edge.id,
      sourceId: edge.source,
      sourceLabel:
        typeof source?.data.label === "string" && source.data.label
          ? source.data.label
          : null,
      sourceType: source?.type ?? null,
    };
  });
}

function buildAssetInventory(nodes: readonly CanvasNode[]): {
  scripts: AssetInventoryBucket;
  images: AssetInventoryBucket;
  videos: AssetInventoryBucket;
  audios: AssetInventoryBucket;
  generators: AssetInventoryBucket;
  categorized: CategorizedAssetInventory;
} {
  const scripts: AssetInventoryEntry[] = [];
  const images: AssetInventoryEntry[] = [];
  const videos: AssetInventoryEntry[] = [];
  const audios: AssetInventoryEntry[] = [];
  const generators: AssetInventoryEntry[] = [];
  const categorized: CategorizedAssetInventory = {
    roles: [],
    scenes: [],
    items: [],
    styles: [],
  };

  for (const node of nodes) {
    const entry: AssetInventoryEntry = {
      id: node.id,
      type: node.type,
      label:
        typeof node.data.label === "string" && node.data.label
          ? node.data.label
          : null,
    };
    const assetCategory = (
      node.data.params as Record<string, unknown> | undefined
    )?.assetCategory;
    if (assetCategory === "role") {
      categorized.roles.push(entry);
    } else if (assetCategory === "scene") {
      categorized.scenes.push(entry);
    } else if (assetCategory === "item") {
      categorized.items.push(entry);
    } else if (assetCategory === "style") {
      categorized.styles.push(entry);
    }
    if (node.type === "text") {
      scripts.push(entry);
    } else if (node.type === "image") {
      images.push(entry);
    } else if (node.type === "video") {
      videos.push(entry);
    } else if (node.type === "audio") {
      audios.push(entry);
    } else if (
      node.type === "image-gen" ||
      node.type === "video-gen" ||
      node.type === "audio-gen"
    ) {
      generators.push(entry);
    }
  }

  return {
    scripts: { count: scripts.length, items: scripts },
    images: { count: images.length, items: images },
    videos: { count: videos.length, items: videos },
    audios: { count: audios.length, items: audios },
    generators: { count: generators.length, items: generators },
    categorized,
  };
}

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
      const nodeById = new Map(content.nodes.map((node) => [node.id, node]));
      const targetNodeId = input.node_id ?? input.element_id;

      if (targetNodeId) {
        const found = visibleNodes.find((node) => node.id === targetNodeId);
        if (!found) {
          return JSON.stringify({
            error: "node_not_found",
            message: `Node ${targetNodeId} not found on canvas.`,
          });
        }
        const bindings = buildReferenceBindings(
          found.id,
          content.edges,
          nodeById,
        );
        const paged = paginateNodeFields(
          found,
          input.text_offset,
          input.text_limit,
        );
        if (input.detail_level === "full") {
          return JSON.stringify({
            ...paged.node,
            ports: getNodePorts(found.type) ?? null,
            incomingEdges: content.edges
              .filter((e) => e.target === found.id)
              .sort(compareIncomingEdges),
            outgoingEdges: content.edges.filter((e) => e.source === found.id),
            ...(bindings.length > 0 ? { referenceBindings: bindings } : {}),
            ...(paged.textPagination
              ? { textPagination: paged.textPagination }
              : {}),
          });
        }
        const rawParams = (found.data.params ?? {}) as Record<string, unknown>;
        const summary = summarizeNode(found);
        if (typeof rawParams.text === "string" && rawParams.text) {
          summary.text = paginateText(
            rawParams.text,
            input.text_offset,
            input.text_limit,
          ).value;
        }
        if (typeof rawParams.prompt === "string" && rawParams.prompt) {
          summary.prompt = paginateText(
            rawParams.prompt,
            input.text_offset,
            input.text_limit,
          ).value;
        }
        return JSON.stringify({
          ...summary,
          ...(getNodePorts(found.type)
            ? { ports: getNodePorts(found.type) }
            : {}),
          ...(bindings.length > 0 ? { referenceBindings: bindings } : {}),
          ...(paged.textPagination
            ? { textPagination: paged.textPagination }
            : {}),
        });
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

      const outputNodes =
        input.detail_level === "full"
          ? filtered.map((node) => {
              const paged = paginateNodeFields(
                node,
                input.text_offset,
                input.text_limit,
              );
              const bindings = buildReferenceBindings(
                node.id,
                content.edges,
                nodeById,
              );
              return {
                ...paged.node,
                ...(bindings.length > 0 ? { referenceBindings: bindings } : {}),
                ...(paged.textPagination
                  ? { textPagination: paged.textPagination }
                  : {}),
              };
            })
          : filtered.map((node) => {
              const bindings = buildReferenceBindings(
                node.id,
                content.edges,
                nodeById,
              );
              const summary = summarizeNode(node);
              return bindings.length > 0
                ? { ...summary, referenceBindings: bindings }
                : summary;
            });

      return JSON.stringify({
        canvasId,
        schemaVersion: content.schemaVersion,
        nodeCount: visibleNodes.length,
        edgeCount: content.edges.length,
        matchedCount: filtered.length,
        boundingBox: computeBoundingBox(filtered),
        viewport: content.viewport,
        styleLock: content.styleLock ?? null,
        assetInventory: buildAssetInventory(visibleNodes),
        nodePorts:
          Object.keys(nodePorts).length > 0 ? nodePorts : CANVAS_NODE_PORTS,
        nodes: outputNodes,
        edges:
          input.detail_level === "full"
            ? matchedEdges
            : matchedEdges.map(summarizeEdge),
      });
    },
  };
}
