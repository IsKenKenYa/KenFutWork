"use client";

import {
  type CanvasNode,
  type CanvasPosition,
  type CanvasStoreApi,
  computeDagreLayout,
  findOpenPosition,
  type KenFutCanvasHostAdapter,
  type NodeOutputItem,
  type NodeRegistry,
} from "@kenfut/canvas";
import type { CanvasContent } from "@kenfutwork/shared";
import {
  type DragEvent,
  type MutableRefObject,
  useCallback,
  useEffect,
} from "react";
import type { CanvasSelectedElement } from "../../lib/canvas-editor-bridge";
import { resolveAbsoluteNodePosition } from "./kenfut-canvas-screenshot";

export interface KenFutCanvasHostActions {
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  duplicateSelected: () => void;
  fitView: () => void;
  autoLayout: () => void;
  importImageFile: (file: File) => Promise<void>;
  exportDocument: () => CanvasContent;
}

export const PREVIS3D_NODE_TYPE = "previs3d";

function createNodeId(prefix: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}-${suffix}`;
}

function toSelectedCanvasElement(node: CanvasNode): CanvasSelectedElement {
  const outputs = node.data.outputs
    ? Object.fromEntries(
        Object.entries(node.data.outputs).map(([key, item]) => [
          key,
          {
            id: item.id,
            kind: item.kind,
            ...(item.assetId ? { assetId: item.assetId } : {}),
            ...(item.label ? { label: item.label } : {}),
            ...(item.text ? { text: item.text.slice(0, 200) } : {}),
            ...(item.url && !item.url.startsWith("data:")
              ? { url: item.url }
              : {}),
          },
        ]),
      )
    : undefined;
  return {
    id: node.id,
    type: node.type,
    position: node.position,
    ...(node.size ? { size: node.size } : {}),
    ...(node.parentId ? { parentId: node.parentId } : {}),
    data: {
      ...(typeof node.data.label === "string"
        ? { label: node.data.label }
        : {}),
      ...(node.data.status ? { status: node.data.status } : {}),
      ...(node.data.params ? { params: node.data.params } : {}),
      ...(outputs ? { outputs } : {}),
    },
  };
}

export interface UseKenFutCanvasActionsOptions {
  canvasId: string;
  store: CanvasStoreApi;
  registry: NodeRegistry;
  adapter: KenFutCanvasHostAdapter;
  containerRef: MutableRefObject<HTMLElement | null>;
  selectedNodeIdsRef: MutableRefObject<string[]>;
  onSelectionIdsChangeRef: MutableRefObject<
    ((nodeIds: string[]) => void) | undefined
  >;
  onSelectionChangeRef: MutableRefObject<
    ((elements: CanvasSelectedElement[]) => void) | undefined
  >;
  onHostActionsReady?:
    | ((actions: KenFutCanvasHostActions | null) => void)
    | undefined;
  ensurePrevis3D: () => Promise<void>;
}

/**
 * 封装画布节点创建、视口自适应、自动布局、媒体拖入上传及选区同步回调。
 */
export function useKenFutCanvasActions(options: UseKenFutCanvasActionsOptions) {
  const {
    canvasId,
    store,
    registry,
    adapter,
    containerRef,
    selectedNodeIdsRef,
    onSelectionIdsChangeRef,
    onSelectionChangeRef,
    onHostActionsReady,
    ensurePrevis3D,
  } = options;

  const addCanvasNode = useCallback(
    async (type: string, position?: CanvasPosition) => {
      if (type === PREVIS3D_NODE_TYPE) await ensurePrevis3D();
      const doc = store.getState().document;
      const def = registry.getNodeType(type);
      const size = def?.defaultSize ?? { width: 280, height: 220 };
      const resolvedPosition = position ?? findOpenPosition(doc, size);
      const nodeId = createNodeId(type);
      store.getState().dispatch({
        type: "addNode",
        node: {
          id: nodeId,
          type,
          position: resolvedPosition,
          size,
          data: {
            ...(def?.defaultData ? structuredClone(def.defaultData) : {}),
            label: def?.label ?? type,
            status: "idle",
          },
        },
      });
      store.getState().setFocusedNode(nodeId);
    },
    [ensurePrevis3D, registry, store],
  );

  const fitView = useCallback(() => {
    const doc = store.getState().document;
    const rect = containerRef.current?.getBoundingClientRect();
    const viewW = rect?.width || 1200;
    const viewH = rect?.height || 760;
    if (doc.nodes.length === 0) {
      store.getState().setViewport({ x: 0, y: 0, zoom: 1 });
      return;
    }
    const boxes = doc.nodes.map((node) => {
      const pos = resolveAbsoluteNodePosition(doc.nodes, node);
      return {
        x: pos.x,
        y: pos.y,
        w: node.size?.width ?? 280,
        h: node.size?.height ?? 200,
      };
    });
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const contentW = Math.max(
      100,
      Math.max(...boxes.map((b) => b.x + b.w)) - minX,
    );
    const contentH = Math.max(
      100,
      Math.max(...boxes.map((b) => b.y + b.h)) - minY,
    );
    const zoom = Math.max(
      0.2,
      Math.min(
        1.2,
        Math.min((viewW - 120) / contentW, (viewH - 120) / contentH),
      ),
    );
    store.getState().setViewport({
      x: (viewW - contentW * zoom) / 2 - minX * zoom,
      y: (viewH - contentH * zoom) / 2 - minY * zoom,
      zoom,
    });
  }, [containerRef, store]);

  const autoLayout = useCallback(() => {
    const doc = store.getState().document;
    if (doc.nodes.length === 0) return;
    const updates = computeDagreLayout(doc);
    if (updates.length > 0) {
      store.getState().dispatch({ type: "moveNodes", updates });
    }
  }, [store]);

  const duplicateSelected = useCallback(() => {
    const selectedIds = new Set(selectedNodeIdsRef.current);
    if (selectedIds.size === 0) return;
    const commands = store
      .getState()
      .document.nodes.filter((node) => selectedIds.has(node.id))
      .map((node) => ({
        type: "addNode" as const,
        node: {
          ...structuredClone(node),
          id: createNodeId(node.type),
          position: { x: node.position.x + 36, y: node.position.y + 36 },
          selected: false,
        },
      }));
    if (commands.length > 0) store.getState().dispatchBatch(commands);
  }, [selectedNodeIdsRef, store]);

  const importMediaFile = useCallback(
    async (
      file: File,
      kind: "image" | "video" | "audio",
      defaultLabel: string,
    ) => {
      const nodeId = createNodeId(kind);
      const size =
        kind === "image"
          ? { width: 270, height: 220 }
          : { width: 280, height: 220 };
      const position = findOpenPosition(store.getState().document, size);
      const uploaded = await adapter.assets.uploadAsset({
        canvasId,
        nodeId,
        fileName: file.name,
        mimeType:
          file.type ||
          (kind === "image" ? "image/png" : "application/octet-stream"),
        data: file,
      });
      const outputItem: NodeOutputItem = {
        id: uploaded.assetId,
        kind,
        url: uploaded.url,
        mimeType: uploaded.mimeType,
        assetId: uploaded.assetId,
        label: file.name,
      };
      store.getState().dispatch({
        type: "addNode",
        node: {
          id: nodeId,
          type: kind,
          position,
          size,
          data: {
            label: file.name || defaultLabel,
            status: "succeeded",
            outputs: { [kind]: outputItem },
          },
        },
      });
    },
    [adapter.assets, canvasId, store],
  );

  const importImageFile = useCallback(
    (file: File) => importMediaFile(file, "image", "图像"),
    [importMediaFile],
  );

  useEffect(() => {
    if (!onHostActionsReady) return;
    onHostActionsReady({
      undo: () => {
        store.getState().undo();
      },
      redo: () => {
        store.getState().redo();
      },
      canUndo: () => store.getState().canUndo(),
      canRedo: () => store.getState().canRedo(),
      duplicateSelected,
      fitView,
      autoLayout,
      importImageFile,
      exportDocument: () => store.getState().document,
    });
    return () => {
      onHostActionsReady(null);
    };
  }, [
    autoLayout,
    duplicateSelected,
    fitView,
    importImageFile,
    onHostActionsReady,
    store,
  ]);

  const handleSelectionChange = useCallback(
    (selection: { nodeIds: string[]; edgeIds: string[] }) => {
      selectedNodeIdsRef.current = selection.nodeIds;
      onSelectionIdsChangeRef.current?.(selection.nodeIds);
      const selectedSet = new Set(selection.nodeIds);
      const nodes = store
        .getState()
        .document.nodes.filter((node) => selectedSet.has(node.id))
        .map(toSelectedCanvasElement);
      onSelectionChangeRef.current?.(nodes);
    },
    [onSelectionChangeRef, onSelectionIdsChangeRef, selectedNodeIdsRef, store],
  );

  const handleDrop = useCallback(
    async (event: DragEvent<HTMLElement>) => {
      const files = Array.from(event.dataTransfer?.files ?? []).filter(
        (file) =>
          file.type.startsWith("image/") ||
          file.type.startsWith("video/") ||
          file.type.startsWith("audio/"),
      );
      if (files.length === 0) return;
      event.preventDefault();
      for (const file of files) {
        if (file.type.startsWith("image/")) {
          await importImageFile(file);
        } else if (file.type.startsWith("video/")) {
          await importMediaFile(file, "video", "视频");
        } else {
          await importMediaFile(file, "audio", "音频");
        }
      }
    },
    [importImageFile, importMediaFile],
  );

  return {
    addCanvasNode,
    fitView,
    autoLayout,
    handleSelectionChange,
    handleDrop,
  };
}
