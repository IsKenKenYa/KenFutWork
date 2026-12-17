import type {
  CanvasContent,
  CanvasNode,
  CanvasNodeOutputItem,
  CanvasSaveResponse,
} from "@kenfutwork/shared";

export type CanvasSaveSender = (
  content: CanvasContent,
  expectedRevision: string | null,
) => Promise<CanvasSaveResponse>;

export function isCanvasRevisionConflict(error: unknown): error is Error & {
  code: "canvas_revision_conflict";
} {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "canvas_revision_conflict"
  );
}

export function createCanvasRevisionConflict(message: string) {
  return Object.assign(new Error(message), {
    code: "canvas_revision_conflict" as const,
  });
}

function outputRefKey(nodeId: string, outputKey: string): string {
  return `${nodeId}:${outputKey}`;
}

function readOutputStorageRef(
  output: CanvasNodeOutputItem,
): string | undefined {
  const metaRef = output.metadata?.storageRef;
  if (typeof metaRef === "string" && metaRef) return metaRef;
  if (typeof output.url === "string" && output.url.startsWith("oss://")) {
    return output.url;
  }
  return undefined;
}

export function initialCanvasFileReferences(
  content: CanvasContent,
): Record<string, string> {
  const references: Record<string, string> = {};
  for (const node of content.nodes) {
    for (const [key, output] of Object.entries(node.data.outputs ?? {})) {
      const storageRef = readOutputStorageRef(output);
      if (storageRef) references[outputRefKey(node.id, key)] = storageRef;
    }
  }
  return references;
}

function normalizeOutputsForSave(
  nodeId: string,
  outputs: Record<string, CanvasNodeOutputItem> | undefined,
  fileReferences: Record<string, string>,
  knownOutputs: Record<string, CanvasNodeOutputItem>,
): Record<string, CanvasNodeOutputItem> | undefined {
  if (!outputs) return undefined;
  const normalized: Record<string, CanvasNodeOutputItem> = {};
  for (const [key, rawOutput] of Object.entries(outputs)) {
    const refKey = outputRefKey(nodeId, key);
    const known = knownOutputs[refKey];
    const mergedMetadata = {
      ...(known?.metadata ?? {}),
      ...(rawOutput.metadata ?? {}),
    };
    const output = known
      ? {
          ...known,
          ...rawOutput,
          ...(Object.keys(mergedMetadata).length > 0
            ? { metadata: mergedMetadata }
            : {}),
        }
      : { ...rawOutput };
    const storageRef = fileReferences[refKey] ?? readOutputStorageRef(output);
    if (storageRef) {
      const metadata = { ...(output.metadata ?? {}), storageRef };
      normalized[key] = {
        ...output,
        url: storageRef,
        metadata,
      };
    } else {
      normalized[key] = output;
    }
  }
  return normalized;
}

function collectOutputsMap(
  content: CanvasContent,
): Record<string, CanvasNodeOutputItem> {
  const map: Record<string, CanvasNodeOutputItem> = {};
  for (const node of content.nodes) {
    for (const [key, output] of Object.entries(node.data.outputs ?? {})) {
      map[outputRefKey(node.id, key)] = structuredClone(output);
    }
  }
  return map;
}

/** 服务端返回稳定 storageRef 后，后续保存不再重传临时内联字节或签名地址。 */
export function serializeCanvasSaveContent(
  content: CanvasContent,
  fileReferences: Record<string, string>,
  knownOutputs: Record<string, CanvasNodeOutputItem> = {},
): CanvasContent {
  const nodes: CanvasNode[] = content.nodes.map((node) => {
    const { selected: _selected, ...restNode } = node;
    const nextOutputs = normalizeOutputsForSave(
      node.id,
      node.data.outputs,
      fileReferences,
      knownOutputs,
    );
    return {
      ...restNode,
      data: {
        ...node.data,
        ...(nextOutputs ? { outputs: nextOutputs } : {}),
      },
    };
  });
  return {
    ...content,
    nodes,
  };
}

