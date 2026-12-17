import {
  type CanvasStoreApi,
  executeCanvasTool,
  type KenFutCanvasHostAdapter,
  type NodeRegistry,
} from "@kenfut/canvas";
import type { WebSocketHandle } from "../../hooks/use-websocket";
import { renderDocumentScreenshot } from "./kenfut-canvas-screenshot";

export interface RegisterKenFutCanvasRpcOptions {
  ws: Pick<WebSocketHandle, "registerRPC">;
  store: CanvasStoreApi;
  registry: NodeRegistry;
  adapter: KenFutCanvasHostAdapter;
  getSelectedNodeIds: () => string[];
  getContainerSize: () => { width: number; height: number } | undefined;
  ensurePrevis3D?: (() => Promise<void>) | undefined;
}

/**
 * 注册 KenFutCanvas 宿主 WS RPC 处理器：
 * 包括画布视觉截图（`canvas.screenshot`）及委托 `@kenfut/canvas` 执行的
 * 节点工具发现与调用（`canvas.get_node_tools`、`canvas.invoke_node_tool`）。
 */
export function registerKenFutCanvasRpcHandlers(
  options: RegisterKenFutCanvasRpcOptions,
): () => void {
  const {
    ws,
    store,
    registry,
    adapter,
    getSelectedNodeIds,
    getContainerSize,
    ensurePrevis3D,
  } = options;

  const unsubScreenshot = ws.registerRPC(
    "canvas.screenshot",
    async (params) => {
      const containerSize = getContainerSize();
      const typed = params as {
        mode?: string;
        region?: { x: number; y: number; width: number; height: number };
        max_dimension?: number;
      };
      return renderDocumentScreenshot(store.getState().document, {
        ...(typed.mode ? { mode: typed.mode } : {}),
        ...(typed.region ? { region: typed.region } : {}),
        ...(typed.max_dimension !== undefined
          ? { max_dimension: typed.max_dimension }
          : {}),
        selectedIds: new Set(getSelectedNodeIds()),
        ...(containerSize ? { containerSize } : {}),
      });
    },
  );

  const unsubGetNodeTools = ws.registerRPC(
    "canvas.get_node_tools",
    async (params) => {
      const nodeTypeRaw = params.nodeType ?? params.node_type;
      const nodeType =
        typeof nodeTypeRaw === "string" && nodeTypeRaw.trim()
          ? nodeTypeRaw.trim()
          : undefined;
      if (!nodeType || nodeType === "previs3d") {
        await ensurePrevis3D?.();
      }
      const response = await executeCanvasTool(
        store,
        registry,
        {
          tool: "get_node_tools",
          ...(nodeType ? { nodeType } : {}),
          ...(typeof params.cursor === "number"
            ? { cursor: params.cursor }
            : {}),
          ...(typeof params.limit === "number" ? { limit: params.limit } : {}),
        },
        adapter,
      );
      if (!response.ok) {
        return {
          ok: false,
          code: response.code,
          error: response.error,
        };
      }
      return {
        ok: true,
        ...response.data,
      };
    },
  );

  const unsubInvokeNodeTool = ws.registerRPC(
    "canvas.invoke_node_tool",
    async (params) => {
      const nodeIdRaw = params.nodeId ?? params.node_id;
      const toolNameRaw = params.toolName ?? params.tool_name;
      const nodeId = typeof nodeIdRaw === "string" ? nodeIdRaw : "";
      const toolName = typeof toolNameRaw === "string" ? toolNameRaw : "";
      const args =
        params.args &&
        typeof params.args === "object" &&
        !Array.isArray(params.args)
          ? (params.args as Record<string, unknown>)
          : undefined;

      const targetNode = store
        .getState()
        .document.nodes.find((node) => node.id === nodeId);
      if (targetNode?.type === "previs3d") {
        await ensurePrevis3D?.();
      }

      const response = await executeCanvasTool(
        store,
        registry,
        {
          tool: "invoke_node_tool",
          nodeId,
          toolName,
          ...(args ? { args } : {}),
        },
        adapter,
      );
      if (!response.ok) {
        return {
          ok: false,
          code: response.code,
          error: response.error,
        };
      }
      return {
        ok: true,
        ...response.data,
      };
    },
  );

  return () => {
    unsubScreenshot();
    unsubGetNodeTools();
    unsubInvokeNodeTool();
  };
}
