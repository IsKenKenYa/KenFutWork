import { surfaceJson } from "./surfaceApi.js";

/** 会话分支树节点（与 `/api/agent/threads/:threadId/branches` 响应一致）。 */
export interface SessionBranchNode {
  branchId: string;
  parentBranchId: string | null;
  forkEventSeq: number | null;
  headSeq: number | null;
  active: boolean;
  label: string | null;
  messageCount: number;
  updatedAt: string;
}

export interface SessionBranchTree {
  rootBranchId: string;
  activeBranchId: string | null;
  branches: SessionBranchNode[];
}

export interface FlattenedBranchTreeRow {
  branch: SessionBranchNode;
  depth: number;
  isRoot: boolean;
  displayName: string;
}

export function resolveBranchDisplayName(
  branch: Pick<SessionBranchNode, "branchId" | "label">,
  isRoot: boolean,
): string {
  const trimmed = branch.label?.trim();
  if (trimmed) return trimmed;
  return isRoot ? "主分支" : branch.branchId.slice(0, 8);
}

/** 按父子拓扑展开分支树，保证父分支在子分支之前且稳定排序。 */
export function buildBranchTreeRows(
  tree: SessionBranchTree | null,
): FlattenedBranchTreeRow[] {
  if (!tree || tree.branches.length === 0) return [];
  const byId = new Map(tree.branches.map((node) => [node.branchId, node]));
  const childrenMap = new Map<string, SessionBranchNode[]>();
  const roots: SessionBranchNode[] = [];

  for (const node of tree.branches) {
    if (node.parentBranchId && byId.has(node.parentBranchId)) {
      const list = childrenMap.get(node.parentBranchId) ?? [];
      list.push(node);
      childrenMap.set(node.parentBranchId, list);
    } else {
      roots.push(node);
    }
  }

  const rows: FlattenedBranchTreeRow[] = [];
  const visited = new Set<string>();

  const visit = (node: SessionBranchNode, depth: number) => {
    if (visited.has(node.branchId)) return;
    visited.add(node.branchId);
    const isRoot =
      node.branchId === tree.rootBranchId || node.parentBranchId === null;
    rows.push({
      branch: node,
      depth,
      isRoot,
      displayName: resolveBranchDisplayName(node, isRoot),
    });
    for (const child of childrenMap.get(node.branchId) ?? []) {
      visit(child, depth + 1);
    }
  };

  for (const root of roots) visit(root, 0);
  for (const node of tree.branches) {
    if (!visited.has(node.branchId)) visit(node, 0);
  }
  return rows;
}

export async function fetchSessionBranchTree(
  threadId: string,
): Promise<SessionBranchTree> {
  return surfaceJson<SessionBranchTree>(
    `/api/agent/threads/${encodeURIComponent(threadId)}/branches`,
  );
}

export async function renameSessionBranch(
  threadId: string,
  branchId: string,
  label: string,
): Promise<SessionBranchNode> {
  const response = await surfaceJson<{ branch: SessionBranchNode }>(
    `/api/agent/threads/${encodeURIComponent(threadId)}/branches/${encodeURIComponent(branchId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label }),
    },
  );
  return response.branch;
}

export async function activateSessionBranch(
  threadId: string,
  branchId: string,
): Promise<SessionBranchTree> {
  return surfaceJson<SessionBranchTree>(
    `/api/agent/threads/${encodeURIComponent(threadId)}/branches/${encodeURIComponent(branchId)}/activate`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
}
