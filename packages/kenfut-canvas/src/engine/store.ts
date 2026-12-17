import { current, type Draft, produce } from "immer";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { NodeRegistry } from "../registry/types.js";
import {
  type CanvasCommand,
  type CanvasDocument,
  type CanvasNode,
  type CanvasViewport,
  canvasCommandSchema,
  canvasDocumentSchema,
  createEmptyCanvasDocument,
} from "../schema/index.js";
import { CanvasCommandError } from "./errors.js";
import { canConnectPorts } from "./validation.js";

export interface CanvasStoreOptions {
  initialDocument?: CanvasDocument;
  registry?: NodeRegistry;
  maxHistory?: number;
}

export interface CanvasStoreState {
  document: CanvasDocument;
  past: CanvasDocument[];
  future: CanvasDocument[];
  maxHistory: number;
  dispatch: (command: CanvasCommand) => CanvasDocument;
  dispatchBatch: (commands: CanvasCommand[]) => CanvasDocument;
  undo: () => boolean;
  redo: () => boolean;
  canUndo: () => boolean;
  canRedo: () => boolean;
  setViewport: (viewport: CanvasViewport) => void;
  loadDocument: (
    doc: CanvasDocument,
    options?: { resetHistory?: boolean },
  ) => void;
  resetHistory: () => void;
}

export type CanvasStoreApi = StoreApi<CanvasStoreState>;

const DEFAULT_NODE_WIDTH = 260;
const DEFAULT_NODE_HEIGHT = 160;
const DEFAULT_GROUP_PADDING = 36;
const GROUP_HEADER_HEIGHT = 44;

