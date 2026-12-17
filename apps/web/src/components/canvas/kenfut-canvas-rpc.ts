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
  syncToRevision?: ((expectedRevision: string) => Promise<void>) | undefined;
  createScopedAdapter?:
    | ((scope: {
        taskId?: string | undefined;
        rpcGrantId?: string | undefined;
      }) => KenFutCanvasHostAdapter)
    | undefined;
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
    syncToRevision,
    createScopedAdapter,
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
      const expectedRevisionRaw =
        params.expectedRevision ?? params.expected_revision;
      const taskIdRaw = params.taskId ?? params.task_id;
      const rpcGrantIdRaw = params.rpcGrantId ?? params.rpc_grant_id;
      const enqueueOnlyRaw = params.enqueueOnly ?? params.enqueue_only;
      const nodeId = typeof nodeIdRaw === "string" ? nodeIdRaw : "";
      const toolName = typeof toolNameRaw === "string" ? toolNameRaw : "";
      const expectedRevision =
        typeof expectedRevisionRaw === "string" && expectedRevisionRaw.trim()
          ? expectedRevisionRaw.trim()
          : undefined;
      const taskId =
        typeof taskIdRaw === "string" && taskIdRaw.trim()
          ? taskIdRaw.trim()
          : undefined;
      const rpcGrantId =
        typeof rpcGrantIdRaw === "string" && rpcGrantIdRaw.trim()
          ? rpcGrantIdRaw.trim()
          : undefined;
      const args =
        params.args &&
        typeof params.args === "object" &&
        !Array.isArray(params.args)
          ? (params.args as Record<string, unknown>)
          : undefined;
      const effectiveArgs =
        enqueueOnlyRaw === true ? { ...(args ?? {}), enqueueOnly: true } : args;

      if (expectedRevision && syncToRevision) {
        try {
          await syncToRevision(expectedRevision);
        } catch (error) {
          return {
            ok: false,
            code: "revision_sync_failed",
            error:
              error instanceof Error ? error.message : "同步画布最新版本失败",
          };
        }
      }

      const targetNode = store
        .getState()
        .document.nodes.find((node) => node.id === nodeId);
      if (targetNode?.type === "previs3d") {
        await ensurePrevis3D?.();
      }

      const scopedAdapter =
        (taskId || rpcGrantId) && createScopedAdapter
          ? createScopedAdapter({ taskId, rpcGrantId })
          : adapter;

      const response = await executeCanvasTool(
        store,
        registry,
        {
          tool: "invoke_node_tool",
          nodeId,
          toolName,
          ...(effectiveArgs ? { args: effectiveArgs } : {}),
        },
        scopedAdapter,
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
