import type { Draft } from "immer";
import type {
  CanvasCommand,
  CanvasDocument,
  CanvasNode,
} from "../schema/index.js";
import { CanvasCommandError } from "./errors.js";
import { getAbsolutePosition } from "./store-node-ops.js";

type CommandOf<T extends CanvasCommand["type"]> = Extract<
  CanvasCommand,
  { type: T }
>;

const DEFAULT_NODE_WIDTH = 260;
const DEFAULT_NODE_HEIGHT = 160;
const DEFAULT_GROUP_PADDING = 36;
const GROUP_HEADER_HEIGHT = 44;

export function applyGroupNodes(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"groupNodes">,
): boolean {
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
  const firstMemberIndex = draft.nodes.findIndex((n) => memberSet.has(n.id));
  draft.nodes.splice(
    firstMemberIndex === -1 ? draft.nodes.length : firstMemberIndex,
    0,
    groupNode,
  );
  return true;
}

export function applyUngroupNodes(
  draft: Draft<CanvasDocument>,
  command: CommandOf<"ungroupNodes">,
): boolean {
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
