import { zcodeUiProtocol as protocol } from "@kenfutwork/shared";
import type { CodeUiConversationState } from "./conversation.js";
import type { CodeAdmittedInput } from "./input-intents.js";
import { prepareCodeInputExecution } from "./input-preparation.js";
import type { CodeUiSessionRecord } from "./repository.js";

export interface PreparedQueueEdit {
  attachments?: protocol.AttachmentRef[];
  model?: {
    selection: NonNullable<protocol.SessionConfigState["modelSelection"]>;
    modelInvocation: NonNullable<CodeAdmittedInput["modelInvocation"]>;
  };
}

export const CODE_QUEUE_COMMANDS = new Set<protocol.CommandType>([
  "setAutoDrain",
  "reorderQueueItem",
  "deleteQueueItem",
  "lockQueueItemEdit",
  "releaseQueueItemEdit",
  "editQueueItem",
  "sendQueuedNow",
]);

export interface CodeInputSettlement {
  clientId: string;
  commandId: string;
  ack: protocol.CommandAck;
}

export function pauseInterruptedQueue(
  queue: protocol.ConversationSnapshot["queue"],
  reason: "stopped" | "error",
) {
  if (queue.pauseReason === "manual") return;
  queue.autoDrain = false;
  queue.pauseReason = reason;
}

export function codeInputRouting(
  snapshot: protocol.ConversationSnapshot,
): protocol.InputRouting {
  const controlOnly =
    snapshot.control.activeWorks.some(
      (work) => work.kind === "compact" || work.kind === "goalVerifier",
    ) ||
    snapshot.rows.window.some(
      (row) =>
        (row.kind === "turnHeader" &&
          row.state === "running" &&
          row.executionKind === "controlOnly") ||
        (row.kind === "timelineMarker" &&
          row.marker.type === "compact" &&
          row.marker.status === "running"),
    );
  return {
    mode:
      snapshot.control.phase === "running"
        ? snapshot.config.followupMode === "guide" && !controlOnly
          ? "guide"
          : "enqueue"
        : !snapshot.queue.autoDrain && snapshot.queue.items.length
          ? "choice"
          : snapshot.queue.autoDrain && snapshot.queue.items[0]?.editLock
            ? "enqueue"
            : "startNow",
  };
}

export function resolveHeldQueue(
  snapshot: protocol.ConversationSnapshot,
  inputs: CodeAdmittedInput[],
  payload: {
    heldQueueDisposition?: "clearQueueAndSend" | "keepQueueAndSend" | undefined;
    expectedHeldQueueItemIds?: string[] | undefined;
  },
):
  | { ok: true; settlements: CodeInputSettlement[] }
  | { ok: false; reasonCode: string; message: string } {
  if (!payload.heldQueueDisposition)
    return {
      ok: false,
      reasonCode: "guard.heldQueueChoiceRequired",
      message: "队列已暂停，请确认保留或清空这些排队输入后再发送。",
    };
  const expected = payload.expectedHeldQueueItemIds;
  if (
    !expected ||
    new Set(expected).size !== expected.length ||
    expected.length !== snapshot.queue.items.length ||
    snapshot.queue.items.some((item) => !expected.includes(item.queueItemId))
  )
    return {
      ok: false,
      reasonCode: "proto.staleRevision",
      message: "队列已改变，请重新确认当前完整队列。",
    };
  const settlements: CodeInputSettlement[] = [];
  if (payload.heldQueueDisposition === "clearQueueAndSend") {
    for (const item of snapshot.queue.items) {
      const record = inputs.find(
        (entry) =>
          entry.status === "queued" &&
          entry.intent.queueItemId === item.queueItemId,
      );
      if (record) {
        record.status = "discarded";
        settlements.push({
          clientId: record.intent.clientId,
          commandId: record.intent.sourceCommandId,
          ack: {
            commandId: record.intent.sourceCommandId,
            status: "failed",
            reasonCode: "fault.command.heldQueueCleared",
            revisionAtDecision: snapshot.revision + 1,
            result: {
              type: "inputDisposition",
              delivery: record.intent.delivery.admitted,
            },
          },
        });
      }
    }
    snapshot.queue.items = [];
  }
  return { ok: true, settlements };
}

