import { Graph, layout } from "@dagrejs/dagre";
import type { CanvasDocument, CanvasPosition } from "../schema/index.js";

export type LayoutDirection = "LR" | "TB" | "RL" | "BT";

export interface DagreLayoutOptions {
  direction?: LayoutDirection;
  nodeWidth?: number;
  nodeHeight?: number;
  rankSep?: number;
  nodeSep?: number;
  marginX?: number;
  marginY?: number;
  nodeIds?: string[];
}

export interface NodeLayoutPosition {
  nodeId: string;
  position: CanvasPosition;
}

const DEFAULT_WIDTH = 260;
const DEFAULT_HEIGHT = 160;

export function computeDagreLayout(
  doc: CanvasDocument,
  options: DagreLayoutOptions = {},
): NodeLayoutPosition[] {
  const targetSet = options.nodeIds ? new Set(options.nodeIds) : null;
  const targetNodes = doc.nodes.filter((node) =>
    targetSet ? targetSet.has(node.id) : node.parentId === undefined,
  );
  if (targetNodes.length === 0) return [];

  const nodeById = new Map(targetNodes.map((node) => [node.id, node]));
  const graph = new Graph();
  graph.setGraph({
    rankdir: options.direction ?? "LR",
    ranksep: options.rankSep ?? 80,
    nodesep: options.nodeSep ?? 48,
    marginx: options.marginX ?? 40,
    marginy: options.marginY ?? 40,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  const fallbackWidth = options.nodeWidth ?? DEFAULT_WIDTH;
  const fallbackHeight = options.nodeHeight ?? DEFAULT_HEIGHT;

  for (const node of targetNodes) {
    graph.setNode(node.id, {
      width: node.size?.width ?? fallbackWidth,
      height: node.size?.height ?? fallbackHeight,
    });
  }

  for (const edge of doc.edges) {
    if (nodeById.has(edge.source) && nodeById.has(edge.target)) {
      graph.setEdge(edge.source, edge.target);
    }
  }

  layout(graph);

  const result: NodeLayoutPosition[] = [];
  for (const node of targetNodes) {
    const positioned = graph.node(node.id) as
      | { x: number; y: number; width: number; height: number }
      | undefined;
    if (!positioned) continue;
    const width = node.size?.width ?? fallbackWidth;
    const height = node.size?.height ?? fallbackHeight;
    result.push({
      nodeId: node.id,
      position: {
        x: Math.round(positioned.x - width / 2),
        y: Math.round(positioned.y - height / 2),
      },
    });
  }

  return result;
}

export interface FindOpenPositionOptions {
  width?: number;
  height?: number;
  gap?: number;
  anchor?: CanvasPosition;
  parentId?: string;
  columns?: number;
}

interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectsOverlap(a: BoxRect, b: BoxRect, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

export function findOpenPosition(
  doc: CanvasDocument,
  options: FindOpenPositionOptions = {},
): CanvasPosition {
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  const gap = options.gap ?? 32;
  const anchor = options.anchor ?? { x: 80, y: 80 };
  const columns = Math.max(1, options.columns ?? 5);

  const siblings = doc.nodes.filter((node) =>
    options.parentId === undefined
      ? node.parentId === undefined
      : node.parentId === options.parentId,
  );

  const occupied: BoxRect[] = siblings.map((node) => ({
    x: node.position.x,
    y: node.position.y,
    width: node.size?.width ?? DEFAULT_WIDTH,
    height: node.size?.height ?? DEFAULT_HEIGHT,
  }));

  const stepX = width + gap;
  const stepY = height + gap;
  const maxAttempts = Math.max(200, (occupied.length + 1) * columns * 2);

  for (let index = 0; index < maxAttempts; index += 1) {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const candidate: BoxRect = {
      x: anchor.x + col * stepX,
      y: anchor.y + row * stepY,
      width,
      height,
    };
    const collides = occupied.some((box) => rectsOverlap(candidate, box, gap));
    if (!collides) {
      return { x: candidate.x, y: candidate.y };
    }
  }

  // 保底放置于所有兄弟节点下方，避免极端拥挤时重叠。
  const maxBottom = occupied.reduce(
    (max, box) => Math.max(max, box.y + box.height),
    anchor.y,
  );
  return { x: anchor.x, y: maxBottom + gap };
}
