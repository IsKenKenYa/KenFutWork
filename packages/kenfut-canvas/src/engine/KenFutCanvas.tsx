import {
  Background,
  type Connection,
  Controls,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type IsValidConnection,
  MiniMap,
  type Node,
  type NodeChange,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from "react";
import { useStore } from "zustand";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import { createBuiltinNodeTypes } from "../nodes/index.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasNode, CanvasPosition } from "../schema/index.js";
import { CanvasEngineContext } from "./context.js";
import { DefaultCanvasNode } from "./DefaultCanvasNode.js";
import type { CanvasStoreApi } from "./store.js";
import { canConnectPorts } from "./validation.js";

export interface KenFutCanvasProps {
  store: CanvasStoreApi;
  registry?: NodeRegistry;
  adapter?: KenFutCanvasHostAdapter;
  nodeTypes?: NodeTypes;
  edgeTypes?: EdgeTypes;
  onlyRenderVisibleElements?: boolean;
  showMiniMap?: boolean;
  showControls?: boolean;
  showBackground?: boolean;
  className?: string;
  onSelectionChange?: (selection: {
    nodeIds: string[];
    edgeIds: string[];
  }) => void;
  children?: ReactNode;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return target.isContentEditable;
}

function toFlowNode(
  node: CanvasNode,
  selectedIds: Set<string>,
  dragPositions: Record<string, CanvasPosition>,
): Node {
  const position = dragPositions[node.id] ?? node.position;
  return {
    id: node.id,
    type: node.type,
    position,
    data: node.data,
    selected: selectedIds.has(node.id) || Boolean(node.selected),
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    ...(node.extent !== undefined ? { extent: node.extent } : {}),
    ...(node.zIndex !== undefined ? { zIndex: node.zIndex } : {}),
    ...(node.hidden !== undefined ? { hidden: node.hidden } : {}),
    ...(node.size !== undefined
      ? {
          width: node.size.width,
          height: node.size.height,
          style: { width: node.size.width, height: node.size.height },
        }
      : {}),
  };
}

function KenFutCanvasInner(props: KenFutCanvasProps) {
  const {
    store,
    registry,
    nodeTypes,
    edgeTypes,
    onlyRenderVisibleElements = true,
    showMiniMap = true,
    showControls = true,
    showBackground = true,
    className,
    onSelectionChange,
    children,
  } = props;

  const document = useStore(store, (state) => state.document);
  const { fitView } = useReactFlow();

  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [dragPositions, setDragPositions] = useState<
    Record<string, CanvasPosition>
  >({});

  const selectedNodeSet = useMemo(
    () => new Set(selectedNodeIds),
    [selectedNodeIds],
  );
  const selectedEdgeSet = useMemo(
    () => new Set(selectedEdgeIds),
    [selectedEdgeIds],
  );

  const flowNodes = useMemo(
    () =>
      document.nodes.map((node) =>
        toFlowNode(node, selectedNodeSet, dragPositions),
      ),
    [document.nodes, selectedNodeSet, dragPositions],
  );

  const flowEdges: Edge[] = useMemo(
    () =>
      document.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        sourceHandle: edge.sourceHandle,
        target: edge.target,
        targetHandle: edge.targetHandle,
        selected: selectedEdgeSet.has(edge.id),
        ...(edge.label !== undefined ? { label: edge.label } : {}),
        ...(edge.animated !== undefined ? { animated: edge.animated } : {}),
        data: {
          order: edge.order,
          kind: edge.kind,
          ...(edge.dataType !== undefined ? { dataType: edge.dataType } : {}),
        },
      })),
    [document.edges, selectedEdgeSet],
  );

  const mergedNodeTypes = useMemo<NodeTypes>(() => {
    const resolved: NodeTypes = {
      default: DefaultCanvasNode,
      ...createBuiltinNodeTypes(),
    };
    if (registry) {
      for (const def of registry.listNodeTypes()) {
        if (!(def.type in resolved)) {
          resolved[def.type] = DefaultCanvasNode;
        }
      }
    }
    for (const node of document.nodes) {
      if (!(node.type in resolved)) {
        resolved[node.type] = DefaultCanvasNode;
      }
    }
    return {
      ...resolved,
      ...nodeTypes,
    };
  }, [registry, document.nodes, nodeTypes]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const movedUpdates: Array<{ nodeId: string; position: CanvasPosition }> =
        [];
      const removedIds: string[] = [];
      let selectionChanged = false;
      const nextSelected = new Set(selectedNodeIds);

      for (const change of changes) {
        if (change.type === "position") {
          const nextPosition = change.position;
          if (nextPosition) {
            if (change.dragging) {
              setDragPositions((prev) => ({
                ...prev,
                [change.id]: nextPosition,
              }));
            } else {
              setDragPositions((prev) => {
                if (!(change.id in prev)) return prev;
                const copy = { ...prev };
                delete copy[change.id];
                return copy;
              });
              movedUpdates.push({
                nodeId: change.id,
                position: nextPosition,
              });
            }
          }
        } else if (change.type === "remove") {
          removedIds.push(change.id);
          nextSelected.delete(change.id);
          selectionChanged = true;
        } else if (change.type === "select") {
          if (change.selected) {
            nextSelected.add(change.id);
          } else {
            nextSelected.delete(change.id);
          }
          selectionChanged = true;
        }
      }

      if (movedUpdates.length > 0) {
        store.getState().dispatch({
          type: "moveNodes",
          updates: movedUpdates,
        });
      }
      if (removedIds.length > 0) {
        store.getState().dispatch({
          type: "deleteNodes",
          nodeIds: removedIds,
        });
      }
      if (selectionChanged) {
        const nextList = Array.from(nextSelected);
        setSelectedNodeIds(nextList);
        onSelectionChange?.({ nodeIds: nextList, edgeIds: selectedEdgeIds });
      }
    },
    [store, selectedNodeIds, selectedEdgeIds, onSelectionChange],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removedIds: string[] = [];
      let selectionChanged = false;
      const nextSelected = new Set(selectedEdgeIds);

      for (const change of changes) {
        if (change.type === "remove") {
          removedIds.push(change.id);
          nextSelected.delete(change.id);
          selectionChanged = true;
        } else if (change.type === "select") {
          if (change.selected) {
            nextSelected.add(change.id);
          } else {
            nextSelected.delete(change.id);
          }
          selectionChanged = true;
        }
      }

      if (removedIds.length > 0) {
        store.getState().dispatchBatch(
          removedIds.map((edgeId) => ({
            type: "disconnectEdge" as const,
            edgeId,
          })),
        );
      }

      if (selectionChanged) {
        const nextList = Array.from(nextSelected);
        setSelectedEdgeIds(nextList);
        onSelectionChange?.({ nodeIds: selectedNodeIds, edgeIds: nextList });
      }
    },
    [store, selectedNodeIds, selectedEdgeIds, onSelectionChange],
  );

  const isValidConnection = useCallback<IsValidConnection>(
    (connection) => {
      if (!connection.source || !connection.target) return false;
      const currentDoc = store.getState().document;
      return canConnectPorts(
        currentDoc,
        {
          source: connection.source,
          sourceHandle: connection.sourceHandle ?? "out",
          target: connection.target,
          targetHandle: connection.targetHandle ?? "in",
          kind: "data",
        },
        registry,
      ).valid;
    },
    [store, registry],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      const currentDoc = store.getState().document;
      const sourceHandle = connection.sourceHandle ?? "out";
      const targetHandle = connection.targetHandle ?? "in";
      const validation = canConnectPorts(
        currentDoc,
        {
          source: connection.source,
          sourceHandle,
          target: connection.target,
          targetHandle,
          kind: "data",
        },
        registry,
      );
      if (!validation.valid) return;

      const order = currentDoc.edges.filter(
        (edge) => edge.target === connection.target,
      ).length;
      const edgeId = `edge-${connection.source}-${sourceHandle}-${connection.target}-${targetHandle}-${Date.now().toString(36)}`;
      store.getState().dispatch({
        type: "connectEdge",
        edge: {
          id: edgeId,
          source: connection.source,
          sourceHandle,
          target: connection.target,
          targetHandle,
          order,
          kind: "data",
        },
      });
    },
    [store, registry],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (isEditableElement(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod && key === "z" && !event.shiftKey) {
        event.preventDefault();
        store.getState().undo();
        return;
      }

      if (mod && ((key === "z" && event.shiftKey) || key === "y")) {
        event.preventDefault();
        store.getState().redo();
        return;
      }

      if (mod && key === "0") {
        event.preventDefault();
        void fitView({ padding: 0.16, duration: 200 });
        return;
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        if (selectedNodeIds.length > 0 || selectedEdgeIds.length > 0) {
          event.preventDefault();
          const commands = [
            ...selectedEdgeIds.map((edgeId) => ({
              type: "disconnectEdge" as const,
              edgeId,
            })),
            ...(selectedNodeIds.length > 0
              ? [{ type: "deleteNodes" as const, nodeIds: selectedNodeIds }]
              : []),
          ];
          store.getState().dispatchBatch(commands);
          setSelectedNodeIds([]);
          setSelectedEdgeIds([]);
          onSelectionChange?.({ nodeIds: [], edgeIds: [] });
        }
      }
    },
    [store, fitView, selectedNodeIds, selectedEdgeIds, onSelectionChange],
  );

  return (
    <div
      role="application"
      aria-label="KenFutCanvas"
      data-testid="kenfut-canvas-root"
      className={className ? `kfc-canvas-root ${className}` : "kfc-canvas-root"}
      onKeyDown={onKeyDown}
    >
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={mergedNodeTypes}
        {...(edgeTypes ? { edgeTypes } : {})}
        viewport={document.viewport}
        onViewportChange={(viewport) => {
          store.getState().setViewport(viewport);
        }}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(_event, node) => {
          store.getState().setFocusedNode(node.id);
        }}
        onPaneClick={() => {
          store.getState().setFocusedNode(null);
        }}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onlyRenderVisibleElements={onlyRenderVisibleElements}
        deleteKeyCode={null}
        fitView={false}
      >
        {showBackground ? <Background gap={20} size={1} /> : null}
        {showControls ? <Controls /> : null}
        {showMiniMap ? <MiniMap pannable zoomable /> : null}
        {children}
      </ReactFlow>
    </div>
  );
}

export function KenFutCanvas(props: KenFutCanvasProps) {
  const contextValue = useMemo(
    () => ({
      store: props.store,
      ...(props.registry ? { registry: props.registry } : {}),
      ...(props.adapter ? { adapter: props.adapter } : {}),
    }),
    [props.store, props.registry, props.adapter],
  );

  return (
    <CanvasEngineContext.Provider value={contextValue}>
      <ReactFlowProvider>
        <KenFutCanvasInner {...props} />
      </ReactFlowProvider>
    </CanvasEngineContext.Provider>
  );
}
