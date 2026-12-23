import { randomUUID } from "node:crypto";
import type { CanvasEdge, CanvasNode } from "@kenfutwork/shared";

export const DEFAULT_NODE_SIZES: Readonly<
  Record<string, { width: number; height: number }>
> = {
  group: { width: 640, height: 420 },
  text: { width: 320, height: 200 },
  image: { width: 320, height: 240 },
  video: { width: 360, height: 240 },
  audio: { width: 320, height: 140 },
  "image-gen": { width: 340, height: 280 },
  "video-gen": { width: 340, height: 280 },
  "audio-gen": { width: 320, height: 240 },
  "frame-analysis": { width: 300, height: 240 },
  motion: { width: 320, height: 290 },
  annotation: { width: 260, height: 160 },
  previs3d: { width: 400, height: 300 },
};

const FALLBACK_NODE_SIZE = { width: 280, height: 180 };
const AUTO_LAYOUT_X_GAP = 80;
const AUTO_LAYOUT_Y_GAP = 48;

export type HandlerResult = {
  description: string;
  createdId?: string;
};

export function generateId(): string {
  return randomUUID().replace(/-/gu, "").slice(0, 16);
}

/** 与前端 resolveNodeInputs 保持一致的入边稳定排序。 */
export function compareIncomingEdges(a: CanvasEdge, b: CanvasEdge): number {
  return (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id);
}

export function defaultSizeForNodeType(type: string): {
  width: number;
  height: number;
} {
  return DEFAULT_NODE_SIZES[type] ?? FALLBACK_NODE_SIZE;
}

export function getNodeBounds(node: CanvasNode): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const fallback = defaultSizeForNodeType(node.type);
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.size?.width ?? fallback.width,
    height: node.size?.height ?? fallback.height,
  };
}

export function findNode(
  nodes: readonly CanvasNode[],
  id: string | undefined,
): CanvasNode | undefined {
  if (!id) return undefined;
  return nodes.find((node) => node.id === id && !node.hidden);
}

export function shortNodeLabel(node: CanvasNode): string {
  const label = typeof node.data.label === "string" ? node.data.label : "";
  if (label) {
    const clipped = label.length > 24 ? `${label.slice(0, 21)}...` : label;
    return `${node.type}(${node.id}, "${clipped}")`;
  }
  return `${node.type}(${node.id})`;
}

/** 估算中英文混排文本宽度（用于文本与标注节点自动计算建议尺寸）。 */
export function measureTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const isCJK =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0x3040 && code <= 0x309f) ||
      (code >= 0x30a0 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x20000 && code <= 0x2a6df);
    width += isCJK ? fontSize * 1.05 : fontSize * 0.65;
  }
  return width * 1.15;
}

/** 检查添加 source → target 的 data 边是否会构成有向环。 */
export function wouldCreateCycle(
  edges: readonly CanvasEdge[],
  source: string,
  target: string,
): boolean {
  if (source === target) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.source) ?? [];
    list.push(edge.target);
    adjacency.set(edge.source, list);
  }
  // 若从 target 已可达 source，再加 source → target 即形成环。
  const visited = new Set<string>();
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    if (current === source) return true;
    visited.add(current);
    for (const next of adjacency.get(current) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

/** 基于有向边对节点集合执行分层（DAG 左→右）自动排布。 */
export function computeTopologicalNodePositions(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  options?: {
    includeChildren?: boolean;
    originX?: number;
    originY?: number;
  },
): Map<string, { x: number; y: number }> {
  const topLevel = options?.includeChildren
    ? nodes.filter((node) => !node.hidden)
    : nodes.filter((node) => !node.hidden && !node.parentId);
  const topIds = new Set(topLevel.map((node) => node.id));
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of topLevel) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of edges) {
    if (!topIds.has(edge.source) || !topIds.has(edge.target)) continue;
    outgoing.get(edge.source)?.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const layerByNode = new Map<string, number>();
  const queue = topLevel
    .filter((node) => (inDegree.get(node.id) ?? 0) === 0)
    .map((node) => node.id);
  for (const id of queue) layerByNode.set(id, 0);

  let cursor = 0;
  while (cursor < queue.length) {
    const current = queue[cursor++];
    if (!current) continue;
    const currentLayer = layerByNode.get(current) ?? 0;
    for (const next of outgoing.get(current) ?? []) {
      const candidateLayer = currentLayer + 1;
      if (candidateLayer > (layerByNode.get(next) ?? 0)) {
        layerByNode.set(next, candidateLayer);
      }
      const remaining = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) {
        queue.push(next);
      }
    }
  }

  for (const node of topLevel) {
    if (!layerByNode.has(node.id)) {
      layerByNode.set(node.id, 0);
    }
  }

  const layers = new Map<number, CanvasNode[]>();
  for (const node of topLevel) {
    const layer = layerByNode.get(node.id) ?? 0;
    const list = layers.get(layer) ?? [];
    list.push(node);
    layers.set(layer, list);
  }

  const positions = new Map<string, { x: number; y: number }>();
  const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
  let currentX = options?.originX ?? 0;
  const originY = options?.originY ?? 0;
  for (const layer of sortedLayers) {
    const column = layers.get(layer) ?? [];
    let currentY = originY;
    let maxColWidth = 0;
    for (const node of column) {
      const bounds = getNodeBounds(node);
      positions.set(node.id, { x: currentX, y: currentY });
      currentY += bounds.height + AUTO_LAYOUT_Y_GAP;
      if (bounds.width > maxColWidth) maxColWidth = bounds.width;
    }
    currentX += maxColWidth + AUTO_LAYOUT_X_GAP;
  }

  return positions;
}

export function getAbsoluteNodePosition(
  node: CanvasNode,
  nodeMap: ReadonlyMap<string, CanvasNode>,
): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const visited = new Set<string>([node.id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = nodeMap.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}
