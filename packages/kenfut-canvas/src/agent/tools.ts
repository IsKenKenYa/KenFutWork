import { z } from "zod";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import { CanvasCommandError } from "../engine/errors.js";
import { computeDagreLayout, findOpenPosition } from "../engine/layout.js";
import type { CanvasStoreApi } from "../engine/store.js";
import { NodeActionDispatcher } from "../registry/dispatcher.js";
import type { NodeRegistry } from "../registry/types.js";
import {
  type CanvasEdge,
  type CanvasNode,
  canvasEdgeKindSchema,
  canvasPositionSchema,
  canvasSizeSchema,
  nodeStatusSchema,
} from "../schema/index.js";

const paginationSchema = {
  cursor: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(200).optional(),
};

export const getCanvasRequestSchema = z.object({
  tool: z.literal("get_canvas"),
  ...paginationSchema,
  includeEdges: z.boolean().optional(),
});

export const findNodesRequestSchema = z.object({
  tool: z.literal("find_nodes"),
  query: z.string().optional(),
  nodeType: z.string().min(1).optional(),
  status: nodeStatusSchema.optional(),
  parentId: z.string().min(1).optional(),
  ...paginationSchema,
});

export const getNodeToolsRequestSchema = z.object({
  tool: z.literal("get_node_tools"),
  nodeType: z.string().min(1).optional(),
  ...paginationSchema,
});