/** Operates on a transaction-owned state copy; queue identity and revision are host facts. */
export function applyCodeQueueCommand(
  state: CodeUiConversationState,
  root: Pick<
    CodeUiSessionRecord,
    "id" | "scope_generation" | "branch_generation"
  >,
  envelope: protocol.CommandEnvelope,
  prepared?: PreparedQueueEdit,
  sandboxEnabled = true,
): {
  ack: protocol.CommandAck;
  settlements: CodeInputSettlement[];
  dispatch?: CodeAdmittedInput;
} {
  const snapshot = state.snapshots.find(
    (entry) => entry.sessionId === root.id,
  )!;
  const reject = (reasonCode: string, message: string) => ({
    ack: {
      commandId: envelope.commandId,
      status: "rejected" as const,
      reasonCode,
      message,
      revisionAtDecision: snapshot.revision,
    },
    settlements: [],
  });
  const usesItemRevision =
    envelope.type === "deleteQueueItem" ||
    envelope.type === "reorderQueueItem" ||
    envelope.type === "sendQueuedNow";
  const itemScoped =
    usesItemRevision ||
    envelope.type === "lockQueueItemEdit" ||
    envelope.type === "releaseQueueItemEdit" ||
    (envelope.type === "editQueueItem" &&
      protocol.commandPayloadSchemas.editQueueItem.parse(envelope.payload)
        .editorId !== undefined);
  if (!itemScoped && envelope.baseRevision !== snapshot.revision)
    return reject("proto.staleRevision", "队列已改变，请刷新后再操作。");
  if (
    envelope.baseLogEpoch !== undefined &&
    envelope.baseLogEpoch !== snapshot.logEpoch
  )
    return reject("proto.staleLogEpoch", "会话分支已改变，请刷新后再操作。");
  const settlements: CodeInputSettlement[] = [];
  let dispatch: CodeAdmittedInput | undefined;
  if (envelope.type === "setAutoDrain") {
    const { autoDrain } = protocol.commandPayloadSchemas.setAutoDrain.parse(
      envelope.payload,
    );
    snapshot.queue.autoDrain = autoDrain;
    if (autoDrain) delete snapshot.queue.pauseReason;
    else snapshot.queue.pauseReason = "manual";
  } else {
    const payload = protocol.commandPayloadSchemas[envelope.type].parse(
      envelope.payload,
    ) as {
      queueItemId: string;
      beforeQueueItemId?: string | null;
      newText?: string;
      editorId?: string;
    };
    const index = snapshot.queue.items.findIndex(
      (entry) => entry.queueItemId === payload.queueItemId,
    );
    const item = snapshot.queue.items[index];
    const record = state.inputs?.find(
      (entry) =>
        entry.status === "queued" &&
        entry.intent.queueItemId === payload.queueItemId,
    );
    if (envelope.type === "releaseQueueItemEdit" && !item?.editLock)
      return {
        ack: {
          commandId: envelope.commandId,
          status: "noop",
          revisionAtDecision: snapshot.revision,
        },
        settlements,
      };
    if (!item || !record)
      return reject("guard.queueItemUnavailable", "排队输入已消费或不可编辑。");
    if (item.dispatch.state !== "queued")
      return reject("guard.queueItemReserved", "排队输入已被运行认领。");
    if (
      item.editLock &&
      envelope.type !== "releaseQueueItemEdit" &&
      envelope.type !== "editQueueItem"
    )
      return reject("guard.queueItemEditLocked", "排队消息正在编辑。");
    // 模型输出只会推进会话版本，不改变用户已看到的排队消息。
    const observed = (input: CodeAdmittedInput) =>
      envelope.baseRevision !== undefined &&
      input.queueItemRevision !== undefined &&
      envelope.baseRevision >= input.queueItemRevision &&
      envelope.baseRevision <= snapshot.revision;
    if (usesItemRevision && !observed(record))
      return reject("proto.staleRevision", "排队消息已改变，请刷新后再操作。");
    if (envelope.type === "lockQueueItemEdit") {
      if (item.kind !== "sendText")
        return reject("guard.queueItemUnavailable", "此队列项不可编辑。");
      const { editorId } =
        protocol.commandPayloadSchemas.lockQueueItemEdit.parse(
          envelope.payload,
        );
      item.editLock = {
        editorId,
        clientId: envelope.clientId,
      };
    } else if (envelope.type === "releaseQueueItemEdit") {
      if (item.editLock?.editorId !== payload.editorId)
        return reject("guard.queueEditLockLost", "这次编辑已失效。");
      delete item.editLock;
    } else if (envelope.type === "sendQueuedNow") {
      if (
        record.scopeGeneration !== Number(root.scope_generation) ||
        record.branchGeneration !== Number(root.branch_generation)
      )
        return reject(
          "guard.queueItemUnavailable",
          "消息所属的任务权限已改变，请撤回后重新发送。",
        );
      if (state.inputs?.some((entry) => entry.status === "reserved"))
        return reject(
          "guard.preemptionPending",
          "已有输入正在抢占当前运行，请等待。",
        );
      const previousRunId = snapshot.control.activeWorks.find(
        (entry) => entry.kind === "primaryTurn",
      )?.foregroundExecutionId;
      if (
        envelope.baseRevision !== snapshot.revision &&
        (!previousRunId ||
          state.foregroundStartedRevision === undefined ||
          envelope.baseRevision === undefined ||
          envelope.baseRevision < state.foregroundStartedRevision)
      )
        return reject(
          "guard.stopTargetChanged",
          "当前回复已改变，请确认后再发送。",
        );
      if (snapshot.control.phase === "running" && !previousRunId)
        return reject(
          "guard.queueItemUnavailable",
          "前台身份不可用，不能安全立即发送。",
        );
      snapshot.queue.items.splice(index, 1);
      record.status = "reserved";
      record.autoDrainAtAdmission = snapshot.queue.autoDrain;
      if (previousRunId) {
        record.previousRunId = previousRunId;
        state.stopRequestedRuns = [
          ...new Set([...(state.stopRequestedRuns ?? []), previousRunId]),
        ];
      }
      record.intent.dispatch = {
        state: "reserved",
        reservationId: record.runId,
      };
      snapshot.pendingCommands.push({
        commandId: record.intent.sourceCommandId,
        clientId: record.intent.clientId,
        type: record.intent.kind,
        state: "executing",
        at: record.intent.admittedAt,
      });
      dispatch = structuredClone(record);
    } else if (envelope.type === "reorderQueueItem") {
      if (payload.beforeQueueItemId === payload.queueItemId)
        return {
          ack: {
            commandId: envelope.commandId,
            status: "accepted",
            revisionAtDecision: snapshot.revision,
          },
          settlements,
        };
      if (payload.beforeQueueItemId !== null) {
        const anchor = snapshot.queue.items.find(
          (entry) => entry.queueItemId === payload.beforeQueueItemId,
        );
        const target = state.inputs?.find(
          (entry) =>
            entry.status === "queued" &&
            entry.intent.queueItemId === payload.beforeQueueItemId,
        );
        if (!target || anchor?.dispatch.state !== "queued")
          return reject("guard.queueItemUnavailable", "目标队列位置已改变。");
        if (anchor.editLock)
          return reject("guard.queueItemEditLocked", "排队消息正在编辑。");
        if (!observed(target))
          return reject(
            "proto.staleRevision",
            "排队消息已改变，请刷新后再操作。",
          );
      }
      snapshot.queue.items.splice(index, 1);
      const before =
        payload.beforeQueueItemId === null
          ? snapshot.queue.items.length
          : snapshot.queue.items.findIndex(
              (entry) => entry.queueItemId === payload.beforeQueueItemId,
            );
      snapshot.queue.items.splice(before, 0, item);
    } else if (envelope.type === "deleteQueueItem") {
      snapshot.queue.items.splice(index, 1);
      record.status = "discarded";
      settlements.push({
        clientId: record.intent.clientId,
        commandId: record.intent.sourceCommandId,
        ack: {
          commandId: record.intent.sourceCommandId,
          status: "failed",
          reasonCode: "fault.command.queueItemDeleted",
          revisionAtDecision: snapshot.revision + 1,
          result: {
            type: "inputDisposition",
            delivery: record.intent.delivery.admitted,
          },
        },
      });
    } else if (envelope.type === "editQueueItem") {
      const edit = protocol.commandPayloadSchemas.editQueueItem.parse(
        envelope.payload,
      );
      if (
        item.editLock?.editorId !== payload.editorId ||
        (item.editLock && item.editLock.clientId !== envelope.clientId)
      )
        return reject("guard.queueEditLockLost", "这次编辑已失效。");
      if (
        (edit.attachments !== undefined &&
          prepared?.attachments === undefined) ||
        (edit.modelSelection !== undefined && prepared?.model === undefined)
      )
        return reject("guard.queueEditLockLost", "这次编辑已失效。");
      const attachments = prepared?.attachments ?? item.attachments;
      if (
        item.kind !== "sendText" ||
        (!edit.newText.trim() && !attachments.length)
      )
        return reject(
          "guard.queueItemUnavailable",
          "此队列项不能编辑为空输入。",
        );
      const { execution, requestedSandboxMode } = prepareCodeInputExecution(
        {
          mode: item.mode ?? snapshot.config.mode,
          planEnabled: item.planEnabled,
        },
        edit,
        false,
        sandboxEnabled,
      );
      const changes = {
        text: edit.newText,
        attachments,
        ...(edit.mode !== undefined || edit.planEnabled !== undefined
          ? {
              mode: protocol.commandPayloadSchemas.switchCollaborationMode.parse(
                {
                  mode: execution.mode,
                },
              ).mode,
              planEnabled: execution.planEnabled,
            }
          : {}),
        ...(prepared?.model
          ? { modelSelection: prepared.model.selection }
          : {}),
      };
      Object.assign(item, changes);
      Object.assign(record.intent, changes);
      record.queueItemRevision = snapshot.revision + 1;
      if (prepared?.model)
        record.modelInvocation = prepared.model.modelInvocation;
      if (requestedSandboxMode)
        record.pendingScopeSelection = requestedSandboxMode;
      delete item.editLock;
    } else return reject("guard.capabilityUnavailable", "此队列命令不可用。");
  }
  snapshot.queue.items.forEach((item, index) => {
    item.order.queuePosition = index;
    const record = state.inputs?.find(
      (entry) => entry.intent.queueItemId === item.queueItemId,
    );
    if (record) record.intent.order.queuePosition = index;
  });
  snapshot.seq += 1;
  snapshot.revision += 1;
  snapshot.inputRouting = codeInputRouting(snapshot);
  return {
    ack: {
      commandId: envelope.commandId,
      status: "accepted",
      revisionAtDecision: snapshot.revision,
    },
    settlements,
    ...(dispatch ? { dispatch } : {}),
  };
}
