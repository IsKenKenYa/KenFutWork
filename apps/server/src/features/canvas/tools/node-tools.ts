import { z } from "zod";
import type { ToolDefinition } from "../../../kernel/types.js";
import type { ConnectionManager } from "../../../ws/connection-manager.js";
import type { LocalInstanceService } from "../../local-instance/types.js";
import { resolveCanvasActor } from "../canvas-actor.js";
import type { CanvasDocumentAccess } from "../document-access.js";
import type { CanvasRpcGrantRegistry } from "../rpc-grant.js";

const DEFAULT_NODE_TOOL_RPC_TIMEOUT_MS = 30_000;

const getNodeToolsSchema = z.object({
  canvas_id: z
    .uuid({ error: "画布引用无效，请从项目画布列表重新选择。" })
    .optional()
    .describe(
      "Target canvas document ID in the current project; defaults to the input canvas.",
    ),
  node_type: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional node type filter (e.g. 'image-gen', 'video-gen', 'video', 'frame-analysis', 'previs3d').",
    ),
});

const invokeNodeToolSchema = z.object({
  canvas_id: z
    .uuid({ error: "画布引用无效，请从项目画布列表重新选择。" })
    .optional()
    .describe(
      "Target canvas document ID in the current project; defaults to the input canvas.",
    ),
  node_id: z.string().min(1).describe("Target node ID on the active canvas."),
  tool_name: z
    .string()
    .min(1)
    .describe("Node tool name discovered via get_node_tools."),
  args: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Tool arguments object matching the node tool parameter schema."),
});

export interface NodeToolsDeps {
  connectionManager: ConnectionManager;
  localInstance: LocalInstanceService;
  documentAccess: Pick<CanvasDocumentAccess, "authorize">;
  rpcGrantRegistry?: Pick<CanvasRpcGrantRegistry, "issue"> | undefined;
  rpcTimeoutMs?: number;
}

/**
 * `get_node_tools`（design preset）：查询当前已连接画布客户端注册的节点工具清单。
 */
export function createGetNodeToolsToolDefinition(
  deps: NodeToolsDeps,
): ToolDefinition {
  const timeout = deps.rpcTimeoutMs ?? DEFAULT_NODE_TOOL_RPC_TIMEOUT_MS;
  return {
    name: "get_node_tools",
    description:
      "Discover node-level tools registered on the connected KenFutCanvas client (e.g. generate, extract_frame, set_scene_layout, analyze_video). Optionally filter by node_type.",
    scope: "design",
    access: "read",
    zodSchema: getNodeToolsSchema,
    parameters: z.toJSONSchema(getNodeToolsSchema),
    execute: async (args, execCtx) => {
      const input = getNodeToolsSchema.parse(args);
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
        "read",
        canvasId,
      );
      const result = await deps.connectionManager.rpcCanvas(
        actor.instanceId,
        canvasId,
        "canvas.get_node_tools",
        input.node_type ? { nodeType: input.node_type } : {},
        timeout,
      );
      return JSON.stringify(result);
    },
  };
}

/**
 * `invoke_node_tool`（design preset）：在已连接画布客户端的指定节点上执行节点工具。
 */
export function createInvokeNodeToolDefinition(
  deps: NodeToolsDeps,
): ToolDefinition {
  const timeout = deps.rpcTimeoutMs ?? DEFAULT_NODE_TOOL_RPC_TIMEOUT_MS;
  return {
    name: "invoke_node_tool",
    description:
      "Invoke a node-level tool on a specific node inside the connected KenFutCanvas client (discovered via get_node_tools).",
    scope: "design",
    access: "write",
    zodSchema: invokeNodeToolSchema,
    parameters: z.toJSONSchema(invokeNodeToolSchema),
    execute: async (args, execCtx) => {
      const input = invokeNodeToolSchema.parse(args);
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
      const taskId = execCtx.scopeHandle?.describe().taskId;
      const effectiveArgs =
        input.tool_name === "generate"
          ? { ...(input.args ?? {}), enqueueOnly: true }
          : input.args;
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
        const result = await deps.connectionManager.rpcCanvas(
          actor.instanceId,
          canvasId,
          "canvas.invoke_node_tool",
          {
            nodeId: input.node_id,
            toolName: input.tool_name,
            ...(taskId ? { taskId } : {}),
            ...(issued ? { rpcGrantId: issued.grant.grantId } : {}),
            enqueueOnly: true,
            ...(effectiveArgs ? { args: effectiveArgs } : {}),
          },
          timeout,
        );
        return JSON.stringify(result);
      } finally {
        issued?.revoke();
      }
    },
  };
}
