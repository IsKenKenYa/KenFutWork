import {
  type CanvasContent,
  type CanvasEdge,
  type CanvasNode,
  type CanvasStyleLock,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameValue(value, right[index]))
    );
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return (
    keys.length ===
      Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every((key) => sameValue(a[key], b[key]))
  );
}

function mergeValue<T>(base: T, local: T, remote: T): { value: T } | null {
  if (sameValue(local, remote) || sameValue(base, remote))
    return { value: local };
  if (sameValue(base, local)) return { value: remote };
  return null;
}

function normalizeNodeForKey(node: CanvasNode): CanvasNode {
  const { selected: _selected, ...rest } = node;
  return rest;
}

function hasUniqueIds<T extends { id: string }>(items: readonly T[]): boolean {
  const ids = items.map((item) => item.id);
  return (
    ids.every((id) => typeof id === "string" && id.length > 0) &&
    new Set(ids).size === ids.length
  );
}

function mergeOrderedItems<T extends { id: string }>(
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[],
  merged: Map<string, T>,
): T[] | null {
  const baseIds = new Set(base.map((item) => item.id));
  const survivingOrder = (items: readonly T[]) =>
    items
      .filter((item) => baseIds.has(item.id) && merged.has(item.id))
      .map((item) => item.id);
  const localOrder = survivingOrder(local);
  const remoteOrder = survivingOrder(remote);
  const localReordered = !sameValue(survivingOrder(base), localOrder);
  if (localReordered && !sameValue(localOrder, remoteOrder)) {
    if (!sameValue(survivingOrder(base), remoteOrder)) return null;
  }
  const primary = localReordered ? local : remote;
  const secondary = localReordered ? remote : local;
  const ordered = primary.filter((item) => merged.has(item.id));
  const orderedIds = new Set(ordered.map((item) => item.id));
  for (let index = 0; index < secondary.length; index++) {
    const item = secondary[index];
    if (!item || !merged.has(item.id) || orderedIds.has(item.id)) continue;
    const preceding = secondary
      .slice(0, index)
      .reverse()
      .find((candidate) => orderedIds.has(candidate.id));
    const following = secondary
      .slice(index + 1)
      .find((candidate) => orderedIds.has(candidate.id));
    const before = preceding
      ? ordered.findIndex((candidate) => candidate.id === preceding.id)
      : -1;
    const after = following
      ? ordered.findIndex((candidate) => candidate.id === following.id)
      : ordered.length;
    if (before >= after) return null;
    ordered.splice(before + 1, 0, item);
    orderedIds.add(item.id);
  }
  return ordered.flatMap((item) => {
    const value = merged.get(item.id);
    return value ? [value] : [];
  });
}

function mergeRecordsById<T extends { id: string }>(
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[],
): T[] | null {
  if ([base, local, remote].some((collection) => !hasUniqueIds(collection))) {
    return null;
  }
  const baseById = new Map(base.map((item) => [item.id, item]));
  const localById = new Map(local.map((item) => [item.id, item]));
  const remoteById = new Map(remote.map((item) => [item.id, item]));
  const merged = new Map<string, T>();
  const ids = new Set([
    ...baseById.keys(),
    ...localById.keys(),
    ...remoteById.keys(),
  ]);
  for (const id of ids) {
    const result = mergeValue(
      baseById.get(id),
      localById.get(id),
      remoteById.get(id),
    );
    if (!result) return null;
    if (result.value) merged.set(id, result.value);
  }
  return mergeOrderedItems(base, local, remote, merged);
}

/** 保持 React Flow 父组节点排在子节点之前。 */
export function ensureParentOrder(nodes: CanvasNode[]): CanvasNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const ordered: CanvasNode[] = [];
  const visit = (node: CanvasNode) => {
    if (visited.has(node.id)) return;
    if (node.parentId) {
      const parent = byId.get(node.parentId);
      if (parent) visit(parent);
    }
    if (!visited.has(node.id)) {
      visited.add(node.id);
      ordered.push(node);
    }
  };
  for (const node of nodes) visit(node);
  return ordered;
}