/** 单画布修订号串行链：队列中的保存总是使用最新确认 revision 与文件引用。 */
export function createCanvasSaveSession(initial: {
  revision: string | null;
  fileReferences: Record<string, string>;
  content?: CanvasContent;
}) {
  let revision = initial.revision;
  let fileReferences = { ...initial.fileReferences };
  let knownOutputs = initial.content
    ? collectOutputsMap(initial.content)
    : ({} as Record<string, CanvasNodeOutputItem>);
  let blockedBy: unknown;
  let queue: Promise<void> = Promise.resolve();
  let activeSaves = 0;
  const operations = new Set<Promise<unknown>>();
  const remoteWindows = new Set<symbol>();
  let remoteSettled: Promise<void> | null = null;
  let finishRemote: (() => void) | null = null;

  /** 窗口内的新保存等待接纳；已发送的保存仍先完成，避免与远端快照互锁。 */
  const beginRemoteSnapshot = () => {
    const token = Symbol();
    remoteWindows.add(token);
    if (!remoteSettled) {
      remoteSettled = new Promise<void>((resolve) => {
        finishRemote = resolve;
      });
    }
    return () => {
      if (!remoteWindows.delete(token) || remoteWindows.size > 0) return;
      const finish = finishRemote;
      remoteSettled = null;
      finishRemote = null;
      finish?.();
    };
  };

  const blockConflict = (
    error: Error & { code: "canvas_revision_conflict" },
    onConflict?: (error: Error) => void,
  ) => {
    if (blockedBy) return;
    blockedBy = error;
    onConflict?.(error);
  };

  const recordSavedOutputs = (
    snapshot: CanvasContent,
    savedRefs: Record<string, string>,
  ) => {
    fileReferences = { ...fileReferences, ...savedRefs };
    knownOutputs = { ...knownOutputs, ...collectOutputsMap(snapshot) };
    for (const [refKey, storageRef] of Object.entries(savedRefs)) {
      const prev = knownOutputs[refKey];
      if (prev) {
        knownOutputs[refKey] = {
          ...prev,
          url: storageRef,
          metadata: { ...(prev.metadata ?? {}), storageRef },
        };
      }
    }
  };

  const save = (
    content: CanvasContent | (() => CanvasContent),
    send: CanvasSaveSender,
    onConflict?: (error: Error) => void,
  ): Promise<CanvasSaveResponse> => {
    if (remoteSettled)
      return remoteSettled.then(() => save(content, send, onConflict));
    activeSaves++;
    const operation = queue.then(async () => {
      if (blockedBy) throw blockedBy;
      try {
        const snapshot = typeof content === "function" ? content() : content;
        const result = await send(
          serializeCanvasSaveContent(snapshot, fileReferences, knownOutputs),
          revision,
        );
        revision = result.revision;
        recordSavedOutputs(snapshot, result.fileReferences);
        return result;
      } catch (error) {
        if (isCanvasRevisionConflict(error)) blockConflict(error, onConflict);
        throw error;
      }
    });
    operations.add(operation);
    queue = operation.then(
      () => {
        activeSaves--;
        operations.delete(operation);
      },
      () => {
        activeSaves--;
        operations.delete(operation);
      },
    );
    return operation;
  };

  /** beforeunload 无法等待异步队列，复用同一 revision CAS 保证并发安全。 */
  const saveKeepalive = (
    content: CanvasContent,
    send: CanvasSaveSender,
    onConflict?: (error: Error) => void,
  ): boolean => {
    if (blockedBy || remoteSettled) return false;
    const expectedRevision = revision;
    activeSaves++;
    const operation = send(
      serializeCanvasSaveContent(content, fileReferences, knownOutputs),
      expectedRevision,
    )
      .then((result) => {
        if (revision === expectedRevision) revision = result.revision;
        recordSavedOutputs(content, result.fileReferences);
      })
      .catch((error: unknown) => {
        if (isCanvasRevisionConflict(error)) blockConflict(error, onConflict);
      })
      .finally(() => {
        activeSaves--;
        operations.delete(operation);
      });
    operations.add(operation);
    return true;
  };

  const acceptRemoteSnapshot = (snapshot: {
    revision: string;
    fileReferences: Record<string, string>;
    content?: CanvasContent;
  }): boolean => {
    if (blockedBy || activeSaves > 0) return false;
    revision = snapshot.revision;
    fileReferences = { ...snapshot.fileReferences };
    if (snapshot.content) {
      knownOutputs = collectOutputsMap(snapshot.content);
    }
    return true;
  };

  const conflict = (message: string, onConflict?: (error: Error) => void) =>
    blockConflict(createCanvasRevisionConflict(message), onConflict);

  return {
    save,
    saveKeepalive,
    acceptRemoteSnapshot,
    beginRemoteSnapshot,
    async waitForIdle() {
      await Promise.allSettled([...operations]);
    },
    conflict,
    get isAcceptingRemote() {
      return remoteSettled !== null;
    },
    get isIdle() {
      return activeSaves === 0;
    },
    get revision() {
      return revision;
    },
    get fileReferences() {
      return { ...fileReferences };
    },
  };
}
