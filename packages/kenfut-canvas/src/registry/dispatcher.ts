import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import { resolveNodeInputs } from "../engine/flow.js";
import type { CanvasStoreApi } from "../engine/store.js";
import type { NodeRegistry } from "./types.js";

export interface DispatchNodeToolRequest {
  nodeId: string;
  toolName: string;
  args?: Record<string, unknown>;
}

export type DispatchNodeToolResponse =
  | {
      ok: true;
      nodeId: string;
      nodeType: string;
      toolName: string;
      result: Record<string, unknown>;
    }
  | {
      ok: false;
      code:
        | "NODE_NOT_FOUND"
        | "TOOL_NOT_FOUND"
        | "INVALID_TOOL_ARGS"
        | "EXECUTION_FAILED";
      error: string;
    };

function validateRequiredArgs(
  parameters: Record<string, unknown>,
  args: Record<string, unknown>,
): string | null {
  const required = parameters.required;
  if (!Array.isArray(required)) return null;
  for (const field of required) {
    if (typeof field === "string" && args[field] === undefined) {
      return `Missing required tool argument "${field}".`;
    }
  }
  return null;
}

export class NodeActionDispatcher {
  constructor(
    private readonly store: CanvasStoreApi,
    private readonly registry: NodeRegistry,
    private readonly adapter?: KenFutCanvasHostAdapter,
  ) {}

  async dispatchTool(
    request: DispatchNodeToolRequest,
  ): Promise<DispatchNodeToolResponse> {
    const doc = this.store.getState().document;
    const node = doc.nodes.find((item) => item.id === request.nodeId);
    if (!node) {
      return {
        ok: false,
        code: "NODE_NOT_FOUND",
        error: `Node "${request.nodeId}" not found.`,
      };
    }

    const registration = this.registry.getNodeToolHandler(
      node.type,
      request.toolName,
    );
    if (!registration) {
      return {
        ok: false,
        code: "TOOL_NOT_FOUND",
        error: `Tool "${request.toolName}" is not registered on node type "${node.type}".`,
      };
    }

    const args = request.args ?? {};
    const validationError = validateRequiredArgs(
      registration.descriptor.parameters,
      args,
    );
    if (validationError) {
      return {
        ok: false,
        code: "INVALID_TOOL_ARGS",
        error: validationError,
      };
    }

    try {
      const resolvedInputs = resolveNodeInputs(doc, node.id);
      const result = await registration.execute({
        node,
        args,
        store: this.store,
        ...(this.adapter ? { adapter: this.adapter } : {}),
        resolvedInputs,
      });
      return {
        ok: true,
        nodeId: node.id,
        nodeType: node.type,
        toolName: request.toolName,
        result,
      };
    } catch (error) {
      return {
        ok: false,
        code: "EXECUTION_FAILED",
        error:
          error instanceof Error
            ? error.message
            : "Node tool execution failed.",
      };
    }
  }
}
