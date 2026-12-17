import { current, type Draft } from "immer";
import type {
  CanvasCommand,
  CanvasDocument,
  CanvasNode,
} from "../schema/index.js";
import { CanvasCommandError } from "./errors.js";

type CommandOf<T extends CanvasCommand["type"]> = Extract<
  CanvasCommand,
  { type: T }
>;

export function getAbsolutePosition(
  nodes: CanvasNode[],
  node: CanvasNode,
): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let currentParentId = node.parentId;
  const visited = new Set<string>([node.id]);
  while (currentParentId) {
    if (visited.has(currentParentId)) break;
    visited.add(currentParentId);
    const parent = nodes.find((item) => item.id === currentParentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    currentParentId = parent.parentId;
  }
  return { x, y };
}

export function applyAddNode(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"addNode">,
): boolean {
  if (draft.nodes.some((node) => node.id === command.node.id)) {
    throw new CanvasCommandError(
      "DUPLICATE_NODE_ID",
      `Node "${command.node.id}" already exists.`,
    );
  }
  if (
    command.node.parentId &&
    !draft.nodes.some((node) => node.id === command.node.parentId)
  ) {
    throw new CanvasCommandError(
      "GROUP_NOT_FOUND",
      `Parent node "${command.node.parentId}" does not exist.`,
    );
  }
  draft.nodes.push(structuredClone(command.node));
  return true;
}

export function applyUpdateNode(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"updateNode">,
): boolean {
  const node = draft.nodes.find((item) => item.id === command.nodeId);
  if (!node) {
    throw new CanvasCommandError(
      "NODE_NOT_FOUND",
      `Node "${command.nodeId}" not found.`,
    );
  }
  const { patch } = command;
  if (patch.type !== undefined) node.type = patch.type;
  if (patch.selected !== undefined) node.selected = patch.selected;
  if (patch.hidden !== undefined) node.hidden = patch.hidden;
  if (patch.parentId !== undefined) {
    if (patch.parentId === null) {
      delete node.parentId;
    } else {
      if (
        patch.parentId === node.id ||
        !draft.nodes.some((item) => item.id === patch.parentId)
      ) {
        throw new CanvasCommandError(
          "GROUP_NOT_FOUND",
          `Invalid parentId "${patch.parentId}" for node "${node.id}".`,
        );
      }
      node.parentId = patch.parentId;
    }
  }
  if (patch.extent !== undefined) {
    if (patch.extent === null) {
      delete node.extent;
    } else {
      node.extent = patch.extent;
    }
  }
  if (patch.data !== undefined) {
    Object.assign(node.data, structuredClone(patch.data));
  }
  if (patch.label !== undefined) node.data.label = patch.label;
  if (patch.status !== undefined) node.data.status = patch.status;
  if (patch.expanded !== undefined) node.data.expanded = patch.expanded;
  if (patch.error !== undefined) {
    if (patch.error === null) {
      delete node.data.error;
    } else {
      node.data.error = patch.error;
    }
  }
  if (patch.params !== undefined) {
    node.data.params = {
      ...(node.data.params ?? {}),
      ...structuredClone(patch.params),
    };
  }
  return true;
}

export function applyMoveNodes(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"moveNodes">,
): boolean {
  if (command.updates.length === 0) return false;
  let changed = false;
  for (const update of command.updates) {
    const node = draft.nodes.find((item) => item.id === update.nodeId);
    if (!node) {
      throw new CanvasCommandError(
        "NODE_NOT_FOUND",
        `Node "${update.nodeId}" not found.`,
      );
    }
    if (
      node.position.x !== update.position.x ||
      node.position.y !== update.position.y
    ) {
      node.position.x = update.position.x;
      node.position.y = update.position.y;
      changed = true;
    }
    if (update.parentId !== undefined) {
      if (update.parentId === null && node.parentId !== undefined) {
        delete node.parentId;
        delete node.extent;
        changed = true;
      } else if (
        update.parentId !== null &&
        update.parentId !== node.parentId
      ) {
        if (
          update.parentId === node.id ||
          !draft.nodes.some((item) => item.id === update.parentId)
        ) {
          throw new CanvasCommandError(
            "GROUP_NOT_FOUND",
            `Parent node "${update.parentId}" does not exist.`,
          );
        }
        node.parentId = update.parentId;
        changed = true;
      }
    }
  }
  return changed;
}

