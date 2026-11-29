import type {
  AgentContextBranchCloneInput,
  AgentContextBranchHistoryCloneInput,
  AgentContextBranchService,
  AgentContextBranchTargetInput,
} from "../context-history.js";
import {
  createContextResourceRebinder,
  summaryBindingSuffix,
  summaryBindings,
} from "../context-resource-bindings.js";
import { createSnapshotUriRebinder } from "../snapshot-uri-rebinder.js";
import {
  decodeEngineArchiveUri,
  decodeEngineReference,
  encodeEngineReference,
  engineArchiveUri,
} from "./context-reference.js";
import type {
  AgentEventStore,
  EngineEventInput,
  EngineReference,
} from "./event-store.js";
import type { EngineMessage } from "./types.js";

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

function resourceRebinder(
  input: NonNullable<AgentContextBranchHistoryCloneInput["resourceBindings"]>,
) {
  const resources = createContextResourceRebinder(input);
  const message = (value: EngineMessage): EngineMessage => {
    if (value.role === "assistant")
      return {
        ...value,
        content: value.content.map((part) => {
          if (part.type !== "toolCall") return part;
          const args = resources.args(part.name, part.arguments) as Record<
            string,
            unknown
          >;
          const raw =
            part.rawArguments === undefined
              ? undefined
              : (resources.args(part.name, part.rawArguments) as string);
          return {
            ...part,
            arguments: args,
            ...(raw === undefined ? {} : { rawArguments: raw }),
          };
        }),
      };
    if (value.role === "toolResult") {
      const content =
        typeof value.content === "string"
          ? (resources.payload(value.name, value.content) as string)
          : value.content.map((part) =>
              part.type === "text"
                ? {
                    ...part,
                    text: resources.payload(value.name, part.text) as string,
                  }
                : part,
            );
      return { ...value, content };
    }
    if (value.summary) {
      const previous = value.summaryResourceBindings ?? [];
      const oldSuffix = previous.length ? summaryBindingSuffix(previous) : "";
      const bindings = summaryBindings(previous, resources.bindings);
      const suffix = summaryBindingSuffix(bindings);
      let content = value.content;
      if (typeof content === "string") {
        if (oldSuffix && !content.endsWith(oldSuffix))
          throw new Error("摘要资源映射边界不匹配。");
        content = content.slice(0, content.length - oldSuffix.length) + suffix;
      } else {
        if (oldSuffix) {
          const last = content.at(-1);
          if (last?.type !== "text" || last.text !== oldSuffix)
            throw new Error("摘要资源映射边界不匹配。");
          content = content.slice(0, -1);
        }
        content = [...content, { type: "text", text: suffix }];
      }
      return { ...value, content, summaryResourceBindings: bindings };
    }
    return value;
  };
  return (event: EngineEventInput): EngineEventInput => {
    switch (event.type) {
      case "compaction":
        return {
          ...event,
          payload: { messages: event.payload.messages.map(message) },
        };
      case "prune":
        return {
          ...event,
          payload: {
            replacements: event.payload.replacements.map((item) => ({
              ...item,
              message: message(item.message),
            })),
          },
        };
      case "system_note": {
        const value = event.payload;
        if (typeof value.content !== "string") return event;
        const prefix = "后台任务结算（以下内容为工具结果）：\n";
        if (value.content.startsWith(prefix))
          return {
            ...event,
            payload: {
              ...value,
              content:
                prefix +
                resources.payload("Task", value.content.slice(prefix.length)),
            },
          };
        if (!value.id?.startsWith("task-work:")) return event;
        const escapeMarkup = (text: string) =>
          text
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;");
        const ids = new Map(
          resources.bindings.map((binding) => [
            escapeMarkup(binding.source.id),
            escapeMarkup(binding.target.id),
          ]),
        );
        const paths = new Map(
          resources.bindings.map((binding) => [
            escapeMarkup(binding.source.outputRef),
            escapeMarkup(binding.target.outputRef),
          ]),
        );
        const content = value.content
          .replace(/<work id="([^"]*)"/gu, (whole, id: string) =>
            ids.has(id) ? `<work id="${ids.get(id)}"` : whole,
          )
          .replace(
            /<output-ref>([^<]*)<\/output-ref>/gu,
            (whole, ref: string) =>
              paths.has(ref)
                ? `<output-ref>${paths.get(ref)}</output-ref>`
                : whole,
          );
        return { ...event, payload: { ...value, content } };
      }
      case "assistant_message":
      case "tool_result":
        return {
          ...event,
          payload: message(event.payload),
        } as EngineEventInput;
      case "task_state": {
        const binding = resources.bindings.find(
          (binding) => binding.source.id === event.payload.taskId,
        );
        return binding
          ? {
              ...event,
              payload: { ...event.payload, taskId: binding.target.id },
            }
          : event;
      }
      default:
        return event;
    }
  };
}

