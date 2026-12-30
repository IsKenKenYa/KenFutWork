import { randomUUID } from "node:crypto";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  zcodeUiProtocol as protocol,
  type SandboxMode,
  type StreamEvent,
} from "@kenfutwork/shared";
import type { z } from "zod";
import type { ToolContributionSnapshot } from "../../kernel/types.js";
import type { ModelInvocationSnapshot } from "../../providers/types.js";
import { deriveSessionTitle } from "../chat/session-title.js";
import {
  createGoalService,
  type GoalRecord,
  type GoalService,
} from "../goals/service.js";
import type {
  ApprovalEvent,
  CodeApprovalMode,
} from "../permissions/approval-types.js";
import type { RunUsageTotals } from "../usage/run-usage-accumulator.js";
import { freezeChildSnapshots } from "./child-history.js";
import { updateTurnFileSummary } from "./file-changes.js";
import { projectGoalSnapshot } from "./goals.js";
import { type CodeAdmittedInput, codeGuideMessageId } from "./input-intents.js";
import type { OwnedHistoryOutput } from "./output-history-types.js";
import type { CodeApprovedPlan } from "./planning-types.js";
import {
  codeInputRouting,
  pauseInterruptedQueue,
  resolveHeldQueue,
} from "./queue-control.js";
import { codeUiRunHasStopIntent } from "./run-outcome.js";
import {
  previewToolOutput,
  resolveToolError,
  resolveToolOutputText,
} from "./tool-output.js";
import type { UserInputEvent } from "./user-input-types.js";
import { freezeWorkContext } from "./work-context.js";

type Snapshot = protocol.ConversationSnapshot;
type Row = protocol.ConversationRow;
type Config = protocol.SessionConfigState;
const foregroundDispatchTools = new Set([
  "subagent_task",
  "task",
  "task_resume",
]);
const backgroundDispatchTools = new Set([
  "subagent_background",
  "task_background",
]);
type ExecutionStart = {
  runId: string;
  commandId: string;
  modelSelection?: NonNullable<Config["modelSelection"]>;
  executionMode?: import("@kenfutwork/shared").ExecutionMode | undefined;
  mode?: string | undefined;
  planEnabled?: boolean | undefined;
  workContext?: protocol.ConversationWorkContext | undefined;
  frozenContributions?: ToolContributionSnapshot | undefined;
};

function setManualCompactStatus(
  snapshot: Snapshot,
  runId: string,
  status: Extract<
    protocol.TimelineMarkerPayload,
    { type: "compact" }
  >["status"],
) {
  const row = snapshot.rows.window.find(
    (entry) => entry.entityId === `compact:${runId}`,
  );
  if (
    row?.kind !== "timelineMarker" ||
    row.marker.type !== "compact" ||
    row.marker.origin !== "manual"
  )
    throw new Error("手动压缩缺少已登记的维护操作标记");
  row.marker.status = status;
}

export type CodeUiCompletedTurnView = Pick<
  Snapshot,
  "config" | "plan" | "usage"
> & {
  childSnapshots?: Snapshot[];
  frozenRows?: Row[];
};

export interface GroupTurnState {
  turnId: string;
  activeRunIds: string[];
  completedRunIds: string[];
  failedRunIds: string[];
  canceledRunIds: string[];
  errors: string[];
  runSenders?: Record<string, protocol.RowSender>;
}

export interface CodeUiConversationState {
  groupTurns?: GroupTurnState[];
  runApprovalCeilings?: Array<[string, CodeApprovalMode]>;
  /** Run 冻结的执行方式；旧状态没有该表时按输入记录或默认 agent 处理。 */
  runExecutionModes?: Array<
    [string, import("@kenfutwork/shared").ExecutionMode]
  >;
  initialWorkContext?: protocol.ConversationWorkContext;
  runWorkContexts?: Array<[string, protocol.ConversationWorkContext]>;
  runContributions?: Array<[string, ToolContributionSnapshot]>;
  runOutcomes?: Array<[string, "completed" | "failed" | "canceled"]>;
  /** Private executor/host recovery provenance; never inferred from public errors. */
  hostShutdownRuns?: string[];
  /** Exact Run ids from applied Stop or accepted preemption, never the raw ledger. */
  stopRequestedRuns?: string[];
  goalRecord?: GoalRecord | null;
  goalModel?: {
    goalId: string;
    harnessId: string;
    selection: NonNullable<Config["modelSelection"]>;
    invocation: ModelInvocationSnapshot;
    workContext?: protocol.ConversationWorkContext;
  } | null;
  version: 1;
  runId: string;
  /** 立即发送只允许停止用户看到的这一轮。 */
  foregroundStartedRevision?: number;
  snapshots: Snapshot[];
  dispatches: Array<[string, string]>;
  closedRuns: string[];
  detachedChildSessionIds?: string[];
  inputs?: CodeAdmittedInput[];
  inputOwner?: { hostId: string; runtimeId: string };
  scopeUpdate?: {
    hostId: string;
    generation: number;
    sandboxMode: SandboxMode | null;
  };
  runUsage?: Array<[string, RunUsageTotals]>;
  /** Private provenance for windows derived by this consumer, never runtime facts. */
  contextWindowProjections?: Array<[string, string]>;
  childRunUsage?: Array<[string, Array<[string, RunUsageTotals]>]>;
  planningEpoch?: number;
  approvedPlan?: CodeApprovedPlan;
  completedTurnViews?: Array<[string, CodeUiCompletedTurnView]>;
  inheritedHistory?: import("./owned-history-types.js").CodeUiOwnedHistoryTurn[];
  inheritedSessions?: import("./owned-history-types.js").CodeUiInheritedSession[];
  inheritedOutputs?: OwnedHistoryOutput[];
}

function cancelToolWaits(snapshot: Snapshot, at: number) {
  snapshot.pendingInteractions = [];
  for (const row of snapshot.rows.window) {
    if (
      row.kind === "toolCall" &&
      ["running", "inputStreaming", "pendingApproval"].includes(row.status)
    ) {
      row.status = "cancelled";
      row.endedAt = at;
    }
  }
}

function cancelSnapshot(
  snapshot: Snapshot,
  at: number,
  retained = new Set<string>(),
) {
  snapshot.control = {
    ...snapshot.control,
    phase: "completedInterrupted",
    sessionEnded: true,
    canStop: false,
    stopState: "idle",
    activeWorks: [],
  };
  snapshot.inputRouting = codeInputRouting(snapshot);
  cancelToolWaits(snapshot, at);
  for (const row of snapshot.rows.window) {
    if (
      (row.kind === "assistantText" || row.kind === "reasoning") &&
      row.state === "streaming"
    )
      row.state = "interrupted";
    if (row.kind === "turnHeader" && row.state === "running") {
      row.state = "completedInterrupted";
      row.endedAt = at;
      for (const segment of row.workSegments ?? []) segment.endedAt ??= at;
    }
    if (
      row.kind === "subagent" &&
      row.status === "running" &&
      (!row.childSessionId || !retained.has(row.childSessionId))
    ) {
      row.status = "cancelled";
      row.endedAt = at;
    }
  }
  if (snapshot.subagents) {
    const running = snapshot.subagents.running.filter((child) =>
      retained.has(child.childSessionId),
    );
    snapshot.subagents.endedTotal +=
      snapshot.subagents.running.length - running.length;
    snapshot.subagents.running = running;
    snapshot.subagents.revision += 1;
  }
}

/** Goal policy stops preserve the real Run outcome while explaining the pause in the original error surface. */
function showGoalBudgetPause(
  snapshot: Snapshot,
  goal: GoalRecord | null,
  runId: string,
  at: number,
) {
  if (
    !goal ||
    goal.status !== "paused" ||
    goal.lastSettledRunId !== runId ||
    snapshot.control.lastError
  )
    return;
  const reason = goal.reason;
  let message: string;
  switch (reason) {
    case "budget.stop":
      message = "目标预算已用尽，请提高或取消预算后恢复目标。";
      break;
    case "budget.usageUnavailable":
      message = "本轮用量不可用，目标已暂停，请取消预算后恢复目标。";
      break;
    default:
      return;
  }
  snapshot.control.lastError = {
    code: reason,
    message,
    recoverable: true,
    at,
    source: "runtime",
  };
}

function completeSnapshot(snapshot: Snapshot, at: number) {
  snapshot.control = {
    ...snapshot.control,
    phase: "completedSuccess",
    sessionEnded: true,
    canStop: false,
    stopState: "idle",
    activeWorks: [],
  };
  snapshot.inputRouting = codeInputRouting(snapshot);
  for (const row of snapshot.rows.window) {
    if (
      (row.kind === "assistantText" || row.kind === "reasoning") &&
      row.state === "streaming"
    )
      row.state = "complete";
    if (row.kind === "turnHeader" && row.state === "running") {
      row.state = "completedSuccess";
      row.endedAt = at;
      for (const segment of row.workSegments ?? []) segment.endedAt ??= at;
    }
  }
}