export function applyResizeNode(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"resizeNode">,
): boolean {
  const node = draft.nodes.find((item) => item.id === command.nodeId);
  if (!node) {
    throw new CanvasCommandError(
      "NODE_NOT_FOUND",
      `Node "${command.nodeId}" not found.`,
    );
  }
  if (
    node.size?.width === command.size.width &&
    node.size?.height === command.size.height
  ) {
    return false;
  }
  node.size = { ...command.size };
  return true;
}

export function applyDeleteNodes(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"deleteNodes">,
): boolean {
  if (command.nodeIds.length === 0) return false;
  const toDelete = new Set(command.nodeIds);
  const existingCount = draft.nodes.filter((n) => toDelete.has(n.id)).length;
  if (existingCount === 0) return false;

  // 删除父组时，先将仍保留的子节点坐标还原为画布绝对坐标，避免悬空 parentId。
  const snapshotNodes = draft.nodes.map((item) => ({
    ...item,
    position: { ...item.position },
  }));
  for (const node of draft.nodes) {
    if (
      !toDelete.has(node.id) &&
      node.parentId &&
      toDelete.has(node.parentId)
    ) {
      const abs = getAbsolutePosition(snapshotNodes, node);
      node.position.x = abs.x;
      node.position.y = abs.y;
      delete node.parentId;
      delete node.extent;
    }
  }

  draft.nodes = draft.nodes.filter((node) => !toDelete.has(node.id));
  draft.edges = draft.edges.filter(
    (edge) => !toDelete.has(edge.source) && !toDelete.has(edge.target),
  );
  return true;
}

export function applyArrangeNodes(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"arrangeNodes">,
): boolean {
  if (command.positions.length === 0) return false;
  let changed = false;
  for (const entry of command.positions) {
    const node = draft.nodes.find((item) => item.id === entry.nodeId);
    if (!node) {
      throw new CanvasCommandError(
        "NODE_NOT_FOUND",
        `Node "${entry.nodeId}" not found.`,
      );
    }
    if (
      node.position.x !== entry.position.x ||
      node.position.y !== entry.position.y
    ) {
      node.position.x = entry.position.x;
      node.position.y = entry.position.y;
      changed = true;
    }
  }
  return changed;
}

export function applySetNodeOutput(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"setNodeOutput">,
): boolean {
  const node = draft.nodes.find((item) => item.id === command.nodeId);
  if (!node) {
    throw new CanvasCommandError(
      "NODE_NOT_FOUND",
      `Node "${command.nodeId}" not found.`,
    );
  }
  node.data.outputs = structuredClone(command.outputs);
  if (command.status !== undefined) {
    node.data.status = command.status;
  }
  if (command.error !== undefined) {
    if (command.error === null) {
      delete node.data.error;
    } else {
      node.data.error = command.error;
    }
  }
  if (command.appendHistory) {
    const history = node.data.history ?? [];
    history.push(structuredClone(command.appendHistory));
    node.data.history = history;
    node.data.activeHistoryId = command.appendHistory.id;
  }
  return true;
}

export function applySelectNodeHistory(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"selectNodeHistory">,
): boolean {
  const node = draft.nodes.find((item) => item.id === command.nodeId);
  if (!node) {
    throw new CanvasCommandError(
      "NODE_NOT_FOUND",
      `Node "${command.nodeId}" not found.`,
    );
  }
  const entry = node.data.history?.find(
    (item) => item.id === command.historyId,
  );
  if (!entry) {
    throw new CanvasCommandError(
      "HISTORY_NOT_FOUND",
      `History entry "${command.historyId}" not found on node "${command.nodeId}".`,
    );
  }
  node.data.activeHistoryId = entry.id;
  node.data.outputs = structuredClone(current(entry.outputs));
  return true;
}