export const addNodeRequestSchema = z.object({
  tool: z.literal("add_node"),
  nodeType: z.string().min(1),
  id: z.string().min(1).optional(),
  label: z.string().optional(),
  position: canvasPositionSchema.optional(),
  size: canvasSizeSchema.optional(),
  parentId: z.string().min(1).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const updateNodeRequestSchema = z.object({
  tool: z.literal("update_node"),
  nodeId: z.string().min(1),
  label: z.string().optional(),
  status: nodeStatusSchema.optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  expanded: z.boolean().optional(),
});

export const moveNodesRequestSchema = z.object({
  tool: z.literal("move_nodes"),
  updates: z
    .array(
      z.object({
        nodeId: z.string().min(1),
        position: canvasPositionSchema,
        parentId: z.string().min(1).nullable().optional(),
      }),
    )
    .min(1),
});

export const deleteNodesRequestSchema = z.object({
  tool: z.literal("delete_nodes"),
  nodeIds: z.array(z.string().min(1)).min(1),
});

export const connectNodesRequestSchema = z.object({
  tool: z.literal("connect_nodes"),
  id: z.string().min(1).optional(),
  source: z.string().min(1),
  sourceHandle: z.string().min(1),
  target: z.string().min(1),
  targetHandle: z.string().min(1),
  order: z.number().int().nonnegative().optional(),
  kind: canvasEdgeKindSchema.optional(),
  label: z.string().optional(),
});

export const disconnectEdgeRequestSchema = z.object({
  tool: z.literal("disconnect_edge"),
  edgeId: z.string().min(1),
});

export const groupNodesRequestSchema = z.object({
  tool: z.literal("group_nodes"),
  groupId: z.string().min(1).optional(),
  nodeIds: z.array(z.string().min(1)).min(1),
  label: z.string().optional(),
  padding: z.number().finite().nonnegative().optional(),
});

export const arrangeCanvasRequestSchema = z.object({
  tool: z.literal("arrange_canvas"),
  direction: z.enum(["LR", "TB", "RL", "BT"]).optional(),
  nodeIds: z.array(z.string().min(1)).optional(),
});

export const invokeNodeToolRequestSchema = z.object({
  tool: z.literal("invoke_node_tool"),
  nodeId: z.string().min(1),
  toolName: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
});

export const canvasToolRequestSchema = z.discriminatedUnion("tool", [
  getCanvasRequestSchema,
  findNodesRequestSchema,
  getNodeToolsRequestSchema,
  addNodeRequestSchema,
  updateNodeRequestSchema,
  moveNodesRequestSchema,
  deleteNodesRequestSchema,
  connectNodesRequestSchema,
  disconnectEdgeRequestSchema,
  groupNodesRequestSchema,
  arrangeCanvasRequestSchema,
  invokeNodeToolRequestSchema,
]);

export type CanvasToolRequest = z.infer<typeof canvasToolRequestSchema>;

export type CanvasToolResponse =
  | {
      ok: true;
      tool: CanvasToolRequest["tool"];
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      tool?: string;
      code: string;
      error: string;
    };

function paginate<T>(items: T[], cursor = 0, limit = 50) {
  const safeCursor = Math.max(0, cursor);
  const safeLimit = Math.min(200, Math.max(1, limit));
  const sliced = items.slice(safeCursor, safeCursor + safeLimit);
  const nextCursor =
    safeCursor + sliced.length < items.length
      ? safeCursor + sliced.length
      : null;
  return {
    items: sliced,
    total: items.length,
    cursor: safeCursor,
    limit: safeLimit,
    nextCursor,
    hasMore: nextCursor !== null,
  };
}

function createId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${random}`;
}

export async function executeCanvasTool(
  store: CanvasStoreApi,
  registry: NodeRegistry,
  rawRequest: CanvasToolRequest | Record<string, unknown>,
  adapter?: KenFutCanvasHostAdapter,
): Promise<CanvasToolResponse> {
  const parsed = canvasToolRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    const rawTool =
      typeof (rawRequest as { tool?: unknown })?.tool === "string"
        ? (rawRequest as { tool: string }).tool
        : undefined;
    return {
      ok: false,
      ...(rawTool ? { tool: rawTool } : {}),
      code: "INVALID_REQUEST",
      error: parsed.error.issues
        .map(
          (issue) => `${issue.path.join(".") || "request"}: ${issue.message}`,
        )
        .join("; "),
    };
  }

  const request = parsed.data;

  try {
    switch (request.tool) {
      case "get_canvas": {
        const doc = store.getState().document;
        const page = paginate(doc.nodes, request.cursor, request.limit);
        return {
          ok: true,
          tool: "get_canvas",
          data: {
            schemaVersion: doc.schemaVersion,
            ...(doc.id !== undefined ? { id: doc.id } : {}),
            ...(doc.title !== undefined ? { title: doc.title } : {}),
            viewport: doc.viewport,
            nodes: page.items,
            totalNodes: page.total,
            cursor: page.cursor,
            limit: page.limit,
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
            ...(request.includeEdges !== false
              ? { edges: doc.edges, totalEdges: doc.edges.length }
              : { totalEdges: doc.edges.length }),
          },
        };
      }

      case "find_nodes": {
        const doc = store.getState().document;
        const q = request.query?.trim().toLowerCase();
        const filtered = doc.nodes.filter((node) => {
          if (request.nodeType && node.type !== request.nodeType) return false;
          if (request.status && node.data.status !== request.status) {
            return false;
          }
          if (request.parentId && node.parentId !== request.parentId) {
            return false;
          }
          if (q) {
            const label =
              typeof node.data.label === "string"
                ? node.data.label.toLowerCase()
                : "";
            const prompt =
              typeof node.data.params?.prompt === "string"
                ? node.data.params.prompt.toLowerCase()
                : "";
            if (
              !node.id.toLowerCase().includes(q) &&
              !node.type.toLowerCase().includes(q) &&
              !label.includes(q) &&
              !prompt.includes(q)
            ) {
              return false;
            }
          }
          return true;
        });
        const page = paginate(filtered, request.cursor, request.limit);
        return {
          ok: true,
          tool: "find_nodes",
          data: {
            nodes: page.items,
            total: page.total,
            cursor: page.cursor,
            limit: page.limit,
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          },
        };
      }

      case "get_node_tools": {
        const tools = registry.getNodeTools(request.nodeType);
        const page = paginate(tools, request.cursor, request.limit);
        return {
          ok: true,
          tool: "get_node_tools",
          data: {
            tools: page.items,
            total: page.total,
            cursor: page.cursor,
            limit: page.limit,
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          },
        };
      }

      case "add_node": {
        const doc = store.getState().document;
        const typeDef = registry.getNodeType(request.nodeType);
        const size = request.size ?? typeDef?.defaultSize;
        const position =
          request.position ??
          findOpenPosition(doc, {
            ...(size ? { width: size.width, height: size.height } : {}),
            ...(request.parentId ? { parentId: request.parentId } : {}),
          });
        const nodeId = request.id ?? createId(request.nodeType);
        const node: CanvasNode = {
          id: nodeId,
          type: request.nodeType,
          position,
          ...(size ? { size } : {}),
          ...(request.parentId ? { parentId: request.parentId } : {}),
          data: {
            ...(typeDef?.defaultData
              ? structuredClone(typeDef.defaultData)
              : {}),
            ...(request.data ? structuredClone(request.data) : {}),
            ...(request.label !== undefined
              ? { label: request.label }
              : typeDef?.label
                ? { label: typeDef.label }
                : {}),
            ...(request.params !== undefined
              ? { params: structuredClone(request.params) }
              : {}),
          },
        };

        const nextDoc = store.getState().dispatch({ type: "addNode", node });
        const created = nextDoc.nodes.find((item) => item.id === nodeId);
        return {
          ok: true,
          tool: "add_node",
          data: { node: created ?? node },
        };
      }

      case "update_node": {
        const nextDoc = store.getState().dispatch({
          type: "updateNode",
          nodeId: request.nodeId,
          patch: {
            ...(request.label !== undefined ? { label: request.label } : {}),
            ...(request.status !== undefined ? { status: request.status } : {}),
            ...(request.params !== undefined ? { params: request.params } : {}),
            ...(request.data !== undefined ? { data: request.data } : {}),
            ...(request.expanded !== undefined
              ? { expanded: request.expanded }
              : {}),
          },
        });
        const updated = nextDoc.nodes.find(
          (item) => item.id === request.nodeId,
        );
        return {
          ok: true,
          tool: "update_node",
          data: { node: updated },
        };
      }

      case "move_nodes": {
        store.getState().dispatch({
          type: "moveNodes",
          updates: request.updates,
        });
        return {
          ok: true,
          tool: "move_nodes",
          data: {
            updatedNodeIds: request.updates.map((u) => u.nodeId),
          },
        };
      }

      case "delete_nodes": {
        const beforeIds = new Set(
          store.getState().document.nodes.map((node) => node.id),
        );
        const existingTargets = request.nodeIds.filter((id) =>
          beforeIds.has(id),
        );
        if (existingTargets.length > 0) {
          store.getState().dispatch({
            type: "deleteNodes",
            nodeIds: existingTargets,
          });
        }
        return {
          ok: true,
          tool: "delete_nodes",
          data: {
            deletedNodeIds: existingTargets,
            skippedNodeIds: request.nodeIds.filter((id) => !beforeIds.has(id)),
          },
        };
      }

      case "connect_nodes": {
        const doc = store.getState().document;
        const order =
          request.order ??
          doc.edges.filter((edge) => edge.target === request.target).length;
        const edge: CanvasEdge = {
          id: request.id ?? createId("edge"),
          source: request.source,
          sourceHandle: request.sourceHandle,
          target: request.target,
          targetHandle: request.targetHandle,
          order,
          kind: request.kind ?? "data",
          ...(request.label !== undefined ? { label: request.label } : {}),
        };
        store.getState().dispatch({ type: "connectEdge", edge });
        return {
          ok: true,
          tool: "connect_nodes",
          data: { edge },
        };
      }

      case "disconnect_edge": {
        const exists = store
          .getState()
          .document.edges.some((edge) => edge.id === request.edgeId);
        if (exists) {
          store.getState().dispatch({
            type: "disconnectEdge",
            edgeId: request.edgeId,
          });
        }
        return {
          ok: true,
          tool: "disconnect_edge",
          data: { edgeId: request.edgeId, removed: exists },
        };
      }

      case "group_nodes": {
        const groupId = request.groupId ?? createId("group");
        const nextDoc = store.getState().dispatch({
          type: "groupNodes",
          groupId,
          nodeIds: request.nodeIds,
          ...(request.label !== undefined ? { label: request.label } : {}),
          ...(request.padding !== undefined
            ? { padding: request.padding }
            : {}),
        });
        const groupNode = nextDoc.nodes.find((node) => node.id === groupId);
        return {
          ok: true,
          tool: "group_nodes",
          data: { groupId, groupNode },
        };
      }

      case "arrange_canvas": {
        const doc = store.getState().document;
        const positions = computeDagreLayout(doc, {
          ...(request.direction ? { direction: request.direction } : {}),
          ...(request.nodeIds ? { nodeIds: request.nodeIds } : {}),
        });
        if (positions.length > 0) {
          store.getState().dispatch({
            type: "arrangeNodes",
            positions,
          });
        }
        return {
          ok: true,
          tool: "arrange_canvas",
          data: {
            arrangedCount: positions.length,
            positions,
          },
        };
      }

      case "invoke_node_tool": {
        const dispatcher = new NodeActionDispatcher(store, registry, adapter);
        const result = await dispatcher.dispatchTool({
          nodeId: request.nodeId,
          toolName: request.toolName,
          ...(request.args ? { args: request.args } : {}),
        });
        if (!result.ok) {
          return {
            ok: false,
            tool: "invoke_node_tool",
            code: result.code,
            error: result.error,
          };
        }
        return {
          ok: true,
          tool: "invoke_node_tool",
          data: {
            nodeId: result.nodeId,
            nodeType: result.nodeType,
            toolName: result.toolName,
            result: result.result,
          },
        };
      }
    }
  } catch (error) {
    if (error instanceof CanvasCommandError) {
      return {
        ok: false,
        tool: request.tool,
        code: error.code,
        error: error.message,
      };
    }
    return {
      ok: false,
      tool: request.tool,
      code: "INTERNAL_ERROR",
      error: error instanceof Error ? error.message : "Unknown tool error.",
    };
  }
}