function completeTool(
  snapshot: Snapshot,
  event: Extract<StreamEvent, { type: "tool.completed" }>,
  at: number,
  previewBytes: number,
) {
  const row = snapshot.rows.window.find(
    (row) =>
      row.kind === "toolCall" &&
      row.toolCallId === `${event.runId}/${event.toolCallId}`,
  );
  if (
    row?.kind !== "toolCall" ||
    !["running", "pendingApproval"].includes(row.status)
  )
    return;
  const text = resolveToolOutputText(event);
  const error = resolveToolError(event, text);
  const preview = previewToolOutput(
    text,
    previewBytes,
    `${event.runId}/${event.toolCallId}`,
  );
  const output = protocol.toolOutputSchema.safeParse({
    text: preview.text,
    ...(event.output?.display ? { display: event.output.display } : {}),
    ...(preview.truncated ? { truncated: preview.truncated } : {}),
  });
  Object.assign(
    row,
    protocol.toolCallRowSchema.parse({
      ...row,
      status: event.status ?? "success",
      output: output.success
        ? output.data
        : {
            text: preview.text,
            ...(preview.truncated ? { truncated: preview.truncated } : {}),
          },
      ...(error ? { error } : {}),
      endedAt: at,
    }),
  );
  updateTurnFileSummary(snapshot, row.turnId);
}

function finishChild(
  parent: Snapshot,
  child: Snapshot,
  toolCallId: string,
  event: Extract<StreamEvent, { type: "tool.completed" }>,
  at: number,
) {
  const row = parent.rows.window.find(
    (row) => row.kind === "subagent" && row.parentToolCallId === toolCallId,
  );
  if (row?.kind !== "subagent" || row.status !== "running") return;
  row.status =
    event.status === "error"
      ? "failed"
      : event.status === "cancelled"
        ? "cancelled"
        : "success";
  row.summaryText = event.outputSummary ?? event.outputText ?? "";
  row.endedAt = at;
  if (row.status === "failed" || row.status === "cancelled")
    cancelToolWaits(child, at);
  child.seq += 1;
  child.revision += 1;
  child.control = {
    ...child.control,
    phase:
      row.status === "failed"
        ? "error"
        : row.status === "cancelled"
          ? "completedInterrupted"
          : "completedSuccess",
    sessionEnded: true,
    canStop: false,
    stopState: "idle",
    activeWorks: [],
  };
  for (const content of child.rows.window) {
    if (content.kind === "assistantText" || content.kind === "reasoning")
      content.state = row.status === "cancelled" ? "interrupted" : "complete";
  }
  if (parent.subagents) {
    parent.subagents.running = parent.subagents.running.filter(
      (entry) => entry.childSessionId !== child.sessionId,
    );
    parent.subagents.endedTotal += 1;
    parent.subagents.revision += 1;
  }
}

