import { useMemo } from "react";
import { useStore } from "zustand";
import type {
  CanvasDocument,
  CanvasEdgeKind,
  NodeOutputItem,
} from "../schema/index.js";
import type { CanvasStoreApi } from "./store.js";

export interface ResolvedInputItem {
  edgeId: string;
  order: number;
  sourceNodeId: string;
  sourceHandle: string;
  targetHandle: string;
  kind: CanvasEdgeKind;
  output: NodeOutputItem | undefined;
}

export interface ResolvedReferenceItem {
  refIndex: number;
  edgeId: string;
  order: number;
  sourceNodeId: string;
  sourceHandle: string;
  targetHandle: string;
  kind: CanvasEdgeKind;
  output: NodeOutputItem | undefined;
}

export interface ResolvedNodeInputs {
  nodeId: string;
  ordered: ResolvedInputItem[];
  byHandle: Record<string, ResolvedInputItem[]>;
  references: ResolvedReferenceItem[];
  explicitInputs: Record<string, unknown>;
}

const EMPTY_OUTPUTS: Record<string, NodeOutputItem> = {};

export function resolveNodeInputs(
  doc: Pick<CanvasDocument, "nodes" | "edges">,
  nodeId: string,
): ResolvedNodeInputs {
  const targetNode = doc.nodes.find((node) => node.id === nodeId);
  const nodeById = new Map(doc.nodes.map((node) => [node.id, node]));

  const incomingEdges = doc.edges
    .filter((edge) => edge.target === nodeId)
    .slice()
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  const ordered: ResolvedInputItem[] = [];
  const byHandle: Record<string, ResolvedInputItem[]> = {};
  const references: ResolvedReferenceItem[] = [];

  for (let index = 0; index < incomingEdges.length; index += 1) {
    const edge = incomingEdges[index];
    if (!edge) continue;
    const sourceNode = nodeById.get(edge.source);
    const output = sourceNode?.data.outputs?.[edge.sourceHandle];
    const item: ResolvedInputItem = {
      edgeId: edge.id,
      order: edge.order,
      sourceNodeId: edge.source,
      sourceHandle: edge.sourceHandle,
      targetHandle: edge.targetHandle,
      kind: edge.kind,
      output,
    };
    ordered.push(item);
    const existingList = byHandle[edge.targetHandle];
    if (existingList) {
      existingList.push(item);
    } else {
      byHandle[edge.targetHandle] = [item];
    }
    references.push({
      refIndex: index + 1,
      ...item,
    });
  }

  return {
    nodeId,
    ordered,
    byHandle,
    references,
    explicitInputs: targetNode?.data.inputs ?? {},
  };
}

export function useNodeInputs(
  store: CanvasStoreApi,
  nodeId: string,
): ResolvedNodeInputs {
  // 分别订阅 nodes 与 edges，避免纯视口平移/缩放替换 document 引用时触发全图重算。
  const nodes = useStore(store, (state) => state.document.nodes);
  const edges = useStore(store, (state) => state.document.edges);
  return useMemo(
    () => resolveNodeInputs({ nodes, edges }, nodeId),
    [nodes, edges, nodeId],
  );
}

export function useNodeOutputs(
  store: CanvasStoreApi,
  nodeId: string,
): Record<string, NodeOutputItem> {
  return useStore(
    store,
    (state) =>
      state.document.nodes.find((node) => node.id === nodeId)?.data.outputs ??
      EMPTY_OUTPUTS,
  );
}