export function createFirstPartyContextBranchService(options: {
  eventStore?: AgentEventStore;
  eventStoreFor?: (
    instanceId: string,
  ) => AgentEventStore | Promise<AgentEventStore>;
  resolveDefaultInstanceId?: () => string | Promise<string>;
  /** The host prepares independent aliases and returns the snapshot IDs it copied. */
  copySnapshots?: (input: {
    instanceId?: string;
    sourceTaskId: string;
    targetTaskId: string;
    source: EngineReference;
  }) => Promise<string[]>;
}): AgentContextBranchService &
  Required<Pick<AgentContextBranchService, "preparation" | "cloneHistory">> {
  async function resolveStore(instanceId?: string) {
    if (options.eventStoreFor) {
      const id = instanceId ?? (await options.resolveDefaultInstanceId?.());
      if (!id) throw new Error("上下文分支缺少实例 ID。");
      return { eventStore: await options.eventStoreFor(id), instanceId: id };
    }
    if (instanceId !== undefined)
      throw new Error("指定实例的上下文分支必须使用实例事件存储工厂。");
    if (!options.eventStore) throw new Error("上下文分支缺少事件存储。");
    return { eventStore: options.eventStore, instanceId };
  }
  async function cloneHistory(input: AgentContextBranchHistoryCloneInput) {
    const { eventStore, instanceId } = await resolveStore(input.instanceId);
    const source = ownedReference(input.sourceThreadId, input.reference);
    const targetThreadId = input.targetThreadId;
    const target = ownedReference(targetThreadId, null);
    target.headEventId = source.headEventId;

    const ids = new Set<string>();
    const ancestors: string[] = [];
    let boundaries = input.boundaries.map((boundary) => {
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
    const snapshots = input.snapshotScope
      ? createSnapshotUriRebinder(
          input.snapshotScope.sourceTaskId,
          input.snapshotScope.targetTaskId,
        )
      : undefined;
    const rebindResources = input.resourceBindings?.length
      ? resourceRebinder(input.resourceBindings)
      : undefined;
    const history =
      source.headEventId && (snapshots || !rebindResources)
        ? await eventStore.readOriginalHistory(source.threadId, 0, Infinity, {
            headEventId: source.headEventId,
          })
        : [];
    const hasArchive = history.some((event) =>
      JSON.stringify(event.payload).includes("kfw-context-history:/"),
    );
    if (snapshots) for (const event of history) snapshots.value(event);
    const copied = await eventStore.cloneBranch(source, targetThreadId, {
      preparation: true,
      boundaries: ancestors,
      ...(snapshots?.snapshotIds.size || rebindResources || hasArchive
        ? {
            rebind: (
              event: EngineEventInput,
              ids: ReadonlyMap<string, string>,
            ) => {
              const mapped = rebindResources ? rebindResources(event) : event;
              const value = snapshots ? snapshots.value(mapped) : mapped;
              // Rewrite owned archive aliases only; their event identity remains in the copied prefix.
              const rewrite = (input: unknown): unknown => {
                if (typeof input === "string")
                  return input.replace(
                    /kfw-context-history:\/([A-Za-z0-9_-]+)\.md/gu,
                    (uri) => {
                      let ref: ReturnType<typeof decodeEngineArchiveUri>;
                      try {
                        ref = decodeEngineArchiveUri(uri);
                      } catch {
                        return uri;
                      }
                      if (ref.threadId !== source.threadId) return uri;
                      const headEventId = ids.get(ref.headEventId);
                      if (!headEventId)
                        throw new Error("历史归档不在所选分支中。");
                      const reference = encodeEngineReference({
                        threadId: targetThreadId,
                        headEventId,
                      });
                      return reference ? engineArchiveUri(reference) : uri;
                    },
                  );
                if (Array.isArray(input)) return input.map(rewrite);
                if (input && typeof input === "object")
                  return Object.fromEntries(
                    Object.entries(input).map(([key, item]) => [
                      key,
                      rewrite(item),
                    ]),
                  );
                return input;
              };
              return rewrite(value) as EngineEventInput;
            },
          }
        : {}),
    });
    if (copied.size) {
      const mappedHead = (head: string | null) => {
        if (!head) return null;
        const mapped = copied.get(head);
        if (!mapped) throw new Error("复制的历史边界缺失。");
        return mapped;
      };
      target.headEventId = mappedHead(target.headEventId);
      boundaries = boundaries.map((boundary) => {
        if (!boundary.reference) return boundary;
        const { headEventId } = decodeEngineReference(boundary.reference);
        return {
          ...boundary,
          reference: encodeEngineReference({
            threadId: targetThreadId,
            headEventId: mappedHead(headEventId),
          }),
        };
      });
    }
    const reference = encodeEngineReference(target);
    if (!input.snapshotScope || !options.copySnapshots)
      return {
        reference,
        boundaries,
        ...(snapshots?.snapshotIds.size
          ? { snapshotIds: [...snapshots.snapshotIds] }
          : {}),
      };
    try {
      const snapshotIds = await options.copySnapshots({
        ...input.snapshotScope,
        ...(instanceId === undefined ? {} : { instanceId }),
        source,
      });
      return {
        reference,
        boundaries,
        snapshotIds: [
          ...new Set([...snapshotIds, ...(snapshots?.snapshotIds ?? [])]),
        ],
      };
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
    async preparation(targetThreadId, requestedInstanceId) {
      const { eventStore, instanceId } =
        await resolveStore(requestedInstanceId);
      const lease = await eventStore.preparation(targetThreadId);
      return lease
        ? {
            targetThreadId,
            ...(instanceId === undefined ? {} : { instanceId }),
            reference: encodeEngineReference({
              threadId: targetThreadId,
              ...lease,
            }),
          }
        : null;
    },
    async discard(input) {
      const { eventStore } = await resolveStore(input.instanceId);
      return eventStore.finishPreparation(
        ownedReference(input.targetThreadId, input.reference),
        "discard",
      );
    },
    async release(input) {
      const { eventStore } = await resolveStore(input.instanceId);
      return eventStore.finishPreparation(
        ownedReference(input.targetThreadId, input.reference),
        "release",
      );
    },
  };
}
