import type {
  AgentContextBranchCloneInput,
  AgentContextBranchHistoryCloneInput,
  AgentContextBranchService,
  AgentContextBranchTargetInput,
} from "../context-history.js";
import {
  decodeEngineReference,
  encodeEngineReference,
} from "./context-reference.js";
import type { AgentEventStore, EngineReference } from "./event-store.js";

function ownedReference(
  threadId: string,
  reference: AgentContextBranchTargetInput["reference"],
): EngineReference {
  if (!threadId.trim()) throw new Error("上下文分支必须指定会话。");
  if (!reference) return { threadId, headEventId: null };
  const decoded = decodeEngineReference(reference);
  if (decoded.threadId !== threadId)
    throw new Error("上下文引用不属于指定会话。");
  return decoded;
}

export function createFirstPartyContextBranchService(options: {
  eventStore: AgentEventStore;
  /** The host prepares independent aliases and returns the snapshot IDs it copied. */
  copySnapshots?: (input: {
    sourceTaskId: string;
    targetTaskId: string;
    source: EngineReference;
  }) => Promise<string[]>;
}): AgentContextBranchService &
  Required<Pick<AgentContextBranchService, "preparation" | "cloneHistory">> {
  const { eventStore } = options;
  async function cloneHistory(input: AgentContextBranchHistoryCloneInput) {
    const source = ownedReference(input.sourceThreadId, input.reference);
    const targetThreadId = input.targetThreadId;
    const target = ownedReference(targetThreadId, null);
    target.headEventId = source.headEventId;
    const reference = encodeEngineReference(target);
    const ids = new Set<string>();
    const ancestors: string[] = [];
    const boundaries = input.boundaries.map((boundary) => {
      if (!boundary.id.trim() || ids.has(boundary.id))
        throw new Error("上下文历史边界 ID 为空或重复。");
      ids.add(boundary.id);
      const { headEventId } = ownedReference(
        source.threadId,
        boundary.reference,
      );
      if (headEventId) ancestors.push(headEventId);
      return {
        id: boundary.id,
        reference: encodeEngineReference({
          threadId: targetThreadId,
          headEventId,
        }),
      };
    });
    await eventStore.cloneBranch(source, targetThreadId, {
      preparation: true,
      boundaries: ancestors,
    });
    if (!input.snapshotScope || !options.copySnapshots)
      return { reference, boundaries };
    try {
      const snapshotIds = await options.copySnapshots({
        ...input.snapshotScope,
        source,
      });
      return { reference, boundaries, snapshotIds };
    } catch (error) {
      try {
        await eventStore.finishPreparation(target, "discard");
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          "截图别名准备失败，且未能清理分支。",
        );
      }
      throw error;
    }
  }
  return {
    cloneHistory,
    async clone(input: AgentContextBranchCloneInput) {
      return (await cloneHistory({ ...input, boundaries: [] })).reference;
    },
    async preparation(targetThreadId) {
      const lease = await eventStore.preparation(targetThreadId);
      return lease
        ? {
            targetThreadId,
            reference: encodeEngineReference({
              threadId: targetThreadId,
              ...lease,
            }),
          }
        : null;
    },
    discard(input) {
      return eventStore.finishPreparation(
        ownedReference(input.targetThreadId, input.reference),
        "discard",
      );
    },
    release(input) {
      return eventStore.finishPreparation(
        ownedReference(input.targetThreadId, input.reference),
        "release",
      );
    },
  };
}