/** 同一节点或连边的冲突修改不自动覆盖，返回 null 交由上层保留草稿。 */
export function reconcileCanvasScene(options: {
  base: CanvasContent;
  localBase?: CanvasContent;
  local: CanvasContent;
  remote: CanvasContent;
}): { remote: CanvasContent; merged: CanvasContent } | null {
  const localBaseline = options.localBase ?? options.base;
  const baseNodes = localBaseline.nodes.map(normalizeNodeForKey);
  const localNodes = options.local.nodes.map(normalizeNodeForKey);
  const remoteNodes = options.remote.nodes.map(normalizeNodeForKey);

  const mergedNodes = mergeRecordsById(baseNodes, localNodes, remoteNodes);
  if (!mergedNodes) return null;

  const mergedEdges = mergeRecordsById<CanvasEdge>(
    localBaseline.edges,
    options.local.edges,
    options.remote.edges,
  );
  if (!mergedEdges) return null;

  const titleMerge = mergeValue(
    localBaseline.title ?? options.base.title,
    options.local.title ?? localBaseline.title,
    options.remote.title ?? options.base.title,
  );
  if (!titleMerge) return null;

  const styleLockMerge = mergeValue(
    localBaseline.styleLock,
    options.local.styleLock,
    options.remote.styleLock,
  );
  if (!styleLockMerge) return null;

  const mergedDoc: CanvasContent = {
    schemaVersion: 1,
    ...((options.remote.id ?? options.local.id ?? options.base.id)
      ? { id: options.remote.id ?? options.local.id ?? options.base.id }
      : {}),
    ...(titleMerge.value !== undefined ? { title: titleMerge.value } : {}),
    ...(styleLockMerge.value !== undefined
      ? { styleLock: styleLockMerge.value }
      : {}),
    viewport: options.local.viewport,
    nodes: ensureParentOrder(mergedNodes),
    edges: mergedEdges,
  };

  return {
    remote: {
      ...options.remote,
      nodes: remoteNodes,
    },
    merged: mergedDoc,
  };
}

/** 视口与选区保留在本地，不触发持久文档变更。 */
export function canvasSceneKey(scene: CanvasContent): string {
  return JSON.stringify([
    scene.title ?? "",
    scene.nodes.map(normalizeNodeForKey),
    scene.edges,
    scene.styleLock ?? null,
  ]);
}

export function canvasSceneFromKey(key: string): CanvasContent {
  const [title, nodes, edges, styleLock] = JSON.parse(key) as [
    string,
    CanvasNode[],
    CanvasEdge[],
    CanvasStyleLock | null | undefined,
  ];
  return {
    ...createEmptyCanvasDocument(title ? { title } : undefined),
    nodes,
    edges,
    ...(styleLock ? { styleLock } : {}),
  };
}

export function createCanvasSceneState(initial: {
  revision: string;
  content: CanvasContent;
}) {
  let currentKey = canvasSceneKey(initial.content);
  let savedKey = currentKey;
  let confirmedKey = currentKey;
  let confirmedNodeCount = initial.content.nodes.length;
  let version = 0;
  let savedVersion = 0;
  const knownRevisions = new Set([initial.revision]);

  const observe = (scene: CanvasContent): boolean => {
    const next = canvasSceneKey(scene);
    if (next === currentKey) return false;
    currentKey = next;
    version++;
    return true;
  };

  return {
    observe,
    hydrate(scene: CanvasContent) {
      observe(scene);
      savedKey = currentKey;
      confirmedKey = currentKey;
      confirmedNodeCount = scene.nodes.length;
      savedVersion = version;
    },
    captureSave(scene: CanvasContent) {
      observe(scene);
      return { key: currentKey, version };
    },
    acknowledgeSave(
      snapshot: { key: string; version: number },
      revision: string,
    ) {
      knownRevisions.add(revision);
      if (snapshot.version < savedVersion) return;
      savedKey = snapshot.key;
      confirmedKey = snapshot.key;
      confirmedNodeCount = canvasSceneFromKey(snapshot.key).nodes.length;
      savedVersion = snapshot.version;
    },
    acceptRemote(
      scene: CanvasContent,
      revision: string,
      confirmed: CanvasContent = scene,
    ) {
      observe(scene);
      savedKey = currentKey;
      confirmedKey = canvasSceneKey(confirmed);
      confirmedNodeCount = confirmed.nodes.length;
      savedVersion = version;
      knownRevisions.add(revision);
    },
    reconcileRemote(local: CanvasContent, remote: CanvasContent) {
      return reconcileCanvasScene({
        base: canvasSceneFromKey(confirmedKey),
        localBase: canvasSceneFromKey(savedKey),
        local,
        remote,
      });
    },
    hasKnownRevision(revision: string) {
      return knownRevisions.has(revision);
    },
    get confirmedNodeCount() {
      return confirmedNodeCount;
    },
    get isDirty() {
      return currentKey !== savedKey;
    },
    get version() {
      return version;
    },
    get baseline() {
      return {
        confirmed: canvasSceneFromKey(confirmedKey),
        local: canvasSceneFromKey(savedKey),
      };
    },
  };
}