function getAbsolutePosition(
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

function applyCommand(
  draft: Draft<CanvasDocument>,
  rawCommand: CanvasCommand,
  registry?: NodeRegistry,
): boolean {
  const parsed = canvasCommandSchema.safeParse(rawCommand);
  if (!parsed.success) {
    throw new CanvasCommandError(
      "INVALID_COMMAND",
      `Invalid canvas command: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  const command = parsed.data;

  switch (command.type) {
    case "addNode": {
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

    case "updateNode": {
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

    case "moveNodes": {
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

    case "resizeNode": {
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

    case "deleteNodes": {
      if (command.nodeIds.length === 0) return false;
      const toDelete = new Set(command.nodeIds);
      const existingCount = draft.nodes.filter((n) =>
        toDelete.has(n.id),
      ).length;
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

    case "connectEdge": {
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

    case "disconnectEdge": {
      const index = draft.edges.findIndex((edge) => edge.id === command.edgeId);
      if (index === -1) return false;
      draft.edges.splice(index, 1);
      return true;
    }

    case "reorderIncomingEdges": {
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

    case "groupNodes": {
      if (draft.nodes.some((node) => node.id === command.groupId)) {
        throw new CanvasCommandError(
          "DUPLICATE_NODE_ID",
          `Group id "${command.groupId}" already exists.`,
        );
      }
      const uniqueIds = Array.from(new Set(command.nodeIds));
      const members = uniqueIds.map((id) => {
        const found = draft.nodes.find((node) => node.id === id);
        if (!found) {
          throw new CanvasCommandError(
            "NODE_NOT_FOUND",
            `Node "${id}" not found for grouping.`,
          );
        }
        return found;
      });
      const memberSet = new Set(uniqueIds);
      const snapshotNodes = draft.nodes.map((item) => ({
        ...item,
        position: { ...item.position },
      }));

      const padding = command.padding ?? DEFAULT_GROUP_PADDING;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;

      const absById = new Map<string, { x: number; y: number }>();
      for (const member of members) {
        const abs = getAbsolutePosition(snapshotNodes, member);
        absById.set(member.id, abs);
        const w = member.size?.width ?? DEFAULT_NODE_WIDTH;
        const h = member.size?.height ?? DEFAULT_NODE_HEIGHT;
        if (abs.x < minX) minX = abs.x;
        if (abs.y < minY) minY = abs.y;
        if (abs.x + w > maxX) maxX = abs.x + w;
        if (abs.y + h > maxY) maxY = abs.y + h;
      }

      const groupX = minX - padding;
      const groupY = minY - padding - GROUP_HEADER_HEIGHT;
      const groupWidth = Math.max(240, maxX - minX + padding * 2);
      const groupHeight = Math.max(
        180,
        maxY - minY + padding * 2 + GROUP_HEADER_HEIGHT,
      );

      const groupNode: CanvasNode = {
        id: command.groupId,
        type: "group",
        position: { x: groupX, y: groupY },
        size: { width: groupWidth, height: groupHeight },
        data: {
          label: command.label ?? "Group",
        },
      };

      for (const member of members) {
        const abs = absById.get(member.id);
        if (!abs) continue;
        member.parentId = command.groupId;
        member.extent = "parent";
        member.position = {
          x: abs.x - groupX,
          y: abs.y - groupY,
        };
      }

      // React Flow v12 要求父组节点在 nodes 数组中位于所有子节点之前。
      const firstMemberIndex = draft.nodes.findIndex((n) =>
        memberSet.has(n.id),
      );
      draft.nodes.splice(
        firstMemberIndex === -1 ? draft.nodes.length : firstMemberIndex,
        0,
        groupNode,
      );
      return true;
    }

    case "ungroupNodes": {
      const groupIndex = draft.nodes.findIndex(
        (node) => node.id === command.groupId,
      );
      if (groupIndex === -1) {
        throw new CanvasCommandError(
          "GROUP_NOT_FOUND",
          `Group "${command.groupId}" not found.`,
        );
      }
      const group = draft.nodes[groupIndex];
      if (group?.type !== "group") {
        throw new CanvasCommandError(
          "INVALID_GROUP",
          `Node "${command.groupId}" is not a group node.`,
        );
      }
      for (const node of draft.nodes) {
        if (node.parentId === command.groupId) {
          node.position.x += group.position.x;
          node.position.y += group.position.y;
          if (group.parentId !== undefined) {
            node.parentId = group.parentId;
            if (group.extent !== undefined) {
              node.extent = group.extent;
            } else {
              delete node.extent;
            }
          } else {
            delete node.parentId;
            delete node.extent;
          }
        }
      }
      draft.nodes.splice(groupIndex, 1);
      draft.edges = draft.edges.filter(
        (edge) =>
          edge.source !== command.groupId && edge.target !== command.groupId,
      );
      return true;
    }

    case "arrangeNodes": {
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

    case "setNodeOutput": {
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

    case "selectNodeHistory": {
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
  }
}

export function createCanvasStore(
  options: CanvasStoreOptions = {},
): CanvasStoreApi {
  const initialDocument = options.initialDocument
    ? canvasDocumentSchema.parse(options.initialDocument)
    : createEmptyCanvasDocument();
  const maxHistory = Math.max(1, options.maxHistory ?? 100);

  return createStore<CanvasStoreState>((set, get) => ({
    document: initialDocument,
    past: [],
    future: [],
    maxHistory,

    dispatch(command) {
      return get().dispatchBatch([command]);
    },

    dispatchBatch(commands) {
      if (commands.length === 0) return get().document;
      const prevDoc = get().document;
      let anyChanged = false;
      const nextDoc = produce(prevDoc, (draft) => {
        for (const cmd of commands) {
          if (applyCommand(draft, cmd, options.registry)) {
            anyChanged = true;
          }
        }
      });

      if (!anyChanged) {
        return prevDoc;
      }

      set((state) => {
        const nextPast = [...state.past, prevDoc];
        if (nextPast.length > state.maxHistory) {
          nextPast.shift();
        }
        return {
          document: nextDoc,
          past: nextPast,
          future: [],
        };
      });
      return nextDoc;
    },

    undo() {
      const { past, document, future } = get();
      if (past.length === 0) return false;
      const previous = past[past.length - 1];
      if (!previous) return false;
      set({
        document: previous,
        past: past.slice(0, -1),
        future: [document, ...future],
      });
      return true;
    },

    redo() {
      const { past, document, future } = get();
      if (future.length === 0) return false;
      const next = future[0];
      if (!next) return false;
      set({
        document: next,
        past: [...past, document],
        future: future.slice(1),
      });
      return true;
    },

    canUndo() {
      return get().past.length > 0;
    },

    canRedo() {
      return get().future.length > 0;
    },

    setViewport(viewport) {
      const current = get().document.viewport;
      if (
        current.x === viewport.x &&
        current.y === viewport.y &&
        current.zoom === viewport.zoom
      ) {
        return;
      }
      set((state) => ({
        document: produce(state.document, (draft) => {
          draft.viewport = { ...viewport };
        }),
      }));
    },

    loadDocument(doc, loadOptions) {
      const parsed = canvasDocumentSchema.parse(doc);
      if (loadOptions?.resetHistory ?? true) {
        set({
          document: parsed,
          past: [],
          future: [],
        });
      } else {
        set((state) => ({
          document: parsed,
          past: [...state.past, state.document].slice(-state.maxHistory),
          future: [],
        }));
      }
    },

    resetHistory() {
      set({ past: [], future: [] });
    },
  }));
}