function emptySnapshot(sessionId: string, config: Config): Snapshot {
  return protocol.conversationSnapshotSchema.parse({
    protocolVersion: 1,
    sessionId,
    logEpoch: randomUUID(),
    seq: 0,
    revision: 0,
    control: {
      phase: "draft",
      sessionEnded: false,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "unknown",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: {
      fork: { allowed: true },
      compact: { allowed: true },
      switchModelConfig: { allowed: true },
      setFollowupMode: { allowed: true },
      queueEdit: { allowed: true },
      sendQueuedNow: { allowed: true },
      pauseGoal: { allowed: false, reasonCode: "guard.capabilityUnavailable" },
      resumeGoal: { allowed: false, reasonCode: "guard.capabilityUnavailable" },
    },
    inputRouting: { mode: "startNow" },
    meta: { title: "", titleSource: "default" },
    config,
    usage: {
      contextWindow: null,
      cumulative: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    subagents: { revision: 0, childSessionIds: [], running: [], endedTotal: 0 },
    workflowRuns: { revision: 0, runs: [] },
    goal: null,
    plan: null,
    rows: { window: [], totalCount: 0, firstRowId: null },
  });
}

/** 原 V4 会话的权威事实提供方；主与子各有快照，UI 不再从工具名猜转录归属。 */
export function createCodeUiConversation(input: {
  sessionId: string;
  workspacePath: string;
  config: z.input<typeof protocol.sessionConfigStateSchema>;
  taskControl?: protocol.ConversationTaskControl;
  agentRef?: string | null | undefined;
  groupMembers?: protocol.GroupMember[] | undefined;
  goals?: GoalService;
  clock?: () => number;
  state?: CodeUiConversationState;
  workContext?: protocol.ConversationWorkContext | undefined;
  /** 终态工具输出保留头尾的字节预算；未传时按治理默认值。 */
  toolOutputPreviewBytes?: number | undefined;
}) {
  const clock = input.clock ?? Date.now;
  const toolOutputPreviewBytes =
    input.toolOutputPreviewBytes ??
    AGENT_GOVERNANCE_DEFAULTS.toolOutputPreviewBytes;
  const snapshots = new Map<string, Snapshot>();
  const childByDispatch = new Map<string, string>();
  const closedRuns = new Set(input.state?.closedRuns ?? []);
  const groupTurns: GroupTurnState[] = structuredClone(
    input.state?.groupTurns ?? [],
  );
  const detachedChildren = new Set(input.state?.detachedChildSessionIds ?? []);
  const inputs = structuredClone(input.state?.inputs ?? []);
  let inputOwner = input.state?.inputOwner;
  const runUsage = new Map(input.state?.runUsage ?? []);
  const initialWorkContext = freezeWorkContext(
    input.state?.initialWorkContext ?? input.workContext,
  );
  const runWorkContexts = new Map(
    structuredClone(input.state?.runWorkContexts ?? []),
  );
  const runContributions = new Map(
    structuredClone(input.state?.runContributions ?? []),
  );
  const runApprovalCeilings = new Map(input.state?.runApprovalCeilings ?? []);
  const runExecutionModes = new Map(input.state?.runExecutionModes ?? []);
  const runOutcomes = new Map(input.state?.runOutcomes ?? []);
  const hostShutdownRuns = new Set(input.state?.hostShutdownRuns ?? []);
  const stopRequestedRuns = [...(input.state?.stopRequestedRuns ?? [])];
  const contextWindowProjections = new Map(
    input.state?.contextWindowProjections ?? [],
  );
  const childRunUsage = new Map(input.state?.childRunUsage ?? []);
  const completedTurnViews = new Map(
    structuredClone(input.state?.completedTurnViews ?? []),
  );
  const inheritedHistory = structuredClone(input.state?.inheritedHistory ?? []);
  const inheritedSessions = structuredClone(
    input.state?.inheritedSessions ?? [],
  );
  const inheritedOutputs = structuredClone(input.state?.inheritedOutputs ?? []);
  const planningEpoch = input.state?.planningEpoch ?? 0;
  const approvedPlan = input.state?.approvedPlan;
  let goalRecord = structuredClone(input.state?.goalRecord ?? null);
  const storedGoalModel = input.state?.goalModel;
  let goalModel: Exclude<CodeUiConversationState["goalModel"], undefined> =
    storedGoalModel
      ? {
          goalId: storedGoalModel.goalId,
          harnessId: storedGoalModel.harnessId,
          selection: structuredClone(storedGoalModel.selection),
          invocation: structuredClone(storedGoalModel.invocation),
          ...(storedGoalModel.workContext
            ? { workContext: freezeWorkContext(storedGoalModel.workContext) }
            : {}),
        }
      : null;
  const config = protocol.sessionConfigStateSchema.parse(input.config);
  if (input.state) {
    if (input.state.version !== 1) throw new Error("Code 会话状态版本不匹配");
    for (const snapshot of input.state.snapshots) {
      const projected = structuredClone(snapshot);
      projectGoalSnapshot(
        projected,
        snapshot.sessionId === input.sessionId ? goalRecord : null,
      );
      snapshots.set(
        snapshot.sessionId,
        protocol.conversationSnapshotSchema.parse(projected),
      );
    }
    for (const [key, childId] of input.state.dispatches)
      childByDispatch.set(key, childId);
  }
  const root =
    snapshots.get(input.sessionId) ?? emptySnapshot(input.sessionId, config);
  snapshots.set(root.sessionId, root);
  let runId = input.state?.runId ?? "";
  let foregroundStartedRevision = input.state?.foregroundStartedRevision;
  const goals = input.goals ?? createGoalService();
  projectGoalSnapshot(root, goalRecord);

  const requireSnapshot = (sessionId: string): Snapshot => {
    const snapshot = snapshots.get(sessionId);
    if (!snapshot) throw new Error("Code 会话不存在");
    return snapshot;
  };
  const findDispatchParent = (toolCallId: string) => {
    for (const snapshot of snapshots.values()) {
      const row = snapshot.rows.window.find(
        (row) => row.kind === "subagent" && row.parentToolCallId === toolCallId,
      );
      if (row?.kind === "subagent") return { snapshot, row };
    }
  };
  const appendRow = (snapshot: Snapshot, row: Row) => {
    snapshot.rows.window.push(row);
    snapshot.rows.totalCount = snapshot.rows.window.length;
    snapshot.rows.firstRowId ??= row.rowId;
  };
  const base = (snapshot: Snapshot, entityId: string, at: number) => ({
    rowId: (snapshot.rows.window.at(-1)?.rowId ?? 0) + 1,
    turnId: runId,
    productTurnId: runId,
    entityId,
    createdAt: at,
    createdAtSeq: snapshot.seq,
  });
  const resumeEmptyQueue = () => {
    // 上一轮中断只暂停当时留下的消息。
    if (
      root.queue.items.length === 0 &&
      (root.queue.pauseReason === "stopped" ||
        root.queue.pauseReason === "error")
    ) {
      root.queue.autoDrain = true;
      delete root.queue.pauseReason;
    }
  };
  const beginExecution = (turn: ExecutionStart) => {
    resumeEmptyQueue();
    const projectedRun = contextWindowProjections.get(root.sessionId);
    if (projectedRun && projectedRun !== turn.runId) {
      root.usage.contextWindow = null;
      contextWindowProjections.delete(root.sessionId);
    }
    runId = turn.runId;
    const mode = protocol.commandPayloadSchemas.switchCollaborationMode.parse({
      mode: turn.mode ?? root.config.mode,
    }).mode;
    runApprovalCeilings.set(turn.runId, mode === "plan" ? "build" : mode);
    if (turn.executionMode)
      runExecutionModes.set(turn.runId, turn.executionMode);
    runWorkContexts.set(
      turn.runId,
      freezeWorkContext(turn.workContext ?? initialWorkContext),
    );
    if (turn.frozenContributions)
      runContributions.set(
        turn.runId,
        structuredClone(turn.frozenContributions),
      );
    root.config = protocol.sessionConfigStateSchema.parse({
      ...root.config,
      ...(turn.modelSelection !== undefined
        ? { modelSelection: turn.modelSelection }
        : {}),
      ...(turn.mode !== undefined ? { mode: turn.mode } : {}),
      ...(turn.planEnabled !== undefined
        ? { planEnabled: turn.planEnabled }
        : {}),
    });
    const at = clock();
    root.seq += 1;
    root.revision += 1;
    foregroundStartedRevision = root.revision;
    root.control = {
      ...root.control,
      phase: "running",
      sessionEnded: false,
      lastError: null,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [
        {
          kind: "primaryTurn",
          foregroundExecutionId: turn.runId,
          startedAt: at,
        },
      ],
    };
    root.inputRouting = { mode: "enqueue" };
    return at;
  };

  return {
    stop(
      expectedForegroundExecutionId?: string,
    ): { kind: "stopped"; runId: string } | { kind: "targetChanged" | "idle" } {
      const active = root.control.activeWorks.find(
        (work) => work.foregroundExecutionId,
      );
      if (
        expectedForegroundExecutionId !== undefined &&
        (!root.control.canStop ||
          expectedForegroundExecutionId !== active?.foregroundExecutionId)
      )
        return { kind: "targetChanged" };
      if (!root.control.canStop) return { kind: "idle" };
      this.recordEvent({
        type: "run.canceled",
        runId,
        timestamp: new Date(clock()).toISOString(),
      });
      return { kind: "stopped", runId };
    },
    getGoal() {
      return structuredClone(goalRecord);
    },
    setGoal(
      goal: GoalRecord | null,
      model?: CodeUiConversationState["goalModel"],
    ) {
      goalRecord = structuredClone(goal);
      goalModel = structuredClone(model ?? null);
      projectGoalSnapshot(root, goalRecord);
      root.seq += 1;
      root.revision += 1;
    },
    exportState(): CodeUiConversationState {
      return structuredClone({
        goalRecord,
        goalModel,
        version: 1,
        runId,
        ...(foregroundStartedRevision !== undefined
          ? { foregroundStartedRevision }
          : {}),
        initialWorkContext,
        runWorkContexts: [...runWorkContexts],
        runContributions: [...runContributions],
        runApprovalCeilings: [...runApprovalCeilings],
        runExecutionModes: [...runExecutionModes],
        runOutcomes: [...runOutcomes],
        ...(hostShutdownRuns.size
          ? { hostShutdownRuns: [...hostShutdownRuns] }
          : {}),
        ...(stopRequestedRuns.length ? { stopRequestedRuns } : {}),
        snapshots: [...snapshots.values()],
        dispatches: [...childByDispatch.entries()],
        closedRuns: [...closedRuns],
        ...(groupTurns.length ? { groupTurns } : {}),
        detachedChildSessionIds: [...detachedChildren],
        inputs,
        runUsage: [...runUsage],
        ...(contextWindowProjections.size
          ? { contextWindowProjections: [...contextWindowProjections] }
          : {}),
        childRunUsage: [...childRunUsage],
        completedTurnViews: [...completedTurnViews],
        inheritedHistory,
        inheritedSessions,
        inheritedOutputs,
        planningEpoch,
        ...(approvedPlan ? { approvedPlan } : {}),
        ...(inputOwner ? { inputOwner } : {}),
        ...(input.state?.scopeUpdate
          ? { scopeUpdate: input.state.scopeUpdate }
          : {}),
      });
    },
    setInputOwner(owner: { hostId: string; runtimeId: string }) {
      inputOwner = { ...owner };
    },
    resolveHeldQueue(payload: Parameters<typeof resolveHeldQueue>[2]) {
      return resolveHeldQueue(root, inputs, payload);
    },
    admitInput(
      record: CodeAdmittedInput,
      owner?: { hostId: string; runtimeId: string },
    ) {
      if (owner) inputOwner = { ...owner };
      if (
        record.status === "reserved" &&
        record.previousRunId &&
        !stopRequestedRuns.includes(record.previousRunId)
      )
        stopRequestedRuns.push(record.previousRunId);
      const admitted = structuredClone(record);
      inputs.push(admitted);
      if (record.status === "queued") {
        if (root.control.phase !== "running") resumeEmptyQueue();
        root.queue.items.push(protocol.queueItemSchema.parse(record.intent));
        root.seq += 1;
        root.revision += 1;
        admitted.queueItemRevision = root.revision;
      } else if (record.status === "reserved") {
        root.pendingCommands.push({
          commandId: record.intent.sourceCommandId,
          clientId: record.intent.clientId,
          type: record.intent.kind,
          state: "executing",
          at: record.intent.admittedAt,
        });
        root.seq += 1;
        root.revision += 1;
      }
    },
    promoteReservedInput(runId: string): CodeAdmittedInput | undefined {
      if (root.control.phase === "running") return;
      const record = inputs.find(
        (entry) => entry.status === "reserved" && entry.runId === runId,
      );
      if (!record) return;
      record.status = "active";
      root.pendingCommands = root.pendingCommands.filter(
        (entry) =>
          entry.commandId !== record.intent.sourceCommandId ||
          entry.clientId !== record.intent.clientId,
      );
      if (root.queue.pauseReason !== "manual") {
        root.queue.autoDrain =
          record.autoDrainAtAdmission ?? root.queue.autoDrain;
        if (root.queue.autoDrain) delete root.queue.pauseReason;
      }
      this.startInput(record);
      return structuredClone(record);
    },
    promoteQueuedInput(
      scopeGeneration: number,
      branchGeneration: number,
      reservationId: string,
    ): CodeAdmittedInput | undefined {
      if (
        root.control.phase === "running" ||
        !root.queue.autoDrain ||
        !root.queue.items.length
      )
        return;
      const item = root.queue.items[0]!;
      if (item.editLock) return;
      const record = inputs.find(
        (entry) =>
          entry.status === "queued" &&
          entry.intent.queueItemId === item.queueItemId,
      );
      if (
        !record ||
        record.scopeGeneration !== scopeGeneration ||
        record.branchGeneration !== branchGeneration
      ) {
        root.queue.autoDrain = false;
        root.queue.pauseReason = "error";
        root.seq += 1;
        root.revision += 1;
        return;
      }
      root.queue.items.shift();
      record.status = "active";
      record.intent.dispatch = { state: "promoting", reservationId };
      this.startInput(record);
      return structuredClone(record);
    },
    recordApprovalEvent(event: ApprovalEvent) {
      this.recordInteractionEvent(event);
    },
    recordInteractionEvent(event: ApprovalEvent | UserInputEvent) {
      const target = requireSnapshot(
        event.identity.agentId === "main"
          ? event.identity.taskId
          : event.identity.agentId,
      );
      const toolCallId = `${event.identity.runId}/${event.identity.toolCallId}`;
      const row = target.rows.window.find(
        (entry) => entry.kind === "toolCall" && entry.toolCallId === toolCallId,
      );
      target.pendingInteractions = target.pendingInteractions.filter(
        (entry) => entry.interactionId !== event.interaction.interactionId,
      );
      if (event.type === "requested") {
        const interaction = structuredClone(event.interaction);
        interaction.anchorRowId = row?.rowId ?? null;
        if (interaction.payload.kind === "permission")
          interaction.payload.toolCallId = toolCallId;
        target.pendingInteractions.push(interaction);
      }
      if (
        row?.kind === "toolCall" &&
        ["running", "pendingApproval"].includes(row.status)
      ) {
        row.status =
          event.type === "requested"
            ? "pendingApproval"
            : event.type === "resolved" &&
                (!("decision" in event) || event.decision === "allow")
              ? "running"
              : event.interaction.kind === "userInput"
                ? "cancelled"
                : "error";
        if (row.status === "error")
          row.error = {
            code: "tool_denied",
            message:
              event.type === "cancelled" ? event.reason : "用户拒绝此工具调用",
          };
      }
      target.seq += 1;
      target.revision += 1;
    },
    registerChildDispatch(fact: {
      parentSessionId: string;
      parentRunId: string;
      toolCallId: string;
      childSessionId: string;
      role: string;
      title: string;
      at: number;
      detached?: boolean;
    }) {
      const key = `${fact.parentRunId}/${fact.toolCallId}`;
      const existing = childByDispatch.get(key);
      if (existing) return existing;
      const parent = requireSnapshot(fact.parentSessionId);
      const child = emptySnapshot(fact.childSessionId, parent.config);
      child.meta = { title: fact.title, titleSource: "generated" };
      child.control = {
        ...child.control,
        phase: "running",
        canStop: true,
        stopState: "stoppable",
        stopTargetKind: "assistant",
      };
      snapshots.set(child.sessionId, child);
      if (fact.detached) detachedChildren.add(child.sessionId);
      childByDispatch.set(key, child.sessionId);
      parent.seq += 1;
      parent.revision += 1;
      appendRow(parent, {
        ...base(parent, `subagent:${child.sessionId}`, fact.at),
        turnId: fact.parentRunId,
        productTurnId: fact.parentRunId,
        kind: "subagent",
        parentToolCallId: key,
        childSessionId: child.sessionId,
        subagentType: fact.role,
        status: "running",
        summaryText: fact.title,
        startedAt: fact.at,
      });
      parent.subagents = {
        revision: (parent.subagents?.revision ?? 0) + 1,
        childSessionIds: [
          ...(parent.subagents?.childSessionIds ?? []),
          child.sessionId,
        ],
        running: [
          ...(parent.subagents?.running ?? []),
          {
            childSessionId: child.sessionId,
            toolCallId: key,
            subagentType: fact.role,
            title: fact.title,
            status: "running",
            startedAt: fact.at,
          },
        ],
        endedTotal: parent.subagents?.endedTotal ?? 0,
      };
      return child.sessionId;
    },
    recordChildRunEvent(
      childSessionId: string,
      event: StreamEvent,
      workContext?: protocol.ConversationWorkContext,
      frozenContributions?: ToolContributionSnapshot,
    ) {
      if (
        inheritedSessions.some(
          (session) => session.owner.sessionId === childSessionId,
        )
      )
        return;
      if (childSessionId === input.sessionId)
        throw new Error("子运行不能写入主转录目标");
      const child = requireSnapshot(childSessionId);
      if (child.control.phase !== "running") return;
      if (closedRuns.has(event.runId)) return;
      const descendants = new Set([childSessionId]);
      for (let changed = true; changed; ) {
        changed = false;
        for (const snapshot of snapshots.values())
          if (descendants.has(snapshot.sessionId))
            for (const row of snapshot.rows.window)
              if (
                row.kind === "subagent" &&
                row.childSessionId &&
                !descendants.has(row.childSessionId)
              ) {
                descendants.add(row.childSessionId);
                changed = true;
              }
      }
      const host = createCodeUiConversation({
        sessionId: childSessionId,
        workspacePath: input.workspacePath,
        config: child.config,
        workContext,
        state: {
          version: 1,
          runId: event.runId,
          initialWorkContext: freezeWorkContext(workContext),
          runWorkContexts: [...runWorkContexts].filter(
            ([id]) => id === event.runId,
          ),
          runContributions: [...runContributions].filter(
            ([id]) => id === event.runId,
          ),
          runApprovalCeilings: [...runApprovalCeilings].filter(
            ([id]) => id === event.runId,
          ),
          ...(runExecutionModes.has(event.runId)
            ? {
                runExecutionModes: [...runExecutionModes].filter(
                  ([id]) => id === event.runId,
                ),
              }
            : {}),
          runOutcomes: [...runOutcomes].filter(([id]) => id === event.runId),
          hostShutdownRuns: [...hostShutdownRuns].filter(
            (id) => id === event.runId,
          ),
          stopRequestedRuns: stopRequestedRuns.filter(
            (id) => id === event.runId,
          ),
          runUsage: childRunUsage.get(childSessionId) ?? [],
          contextWindowProjections: [...contextWindowProjections].filter(
            ([id]) => descendants.has(id),
          ),
          childRunUsage: [...childRunUsage].filter(([id]) =>
            descendants.has(id),
          ),
          snapshots: [...snapshots.values()].filter((snapshot) =>
            descendants.has(snapshot.sessionId),
          ),
          dispatches: [...childByDispatch],
          closedRuns: [...closedRuns],
          detachedChildSessionIds: [...detachedChildren].filter((id) =>
            descendants.has(id),
          ),
        },
      });
      if (!child.rows.window.some((row) => row.kind === "turnHeader"))
        host.startTurn({
          runId: event.runId,
          commandId: `child:${childSessionId}`,
          text: child.meta.title ?? "子任务",
          workContext,
          frozenContributions,
          executionMode: runExecutionModes.get(event.runId),
        });
      host.recordEvent(event);
      const state = host.exportState();
      for (const [id, context] of state.runWorkContexts ?? [])
        runWorkContexts.set(id, context);
      for (const [id, contribution] of state.runContributions ?? [])
        runContributions.set(id, contribution);
      for (const [id, ceiling] of state.runApprovalCeilings ?? [])
        runApprovalCeilings.set(id, ceiling);
      for (const [id, mode] of state.runExecutionModes ?? [])
        runExecutionModes.set(id, mode);
      for (const [id, outcome] of state.runOutcomes ?? [])
        runOutcomes.set(id, outcome);
      for (const id of state.hostShutdownRuns ?? []) hostShutdownRuns.add(id);
      for (const id of state.stopRequestedRuns ?? [])
        if (!stopRequestedRuns.includes(id)) stopRequestedRuns.push(id);
      for (const id of descendants) contextWindowProjections.delete(id);
      for (const [id, projectedRun] of state.contextWindowProjections ?? [])
        contextWindowProjections.set(id, projectedRun);
      childRunUsage.set(childSessionId, state.runUsage ?? []);
      for (const [id, usage] of state.childRunUsage ?? [])
        childRunUsage.set(id, usage);
      for (const snapshot of state.snapshots)
        snapshots.set(snapshot.sessionId, snapshot);
      if (!["run.completed", "run.failed", "run.canceled"].includes(event.type))
        return;
      closedRuns.add(event.runId);
      const updated = requireSnapshot(childSessionId);
      for (const parent of snapshots.values()) {
        const row = parent.rows.window.find(
          (entry) =>
            entry.kind === "subagent" &&
            entry.childSessionId === childSessionId,
        );
        if (row?.kind !== "subagent" || !row.parentToolCallId) continue;
        const text = updated.rows.window
          .filter((entry) => entry.kind === "assistantText")
          .map((entry) => entry.text)
          .join("\n");
        finishChild(
          parent,
          updated,
          row.parentToolCallId,
          {
            type: "tool.completed",
            runId: event.runId,
            toolCallId: row.parentToolCallId,
            toolName: "Task",
            timestamp: event.timestamp,
            status:
              event.type === "run.failed"
                ? "error"
                : event.type === "run.canceled"
                  ? "cancelled"
                  : "success",
            outputSummary: text,
          },
          Date.parse(event.timestamp),
        );
        parent.seq += 1;
        parent.revision += 1;
      }
    },
    consumeGuides(ids: ReadonlySet<string>) {
      const header = root.rows.window.find(
        (row) => row.kind === "turnHeader" && row.turnId === runId,
      );
      if (header?.kind !== "turnHeader" || header.state !== "running")
        throw new Error("指导所属轮次已结束。");
      for (const record of inputs) {
        const entityId = codeGuideMessageId(record);
        if (
          !ids.has(entityId) ||
          record.runId !== runId ||
          record.status !== "queued" ||
          record.intent.delivery.admitted !== "guide"
        )
          continue;
        const at = clock();
        record.status = "settled";
        record.intent.steer = { state: "guided" };
        record.intent.dispatch = { state: "drained" };
        root.config = protocol.sessionConfigStateSchema.parse({
          ...root.config,
          ...(record.intent.modelSelection
            ? {
                modelSelection: record.intent.modelSelection,
                model: record.intent.modelSelection.modelId,
                thought:
                  record.intent.modelSelection.options?.reasoningLevel ?? "",
              }
            : {}),
        });
        root.queue.items = root.queue.items.filter(
          (item) => item.queueItemId !== record.intent.queueItemId,
        );
        header.workSegments ??= [
          {
            segmentId: header.entityId ?? `turn:${runId}`,
            startedAt: header.startedAt,
          },
        ];
        const previous = header.workSegments.at(-1);
        if (previous) previous.endedAt = at;
        header.workSegments.push({
          segmentId: entityId,
          triggerEntityId: entityId,
          startedAt: at,
        });
        header.sourceCommandId = record.intent.sourceCommandId;
        root.seq += 1;
        root.revision += 1;
        appendRow(root, {
          ...base(root, entityId, at),
          kind: "userInput",
          origin: "realUser",
          guided: true,
          sourceCommandId: record.intent.sourceCommandId,
          rootSourceCommandId:
            record.intent.provenance?.sourceCommandId ??
            record.intent.sourceCommandId,
          clientId: record.intent.clientId,
          text: record.intent.text,
        });
      }
    },
    startInput(record: CodeAdmittedInput) {
      const execution = {
        runId: record.runId,
        commandId: record.intent.sourceCommandId,
        ...(record.intent.modelSelection
          ? { modelSelection: record.intent.modelSelection }
          : {}),
        executionMode: record.executionMode,
        mode: record.intent.mode,
        planEnabled: record.intent.planEnabled,
        workContext: freezeWorkContext(record.intent.workContext),
        frozenContributions: record.frozenContributions,
      };
      if (record.intent.kind === "compact") {
        const at = beginExecution(execution);
        appendRow(root, {
          ...base(root, `compact:${record.runId}`, at),
          kind: "timelineMarker",
          sourceCommandId: record.intent.sourceCommandId,
          lane: "assistantWork",
          marker: { type: "compact", origin: "manual", status: "running" },
        });
      } else
        this.startTurn({
          ...execution,
          clientId: record.intent.clientId,
          ...(record.historyOf
            ? {
                origin:
                  record.historyOf.action === "editUserQuery"
                    ? ("editRerun" as const)
                    : ("userInput" as const),
                rootSourceCommandId: record.historyOf.rootSourceCommandId,
              }
            : {}),
          text: record.intent.text,
          attachments: record.intent.attachments,
        });
    },
    startTurn(turn: {
      runId: string;
      commandId: string;
      text: string;
      attachments?: protocol.AttachmentRef[];
      clientId?: string;
      executionMode?: import("@kenfutwork/shared").ExecutionMode | undefined;
      mode?: string | undefined;
      planEnabled?: boolean | undefined;
      workContext?: protocol.ConversationWorkContext | undefined;
      frozenContributions?: ToolContributionSnapshot | undefined;
      origin?: "userInput" | "backgroundResult" | "editRerun";
      rootSourceCommandId?: string;
      modelSelection?: NonNullable<
        protocol.SessionConfigState["modelSelection"]
      >;
    }) {
      const at = beginExecution(turn);
      if (
        goalRecord &&
        ["active", "notSatisfied"].includes(goalRecord.status) &&
        !goalRecord.claimedRunId
      ) {
        goalRecord = goals.claimRun(goalRecord, {
          goalId: goalRecord.goalId,
          revision: goalRecord.revision,
          runId: turn.runId,
          at,
          foreground: {
            branchGeneration: goalRecord.branchGeneration,
            taskReady: true,
            activeRunId: null,
            userReserved: false,
            userQueued: false,
            approvalWaiting: false,
          },
        });
        projectGoalSnapshot(root, goalRecord);
      }
      if (
        !root.meta.title &&
        root.meta.titleSource !== "custom" &&
        turn.origin !== "backgroundResult"
      )
        root.meta = {
          title: deriveSessionTitle(turn.text),
          titleSource: "generated",
        };
      appendRow(root, {
        ...base(root, `turn:${runId}`, at),
        kind: "turnHeader",
        origin: turn.origin ?? "userInput",
        executionKind: "agent",
        sourceCommandId: turn.commandId,
        state: "running",
        startedAt: at,
      });
      appendRow(root, {
        ...base(root, `input:${turn.commandId}`, at),
        kind: "userInput",
        origin:
          turn.origin === "backgroundResult" ? "backgroundResult" : "realUser",
        sourceCommandId: turn.commandId,
        rootSourceCommandId: turn.rootSourceCommandId ?? turn.commandId,
        ...(turn.clientId ? { clientId: turn.clientId } : {}),
        ...(turn.attachments?.length
          ? { attachments: structuredClone(turn.attachments) }
          : {}),
        text: turn.text,
      });
    },
    recordEvent(event: StreamEvent) {
      if (event.type === "task.work") {
        if (event.work.taskId !== input.sessionId) return;
        const work = event.work;
        root.seq += 1;
        root.revision += 1;
        root.backgroundWorks = root.backgroundWorks.filter(
          (entry) => entry.workId !== work.workId,
        );
        if (
          work.kind === "subagent" &&
          work.childSessionId &&
          work.status !== "running"
        ) {
          const child = snapshots.get(work.childSessionId);
          if (child)
            for (const parent of snapshots.values()) {
              const dispatch = parent.rows.window.find(
                (row) =>
                  row.kind === "subagent" &&
                  row.childSessionId === work.childSessionId,
              );
              if (dispatch?.kind !== "subagent" || !dispatch.parentToolCallId)
                continue;
              finishChild(
                parent,
                child,
                dispatch.parentToolCallId,
                {
                  type: "tool.completed",
                  runId: work.originRunId,
                  toolCallId: work.toolCallId,
                  toolName: "Task",
                  timestamp: event.timestamp,
                  status:
                    work.status === "failed"
                      ? "error"
                      : work.status === "canceled" ||
                          work.status === "interrupted"
                        ? "cancelled"
                        : "success",
                  outputSummary: work.summary ?? work.status,
                },
                Date.parse(event.timestamp),
              );
              if (parent !== root) {
                parent.seq += 1;
                parent.revision += 1;
              }
            }
        }
        const foreground = work.detached === false;
        if (
          foreground &&
          (work.kind !== "subagent" ||
            work.status !== "running" ||
            !work.childSessionId)
        )
          return;
        // 控制由根Task持有：真实work先于子目录发表，嵌套子pane也保持只读。
        if (!work.consumed || foreground) {
          const anchor = root.rows.window.find(
            (row) =>
              row.kind === "toolCall" &&
              row.toolCallId === `${work.originRunId}/${work.toolCallId}`,
          );
          root.backgroundWorks.push({
            workId: work.workId,
            kind: work.kind === "command" ? "bash" : "subagent",
            title: work.label,
            status:
              work.status === "running"
                ? "running"
                : work.status === "failed"
                  ? "failed"
                  : work.status === "canceled" || work.status === "interrupted"
                    ? "cancelled"
                    : "resultPending",
            startedAt: Date.parse(work.startedAt),
            ...(work.endedAt ? { endedAt: Date.parse(work.endedAt) } : {}),
            cancellable: work.status === "running",
            anchorRowId: anchor?.rowId ?? null,
            ...(work.childSessionId
              ? { childSessionId: work.childSessionId }
              : {}),
          });
        } else if (
          work.status !== "running" &&
          !root.rows.window.some(
            (row) => row.entityId === `work-result:${work.workId}`,
          )
        ) {
          appendRow(root, {
            ...base(
              root,
              `work-result:${work.workId}`,
              Date.parse(event.timestamp),
            ),
            kind: "userInput",
            origin: "backgroundResult",
            text: `${work.label}\n${work.summary ?? work.status}`,
            originMeta: {
              backgroundSource: work.kind === "command" ? "bash" : "subagent",
              workId: work.workId,
            },
          });
        }
        return;
      }
      if (event.runId !== runId || closedRuns.has(event.runId)) return;
      if (goalRecord && event.runId === goalRecord.claimedRunId) {
        if (
          event.type === "run.completed" &&
          (root.pendingInteractions.length || root.config.planEnabled)
        )
          goalRecord = goals.pause(goalRecord, {
            goalId: goalRecord.goalId,
            revision: goalRecord.revision,
            reason: root.config.planEnabled
              ? "plan.waiting"
              : "interaction.waiting",
            at: new Date(event.timestamp).getTime(),
          });
        if (
          event.type === "run.usage" &&
          event.runInputTokens !== undefined &&
          event.runOutputTokens !== undefined
        )
          goalRecord = goals.observeUsage(goalRecord, {
            runId: event.runId,
            tokensUsed: event.runInputTokens + event.runOutputTokens,
          });
        if (
          event.type === "run.completed" ||
          event.type === "run.failed" ||
          event.type === "run.canceled"
        )
          goalRecord = goals.observeTerminal(goalRecord, {
            runId: event.runId,
            outcome:
              event.type === "run.completed"
                ? "completed"
                : event.type === "run.failed"
                  ? "failed"
                  : "canceled",
            at: new Date(event.timestamp).getTime(),
          });
        projectGoalSnapshot(root, goalRecord);
      }
      if (event.type === "run.usage") {
        if (
          event.runInputTokens === undefined ||
          event.runOutputTokens === undefined
        )
          return;
        // Runtime context facts survive usage accounting and completed-view capture.
        // Catalog metadata may fill a missing capacity, never replace actual usage.
        const contextWindow = root.usage.contextWindow;
        const projectedRun = contextWindowProjections.get(root.sessionId);
        const capacity =
          event.contextWindowTokens ??
          (projectedRun === event.runId ? contextWindow?.maxTokens : undefined);
        const roundSpeed = (value: number) => Math.round(value * 10) / 10;
        const nextLastSpeed =
          !event.agentCallId &&
          event.outputTokens > 0 &&
          event.durationMs !== undefined &&
          event.durationMs > 0
            ? roundSpeed(event.outputTokens / (event.durationMs / 1000))
            : (contextWindow?.speed?.lastTokensPerSecond ?? null);
        const nextAvgSpeed =
          !event.agentCallId && event.modelAvgTokensPerSecond !== undefined
            ? roundSpeed(event.modelAvgTokensPerSecond)
            : !event.agentCallId &&
                event.runSpeedOutputTokens !== undefined &&
                event.runSpeedOutputTokens > 0 &&
                event.runSpeedDurationMs !== undefined &&
                event.runSpeedDurationMs > 0
              ? roundSpeed(
                  event.runSpeedOutputTokens /
                    (event.runSpeedDurationMs / 1000),
                )
              : (contextWindow?.speed?.avgTokensPerSecond ?? null);
        const speed =
          nextLastSpeed !== null || nextAvgSpeed !== null
            ? {
                avgTokensPerSecond: nextAvgSpeed,
                lastTokensPerSecond: nextLastSpeed,
              }
            : undefined;
        if (
          contextWindow &&
          !projectedRun &&
          contextWindow.maxTokens <= 0 &&
          event.contextWindowTokens !== undefined
        ) {
          root.usage.contextWindow = {
            ...contextWindow,
            maxTokens: event.contextWindowTokens,
            ...(speed ? { speed } : {}),
          };
        } else if (
          (!contextWindow || projectedRun === event.runId) &&
          capacity !== undefined
        ) {
          root.usage.contextWindow = {
            usedTokens: event.inputTokens,
            maxTokens: capacity,
            autoCompactThresholdTokens: null,
            cache: {
              inputTokens: event.inputTokens,
              cacheReadTokens: event.cachedInputTokens ?? 0,
              cacheWriteTokens: 0,
              totalInputTokens: event.runInputTokens,
              totalCacheReadTokens: event.runCachedInputTokens ?? 0,
              totalCacheWriteTokens: 0,
              hitRate:
                typeof event.runCachedInputTokens === "number" &&
                event.runInputTokens > 0
                  ? event.runCachedInputTokens / event.runInputTokens
                  : null,
            },
            ...(speed ? { speed } : {}),
          };
          contextWindowProjections.set(root.sessionId, event.runId);
        }
        const cached =
          event.runCachedInputTokens ??
          runUsage.get(event.runId)?.cachedInputTokens;
        runUsage.set(event.runId, {
          inputTokens: event.runInputTokens,
          outputTokens: event.runOutputTokens,
          ...(cached === undefined ? {} : { cachedInputTokens: cached }),
        });
        // 子代理卡片用量：按派发 id 找到子代理行并累计写入；上游没报就保持缺省，
        // 界面显示「未统计」而不是 0（与 run.usage schema 的可选字段一致）。
        if (
          event.agentCallId &&
          event.agentInputTokens !== undefined &&
          event.agentOutputTokens !== undefined
        ) {
          const parent = findDispatchParent(
            `${event.runId}/${event.agentCallId}`,
          );
          if (parent) {
            parent.row.usage = {
              inputTokens: event.agentInputTokens,
              outputTokens: event.agentOutputTokens,
              ...(event.agentCachedInputTokens === undefined
                ? {}
                : { cachedInputTokens: event.agentCachedInputTokens }),
            };
            if (parent.snapshot !== root) {
              parent.snapshot.seq += 1;
              parent.snapshot.revision += 1;
            }
          }
        }
        root.usage.cumulative = {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: root.usage.cumulative.cacheWriteTokens,
        };
        for (const usage of runUsage.values()) {
          root.usage.cumulative.inputTokens += usage.inputTokens;
          root.usage.cumulative.outputTokens += usage.outputTokens;
          root.usage.cumulative.cacheReadTokens += usage.cachedInputTokens ?? 0;
        }
        root.seq += 1;
        root.revision += 1;
        return;
      }
      if (
        ["run.completed", "run.failed", "run.canceled"].includes(event.type)
      ) {
        // 未到模型边界的指导仍是原canonical输入；转回普通队列，不能复用已关闭Run。
        for (const guide of inputs) {
          if (
            guide.runId !== event.runId ||
            guide.status !== "queued" ||
            guide.intent.delivery.admitted !== "guide"
          )
            continue;
          const reasonCode =
            event.type === "run.completed"
              ? "guide.noToolBoundary"
              : "guide.turnInterrupted";
          guide.runId = randomUUID();
          guide.intent.delivery = {
            ...guide.intent.delivery,
            admitted: "queue",
            fallbackReasonCode: reasonCode,
          };
          guide.intent.steer = { state: "fellBack", reasonCode };
          const index = root.queue.items.findIndex(
            (item) => item.queueItemId === guide.intent.queueItemId,
          );
          if (index >= 0)
            root.queue.items[index] = protocol.queueItemSchema.parse(
              guide.intent,
            );
        }
        const active = inputs.find(
          (entry) => entry.runId === event.runId && entry.status === "active",
        );
        if (active) {
          active.status = "settled";
          active.intent.dispatch = { state: "drained" };
        }
        if (event.type !== "run.completed")
          pauseInterruptedQueue(
            root.queue,
            event.type === "run.canceled" ? "stopped" : "error",
          );
      }
      const at = Date.parse(event.timestamp);
      if (event.type === "run.canceled" || event.type === "run.failed") {
        if (
          event.type === "run.canceled" &&
          event.stopReason === "host_shutdown" &&
          !codeUiRunHasStopIntent({ inputs, stopRequestedRuns }, event.runId)
        )
          hostShutdownRuns.add(event.runId);
        runOutcomes.set(
          event.runId,
          event.type === "run.failed" ? "failed" : "canceled",
        );
        if (
          inputs.some(
            (input) =>
              input.runId === event.runId && input.intent.kind === "compact",
          )
        )
          setManualCompactStatus(
            root,
            event.runId,
            event.type === "run.failed" ? "failed" : "cancelled",
          );
        closedRuns.add(event.runId);
        const retained = new Set(detachedChildren);
        // 保留 detached 的整个后代树，包括其前台子任务。
        for (let changed = true; changed; ) {
          changed = false;
          for (const snapshot of snapshots.values())
            if (retained.has(snapshot.sessionId))
              for (const row of snapshot.rows.window)
                if (
                  row.kind === "subagent" &&
                  row.childSessionId &&
                  !retained.has(row.childSessionId)
                ) {
                  retained.add(row.childSessionId);
                  changed = true;
                }
        }
        for (const snapshot of snapshots.values()) {
          if (retained.has(snapshot.sessionId)) continue;
          if (snapshot.control.phase !== "running") continue;
          snapshot.seq += 1;
          snapshot.revision += 1;
          for (const work of snapshot.control.activeWorks)
            if (
              work.foregroundExecutionId &&
              work.foregroundExecutionId !== event.runId
            )
              runOutcomes.set(work.foregroundExecutionId, "canceled");
          cancelSnapshot(snapshot, at, retained);
          if (event.type === "run.failed")
            snapshot.control = {
              ...snapshot.control,
              phase: "error",
              sessionEnded: false,
              lastError: {
                code: event.error.code,
                message: event.error.message,
                recoverable: true,
                at,
                source: "runtime",
              },
            };
        }
        if (event.type === "run.canceled")
          showGoalBudgetPause(root, goalRecord, event.runId, at);
        return;
      }
      if (event.type === "run.completed") {
        runOutcomes.set(event.runId, "completed");
        if (event.operationResult?.kind === "compact")
          setManualCompactStatus(
            root,
            event.runId,
            event.operationResult.status === "applied" ? "success" : "noop",
          );
        closedRuns.add(event.runId);
        root.seq += 1;
        root.revision += 1;
        completeSnapshot(root, at);
        showGoalBudgetPause(root, goalRecord, event.runId, at);
        if (
          !completedTurnViews.has(event.runId) &&
          root.rows.window.some(
            (row) =>
              row.kind === "turnHeader" &&
              row.turnId === event.runId &&
              row.executionKind === "agent" &&
              row.state === "completedSuccess",
          )
        )
          completedTurnViews.set(
            event.runId,
            structuredClone({
              config: root.config,
              plan: root.plan,
              usage: root.usage,
              ...(snapshots.size > 1
                ? {
                    childSnapshots: freezeChildSnapshots(root, snapshots),
                    frozenRows: root.rows.window,
                  }
                : {}),
            }),
          );
        return;
      }
      const dispatchId = "agentCallId" in event ? event.agentCallId : undefined;
      const childSessionId = dispatchId
        ? childByDispatch.get(`${event.runId}/${dispatchId}`)
        : undefined;
      if (dispatchId && !childSessionId)
        throw new Error("子代理事件缺少已登记派发身份");
      const snapshot = requireSnapshot(childSessionId ?? root.sessionId);
      if (event.type === "task.notification" && dispatchId) {
        const toolCallId = `${event.runId}/${dispatchId}`;
        const parent = findDispatchParent(toolCallId);
        if (parent?.row.status !== "running") return;
        finishChild(
          parent.snapshot,
          snapshot,
          toolCallId,
          {
            type: "tool.completed",
            runId: event.runId,
            toolCallId: dispatchId,
            toolName: "Agent",
            timestamp: event.timestamp,
            status:
              event.status === "completed"
                ? "success"
                : event.status === "failed"
                  ? "error"
                  : "cancelled",
            outputSummary: event.summary,
          },
          at,
        );
        parent.snapshot.seq += 1;
        parent.snapshot.revision += 1;
        return;
      }
      if (
        event.type === "tool.started" &&
        snapshot.rows.window.some(
          (row) =>
            row.kind === "toolCall" &&
            row.toolCallId === `${event.runId}/${event.toolCallId}`,
        )
      )
        return;
      snapshot.seq += 1;
      snapshot.revision += 1;

      if (event.type === "tool.started") {
        const toolCallId = `${event.runId}/${event.toolCallId}`;
        const isDispatch =
          foregroundDispatchTools.has(event.toolName) ||
          backgroundDispatchTools.has(event.toolName);
        const toolInput = event.input;
        appendRow(snapshot, {
          ...base(snapshot, `tool:${toolCallId}`, at),
          kind: "toolCall",
          toolCallId,
          toolName: isDispatch ? "Agent" : event.toolName,
          status: "running",
          inputText: JSON.stringify(toolInput ?? {}),
          input: toolInput,
          startedAt: at,
        });
        const pending = snapshot.pendingInteractions.find(
          (interaction) =>
            (interaction.payload.kind === "permission" &&
              interaction.payload.toolCallId === toolCallId) ||
            (interaction.payload.kind === "userInput" &&
              interaction.payload.traceId === event.runId &&
              interaction.payload.toolCallId === event.toolCallId),
        );
        const toolRow = snapshot.rows.window.at(-1);
        if (pending && toolRow?.kind === "toolCall") {
          pending.anchorRowId = toolRow.rowId;
          toolRow.status = "pendingApproval";
        }
        if (!isDispatch) return;
        const childId = randomUUID();
        childByDispatch.set(toolCallId, childId);
        const child = emptySnapshot(childId, config);
        child.control = {
          ...child.control,
          phase: "running",
          canStop: true,
          stopState: "stoppable",
          stopTargetKind: "assistant",
        };
        child.meta = {
          title: String(event.input?.description ?? ""),
          titleSource: "generated",
        };
        snapshots.set(childId, child);
        const subagentType = String(event.input?.subagent_type ?? "");
        appendRow(snapshot, {
          ...base(snapshot, `subagent:${childId}`, at),
          kind: "subagent",
          parentToolCallId: toolCallId,
          childSessionId: childId,
          subagentType,
          status: "running",
          summaryText: child.meta.title,
          startedAt: at,
        });
        snapshot.subagents = {
          revision: (snapshot.subagents?.revision ?? 0) + 1,
          childSessionIds: [
            ...(snapshot.subagents?.childSessionIds ?? []),
            childId,
          ],
          running: [
            ...(snapshot.subagents?.running ?? []),
            {
              childSessionId: childId,
              toolCallId,
              subagentType,
              title: child.meta.title,
              status: "running",
              startedAt: at,
            },
          ],
          endedTotal: snapshot.subagents?.endedTotal ?? 0,
        };
        return;
      }
      if (event.type === "run.compacted") {
        if (event.origin === "manual") {
          setManualCompactStatus(snapshot, event.runId, "success");
          return;
        }
        appendRow(snapshot, {
          ...base(snapshot, `compact:${event.runId}/${snapshot.seq}`, at),
          kind: "timelineMarker",
          lane: "assistantWork",
          marker: { type: "compact", origin: "auto", status: "success" },
        });
      }
      if (event.type === "message.delta" || event.type === "thinking.delta") {
        const kind =
          event.type === "thinking.delta" ? "reasoning" : "assistantText";
        const entityId = `${kind}:${event.runId}/${event.messageId}`;
        const existing = snapshot.rows.window.find(
          (row) => row.entityId === entityId && row.kind === kind,
        );
        if (
          existing?.kind === "assistantText" ||
          existing?.kind === "reasoning"
        )
          existing.text += event.delta;
        else
          appendRow(snapshot, {
            ...base(snapshot, entityId, at),
            kind,
            assistantResponseId: event.messageId,
            state: "streaming",
            text: event.delta,
          });
      }
      if (event.type === "tool.completed") {
        completeTool(snapshot, event, at, toolOutputPreviewBytes);
        const childId = childByDispatch.get(
          `${event.runId}/${event.toolCallId}`,
        );
        if (
          childId &&
          (foregroundDispatchTools.has(event.toolName) ||
            (backgroundDispatchTools.has(event.toolName) &&
              (event.status === "error" || event.status === "cancelled")))
        )
          finishChild(
            snapshot,
            requireSnapshot(childId),
            `${event.runId}/${event.toolCallId}`,
            event,
            at,
          );
      }
    },
    recordGroupMessage(inputMessage: {
      turnId: string;
      text: string;
      runIds: readonly string[];
      runSenders?: Record<string, protocol.RowSender>;
      at?: number;
    }) {
      const at = inputMessage.at ?? clock();
      if (groupTurns.some((turn) => turn.turnId === inputMessage.turnId)) {
        return;
      }
      const uniqueRunIds = [...new Set(inputMessage.runIds)];
      const makeBase = (entityId: string) => ({
        rowId: (root.rows.window.at(-1)?.rowId ?? 0) + 1,
        turnId: inputMessage.turnId,
        productTurnId: inputMessage.turnId,
        entityId,
        createdAt: at,
        createdAtSeq: root.seq,
      });
      root.seq += 1;
      root.revision += 1;
      appendRow(root, {
        ...makeBase(`turn:${inputMessage.turnId}`),
        kind: "turnHeader",
        origin: "userInput",
        executionKind: "agent",
        state: uniqueRunIds.length > 0 ? "running" : "completedSuccess",
        startedAt: at,
        ...(uniqueRunIds.length === 0 ? { endedAt: at } : {}),
      });
      appendRow(root, {
        ...makeBase(`user:${inputMessage.turnId}`),
        kind: "userInput",
        origin: "realUser",
        text: inputMessage.text,
      });
      if (uniqueRunIds.length > 0) {
        groupTurns.push({
          turnId: inputMessage.turnId,
          activeRunIds: uniqueRunIds,
          completedRunIds: [],
          failedRunIds: [],
          canceledRunIds: [],
          errors: [],
          ...(inputMessage.runSenders
            ? { runSenders: structuredClone(inputMessage.runSenders) }
            : {}),
        });
        const allActiveWorks = groupTurns.flatMap((entry) =>
          entry.activeRunIds.map((memberRunId) => ({
            kind: "primaryTurn" as const,
            foregroundExecutionId: memberRunId,
            startedAt: at,
          })),
        );
        root.control = {
          ...root.control,
          phase: "running",
          sessionEnded: false,
          lastError: null,
          canStop: true,
          stopState: "stoppable",
          stopTargetKind: "assistant",
          activeWorks: allActiveWorks,
        };
        root.inputRouting = { mode: "enqueue" };
      }
    },
    /** 将管理员经 `dispatch_group_member` 派发的成员 Run 挂到当前活跃群聊 turn，使前端实时可见并受停止按钮统一管控。 */
    attachGroupRun(inputAttach: {
      runId: string;
      sender?: protocol.RowSender;
      turnId?: string;
      at?: number;
    }): string {
      const at = inputAttach.at ?? clock();
      let targetTurn = inputAttach.turnId
        ? groupTurns.find((entry) => entry.turnId === inputAttach.turnId)
        : undefined;
      if (!targetTurn) {
        for (let index = groupTurns.length - 1; index >= 0; index -= 1) {
          const candidate = groupTurns[index];
          if (candidate && candidate.activeRunIds.length > 0) {
            targetTurn = candidate;
            break;
          }
        }
      }
      if (!targetTurn) {
        const fallbackTurnId =
          inputAttach.turnId ?? `delegation:${inputAttach.runId}`;
        root.seq += 1;
        root.revision += 1;
        appendRow(root, {
          rowId: (root.rows.window.at(-1)?.rowId ?? 0) + 1,
          turnId: fallbackTurnId,
          productTurnId: fallbackTurnId,
          entityId: `turn:${fallbackTurnId}`,
          createdAt: at,
          createdAtSeq: root.seq,
          kind: "turnHeader",
          origin: "backgroundResult",
          executionKind: "agent",
          state: "running",
          startedAt: at,
        });
        targetTurn = {
          turnId: fallbackTurnId,
          activeRunIds: [],
          completedRunIds: [],
          failedRunIds: [],
          canceledRunIds: [],
          errors: [],
        };
        groupTurns.push(targetTurn);
      } else {
        root.seq += 1;
        root.revision += 1;
      }
      if (!targetTurn.activeRunIds.includes(inputAttach.runId)) {
        targetTurn.activeRunIds.push(inputAttach.runId);
      }
      if (inputAttach.sender) {
        targetTurn.runSenders = {
          ...(targetTurn.runSenders ?? {}),
          [inputAttach.runId]: structuredClone(inputAttach.sender),
        };
      }
      const allActiveWorks = groupTurns.flatMap((entry) =>
        entry.activeRunIds.map((memberRunId) => ({
          kind: "primaryTurn" as const,
          foregroundExecutionId: memberRunId,
          startedAt: at,
        })),
      );
      root.control = {
        ...root.control,
        phase: "running",
        sessionEnded: false,
        lastError: null,
        canStop: true,
        stopState: "stoppable",
        stopTargetKind: "assistant",
        activeWorks: allActiveWorks,
      };
      root.inputRouting = { mode: "enqueue" };
      return targetTurn.turnId;
    },
    recordGroupEvent(turnId: string, event: StreamEvent) {
      const turn = groupTurns.find((entry) => entry.turnId === turnId);
      if (!turn) return;
      if (
        event.type === "run.started" ||
        event.type === "run.usage" ||
        event.type === "run.hook" ||
        event.type === "run.compacted"
      ) {
        return;
      }
      if (
        !turn.activeRunIds.includes(event.runId) &&
        (turn.completedRunIds.includes(event.runId) ||
          turn.failedRunIds.includes(event.runId) ||
          turn.canceledRunIds.includes(event.runId))
      ) {
        return;
      }
      const at = Date.parse(event.timestamp) || clock();
      const makeBase = (entityId: string) => ({
        rowId: (root.rows.window.at(-1)?.rowId ?? 0) + 1,
        turnId,
        productTurnId: turnId,
        entityId,
        createdAt: at,
        createdAtSeq: root.seq,
      });
      const sender =
        "sender" in event && event.sender
          ? {
              agentRef: event.sender.agentRef,
              displayName: event.sender.displayName,
              iconKind: event.sender.iconKind,
            }
          : turn.runSenders?.[event.runId];
      if (
        event.type === "run.completed" ||
        event.type === "run.failed" ||
        event.type === "run.canceled"
      ) {
        root.seq += 1;
        root.revision += 1;
        const runPrefix = `:${event.runId}/`;
        for (const row of root.rows.window) {
          if (!row.entityId?.includes(runPrefix)) continue;
          if (row.kind === "assistantText" && row.state === "streaming") {
            row.state =
              event.type === "run.completed"
                ? "complete"
                : event.type === "run.failed"
                  ? "failed"
                  : "interrupted";
          } else if (row.kind === "reasoning" && row.state === "streaming") {
            row.state =
              event.type === "run.completed" ? "complete" : "interrupted";
          } else if (
            row.kind === "toolCall" &&
            ["running", "inputStreaming", "pendingApproval"].includes(
              row.status,
            )
          ) {
            row.status = event.type === "run.failed" ? "error" : "cancelled";
            row.endedAt = at;
          }
        }
        if (event.type === "run.failed") {
          turn.failedRunIds.push(event.runId);
          turn.errors.push(event.error.message);
          appendRow(root, {
            ...makeBase(`assistantText:${event.runId}/error`),
            kind: "assistantText",
            assistantResponseId: `${event.runId}/error`,
            ...(sender ? { sender } : {}),
            state: "failed",
            text: `执行失败：${event.error.message}`,
          });
        } else if (event.type === "run.canceled") {
          turn.canceledRunIds.push(event.runId);
        } else {
          turn.completedRunIds.push(event.runId);
        }
        turn.activeRunIds = turn.activeRunIds.filter(
          (id) => id !== event.runId,
        );
        closedRuns.add(event.runId);
        runOutcomes.set(
          event.runId,
          event.type === "run.failed"
            ? "failed"
            : event.type === "run.canceled"
              ? "canceled"
              : "completed",
        );
        const remainingActiveWorks = groupTurns.flatMap((entry) =>
          entry.activeRunIds.map((memberRunId) => ({
            kind: "primaryTurn" as const,
            foregroundExecutionId: memberRunId,
            startedAt: at,
          })),
        );
        if (turn.activeRunIds.length === 0) {
          const allFailed =
            turn.failedRunIds.length > 0 && turn.completedRunIds.length === 0;
          const hasCanceled =
            turn.canceledRunIds.length > 0 && turn.failedRunIds.length === 0;
          const turnHeader = root.rows.window.find(
            (row) => row.kind === "turnHeader" && row.turnId === turnId,
          );
          if (turnHeader?.kind === "turnHeader") {
            turnHeader.state = allFailed
              ? "failed"
              : hasCanceled
                ? "completedInterrupted"
                : "completedSuccess";
            turnHeader.endedAt = at;
          }
          if (remainingActiveWorks.length === 0) {
            root.control = {
              ...root.control,
              phase: allFailed
                ? "error"
                : hasCanceled
                  ? "completedInterrupted"
                  : "completedSuccess",
              sessionEnded: !allFailed,
              canStop: false,
              stopState: "idle",
              activeWorks: [],
              lastError: allFailed
                ? {
                    code: "run_failed",
                    message: turn.errors.join("；") || "群聊成员执行失败。",
                    recoverable: true,
                    at,
                    source: "runtime",
                  }
                : null,
            };
            root.inputRouting = codeInputRouting(root);
          } else {
            root.control = {
              ...root.control,
              activeWorks: remainingActiveWorks,
            };
          }
        } else {
          root.control = {
            ...root.control,
            activeWorks: remainingActiveWorks,
          };
        }
        return;
      }
      if (event.type === "tool.started") {
        const toolCallId = `${event.runId}/${event.toolCallId}`;
        if (
          root.rows.window.some(
            (row) => row.kind === "toolCall" && row.toolCallId === toolCallId,
          )
        ) {
          return;
        }
        root.seq += 1;
        root.revision += 1;
        appendRow(root, {
          ...makeBase(`tool:${toolCallId}`),
          kind: "toolCall",
          toolCallId,
          toolName: event.toolName,
          ...(sender ? { sender } : {}),
          status: "running",
          inputText: JSON.stringify(event.input ?? {}),
          input: event.input,
          startedAt: at,
        });
        return;
      }
      if (event.type === "tool.completed") {
        root.seq += 1;
        root.revision += 1;
        completeTool(root, event, at, toolOutputPreviewBytes);
        return;
      }
      if (event.type === "message.delta" || event.type === "thinking.delta") {
        const kind =
          event.type === "thinking.delta" ? "reasoning" : "assistantText";
        const entityId = `${kind}:${event.runId}/${event.messageId}`;
        root.seq += 1;
        root.revision += 1;
        const existing = root.rows.window.find(
          (row) => row.entityId === entityId && row.kind === kind,
        );
        if (
          existing?.kind === "assistantText" ||
          existing?.kind === "reasoning"
        ) {
          existing.text += event.delta;
          if (sender && !existing.sender) existing.sender = sender;
        } else {
          appendRow(root, {
            ...makeBase(entityId),
            kind,
            assistantResponseId: event.messageId,
            ...(sender ? { sender } : {}),
            state: "streaming",
            text: event.delta,
          });
        }
      }
    },
    getSnapshot(sessionId = input.sessionId): Snapshot {
      const snapshot = requireSnapshot(sessionId);
      return protocol.conversationSnapshotSchema.parse(
        structuredClone({
          ...snapshot,
          meta:
            sessionId === input.sessionId
              ? {
                  ...snapshot.meta,
                  ...(input.agentRef ? { agentRef: input.agentRef } : {}),
                  ...(input.groupMembers
                    ? { groupMembers: input.groupMembers }
                    : {}),
                }
              : snapshot.meta,
          ...(input.taskControl ? { taskControl: input.taskControl } : {}),
        }),
      );
    },
  };
}

/** 提取群聊最近对话记录，供后续被 @ 或被派发的成员共享上下文。 */
export function formatGroupConversationHistory(
  state: CodeUiConversationState | null | undefined,
  maxEntries = 24,
  maxEntryChars = 2_000,
): string {
  const rootSnapshot = state?.snapshots?.[0];
  const rows = rootSnapshot?.rows?.window ?? [];
  const entries: string[] = [];
  for (const row of rows) {
    if (row.kind === "userInput" && row.origin === "realUser") {
      const text = row.text.trim();
      if (!text) continue;
      const clipped =
        text.length > maxEntryChars ? `${text.slice(0, maxEntryChars)}…` : text;
      entries.push(`[用户]: ${clipped}`);
    } else if (
      row.kind === "assistantText" &&
      row.state === "complete" &&
      row.text.trim()
    ) {
      const text = row.text.trim();
      const clipped =
        text.length > maxEntryChars ? `${text.slice(0, maxEntryChars)}…` : text;
      const speaker = row.sender?.displayName?.trim() || "成员";
      entries.push(`[${speaker}]: ${clipped}`);
    }
  }
  return entries.slice(-Math.max(1, maxEntries)).join("\n\n");
}
