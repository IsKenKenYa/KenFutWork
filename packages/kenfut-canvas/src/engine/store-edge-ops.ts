import type { Draft } from "immer";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasCommand, CanvasDocument } from "../schema/index.js";
import { CanvasCommandError } from "./errors.js";
import { canConnectPorts } from "./validation.js";

type CommandOf<T extends CanvasCommand["type"]> = Extract<
  CanvasCommand,
  { type: T }
>;

export function applyConnectEdge(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"connectEdge">,
  registry?: NodeRegistry,
): boolean {
  const validation = canConnectPorts(draft, command.edge, registry);
  if (!validation.valid) {
    throw new CanvasCommandError(
      validation.code ?? "INVALID_COMMAND",
      validation.reason ?? "Invalid edge connection.",
    );
  }
  draft.edges.push(structuredClone(command.edge));
  return true;
}

export function applyDisconnectEdge(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"disconnectEdge">,
): boolean {
  const index = draft.edges.findIndex((edge) => edge.id === command.edgeId);
  if (index === -1) return false;
  draft.edges.splice(index, 1);
  return true;
}

export function applyReorderIncomingEdges(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"reorderIncomingEdges">,
): boolean {
  if (!draft.nodes.some((node) => node.id === command.targetNodeId)) {
    throw new CanvasCommandError(
      "NODE_NOT_FOUND",
      `Node "${command.targetNodeId}" not found.`,
    );
  }
  const orderRank = new Map<string, number>();
  command.orderedEdgeIds.forEach((edgeId, idx) => {
    orderRank.set(edgeId, idx);
  });
  const matching = draft.edges.filter(
    (edge) =>
      edge.target === command.targetNodeId &&
      (command.targetHandle === undefined ||
        edge.targetHandle === command.targetHandle),
  );
  if (matching.length === 0) return false;

  let trailing = command.orderedEdgeIds.length;
  let changed = false;
  for (const edge of matching) {
    const nextOrder = orderRank.get(edge.id) ?? trailing++;
    if (edge.order !== nextOrder) {
      edge.order = nextOrder;
      changed = true;
    }
  }
  return changed;
}
